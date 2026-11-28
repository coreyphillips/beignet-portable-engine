'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { buildSync } = require('esbuild');
const { calculateSpliceOutQuote } = require('@beignet/portable-engine/splice-out-quote');

// Exercise the live channel and the package entry installed on phones.
const compiled = buildSync({
	stdin: {
		resolveDir: path.join(__dirname, '..'),
		contents: [
			"export { LightningNode } from './src/lightning/node/lightning-node';",
			"export { Channel } from './src/lightning/channel/channel';",
			"export { createOpenerState } from './src/lightning/channel/channel-state';",
			"export { DEFAULT_CHANNEL_CONFIG } from './src/lightning/channel/types';",
			"export { getPublicKey } from './src/lightning/crypto/ecdh';",
			"export { Feature, FeatureFlags } from './src/lightning/features/flags';"
		].join('\n')
	},
	bundle: true, platform: 'node', packages: 'external', format: 'cjs', write: false
});
const fixture = { exports: {} };
new Function('module', 'exports', 'require', compiled.outputFiles[0].text)(
	fixture, fixture.exports, require
);
const { LightningNode, Channel, createOpenerState, DEFAULT_CHANNEL_CONFIG, getPublicKey, Feature, FeatureFlags } = fixture.exports;
const destination = Buffer.from('0014' + '22'.repeat(20), 'hex');

function basepoints(offset) {
	const point = i => getPublicKey(Buffer.alloc(32, offset + i));
	return {
		fundingPubkey: point(1), revocationBasepoint: point(2),
		paymentBasepoint: point(3), delayedPaymentBasepoint: point(4),
		htlcBasepoint: point(5), firstPerCommitmentPoint: point(6)
	};
}

function funded(role = 'OPENER') {
	const state = createOpenerState({
		temporaryChannelId: Buffer.alloc(32, 17), fundingSatoshis: 1_000_000n,
		pushMsat: 700_000_000n, localConfig: DEFAULT_CHANNEL_CONFIG,
		localBasepoints: basepoints(0), localPerCommitmentSeed: Buffer.alloc(32, 24)
	});
	Object.assign(state, {
		role, state: 'NORMAL', channelId: Buffer.alloc(32, 18), fundingTxid: Buffer.alloc(32, 19),
		remoteBasepoints: basepoints(8), remoteCurrentPerCommitmentPoint: getPublicKey(Buffer.alloc(32, 20))
	});
	const channel = new Channel(state);
	const node = Object.create(LightningNode.prototype);
	node.channelManager = { getChannel: () => channel };
	return { state, node };
}

function addHtlc(state, id, amountMsat, direction, status, phase = {}) {
	const entry = {
		id: BigInt(id), amountMsat, direction, state: status, paymentHash: Buffer.alloc(32, id),
		cltvExpiry: 800000, onionRoutingPacket: Buffer.alloc(1366, 96), ...phase
	};
	state.htlcs.set(direction + ':' + id, entry);
	if (direction === 'OFFERED') state.localBalanceMsat -= amountMsat;
	else state.remoteBalanceMsat -= amountMsat;
	return entry;
}

for (const role of ['OPENER', 'ACCEPTOR']) {
	test('worker keeps both commitment views and fee stages for the ' + role, () => {
		const { state, node } = funded(role);
		state.localConfig.dustLimitSatoshis = 900n;
		state.remoteConfig.dustLimitSatoshis = 546n;
		state.pendingFeeratePerKw = 2_300;
		state.pendingFeerateSignable = true;
		addHtlc(state, 1, 4_200_999n, 'OFFERED', 'COMMITTED');
		addHtlc(state, 2, 1_000_100n, 'RECEIVED', 'PENDING', { addLocallyRevoked: false });
		addHtlc(state, 3, 2_500_432n, 'RECEIVED', 'FULFILLED', { removalRemoteCommitted: false });
		addHtlc(state, 4, 1_800_321n, 'OFFERED', 'FAILED', { removalLocallyRevoked: false });
		for (const feature of [null, Feature.ANCHOR_ZERO_FEE_HTLC, Feature.OPTION_TAPROOT]) {
			const flags = FeatureFlags.empty();
			if (feature !== null) flags.setCompulsory(feature);
			state.channelType = flags.toBuffer();
			for (const waived of [false, true]) {
				state.localReserveWaived = waived;
				state.remoteReserveWaived = waived;
				state.remoteConfig.channelReserveSatoshis = waived ? 0n : 1_200n;
				const rate = 500;
				const direct = node.spliceQuote(state.channelId, 'out', rate, destination);
				const snapshot = node.prepareSpliceOutQuote(state.channelId, rate, destination);
				assert.deepEqual(calculateSpliceOutQuote(snapshot), direct, 'feature=' + feature + ' waiver=' + waived);
			}
		}
	});
}

test('a captured quote is independent of later wallet changes and excludes private fields', () => {
	const { state, node } = funded();
	state.lastSentRevokeSecret = Buffer.alloc(32, 97);
	const htlc = addHtlc(state, 1, 2_000_000n, 'OFFERED', 'FULFILLED');
	htlc.paymentPreimage = Buffer.alloc(32, 98);
	const direct = () => node.spliceQuote(state.channelId, 'out', 253, destination);
	const expected = direct();
	const snapshot = node.prepareSpliceOutQuote(state.channelId, 253, destination);
	assert.doesNotMatch(snapshot, /localPerCommitmentSeed|lastSentRevokeSecret|paymentPreimage|onionRoutingPacket/);
	for (const secret of [state.localPerCommitmentSeed, state.lastSentRevokeSecret, htlc.paymentPreimage, htlc.onionRoutingPacket]) {
		assert.ok(!snapshot.includes(secret.toString('hex')));
	}
	state.localBalanceMsat -= 10_000_000n;
	state.remoteBalanceMsat += 10_000_000n;
	assert.notEqual(direct().maxAmountSats, expected.maxAmountSats);
	assert.deepEqual(calculateSpliceOutQuote(snapshot), expected);
});

test('the worker keeps the live quote before channel keys are available', () => {
	const { state, node } = funded();
	state.remoteBasepoints = null;
	state.fundingTxid = null;
	for (const waived of [false, true]) {
		state.localReserveWaived = waived;
		const direct = node.spliceQuote(state.channelId, 'out', 253, destination);
		const snapshot = node.prepareSpliceOutQuote(state.channelId, 253, destination);
		assert.deepEqual(calculateSpliceOutQuote(snapshot), direct);
		if (waived) assert.equal(direct.maxAmountSats, 0);
	}
});

test('a restored channel only needs the public points used in its current commitments', () => {
	const { state, node } = funded('ACCEPTOR');
	state.localReserveWaived = true;
	delete state.remoteBasepoints.firstPerCommitmentPoint;
	const price = () => calculateSpliceOutQuote(node.prepareSpliceOutQuote(state.channelId, 253, destination));
	const direct = () => node.spliceQuote(state.channelId, 'out', 253, destination);
	assert.ok(direct().maxAmountSats > 0);
	assert.deepEqual(price(), direct());
	state.localPerCommitmentSeed = null;
	assert.equal(direct().maxAmountSats, 0);
	assert.deepEqual(price(), direct());
});

test('live quotes build the fixed commitment cost once and prove the one-sided dust boundary', () => {
	const { node, state } = funded();
	const channel = node.channelManager.getChannel(state.channelId);
	const cost = channel.spliceOutCommitmentCostSats.bind(channel);
	const point = channel._publicCommitmentPoint.bind(channel);
	let costs = 0;
	let localBuilds = 0;
	channel.spliceOutCommitmentCostSats = () => { costs++; return cost(); };
	channel._publicCommitmentPoint = (...args) => { localBuilds++; return point(...args); };

	for (const [waived, local, commitmentFeerate, expectedBuilds] of [
		[false, 300_000n, 253, 1], [true, 300_000n, 253, 3],
		[true, 1_000_000n, 253, 5], [true, 1_000_000n, 10_000, 5]
	]) {
		state.localBalanceMsat = local * 1000n;
		state.remoteBalanceMsat = (state.fundingSatoshis - local) * 1000n;
		state.localReserveWaived = waived;
		state.remoteReserveWaived = waived;
		state.localConfig.feeratePerKw = commitmentFeerate;
		state.remoteConfig.channelReserveSatoshis = 0n;
		costs = 0;
		localBuilds = 0;
		const live = node.spliceQuote(state.channelId, 'out', 253, destination);
		assert.equal(costs, 1);
		assert.equal(localBuilds, expectedBuilds, 'only the required local commitment views are built');
		assert.deepEqual(calculateSpliceOutQuote(node.prepareSpliceOutQuote(state.channelId, 253, destination)), live);
		const accepted = (amount) => {
			const debit = amount + BigInt(live.feeSats);
			return debit + channel.spliceReserveWeKeepSats(state.fundingSatoshis - debit) +
				BigInt(live.commitmentCostSats) <= local && channel.spliceOutCommitmentRefusal(debit) === null;
		};
		assert.equal(accepted(BigInt(live.maxAmountSats)), true);
		assert.equal(accepted(BigInt(live.maxAmountSats) + 1n), false);
		assert.ok(costs > 1, 'execution preflights price the current channel again');
		if (commitmentFeerate === 10_000) assert.equal(live.maxAmountSats, 992_222);
	}
});

test('different dust limits and a staged fee update can leave the exact maximum above the dust probe', () => {
	const { state, node } = funded();
	state.localBalanceMsat = state.fundingSatoshis * 1000n;
	state.remoteBalanceMsat = 0n;
	state.localReserveWaived = true;
	state.remoteReserveWaived = true;
	state.remoteConfig.channelReserveSatoshis = 0n;
	state.localConfig.dustLimitSatoshis = 1_000n;
	state.remoteConfig.dustLimitSatoshis = 354n;
	state.pendingFeeratePerKw = 10_000;
	const live = node.spliceQuote(state.channelId, 'out', 253, destination);
	const dustProbe = live.spendableSats - live.feeSats - Number(state.localConfig.dustLimitSatoshis);
	assert.ok(live.maxAmountSats > dustProbe + 1);
	const channel = node.channelManager.getChannel(state.channelId);
	const debit = BigInt(live.maxAmountSats + live.feeSats);
	assert.equal(channel.spliceOutCommitmentRefusal(debit), null);
	assert.ok(channel.spliceOutCommitmentRefusal(debit + 1n));
	assert.deepEqual(calculateSpliceOutQuote(node.prepareSpliceOutQuote(state.channelId, 253, destination)), live);
});
