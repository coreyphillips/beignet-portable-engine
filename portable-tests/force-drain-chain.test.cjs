'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');
const { Transaction } = require('bitcoinjs-lib');
const source = buildSync({
	stdin: {
		contents: `
      export { forceDrain } from './portable/force-drain';
      export { ElectrumBackend } from './src/lightning/chain/electrum-backend';`,
		resolveDir: require('node:path').join(__dirname, '..'),
		loader: 'ts'
	},
	bundle: true,
	platform: 'node',
	format: 'cjs',
	packages: 'external',
	write: false
}).outputFiles[0].text;
const mod = { exports: {} };
new Function('module', 'exports', 'require', source)(mod, mod.exports, require);
const { forceDrain, ElectrumBackend } = mod.exports;
const failure = (code, message) => {
	throw Object.assign(Error(message), { code });
};
function spend(txid, index) {
	const tx = new Transaction();
	tx.addInput(Buffer.from(txid, 'hex').reverse(), index);
	tx.addOutput(Buffer.from('51', 'hex'), 90000);
	return tx;
}

test('a funding proof must cover the exact unspent, confirmed output and value', async () => {
	const tx = spend('01'.repeat(32), 0);
	const home = {
		fundingTxid: tx.getId(),
		fundingOutputIndex: 0,
		capacitySats: 90000
	};
	let unspent;
	const force = forceDrain({
		failure,
		query: async (method) =>
			method === 'blockchain.transaction.get' ? tx.toHex() : unspent
	});
	const coin = { tx_hash: tx.getId(), tx_pos: 0, height: 3, value: 90000 };
	for (const patch of [
		null,
		{ height: 0 },
		{ tx_hash: 'ff'.repeat(32) },
		{ tx_pos: 1 },
		{ value: 91000 }
	]) {
		unspent = patch ? [{ ...coin, ...patch }] : [];
		await assert.rejects(force.funding(home), { code: 'DRAIN_UNAVAILABLE' });
	}
	unspent = [coin];
	await force.funding(home);
	await assert.rejects(
		force.funding({ ...home, fundingTxid: '11'.repeat(32) }),
		/verify the transaction/
	);
});

test('only a confirmed wallet coin spending the reviewed commitment output qualifies', async () => {
	const terms = {
		commitmentTxid: 'ab'.repeat(31) + 'cd',
		vout: 2,
		scriptHash: 'de'.repeat(32),
		valueSats: 95000,
		feeCapSats: 500
	};
	const claim = spend(terms.commitmentTxid, 2);
	const wrongOutput = spend(terms.commitmentTxid, 1);
	const deposit = spend('12'.repeat(32), 2);
	const txs = [wrongOutput, deposit, claim];
	const history = [
		{ tx_hash: terms.commitmentTxid, height: 9 },
		...txs.map((tx) => ({ tx_hash: tx.getId(), height: 153 }))
	];
	const coins = txs.map((tx) => ({
		txid: tx.getId(),
		vout: 0,
		valueSats: 90000,
		height: 153
	}));
	const engine = { listUtxos: () => coins };
	const force = forceDrain({
		failure,
		query: async (method, [key]) => {
			if (method === 'blockchain.scripthash.get_history') {
				assert.equal(key, terms.scriptHash);
				return history;
			}
			return txs.find((tx) => tx.getId() === key).toHex();
		}
	});
	for (const change of [
		{ frozen: true },
		{ height: 0 },
		{ valueSats: 90001 },
		{ vout: 1 }
	]) {
		const valid = coins[2];
		coins[2] = { ...valid, ...change };
		assert.equal(await force.findClaim(engine, terms), undefined);
		coins[2] = valid;
	}
	history[3].height = 0;
	assert.equal(await force.findClaim(engine, terms), undefined);
	history[3].height = 153;
	assert.deepEqual(await force.findClaim(engine, terms), {
		txid: claim.getId(),
		vout: 0,
		valueSats: 90000
	});
	assert.equal(terms.confirmationHeight, 9);
	history[0].height = 0;
	assert.equal(await force.findClaim(engine, terms), undefined);
	assert.equal(terms.confirmationHeight, 0);
});

test('restore joins the configured connection before broadcast and respects shutdown', async () => {
	for (const mode of ['restore', 'failed', 'stop', 'stopped', 'connected']) {
		const calls = [];
		const client = {
			isDisconnected: mode === 'stopped',
			connectedToElectrum: mode === 'connected',
			async connectToElectrum() {
				calls.push('connect');
				if (mode === 'stop') this.isDisconnected = true;
				return { isErr: () => mode === 'failed' };
			},
			async broadcastTransaction({ rawTx }) {
				calls.push(rawTx);
				return { isErr: () => false, value: 'txid' };
			}
		};
		const result = new ElectrumBackend(client).broadcastTransaction('00');
		if (mode === 'restore' || mode === 'connected') {
			assert.equal(await result, 'txid');
			assert.deepEqual(calls, mode === 'restore' ? ['connect', '00'] : ['00']);
		} else {
			await assert.rejects(result, /disconnected|unavailable/);
			assert.deepEqual(calls, mode === 'stopped' ? [] : ['connect']);
		}
	}
});
