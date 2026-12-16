'use strict';
const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const { drainCoordinator } = require('../portable/drain.cjs');

const channelId = 'aa'.repeat(32);
const input = {
	requestId: 'manual-exit-01',
	address: 'destination',
	forceCloseChannelId: channelId
};
const terms = {
	commitmentTxid: 'cc'.repeat(32),
	scriptHash: 'dd'.repeat(32),
	vout: 0,
	delayBlocks: 144,
	valueSats: 98000,
	balanceSats: 100000,
	claimFeeSats: 1000,
	feeCapSats: 320
};

function fixture() {
	const home = {
		channelId,
		peerPubkey: 'owner',
		fundingTxid: 'bb'.repeat(32),
		fundingOutputIndex: 0,
		localBalanceSats: 100000,
		capacitySats: 100000,
		state: 'AWAITING_REESTABLISH',
		preReestablishState: 'NORMAL',
		htlcCount: 0
	};
	const peers = [{ pubkey: 'other', connected: true }];
	const channels = [home];
	let journal = null;
	let held = null;
	let now = 1000;
	const engine = {
		listPeers: () => peers,
		listChannels: () => channels,
		listPayments: () => [],
		listUtxos: () => [],
		getOnchainSweep: () => null,
		prepareOnchainSweep: mock.fn(),
		submitOnchainSweep: mock.fn(),
		cancelOnchainSweep: mock.fn(),
		closeChannel: mock.fn(),
		closeQuote: mock.fn(),
		getFeeEstimates: async () => ({ normal: 2 })
	};
	const force = {
		eligible: mock.fn(() => true),
		funding: mock.fn(),
		quote: mock.fn(async () => ({
			amountSats: 96680,
			feeSats: 3320,
			force: { ...terms }
		})),
		start: mock.fn(() => ({ ok: true, commitmentTxid: terms.commitmentTxid })),
		findClaim: mock.fn()
	};
	const storage = {
		read: () => journal,
		write: (value) => {
			journal = value;
		},
		node: () => engine,
		primaries: () => ['other', 'owner'],
		ready: () => {},
		busy: () => false,
		offline: () => ({}),
		activityPending: () => false,
		closeNotStarted: () => true,
		pause: {
			status: () => held ?? { paused: false },
			set: (value) => {
				held = value;
			}
		},
		disableReceive: async () => {},
		restoreReceive: async () => {},
		now: () => now,
		failure: (code, message) => {
			throw Object.assign(Error(message), { code });
		},
		force
	};
	return {
		engine,
		force,
		home,
		peers,
		channels,
		storage,
		drain: drainCoordinator(storage),
		expire: () => {
			now += 120001;
		}
	};
}

for (const change of [
	{ htlcCount: 1 },
	{ pendingSpliceTxid: 'pending' },
	{ preReestablishState: 'SHUTDOWN' },
	{ restoreRecencyUnproven: true },
	{ reestablishRecencyUnproven: true },
	{ restoreRevokedRisk: true },
	{ reestablishSecretMissing: true },
	{ fundingUnaccounted: true },
	{ ffor: { state: 'ACTIVE', unresolvedSlots: 1 } }
])
	test('refuses a force review with ' + Object.keys(change)[0], async () => {
		const { home, drain, force } = fixture();
		Object.assign(home, change);
		assert.equal(drain.canForce(channelId), false);
		await assert.rejects(drain.quote(input));
		assert.equal(force.start.mock.callCount(), 0);
	});

test('another online primary cannot close this channel or make a second channel eligible', async () => {
	const { drain, channels, home, force } = fixture();
	assert.equal(drain.canForce(channelId), true);
	await assert.rejects(
		drain.quote({ ...input, forceCloseChannelId: undefined }),
		{ code: 'PRIMARY_OFFLINE' }
	);
	channels.push({ ...home, peerPubkey: 'other', channelId: 'ff'.repeat(32) });
	await assert.rejects(drain.quote(input));
	assert.equal(force.start.mock.callCount(), 0);
});

test('a reconnect, changed funding, expired review or missing acknowledgement invalidates the hold', async () => {
	for (const change of ['reconnect', 'funding', 'expiry', 'mode']) {
		const { drain, peers, home, force, engine, expire } = fixture();
		const review = await drain.quote(input);
		if (change === 'reconnect')
			peers.push({ pubkey: 'owner', connected: true });
		if (change === 'funding') home.fundingOutputIndex = 1;
		if (change === 'expiry') expire();
		await assert.rejects(
			drain.send(review.requestId, change === 'mode' ? undefined : channelId)
		);
		assert.equal(force.start.mock.callCount(), 0);
		assert.equal(engine.closeChannel.mock.callCount(), 0);
		assert.equal(drain.blocksWallet(), false);
	}
});

test('rechecks the primary after the asynchronous funding proof and releases an unstarted close', async () => {
	const { drain, peers, force } = fixture();
	const review = await drain.quote(input);
	force.funding.mock.mockImplementationOnce(async () =>
		peers.push({ pubkey: 'owner', connected: true })
	);
	await assert.rejects(drain.send(review.requestId, channelId));
	assert.equal(force.start.mock.callCount(), 0);
	assert.equal(drain.blocksWallet(), false);
	assert.equal(drain.get(review.requestId).phase, 'cancelled');
});

test('a crash after the engine accepted the commitment cannot initiate another close', async () => {
	const { drain, force, storage, engine } = fixture();
	const review = await drain.quote(input);
	await drain.send(review.requestId, channelId);
	const next = drainCoordinator(storage);
	await next.sync();
	await next.send(review.requestId, channelId);
	assert.equal(force.start.mock.callCount(), 1);
	assert.equal(engine.closeChannel.mock.callCount(), 0);
	assert.equal(engine.prepareOnchainSweep.mock.callCount(), 0);
	assert.equal(next.blocksWallet(), true);
	await assert.rejects(next.cancel(review.requestId), {
		code: 'DRAIN_ALREADY_COMMITTED'
	});
});

test('a failed funding check does not authorize a later close on sync', async () => {
	const { drain, storage, force } = fixture();
	const review = await drain.quote(input);
	force.funding.mock.mockImplementationOnce(async () => {
		throw Error('network lost');
	});
	await assert.rejects(drain.send(review.requestId, channelId), /network lost/);
	const next = drainCoordinator(storage);
	await next.sync();
	assert.equal(next.get(review.requestId).phase, 'cancelled');
	assert.equal(force.start.mock.callCount(), 0);
});

test('restart between reserving the confirmed claim and paying resumes only that input', async () => {
	const { drain, storage, force, engine } = fixture();
	const claim = { txid: '11'.repeat(32), vout: 0, valueSats: 97000 };
	const payout = {
		txid: '22'.repeat(32),
		requestId: 'claim-' + input.requestId,
		address: input.address,
		amountSats: 96700,
		status: 'submitted'
	};
	await drain.quote(input);
	await drain.send(input.requestId, channelId);
	assert.equal(drain.ownsForceClose(channelId), true);
	force.findClaim.mock.mockImplementationOnce(async () => claim);
	engine.prepareOnchainSweep.mock.mockImplementation(async () => payout);
	engine.submitOnchainSweep.mock.mockImplementationOnce(async () => {
		throw Error('interrupted');
	});
	await assert.rejects(drain.sync(), /interrupted/);
	engine.submitOnchainSweep.mock.mockImplementationOnce(async () => payout);
	const next = drainCoordinator(storage);
	await next.sync();
	assert.equal(force.start.mock.callCount(), 1);
	assert.equal(force.findClaim.mock.callCount(), 2);
	assert.equal(engine.prepareOnchainSweep.mock.callCount(), 2);
	for (const call of engine.prepareOnchainSweep.mock.calls) {
		assert.deepEqual(call.arguments[0], {
			requestId: payout.requestId,
			address: input.address,
			satsPerVbyte: 2,
			inputOutpoints: [{ txid: claim.txid, vout: 0 }],
			debitSats: claim.valueSats,
			maxFeeSats: terms.feeCapSats
		});
	}
	assert.equal(next.blocksWallet(), false);
	const result = next.get(input.requestId);
	assert.equal(result.phase, 'pending');
	assert.deepEqual(result.txids, [
		payout.txid,
		claim.txid,
		terms.commitmentTxid
	]);
	assert.equal(result.feeSats, 3300);
	assert.equal(result.forceClose.claimConfirmed, true);
});
