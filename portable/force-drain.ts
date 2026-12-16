import { Buffer } from 'buffer';
import { Transaction, address, networks } from 'bitcoinjs-lib';
import type { BeignetNode } from '../src/cli/beignet-node';
import type { ChannelInfo } from '../src/cli/types';
import { estimateSweepVbytes } from '../src/lightning/chain/sweep';
import { OutputType } from '../src/lightning/chain/types';
import {
	mustNotBroadcastCommitment,
	isRecencyUnproven
} from '../src/lightning/channel/channel-state';
import { hasPendingHtlcs } from '../src/lightning/channel/htlc-policy';
import { createHash } from './crypto';

interface Dependencies {
	query(method: string, params: unknown[]): Promise<unknown>;
	failure(code: string, message: string, status: number): never;
}

const scriptHash = (script: Buffer) =>
	(createHash('sha256').update(script).digest() as Buffer)
		.reverse()
		.toString('hex');

function eligible(engine: BeignetNode, home: ChannelInfo) {
	const node = engine.getNode();
	const channel = node
		.getChannelManager()
		.getChannel(Buffer.from(home.channelId, 'hex'));
	const state = channel?.getFullState();
	return (
		!!state &&
		node.getRecoveryOwnershipHold() === null &&
		!mustNotBroadcastCommitment(state) &&
		!isRecencyUnproven(state) &&
		!state.fundingUnaccounted &&
		!hasPendingHtlcs(state) &&
		!state.htlcs.size &&
		!state.pendingLocalUpdates.length &&
		!state.awaitingLocalFeeCommitment &&
		state.quiescenceState === 'NORMAL'
	);
}

// Signatures and commitment bytes stay with the channel manager. The drain
// journal needs only the outpoint, script hash and amounts for later checks.
export function forceDrain({ query, failure }: Dependencies) {
	const refuse = (message: string): never =>
		failure('DRAIN_UNAVAILABLE', message, 409);
	const transaction = async (txid: string) => {
		const raw = await query('blockchain.transaction.get', [txid, false]);
		if (typeof raw !== 'string')
			return refuse('Could not read the transaction');
		const tx = Transaction.fromHex(raw);
		if (tx.getId() !== txid) refuse('Could not verify the transaction');
		return tx;
	};
	const plan = (engine: BeignetNode, home: ChannelInfo) => {
		if (!eligible(engine, home))
			refuse('Wait for current, settled channel data');
		const node = engine.getNode();
		const preview = node
			.getChannelManager()
			.previewForceClose(Buffer.from(home.channelId, 'hex'));
		if (
			!preview ||
			preview.fundingTxid !== home.fundingTxid ||
			preview.fundingOutputIndex !== home.fundingOutputIndex
		)
			return refuse('Could not verify the channel commitment');
		const { commitmentTxid, vout, delayBlocks, valueSats, script } = preview;
		if (
			!Number.isSafeInteger(delayBlocks) ||
			delayBlocks < 1 ||
			delayBlocks > 65535
		)
			refuse('Could not verify the channel delay');
		const rate = node.resolveForceCloseFeeRatePerVbyte();
		return {
			commitmentTxid,
			vout,
			delayBlocks,
			valueSats,
			scriptHash: scriptHash(script),
			balanceSats: home.localBalanceSats,
			claimFeeSats: Math.ceil(rate * estimateSweepVbytes(OutputType.TO_LOCAL))
		};
	};
	type Terms = ReturnType<typeof plan> & {
		feeCapSats: number;
		confirmationHeight?: number;
	};

	// Check at review and again immediately before the synchronous close.
	// A cached funding confirmation cannot tell us whether it is still unspent.
	const funding = async (
		home: Pick<
			ChannelInfo,
			'fundingTxid' | 'fundingOutputIndex' | 'capacitySats'
		>
	) => {
		const { fundingTxid, fundingOutputIndex } = home;
		if (!fundingTxid || fundingOutputIndex === undefined)
			return refuse('The funding outpoint is missing');
		const tx = await transaction(fundingTxid);
		const output = tx.outs[fundingOutputIndex];
		if (!output || output.value !== home.capacitySats)
			refuse('Could not verify the funding output');
		const coins = await query('blockchain.scripthash.listunspent', [
			scriptHash(output.script)
		]);
		if (
			!Array.isArray(coins) ||
			!coins.some(
				(coin) =>
					coin?.tx_hash === fundingTxid &&
					coin.tx_pos === fundingOutputIndex &&
					Number.isSafeInteger(coin.height) &&
					coin.height > 0 &&
					coin.value === output.value
			)
		)
			refuse('The channel funding must be confirmed and unspent');
	};

	const quote = async (
		engine: BeignetNode,
		home: ChannelInfo,
		destination: string,
		rate: number
	) => {
		const { network } = engine.getInfo();
		address.toOutputScript(
			destination,
			network === 'mainnet'
				? networks.bitcoin
				: network === 'regtest'
				? networks.regtest
				: networks.testnet
		);
		await funding(home);
		const terms = plan(engine, home);
		// Single native SegWit input, one payment output, no change.
		const feeCapSats = Math.ceil(160 * rate);
		const amountSats = terms.valueSats - terms.claimFeeSats - feeCapSats;
		if (amountSats < 546 || terms.valueSats > terms.balanceSats)
			refuse('The channel balance cannot cover recovery and payment fees');
		return {
			amountSats,
			feeSats: terms.balanceSats - amountSats,
			force: { ...terms, feeCapSats }
		};
	};

	const start = (engine: BeignetNode, home: ChannelInfo, terms: Terms) => {
		const current = plan(engine, home);
		if (
			current.commitmentTxid !== terms.commitmentTxid ||
			current.vout !== terms.vout ||
			current.scriptHash !== terms.scriptHash ||
			current.valueSats !== terms.valueSats ||
			current.delayBlocks !== terms.delayBlocks ||
			current.claimFeeSats > terms.claimFeeSats
		)
			refuse('The channel or fees changed. Review the force close again');
		// Never acknowledge stale state on the user's behalf.
		return engine.forceCloseChannel(home.channelId);
	};

	// The monitor recovers to the wallet. Even after it retires, the script
	// history identifies the spend and the wallet verifies ownership.
	const findClaim = async (engine: BeignetNode, terms: Terms) => {
		const history = await query('blockchain.scripthash.get_history', [
			terms.scriptHash
		]);
		if (!Array.isArray(history))
			return refuse('Could not verify the close history');
		const commitment = history.find(
			(entry) => entry?.tx_hash === terms.commitmentTxid
		);
		terms.confirmationHeight = Number.isSafeInteger(commitment?.height)
			? Math.max(0, commitment.height)
			: 0;
		if (!terms.confirmationHeight) return;
		const coins = engine.listUtxos();
		for (const entry of history) {
			if (!Number.isSafeInteger(entry?.height) || entry.height <= 0) continue;
			const coin = coins.find(
				(u) =>
					u.txid === entry.tx_hash && u.vout === 0 && u.height > 0 && !u.frozen
			);
			if (
				!coin ||
				coin.valueSats > terms.valueSats ||
				coin.valueSats < terms.feeCapSats + 546
			)
				continue;
			const claim = await transaction(coin.txid);
			if (
				claim.ins.length === 1 &&
				claim.ins[0].index === terms.vout &&
				Buffer.from(claim.ins[0].hash).reverse().toString('hex') ===
					terms.commitmentTxid &&
				claim.outs.length === 1 &&
				claim.outs[0].value === coin.valueSats
			)
				return { txid: coin.txid, vout: 0, valueSats: coin.valueSats };
		}
		return undefined;
	};
	return { eligible, quote, funding, start, findClaim };
}
