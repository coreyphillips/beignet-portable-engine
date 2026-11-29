import type {
	CommitmentBasepoints,
	CommitmentConfig,
	CommitmentHtlc
} from './commitment-builder';
import {
	buildLocalCommitment,
	buildRemoteCommitment,
	funderCommitmentCostSats,
	getLocalCommitmentFeeRate,
	getRemoteCommitmentFeeRate
} from './commitment-builder';
import type { SpliceCommitmentView } from './htlc-policy';
import {
	countActiveHtlcs,
	v2ReserveWeKeep,
	waivedCommitmentRefusalAt
} from './htlc-policy';
import { bigIntMax } from './channel-helpers';
import { ChannelRole } from './types';
export interface SpliceOutQuote {
	direction: 'out';
	feeSats: number;
	spendableSats: number;
	maxAmountSats: number;
	reserveSats: number;
	commitmentCostSats: number;
}

export function spliceCommitmentCost(
	view: SpliceCommitmentView,
	localPoint: () => Buffer
): bigint {
	if (view.role !== ChannelRole.OPENER) return 0n;
	const localRate = getLocalCommitmentFeeRate(view);
	const remoteRate = getRemoteCommitmentFeeRate(view);
	if (!view.remoteBasepoints || !view.fundingTxid) {
		return funderCommitmentCostSats(
			Math.max(localRate, remoteRate),
			countActiveHtlcs(view),
			view.channelType
		);
	}
	const local = buildLocalCommitment(
		view,
		localPoint(),
		view.localCommitmentNumber + 1n
	);
	const remote = buildRemoteCommitment(
		view,
		view.remoteNextPerCommitmentPoint ?? view.remoteCurrentPerCommitmentPoint!,
		view.remoteCommitmentNumber + 1n
	);
	return bigIntMax(
		funderCommitmentCostSats(
			localRate,
			local.htlcOutputs.length,
			view.channelType
		),
		funderCommitmentCostSats(
			remoteRate,
			remote.htlcOutputs.length,
			view.channelType
		)
	);
}

export function spliceCommitmentRefusal(
	view: SpliceCommitmentView,
	debit: bigint,
	cost: bigint,
	localPoint: () => Buffer
): string | null {
	const localBalanceMsat = view.localBalanceMsat - debit * 1000n;
	if (localBalanceMsat < cost * 1000n) {
		return 'Splice-out would leave the opener unable to pay its commitment cost';
	}
	return waivedCommitmentRefusalAt(
		{
			...view,
			localBalanceMsat,
			fundingSatoshis: view.fundingSatoshis - debit
		},
		localPoint
	);
}

export function spliceReserveAt(
	view: SpliceCommitmentView,
	capacity: bigint
): bigint {
	return v2ReserveWeKeep(
		capacity,
		view.localConfig.dustLimitSatoshis,
		view.remoteConfig.dustLimitSatoshis,
		view.localReserveWaived
	);
}

/** Both the live and isolated readers use the same maximum search. */
export function priceSpliceOut(
	view: SpliceCommitmentView,
	feeSats: bigint,
	commitmentCost: bigint,
	localPoint: () => Buffer
): SpliceOutQuote {
	const stored = view.remoteConfig?.channelReserveSatoshis ?? 0n;
	const local = view.localBalanceMsat / 1000n;
	const reserveAt = (amount: bigint) =>
		bigIntMax(
			stored,
			spliceReserveAt(view, view.fundingSatoshis - amount - feeSats)
		);
	const fitsBalance = (amount: bigint) =>
		amount + feeSats <= local - reserveAt(amount) - commitmentCost;
	const fitsCommitments = (amount: bigint) =>
		spliceCommitmentRefusal(
			view,
			amount + feeSats,
			commitmentCost,
			localPoint
		) === null;
	const largestPassing = (
		lo: bigint,
		hi: bigint,
		fits: (amount: bigint) => boolean
	) => {
		while (lo < hi) {
			const mid = (lo + hi + 1n) / 2n;
			if (fits(mid)) lo = mid;
			else hi = mid - 1n;
		}
		return lo;
	};
	let max = 0n;
	if (fitsBalance(0n) && fitsCommitments(0n)) {
		// The post-splice reserve falls no faster than the withdrawal grows.
		max = largestPassing(0n, local - feeSats, fitsBalance);
		if (max > 0n && !fitsCommitments(max)) {
			// On a one-sided channel the last untrimmed output can limit the
			// withdrawal. Probe its dust boundary and its neighbor. Only the
			// real commitments decide which side of either probe to search.
			const dust = bigIntMax(
				view.localConfig.dustLimitSatoshis,
				view.remoteConfig.dustLimitSatoshis
			);
			let lo = 0n;
			let hi = max - 1n;
			for (const probe of [max - dust, max - dust + 1n]) {
				if (probe <= lo || probe > hi) continue;
				if (fitsCommitments(probe)) lo = probe;
				else hi = probe - 1n;
			}
			max = largestPassing(lo, hi, fitsCommitments);
		}
	}
	const reserve = reserveAt(max);
	const kept = reserve + commitmentCost;
	return {
		direction: 'out',
		feeSats: Number(feeSats),
		spendableSats: Number(local > kept ? local - kept : 0n),
		maxAmountSats: Number(max),
		reserveSats: Number(reserve),
		commitmentCostSats: Number(commitmentCost)
	};
}

/** The quote moves these same public fields from buffers and bigints to strings and back. */
function mapBasepoints<T, U>(
	points: Record<keyof CommitmentBasepoints, T>,
	convert: (value: T) => U
) {
	return {
		fundingPubkey: convert(points.fundingPubkey),
		revocationBasepoint: convert(points.revocationBasepoint),
		paymentBasepoint: convert(points.paymentBasepoint),
		delayedPaymentBasepoint: convert(points.delayedPaymentBasepoint),
		htlcBasepoint: convert(points.htlcBasepoint)
	};
}

function publicConfig(config: CommitmentConfig) {
	return {
		dustLimitSatoshis: String(config.dustLimitSatoshis),
		channelReserveSatoshis: String(config.channelReserveSatoshis ?? 0n),
		feeratePerKw: config.feeratePerKw,
		toSelfDelay: config.toSelfDelay
	};
}

function readConfig(config: ReturnType<typeof publicConfig>): CommitmentConfig {
	return {
		...config,
		dustLimitSatoshis: BigInt(config.dustLimitSatoshis),
		channelReserveSatoshis: BigInt(config.channelReserveSatoshis)
	};
}

/** Allowlist only public commitment inputs. In particular, an HTLC also carries an onion and can contain its preimage. */
function publicHtlc(e: CommitmentHtlc) {
	return {
		id: e.id.toString(),
		amountMsat: e.amountMsat.toString(),
		paymentHash: e.paymentHash.toString('hex'),
		cltvExpiry: e.cltvExpiry,
		direction: e.direction,
		state: e.state,
		addRemoteCommitted: e.addRemoteCommitted,
		addLocallyRevoked: e.addLocallyRevoked,
		removalRemoteCommitted: e.removalRemoteCommitted,
		removalLocallyRevoked: e.removalLocallyRevoked
	};
}

const toHex = (bytes: Buffer): string => bytes.toString('hex');
const fromHex = (hex: string): Buffer => Buffer.from(hex, 'hex');

function quoteInputs(
	view: SpliceCommitmentView,
	feeSats: bigint,
	localPoint: Buffer | null
) {
	return {
		feeSats: feeSats.toString(),
		localPoint: localPoint?.toString('hex'),
		remotePoint: (
			view.remoteNextPerCommitmentPoint ?? view.remoteCurrentPerCommitmentPoint
		)?.toString('hex'),
		role: view.role,
		localReserveWaived: view.localReserveWaived,
		remoteReserveWaived: view.remoteReserveWaived,
		localBalanceMsat: view.localBalanceMsat.toString(),
		remoteBalanceMsat: view.remoteBalanceMsat.toString(),
		fundingSatoshis: view.fundingSatoshis.toString(),
		fundingTxid: view.fundingTxid?.toString('hex'),
		fundingOutputIndex: view.fundingOutputIndex,
		channelType: view.channelType?.toString('hex'),
		localConfig: publicConfig(view.localConfig),
		remoteConfig: publicConfig(view.remoteConfig),
		localBasepoints: mapBasepoints(view.localBasepoints, toHex),
		remoteBasepoints:
			view.remoteBasepoints && mapBasepoints(view.remoteBasepoints, toHex),
		localCommitmentNumber: view.localCommitmentNumber.toString(),
		remoteCommitmentNumber: view.remoteCommitmentNumber.toString(),
		pendingFeeratePerKw: view.pendingFeeratePerKw,
		pendingFeerateSignable: view.pendingFeerateSignable,
		isLessor: view.isLessor,
		leaseExpiry: view.leaseExpiry,
		leaseCommitBlockheight: view.leaseCommitBlockheight,
		pendingLeaseBlockheight: view.pendingLeaseBlockheight,
		pendingLeaseBlockheightSignable: view.pendingLeaseBlockheightSignable,
		htlcs: Array.from(view.htlcs.values(), publicHtlc)
	};
}

export function captureSpliceOutQuote(
	view: SpliceCommitmentView,
	feeSats: bigint,
	localPoint: Buffer | null
): string {
	return JSON.stringify(quoteInputs(view, feeSats, localPoint));
}

/** No wallet, signer, storage or network is attached to the quote runtime. */
export function calculateSpliceOutQuote(snapshot: string): SpliceOutQuote {
	const s: ReturnType<typeof quoteInputs> = JSON.parse(snapshot);
	const buf = (hex: string | undefined) =>
		hex === undefined ? null : Buffer.from(hex, 'hex');
	const htlcs = new Map<string, CommitmentHtlc>();
	for (const e of s.htlcs) {
		htlcs.set(String(htlcs.size), {
			...e,
			id: BigInt(e.id),
			amountMsat: BigInt(e.amountMsat),
			paymentHash: Buffer.from(e.paymentHash, 'hex')
		});
	}
	const view: SpliceCommitmentView = {
		...s,
		fundingSatoshis: BigInt(s.fundingSatoshis),
		fundingTxid: buf(s.fundingTxid),
		channelType: buf(s.channelType),
		localCommitmentNumber: BigInt(s.localCommitmentNumber),
		remoteCommitmentNumber: BigInt(s.remoteCommitmentNumber),
		localBalanceMsat: BigInt(s.localBalanceMsat),
		remoteBalanceMsat: BigInt(s.remoteBalanceMsat),
		localConfig: readConfig(s.localConfig),
		remoteConfig: readConfig(s.remoteConfig),
		localBasepoints: mapBasepoints(s.localBasepoints, fromHex),
		remoteBasepoints:
			s.remoteBasepoints && mapBasepoints(s.remoteBasepoints, fromHex),
		remoteNextPerCommitmentPoint: null,
		remoteCurrentPerCommitmentPoint: buf(s.remotePoint),
		htlcs
	};
	const point = buf(s.localPoint);
	const localPoint = () => {
		if (!point) throw new Error('Local commitment point unavailable');
		return point;
	};
	const cost = spliceCommitmentCost(view, localPoint);
	return priceSpliceOut(view, BigInt(s.feeSats), cost, localPoint);
}
