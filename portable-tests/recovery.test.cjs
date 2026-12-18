const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { build } = require('esbuild');
const path = require('node:path');

// Compile in memory with a fake node and network verifier. No production
// bundle, wallet storage, socket or payment is touched by these tests.
const compiled = build({
	entryPoints: [path.join(__dirname, '../portable/runtime.ts')],
	bundle: true, platform: 'node', format: 'cjs', write: false,
	plugins: [{ name: 'recovery-fixture', setup(builder) {
		builder.onResolve({ filter: /beignet-node$/ }, () => ({ path: 'node', namespace: 'fixture' }));
		builder.onResolve({ filter: /^\.\/proof$/ }, () => ({ path: 'proof', namespace: 'fixture' }));
		builder.onResolve({ filter: /^\.\/network$/ }, () => ({ path: 'network', namespace: 'fixture' }));
		builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path: name }) => ({
			contents: name === 'proof'
				? 'export const verifySubmission = (...args) => fixture.verify(...args); export const fundingConfirmed = async () => false; export const queryElectrum = async () => null;'
				: name === 'node'
				? 'export const BeignetNode = { create: (options) => fixture.create(options) };'
				: 'export const verifyElectrumNetwork = async () => { fixture.verified++; };',
			loader: 'js'
		}));
	} }]
}).then(result => result.outputFiles[0].text);

const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const PK = '02' + '11'.repeat(32);
const electrum = { host: 'fixture.example', port: 50002, tls: true };
const createBody = { mnemonic: PHRASE, network: 'regtest', lfbw: { primaryUri: `${PK}@fixture.example:9735` } };
function memory() {
	const rows = new Map();
	return {
		read: key => rows.get(key) ?? null,
		write: (key, value) => rows.set(key, new Uint8Array(value)),
		remove: key => rows.delete(key),
		rename: (from, to) => { rows.set(to, rows.get(from)); rows.delete(from); },
		list: () => [...rows.keys()]
	};
}
async function fixture(
	volume = memory(),
	storedChannels = [],
	runtimeOptions = {}
) {
	const connects = [];
	const calls = [],
		intervals = new Set(),
		timers = new Set();
	const node = new EventEmitter();
	let status = {
		state: 'running',
		autoApply: { enabled: true, phase: 'idle' },
		node: { gate: 'unguarded', fenced: false }
	};
	let connected = false;
	Object.assign(node, {
		getRecoverySurfaceStatus: () => status,
		getStorage: () => ({ loadAllChannels: () => storedChannels }),
		getHealth: () => ({ electrumConnected: true }),
		getInfo: () => ({ nodeId: PK, blockHeight: 100 }),
		waitForInitialSync: async () => {},
		listChannels: () =>
			storedChannels.map((row) => ({ channelId: row.channelId, ...row.state })),
		listPeers: () => (connected ? [{ pubkey: PK, state: 'connected' }] : []),
		getBalance: () => ({ onchain: 0, lightning: 0 }),
		listUtxos: () => [],
		addTrustedPeer: () => calls.push('trust'),
		removeTrustedPeer: () => calls.push('untrust'),
		configureDirectFunding: () => calls.push('configure-funding'),
		connectPeer: async (...args) => {
			connects.push(args);
			calls.push('connect');
			connected = true;
		},
		disconnectPeer: () => {
			calls.push('disconnect');
			connected = false;
		},
		createInvoice: () => {
			calls.push('invoice');
			throw Error('test must not create an invoice');
		},
		getFforReceiveService: () => ({
			receipts: async () => calls.push('receipts')
		}),
		fforEpochs: () => [],
		gracefulShutdown: async () => calls.push('shutdown'),
		destroy: async () => calls.push('destroy')
	});
	const control = {
		node,
		verified: 0,
		verify: async () => null,
		options: [],
		create: async (options) => {
			control.options.push(options);
			return node;
		}
	};
	const mod = { exports: {} };
	new Function(
		'module',
		'exports',
		'require',
		'fixture',
		'setInterval',
		'setTimeout',
		'clearInterval',
		'clearTimeout',
		await compiled
	)(
		mod,
		mod.exports,
		require,
		control,
		(callback, ms) => {
			const timer = { callback, ms };
			intervals.add(timer);
			return timer;
		},
		(callback, ms) => {
			const timer = { callback, ms };
			timers.add(timer);
			return timer;
		},
		(timer) => intervals.delete(timer),
		(timer) => timers.delete(timer)
	);
	const runtime = await mod.exports.createPortableRuntime({
		volume,
		electrum,
		...runtimeOptions,
		databaseFactory: () => {
			throw Error('unexpected database');
		},
		socketFactory:
			runtimeOptions.socketFactory ??
			(() => {
				throw Error('unexpected network');
			})
	});
	return {
		runtime,
		node,
		calls,
		control,
		volume,
		connects,
		expireStop: () => { for (const timer of timers) if (timer.ms === 15000) { timers.delete(timer); timer.callback(); } },
		set status(value) {
			status = value;
		},
		get status() {
			return status;
		},
		registry: () =>
			JSON.parse(Buffer.from(volume.read('/wallet/registry.json')).toString()),
		tick: async () => {
			for (const timer of [...intervals, ...timers]) {
				if (timer.ms === 15000) continue;
				timers.delete(timer);
				await timer.callback();
			}
			await new Promise((resolve) => setImmediate(resolve));
		}
	};
}
async function create(f, extra = {}) {
	return f.runtime.request({ method: 'POST', path: '/api/wallets', body: { ...createBody, ...extra } });
}
const statusPath = id => `/wallets/${id}/api/recovery/status`;

// The node is stubbed, but reconciliation uses the real envelope decoder.
// These v3 bytes have an independent receipt hash and no valid signature.
const envelope = Buffer.alloc(220);
envelope[0] = 3;
envelope.fill(0x12, 1, 17);
const point = Buffer.from('028c6651b7759f24585df5864b4f1eaa2fc32acd17eecfef316199bf9a7606ba67', 'hex');
point.copy(envelope, 49);
point.copy(envelope, 121);
const funding = {
	requestId: 'review-one', request: envelope.toString('base64url'),
	paymentHash: 'ab'.repeat(32), amountSats: 10000
};
const signed = {
	requestId: '12'.repeat(16), offerId: '34'.repeat(16),
	fundingTxid: '56'.repeat(32), status: 'SIGNED_PENDING'
};
async function fundingFixture(t, volume = memory()) {
	const f = await fixture(volume);
	t.after(() => f.runtime.close());
	const savedId = volume.read('/wallet/registry.json') && f.registry().record.id;
	const id = savedId || (await create(f)).record.id;
	if (savedId) await f.runtime.request({ method: 'POST', path: `/api/wallets/${id}/start` });
	const post = (route, body) => f.runtime.request({
		method: 'POST', path: `/wallets/${id}/api/${route}`, body
	});
	Object.assign(f.node, {
		paymentOutcome: () => 'gone',
		listDirectFundingPayments: () => [],
		sendDirectFunding: async () => { f.calls.push('funded'); return signed; },
		decodeInvoice: (bolt11) => ({ paymentHash: bolt11 === 'same' ? funding.paymentHash : 'de'.repeat(32) }),
		payInvoiceSafe: async () => { f.calls.push('paid'); return { status: 'COMPLETED' }; },
		payInvoiceAll: async () => { f.calls.push('paid-all'); return { status: 'COMPLETED' }; }
	});
	return {
		...f,
		fund: (overrides) => post('direct-funding/send', { ...funding, ...overrides }),
		pay: (bolt11 = 'same', action = 'pay-safe') =>
			post('invoice/' + action, { bolt11, debitMsat: '10000000', maxFeeMsat: '5000' }),
		activity: () => f.runtime.request({ path: `/api/wallets/${id}/activity` })
	};
}

test('direct funding checks the current Lightning outcome at admission and replays only once', async t => {
	const f = await fundingFixture(t);
	for (const outcome of ['live', 'settled']) {
		f.node.paymentOutcome = hash => {
			assert.equal(hash, funding.paymentHash);
			return outcome;
		};
		await assert.rejects(f.fund({ paymentHash: funding.paymentHash.toUpperCase() }),
			{ code: 'DUPLICATE_PAYMENT', status: 409 });
	}
	await assert.rejects(f.fund({ paymentHash: '' }), { code: 'INVALID_PARAMS' });
	assert.equal(f.volume.read('/wallet/activity.json'), null);
	assert.equal(f.calls.includes('funded'), false);
	f.node.paymentOutcome = () => 'gone';
	assert.equal((await f.fund()).status, 'pending');
	f.node.paymentOutcome = () => 'settled';
	assert.equal((await f.fund()).status, 'pending');
	assert.equal(f.calls.filter(call => call === 'funded').length, 1);
});

test('activity cannot release an in-flight funding and both invoice send routes hold only the matching hash', async t => {
	const f = await fundingFixture(t);
	let answer;
	f.node.sendDirectFunding = () => new Promise(resolve => { answer = resolve; });
	f.node.listDirectFundingPayments = () => [{ ...signed, status: 'OFFERED' }];
	const pending = f.fund();
	try {
		assert.equal((await f.activity())[0].status, 'uncertain');
		for (const action of ['pay-safe', 'pay-all']) {
			await assert.rejects(f.pay('same', action), { code: 'DUPLICATE_PAYMENT' });
			assert.equal((await f.pay('different', action)).status, 'COMPLETED');
		}
		assert.deepEqual(f.calls.filter(call => call.startsWith('paid')), ['paid', 'paid-all']);
	} finally {
		answer(signed);
		await pending;
	}
	await assert.rejects(f.pay(), { code: 'DUPLICATE_PAYMENT' });
});

test('an invoice waiting for graph restore checks funding again before dispatch', async t => {
	const f = await fundingFixture(t);
	const finish = restoringMap(f.node);
	const invoice = settles(f.pay());
	try {
		assert.equal((await f.fund()).status, 'pending');
	} finally {
		finish();
	}
	await invoice.done;
	assert.equal(invoice.error?.code, 'DUPLICATE_PAYMENT');
	assert.equal(f.calls.includes('paid'), false);
});

test('a funding without an invoice neither reserves a Lightning hash nor follows another request with the same offer ID', async t => {
	const f = await fundingFixture(t);
	f.node.paymentOutcome = () => assert.fail('no associated invoice');
	assert.equal((await f.fund({ paymentHash: undefined })).status, 'pending');
	f.node.listDirectFundingPayments = () => [
		{ ...signed, requestId: '78'.repeat(16), status: 'CONFIRMED' }
	];
	assert.equal((await f.activity())[0].status, 'pending');
	assert.equal((await f.pay()).status, 'COMPLETED');
});

test('a lost signed funding write is uncertain and recovers by envelope ID across conflicting offer IDs', async t => {
	const f = await fundingFixture(t);
	const write = f.volume.write;
	f.volume.write = (key, value) => {
		if (key === '/wallet/activity.json' && f.volume.read(key))
			throw Object.assign(Error('write failed'), { code: 'DISK_ERROR' });
		write(key, value);
	};
	await assert.rejects(f.fund(), { code: 'RESULT_UNCERTAIN' });
	await assert.rejects(f.pay(), { code: 'DURABILITY_FAILED' });
	await f.runtime.close();
	f.volume.write = write;
	const reopened = await fundingFixture(t, f.volume);
	await assert.rejects(reopened.pay(), { code: 'DUPLICATE_PAYMENT' });
	const before = (await reopened.activity())[0];
	assert.equal(before.status, 'uncertain');
	assert.equal(before.offerId, undefined);
	assert.equal('lightningPaymentHash' in before, false);
	reopened.node.listDirectFundingPayments = () => [
		{ ...signed, requestId: '78'.repeat(16), status: 'ABORTED' },
		signed
	];
	const recovered = (await reopened.activity())[0];
	assert.equal(recovered.status, 'pending');
	assert.equal(recovered.offerId, signed.offerId);
	assert.equal(recovered.txid, signed.fundingTxid);
	reopened.node.listDirectFundingPayments = () => [
		{ ...signed, requestId: '78'.repeat(16), status: 'ABORTED' },
		{ ...signed, status: 'CONFIRMED' }
	];
	assert.equal((await reopened.activity())[0].status, 'completed');
	await assert.rejects(reopened.pay(), { code: 'DUPLICATE_PAYMENT' });
	assert.equal((await reopened.fund()).status, 'completed');
	assert.equal(reopened.calls.includes('funded'), false);
});

test('a failed initial journal write refuses funding before dispatch', async t => {
	const f = await fundingFixture(t);
	const write = f.volume.write;
	f.volume.write = (key, value) => {
		if (key === '/wallet/activity.json') throw Error('volume unavailable');
		write(key, value);
	};
	await assert.rejects(f.fund(), { code: 'PERSISTENCE_ERROR' });
	assert.equal(f.calls.includes('funded'), false);
});

test('a coded refusal releases the invoice, while an unconfirmed reply waits for evidence', async t => {
	const f = await fundingFixture(t);
	f.node.sendDirectFunding = async () => { throw Object.assign(Error('refused'), { code: 'OFFER_DECLINED' }); };
	await assert.rejects(f.fund(), { code: 'OFFER_DECLINED' });
	assert.equal((await f.activity())[0].status, 'failed');
	assert.equal((await f.pay()).status, 'COMPLETED');
	f.node.sendDirectFunding = async () => { throw Error('no answer'); };
	await assert.rejects(f.fund({ requestId: 'review-two' }), { code: 'RESULT_UNCERTAIN' });
	assert.equal((await f.activity())[1].status, 'uncertain');
	await assert.rejects(f.pay(), { code: 'DUPLICATE_PAYMENT' });
	f.node.listDirectFundingPayments = () => [{ ...signed, status: 'ABORTED' }];
	assert.equal((await f.activity())[1].status, 'failed');
	assert.equal((await f.pay()).status, 'COMPLETED');
});

test('the runtime forwards background state across node creation and stops on close', async () => {
	const f = await fixture();
	const states = [];
	f.node.getNode = () => ({
		getPeerManager: () => ({ setAppBackgrounded: value => states.push(value) })
	});
	try {
		f.runtime.setAppBackgrounded(true);
		await create(f);
		f.runtime.setAppBackgrounded(false);
		f.runtime.setAppBackgrounded(false);
		assert.deepEqual(states, [true, false]);
	} finally {
		await f.runtime.close();
	}
	f.runtime.setAppBackgrounded(true);
	assert.deepEqual(states, [true, false]);
});

test('a transport-error retry joins an absent peer dial and clears a stale registered peer', async () => {
	for (const stale of [false, true]) {
		const f = await fixture();
		try {
			await create(f);
			f.calls.length = 0;
			f.node.listPeers = () => stale ? [{ pubkey: PK, state: 'disconnected' }] : [];
			f.node.emit('peer:error', { pubkey: PK, message: 'Pong timeout' });
			await f.tick();
			const dials = f.calls.filter(call => call === 'disconnect' || call === 'connect');
			assert.deepEqual(dials, stale ? ['disconnect', 'connect'] : ['connect']);
		} finally {
			await f.runtime.close();
		}
	}
});

test('peer recovery requires a boolean opt-in and an explicit valid phrase before persistence or network', async () => {
	for (const extra of [
		{ recoveryAutoApply: 'true' }, { recoveryAutoApply: null },
		{ recoveryAutoApply: true, mnemonic: undefined },
		{ mnemonic: null }, { mnemonic: '' }, { mnemonic: 123 },
		{ recoveryAutoApply: true, mnemonic: '' },
		{ recoveryAutoApply: true, mnemonic: 'invalid words' }
	]) {
		const f = await fixture();
		try {
			await assert.rejects(create(f, extra), error => ['INVALID_PARAMS', 'INVALID_MNEMONIC'].includes(error.code));
			assert.equal(f.volume.read('/wallet/registry.json'), null);
			assert.equal(f.control.verified, 0);
			assert.equal(f.control.options.length, 0);
		} finally { await f.runtime.close(); }
	}
});

test('ordinary creation and seed import never imply automatic peer recovery', async () => {
	for (const extra of [{}, { mnemonic: undefined }, { recoveryAutoApply: false }]) {
		const f = await fixture();
		try {
			const result = await create(f, extra);
			assert.equal(f.control.options[0].recoveryAutoApply, false);
			assert.equal(f.registry().recoveryImport.autoApply, false);
			const status = await f.runtime.request({ path: statusPath(result.record.id) });
			assert.equal(status.importPending, false);
			assert.equal(status.importComplete, false);
			assert.ok(f.calls.includes('configure-funding'));
		} finally { await f.runtime.close(); }
	}
});

// A node whose stored network map is still being restored, until the
// returned finish is called.
function restoringMap(node) {
	let finish;
	const restored = new Promise((resolve) => { finish = resolve; });
	let restoring = true;
	node.isGraphRestoring = () => restoring;
	node.whenGraphRestored = () => restored;
	return (restoredWhole = true) => { restoring = false; finish(restoredWhole); };
}
const settles = (promise) => {
	const state = { settled: false, error: undefined };
	state.done = promise.then(() => {}, (error) => { state.error = error; }).finally(() => { state.settled = true; });
	return state;
};
const turns = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve)); };

test('the engine restores its stored network map after create, and route finding waits for it', async () => {
	const f = await fixture();
	try {
		const { record } = await create(f);
		assert.equal(f.control.options[0].deferGraphRestore, true);
		const finish = restoringMap(f.control.node);
		const api = (method, path, body) => f.runtime.request({ method, path: `/wallets/${record.id}/api${path}`, body });
		const estimate = settles(api('POST', '/payment/estimate', { bolt11: 'lnbcrt1x' }));
		const quote = settles(api('POST', '/invoice/pay-all/quote', { bolt11: 'lnbcrt1x' }));
		// A request that finds no route does not wait.
		assert.deepEqual(await api('GET', '/balance'), await api('GET', '/balance'));
		await turns();
		assert.equal(estimate.settled, false);
		assert.equal(quote.settled, false);
		finish();
		await estimate.done;
		await quote.done;
		assert.equal(estimate.settled, true);
		assert.equal(quote.settled, true);
	} finally { await f.runtime.close(); }
});

test('closing or stopping the wallet ends a wait for the network map, and the request does not run', async () => {
	for (const end of ['close', 'stop']) {
		const f = await fixture();
		try {
			const { record } = await create(f);
			restoringMap(f.control.node);
			const estimate = settles(f.runtime.request({
				method: 'POST',
				path: `/wallets/${record.id}/api/payment/estimate`,
				body: { bolt11: 'lnbcrt1x' }
			}));
			await turns();
			assert.equal(estimate.settled, false);
			// The map is never restored here: the close or stop must not wait for it.
			if (end === 'close') await f.runtime.close();
			else await f.runtime.request({ method: 'POST', path: `/api/wallets/${record.id}/stop` });
			await estimate.done;
			assert.equal(estimate.error?.code, end === 'close' ? 'WALLET_CLOSED' : 'WALLET_STOPPED');
			assert.ok(f.calls.includes('shutdown') || f.calls.includes('destroy'));
		} finally { await f.runtime.close(); }
	}
});

test('a start that fails ends a wait for the network map before it tears the node down', async () => {
	const f = await fixture();
	try {
		const finish = restoringMap(f.control.node);
		let failSync;
		f.control.node.waitForInitialSync = () => new Promise((_, reject) => { failSync = reject; });
		// As the engine's does, destroy ends the restore before it finishes.
		const destroy = f.control.node.destroy;
		f.control.node.destroy = async () => {
			finish(false);
			await turns();
			return destroy();
		};
		const created = settles(create(f));
		await turns();
		const [{ id }] = await f.runtime.request({ path: '/api/wallets' });
		const estimate = settles(f.runtime.request({
			method: 'POST',
			path: `/wallets/${id}/api/payment/estimate`,
			body: { bolt11: 'lnbcrt1x' }
		}));
		await turns();
		assert.equal(estimate.settled, false);
		failSync(Error('sync failed'));
		await created.done;
		await estimate.done;
		assert.ok(f.calls.includes('destroy'));
		assert.equal(estimate.error?.code, 'WALLET_STOPPED');
	} finally { await f.runtime.close(); }
});

test('a route-finding request made while a stop is under way fails at once', async () => {
	const f = await fixture();
	try {
		const { record } = await create(f);
		restoringMap(f.control.node);
		let release;
		f.control.node.gracefulShutdown = () => new Promise((resolve) => { release = resolve; });
		const stopped = settles(f.runtime.request({ method: 'POST', path: `/api/wallets/${record.id}/stop` }));
		await turns();
		assert.equal(stopped.settled, false);
		const estimate = settles(f.runtime.request({
			method: 'POST',
			path: `/wallets/${record.id}/api/payment/estimate`,
			body: { bolt11: 'lnbcrt1x' }
		}));
		await turns();
		assert.equal(estimate.settled, true);
		assert.equal(estimate.error?.code, 'WALLET_STOPPED');
		release();
		await stopped.done;
		assert.equal(stopped.error, undefined);
	} finally { await f.runtime.close(); }
});

test('opted-in import persists across restart, keeps status readable and blocks mutations plus background work', async () => {
	const volume = memory();
	let id;
	for (let start = 0; start < 2; start++) {
		const f = await fixture(volume);
		try {
			if (start === 0) id = (await create(f, { recoveryAutoApply: true })).record.id;
			else await f.runtime.request({ method: 'POST', path: `/api/wallets/${id}/start` });
			assert.equal(f.control.options[0].recoveryAutoApply, true);
			const record = (await f.runtime.request({ path: '/api/wallets' }))[0];
			assert.equal('recoveryImport' in record, false);
			assert.equal('mnemonic' in record, false);
			assert.equal((await f.runtime.request({ path: '/api/config' })).recoveryAutoApplyAvailable, true);
			const status = await f.runtime.request({ path: statusPath(id) });
			assert.equal(status.importPending, true);
			assert.equal(status.autoApply.phase, 'idle');
			for (const request of [
				{ method: 'POST', path: `/wallets/${id}/api/invoice/create`, body: { amountSats: 10000 } },
				{ method: 'POST', path: `/wallets/${id}/api/direct-funding/request` },
				{ method: 'POST', path: `/api/wallets/${id}/lfbw/channelize`, body: { force: true } },
				{ method: 'PATCH', path: `/api/wallets/${id}`, body: { name: 'changed' } }
			]) await assert.rejects(f.runtime.request(request), { code: 'NODE_RESTORE_PENDING' });
			f.node.emit('peer:connect', PK);
			f.node.emit('peer:error', PK);
			await f.tick();
			assert.deepEqual(f.calls, ['connect']);
			assert.equal((await f.runtime.request({ path: `/wallets/${id}/api/mnemonic` })).mnemonic, PHRASE);
		} finally { await f.runtime.close(); }
	}
});

test('native restore and writer holds cannot be bypassed, while recovery status and shutdown remain available', async () => {
	const f = await fixture();
	try {
		const { record } = await create(f, { recoveryAutoApply: true });
		for (const [status, fields, code] of [
			[{ state: 'running', autoApply: { phase: 'settling' } }, {}, 'NODE_RESTORE_PENDING'],
			[{ state: 'restoring' }, { resuming: true }, 'NODE_RESTORE_PENDING'],
			[{ state: 'restore-required' }, { restorePending: true }, 'NODE_RESTORE_PENDING'],
			[{ state: 'restart-required' }, { restartRequired: true }, 'NODE_RESTART_REQUIRED'],
			[{ state: 'fenced' }, {}, 'NODE_FENCED'],
			[{ state: 'running', node: { fenced: true } }, {}, 'NODE_FENCED'],
			[{ state: 'running', autoApply: { phase: 'refused', lastReason: 'CAPSULE_RESTORE_GUARDIAN_BACKED' } }, {}, 'RECOVERY_UNAVAILABLE']
		]) {
			Object.assign(f.node, { resuming: false, restorePending: false, restartRequired: false }, fields);
			f.status = status;
			const read = await f.runtime.request({ path: statusPath(record.id) });
			assert.equal(read.state, status.state);
			await assert.rejects(f.runtime.request({ method: 'POST', path: `/wallets/${record.id}/api/invoice/create` }), { code });
			await f.tick();
		}
		assert.deepEqual(f.calls, ['connect']);
	} finally { await f.runtime.close(); }
	assert.ok(f.calls.includes('shutdown'));
});

test('native completion persists without lifting channel recency holds and normal reopening does not wait again', async () => {
	const volume = memory();
	const channels = [{ channelId: 'restored', state: { restoreRecencyUnproven: true } }];
	let id;
	const first = await fixture(volume);
	try {
		id = (await create(first, { recoveryAutoApply: true })).record.id;
		first.status.autoApply.phase = 'applied';
		first.node.emit('recovery:restored', { tier: 2, exact: true });
		assert.equal(first.registry().recoveryImport.complete, true);
	} finally { await first.runtime.close(); }
	const second = await fixture(volume, channels);
	try {
		await second.runtime.request({ method: 'POST', path: `/api/wallets/${id}/start` });
		const status = await second.runtime.request({ path: statusPath(id) });
		assert.equal(status.importComplete, true);
		assert.equal(status.importPending, false);
		assert.equal(status.autoApply.phase, 'idle');
		assert.ok(second.calls.includes('configure-funding'));
		assert.equal(channels[0].state.restoreRecencyUnproven, true);
	} finally { await second.runtime.close(); }
});

test('a crash after native install recovers import completion from durable channel flags', async () => {
	for (const state of [{ restoreRecencyUnproven: true }, { dataLossDetected: true }]) {
		const volume = memory();
		const first = await fixture(volume);
		const id = (await create(first, { recoveryAutoApply: true })).record.id;
		await first.runtime.close();
		const reopened = await fixture(volume, [{ channelId: 'restored', state }]);
		try {
			await reopened.runtime.request({ method: 'POST', path: `/api/wallets/${id}/start` });
			assert.equal(reopened.registry().recoveryImport.complete, true);
			assert.equal((await reopened.runtime.request({ path: statusPath(id) })).importPending, false);
			assert.deepEqual(state, Object.hasOwn(state, 'dataLossDetected') ? { dataLossDetected: true } : { restoreRecencyUnproven: true });
		} finally { await reopened.runtime.close(); }
	}
});


test('an Iroh primary enables only the injected native endpoint and passes fallback settings on every dial', async () => {
	const factory = async () => {
		throw Error('fake node must not call native factory');
	};
	const f = await fixture(memory(), [], { iroh: { factory } });
	const primaryUri = `${PK}@iroh:${'ab'.repeat(
		32
	)}?relay=https%3A%2F%2Frelay.example%2F`;
	const fallback = `${PK}@${'a'.repeat(56)}.onion:9735`;
	try {
		await create(f, { lfbw: { primaryUri, primaryFallbackUri: fallback } });
		assert.equal(f.control.options[0].iroh, true);
		assert.equal(f.control.options[0].irohFactory, factory);
		assert.deepEqual(f.connects[0][3], {
			type: 'iroh',
			endpointId: 'ab'.repeat(32),
			relayUrl: 'https://relay.example/',
			fallbackOnion: { host: 'a'.repeat(56) + '.onion', port: 9735 }
		});
		assert.equal(f.registry().record.lfbw.primaryFallbackUri, fallback);
	} finally {
		await f.runtime.close();
	}
});

test('conventional primaries leave Iroh unbound even when the host offers its factory', async () => {
	const f = await fixture(memory(), [], {
		iroh: {
			factory: async () => {
				throw Error('must stay unused');
			}
		}
	});
	try {
		await create(f);
		assert.equal(f.control.options[0].iroh, false);
	} finally {
		await f.runtime.close();
	}
});

test('an unsupported Iroh primary is refused before a wallet record or seed is saved', async () => {
	const f = await fixture();
	try {
		await assert.rejects(
			create(f, { lfbw: { primaryUri: `${PK}@iroh:${'ab'.repeat(32)}` } }),
			{ code: 'IROH_UNSUPPORTED' }
		);
		assert.equal(f.volume.read('/wallet/registry.json'), null);
		assert.equal(f.control.options.length, 0);
	} finally {
		await f.runtime.close();
	}
});

const PORCH_URL = `wss://relay.example/v1/p/${'k3vq' + 'a'.repeat(28)}`;
const PORCH = `${PK}@${PORCH_URL}`;
// The byte relay: every peer socket reaches its one fixed upstream node.
const fixedUpstream = () =>
	Object.assign(
		() => {
			throw Error('unexpected network');
		},
		{ fixedUpstream: true }
	);

test('a Porch primary is dialed by its URL alone, with no host and port beside it and no native endpoint', async () => {
	const f = await fixture(memory(), [], {
		iroh: {
			factory: async () => {
				throw Error('must stay unused');
			}
		}
	});
	try {
		const created = await create(f, { lfbw: { primaryUri: PORCH.replace('wss://relay.example', 'WSS://Relay.Example:443') } });
		assert.equal(f.control.options[0].iroh, false);
		assert.deepEqual(f.connects, [[PK, undefined, undefined, { type: 'ws', url: PORCH_URL }]]);
		assert.equal(created.record.lfbw.primaryUri, PORCH);
		assert.equal(f.registry().record.lfbw.setup, 'ready');
		assert.equal((await f.runtime.request({ path: '/api/config' })).porchPrimaryAvailable, true);
	} finally {
		await f.runtime.close();
	}
});

test('behind a relay that reaches one fixed node a Porch link is refused: at creation, as the new primary and as an added one', async () => {
	const f = await fixture(memory(), [], { socketFactory: fixedUpstream() });
	try {
		assert.equal((await f.runtime.request({ path: '/api/config' })).porchPrimaryAvailable, false);
		await assert.rejects(create(f, { lfbw: { primaryUri: PORCH } }), { code: 'PORCH_UNSUPPORTED' });
		assert.equal(f.volume.read('/wallet/registry.json'), null);
		assert.equal(f.control.options.length, 0);
		const id = (await create(f)).record.id;
		const before = JSON.stringify(f.registry().record.lfbw);
		await assert.rejects(
			f.runtime.request({ method: 'PATCH', path: `/api/wallets/${id}`, body: { lfbw: { enabled: true, primaryUri: PORCH } } }),
			{ code: 'PORCH_UNSUPPORTED' }
		);
		// The same node at a new address is not a second primary: the refusal is the link's own.
		await assert.rejects(
			f.runtime.request({ method: 'POST', path: `/wallets/${id}/api/primaries/add`, body: { pubkey: PK, uri: PORCH } }),
			{ code: 'PORCH_UNSUPPORTED' }
		);
		assert.equal(JSON.stringify(f.registry().record.lfbw), before);
		assert.equal(f.connects.length, 1, 'only the TCP primary was dialed');
	} finally {
		await f.runtime.close();
	}
});

test('a Porch primary set up on a host that could dial it is not dialed through a relay that reaches one fixed node', async () => {
	const volume = memory();
	const native = await fixture(volume);
	let id;
	try {
		id = (await create(native, { lfbw: { primaryUri: PORCH } })).record.id;
		assert.equal(native.registry().record.lfbw.setup, 'ready');
	} finally {
		await native.runtime.close();
	}
	const relayed = await fixture(volume, [], { socketFactory: fixedUpstream() });
	try {
		await relayed.runtime.request({ method: 'POST', path: `/api/wallets/${id}/start` });
		assert.deepEqual(relayed.connects, [], 'the upgrade request would have gone to the fixed node');
		const lf = relayed.registry().record.lfbw;
		assert.equal(lf.setup, 'failed');
		assert.match(lf.setupError, /Porch link requires Native networking/);
	} finally {
		await relayed.runtime.close();
	}
});

test('primary edits restart only when Iroh enablement changes', async () => {
	const f = await fixture(memory(), [], { iroh: { factory: async () => {} } });
	try {
		const id = (await create(f)).record.id;
		const patch = (lfbw) =>
			f.runtime.request({
				method: 'PATCH',
				path: `/api/wallets/${id}`,
				body: { lfbw: { enabled: true, ...lfbw } }
			});
		await patch({ primaryUri: `${PK}@other.example:9735` });
		assert.equal(f.control.options.length, 1);
		const primaryUri = `${PK}@iroh:${'ab'.repeat(32)}`;
		await patch({ primaryUri });
		assert.equal(f.control.options.length, 2);
		await patch({
			primaryUri,
			primaryFallbackUri: `${PK}@${'a'.repeat(56)}.onion:9735`
		});
		assert.equal(f.control.options.length, 2);
		assert.equal(f.connects.at(-1)[3].fallbackOnion.port, 9735);
		await patch({ primaryUri, primaryFallbackUri: null });
		assert.equal(f.control.options.length, 2);
		assert.equal(f.connects.at(-1)[3].fallbackOnion, undefined);
		await patch({ primaryUri: `${PK}@other.example:9735` });
		assert.equal(f.control.options.length, 3);
		assert.equal(f.control.options[2].iroh, false);
	} finally {
		await f.runtime.close();
	}
});


test('drain observation settling after runtime teardown cannot write to the released volume', async () => {
  const f = await fixture();
  const id = (await create(f)).record.id;
  const requestId = 'runtime-drain-001';
  const address = 'external-address';
  const row = {
    requestId, address, primary: PK, phase: 'pending',
    channelId: 'ab'.repeat(32), fundingTxid: 'cd'.repeat(32), fundingOutputIndex: 0,
    coins: [], close: { amountSats: 9500, feeSats: 500, txid: 'ef'.repeat(32) },
    sweep: null, amountSats: 9500, feeSats: 500, debitSats: 10000,
    reviewedDebitSats: 10000, createdAt: 1, expiresAt: 120001
  };
  f.volume.write('/wallet/drains.json', Buffer.from(JSON.stringify({version: 1, records: [row]})));
  Object.assign(f.node, {
    getNode: () => ({getCurrentBlockHeight: () => 100}),
    listOnchainTransactions: () => [{source: 'cooperative-close', channelId: row.channelId,
      address, valueSats: 9500, feeSats: 500, txid: row.close.txid}]
  });
  let release;
  f.control.verify = () => new Promise(resolve => { release = resolve; });
  await f.tick();
  assert.equal(typeof release, 'function');
  const closing = f.runtime.close();
  await new Promise(resolve => setImmediate(resolve));
  f.expireStop();
  await closing;
  const saved = Buffer.from(f.volume.read('/wallet/drains.json')).toString();
  release({matched: true, height: 90});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(Buffer.from(f.volume.read('/wallet/drains.json')).toString(), saved);
  const next = await fixture(f.volume);
  await next.runtime.close();
});


test('drain retries and cancellation are refused when requested after stop begins', async () => {
  const f = await fixture();
  const id = (await create(f)).record.id;
  const requestId = 'stopping-drain-001';
  const row = {requestId, address: 'external-address', primary: PK, phase: 'pending',
    channelId: null, coins: [{txid: 'ab'.repeat(32), vout: 0, valueSats: 2000}],
    close: null, sweep: {amountSats: 1700, feeSats: 300, txid: 'cd'.repeat(32)},
    amountSats: 1700, feeSats: 300, debitSats: 2000, reviewedDebitSats: 2000,
    createdAt: 1, expiresAt: 120001};
  f.volume.write('/wallet/drains.json', Buffer.from(JSON.stringify({version: 1, records: [row]})));
  let finish, submits = 0, cancellations = 0;
  f.node.gracefulShutdown = () => new Promise(resolve => { finish = resolve; });
  f.node.submitOnchainSweep = async () => { submits++; return {...row.sweep, status: 'submitted'}; };
  f.node.cancelOnchainSweep = async () => { cancellations++; };
  const stopping = f.runtime.request({method: 'POST', path: `/api/wallets/${id}/stop`});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof finish, 'function');
  for (const action of ['send', 'cancel'])
    await assert.rejects(f.runtime.request({method: 'POST', path: `/wallets/${id}/api/drain/${action}`, body: {requestId}}), {code: 'WALLET_CLOSED'});
  assert.equal(submits, 0);
  assert.equal(cancellations, 0);
  finish();
  await stopping;
  await f.runtime.close();
});

// A primary's setup follows its connection, not only the dial setup made
// (coreyphillips/beignet#1924): a node added while Tor was still starting
// fails its first dial on the engine's fixed budget, and the engine's own
// redial connects it later. The record must not keep that first failure.
test('a primary whose setup dial failed is marked ready, its error cleared, as it connects', async () => {
	const f = await fixture();
	f.node.connectPeer = async () => { f.calls.push('connect'); throw Error('connect ETIMEDOUT'); };
	try {
		const { record } = await create(f);
		let stored = f.registry().record;
		assert.equal(stored.lfbw.setup, 'failed');
		assert.equal(stored.lfbw.setupError, 'connect ETIMEDOUT');
		assert.equal(stored.lfbw.primaries[0].setup, 'failed');
		f.node.emit('peer:connect', PK);
		stored = f.registry().record;
		assert.equal(stored.lfbw.setup, 'ready');
		assert.equal(stored.lfbw.setupError, null);
		assert.equal(stored.lfbw.primaries[0].setup, 'ready');
		assert.equal(stored.lfbw.primaries[0].setupError, null);
		const shown = (await f.runtime.request({ path: '/api/wallets' })).find(r => r.id === record.id);
		assert.equal(shown.lfbw.setup, 'ready');
		// A stranger's connection changes nothing.
		f.node.emit('peer:connect', '03' + '22'.repeat(32));
		assert.equal(f.registry().record.lfbw.primaries.length, 1);
	} finally { await f.runtime.close(); }
});
