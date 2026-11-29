const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { before, test } = require('node:test');
const { compileFunction } = require('node:vm');
const esbuild = require('esbuild');

let createPortableRuntime;
// Exercise the normal wallet manager API with the node and Electrum under
// test control. The shipped ESM and CommonJS bundles share this runtime source.
before(async () => {
	const { outputFiles } = await esbuild.build({
		entryPoints: [require.resolve('../portable/runtime.ts')],
		format: 'cjs',
		platform: 'node',
		packages: 'external',
		bundle: true,
		write: false,
		plugins: [{
			name: 'test-node-and-network',
			setup(build) {
				build.onResolve({ filter: /^(\.\.\/src\/cli\/beignet-node|\.\/network)$/ }, args =>
					args.importer.endsWith('/portable/runtime.ts')
						? { path: args.path, namespace: 'fixture' } : undefined);
				build.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({
					contents: args.path === './network'
						? 'export const verifyElectrumNetwork = async () => {};'
						: 'export const BeignetNode = { create: async options => options.testNode };'
				}));
			}
		}]
	});
	const bundle = { exports: {} };
	compileFunction(outputFiles[0].text, ['module', 'exports', 'require'])(bundle, bundle.exports, require);
	createPortableRuntime = bundle.exports.createPortableRuntime;
});

function deferred() {
	let resolve, reject;
	const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
	return { promise, resolve, reject };
}

async function fixture({ preparePrimaryDial, runSpliceOutQuote, recovery, hosts = ['a.test', 'b.test'] } = {}) {
	const rows = hosts.map((host, index) => {
		const pubkey = ['02' + 'ab'.repeat(32), '03' + 'cd'.repeat(32)][index];
		return { pubkey, uri: `${pubkey}@${host}:9735`, rank: index + 1, setup: 'ready', trusted: index === 0 };
	});
	const node = new EventEmitter();
	const peers = new Set();
	const channels = [];
	const attempts = rows.map(() => deferred());
	const dialled = [];
	const seen = [];
	const fundingPolicies = [], trustChanges = [];
	let restoring = recovery;
	const policy = { primaries: rows, receiveTarget: rows[0].pubkey, fillThresholdSat: null };
	Object.assign(node, {
		getHealth: () => ({ electrumConnected: true }),
		getInfo: () => ({ nodeId: rows[0].pubkey }),
		getNode: () => ({ getPeerManager: () => undefined }),
		getRecoverySurfaceStatus: () => restoring ? { state: 'restore-required' } : {},
		waitForInitialSync: async () => {},
		listPrimaries: () => policy,
		listPeers: () => [...peers].map(pubkey => ({ pubkey, state: 'connected' })),
		listChannels: () => channels,
		configureDirectFunding: policy => fundingPolicies.push(policy),
		addTrustedPeer: key => trustChanges.push([key, true]),
		removeTrustedPeer: key => trustChanges.push([key, false]),
		gracefulShutdown: async () => {},
		destroy: async () => {},
		connectPeer: async (pubkey, host) => {
			const index = rows.findIndex(row => row.pubkey === pubkey);
			dialled.push(host);
			await attempts[index].promise;
			peers.add(pubkey);
			node.emit('peer:connect', { pubkey });
		}
	});
	const storage = new Map([['/wallet/registry.json', Buffer.from(JSON.stringify({
		record: {
			id: 'test', network: 'regtest', electrum: { host: 'electrum.test', port: 60001 },
			lfbw: { enabled: true, mode: 'external', primariesSyncedAt: 1, primaries: rows, primaryUri: rows[0].uri }
		},
		mnemonic: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
	}))]]);
	const runtime = await createPortableRuntime({
		nodeOptions: { testNode: node }, preparePrimaryDial, runSpliceOutQuote,
		volume: { read: key => storage.get(key) ?? null, write: (key, value) => storage.set(key, value) },
		onDiagnostic: event => seen.push(event),
		databaseFactory() { throw Error('Unexpected database open'); },
		socketFactory() { throw Error('Unexpected socket'); }
	});
	return {
		attempts, dialled, seen, storage, channels, fundingPolicies, trustChanges, node,
		request: runtime.request,
		finishRecovery() { restoring = false; node.emit('recovery:restored'); },
		setAppBackgrounded: backgrounded => runtime.setAppBackgrounded(backgrounded),
		start: () => runtime.request({ method: 'POST', path: '/api/wallets/test/start' }),
		record: () => runtime.request({ path: '/api/wallets/test' }),
		close: () => runtime.close()
	};
}
const settle = () => new Promise(resolve => setImmediate(resolve));

for (const action of ['stop', 'close']) {
	test(`a pending quote cannot outlive wallet ${action} or keep its storage open`, async () => {
		const quoted = deferred();
		const enteredWorker = deferred();
		const f = await fixture({ hosts: ['peer.test'], runSpliceOutQuote(snapshot, signal) {
			enteredWorker.resolve({ snapshot, signal });
			return quoted.promise;
		} });
		try {
			const started = f.start();
			f.attempts[0].resolve();
			await started;
			let captures = 0;
			f.node.prepareSpliceOutQuote = () => { captures++; return 'public snapshot'; };
			const pending = f.request({ method: 'POST', path: '/wallets/test/api/channel/splice-quote',
				body: { channelId: 'home', direction: 'out', feeratePerkw: 253 } });
			const refusal = assert.rejects(pending, { code: action === 'close' ? 'WALLET_CLOSED' : 'WALLET_STOPPED' });
			const { snapshot, signal } = await enteredWorker.promise;
			assert.equal(snapshot, 'public snapshot');
			assert.equal(signal.aborted, false);
			if (action === 'close') await f.close();
			else await f.request({ method: 'POST', path: '/api/wallets/test/stop' });
			await refusal;
			assert.equal(signal.aborted, true);
			quoted.resolve({ maxAmountSats: 500 });
			await settle();
			assert.equal(captures, 1);
		} finally { await f.close(); }
	});
}

test('a stuck quote worker times out while a drain can still be reviewed', async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const worker = deferred();
	let aborted = 0;
	const f = await fixture({ hosts: ['peer.test'], runSpliceOutQuote(_snapshot, signal) {
		signal.addEventListener('abort', () => { aborted++; });
		return worker.promise;
	} });
	try {
		const started = f.start();
		f.attempts[0].resolve();
		await started;
		let captures = 0;
		Object.assign(f.node, {
			prepareSpliceOutQuote() { captures++; return 'snapshot'; },
			getNode: () => ({ getDirectFundingRequests() {}, getDirectFundingReceiver() {} }),
			listPayments: () => [], fforEpochs: () => [],
			listUtxos: () => [{ txid: 'ab'.repeat(32), vout: 0, valueSats: 10000 }],
			getFeeEstimates: async () => ({ normal: 2 }),
			quoteOnchain: async () => ({ maxSendSats: 9700, feeSats: 300 }),
			closeQuote() {}, closeChannel() {}, prepareOnchainSweep() {},
			submitOnchainSweep() {}, cancelOnchainSweep() {}, getOnchainSweep() {}
		});
		const pending = f.request({ method: 'POST', path: '/wallets/test/api/channel/splice-quote',
			body: { channelId: 'home', direction: 'out' } });
		const timedOut = assert.rejects(pending, { code: 'QUOTE_EXPIRED', status: 409 });
		assert.equal(captures, 1);
		const review = await f.request({ method: 'POST', path: '/wallets/test/api/drain/quote',
			body: { requestId: 'drain-quote-test', address: 'destination' } });
		assert.equal(review.phase, 'review');
		assert.equal(review.amountSats, 9700);
		assert.equal(aborted, 0);
		t.mock.timers.tick(15000);
		await timedOut;
		assert.equal(aborted, 1);
		worker.resolve({ maxAmountSats: 500 });
		await settle();
		assert.equal(captures, 1);
	} finally {
		worker.resolve({});
		await f.close();
	}
});

test('a worker can close the wallet synchronously during a quote retry', async () => {
	const blocked = deferred();
	const closing = deferred();
	const signals = [];
	const f = await fixture({ hosts: ['peer.test'], runSpliceOutQuote(_snapshot, signal) {
		assert.equal(signal.aborted, false);
		signals.push(signal);
		if (signals.length === 1) return Promise.resolve({ maxAmountSats: 500 });
		assert.equal(signals[0].aborted, true);
		closing.resolve(f.close());
		return blocked.promise;
	} });
	try {
		const started = f.start();
		f.attempts[0].resolve();
		await started;
		let captures = 0;
		f.node.prepareSpliceOutQuote = () => String(++captures);
		const request = f.request({ method: 'POST', path: '/wallets/test/api/channel/splice-quote',
			body: { channelId: 'home', direction: 'out' } });
		const refusal = assert.rejects(request, { code: 'WALLET_CLOSED' });
		let closed = false;
		closing.promise.then(() => { closed = true; });
		await settle();
		assert.equal(closed, true, 'closing must complete without a worker reply');
		await refusal;
		blocked.resolve({ maxAmountSats: 500 });
		await settle();
		assert.equal(signals.length, 2);
		assert.notEqual(signals[0], signals[1]);
		assert.equal(signals[1].aborted, true);
		assert.equal(captures, 2);
	} finally {
		blocked.resolve({});
		await f.close();
	}
});

test('first ready primary releases the start while a failed secondary retains its own state and retry', async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const f = await fixture();
	try {
		const started = f.start();
		await settle();
		assert.deepEqual(f.dialled, ['a.test', 'b.test']);
		f.attempts[0].resolve();
		const record = await started;
		assert.equal(record.lfbw.setup, 'ready');
		assert.deepEqual(record.lfbw.primaries.map(p => p.setup), ['ready', 'pending']);
		f.attempts[1].reject(Error('peer timeout'));
		await settle();
		const final = await f.record();
		assert.equal(final.lfbw.setup, 'ready');
		assert.equal(final.lfbw.primaries[1].setup, 'failed');
		assert.equal(final.lfbw.primaries[1].setupError, 'peer timeout');
		t.mock.timers.tick(5000);
		await settle();
		assert.ok(f.dialled.filter(host => host === 'b.test').length > 1);
	} finally { await f.close(); }
});

test('with all peers down the start waits for the last result before reporting failure', async () => {
	const f = await fixture();
	try {
		let returned = false;
		const started = f.start().then(record => { returned = true; return record; });
		await settle();
		f.attempts[0].reject(Error('rank 1 offline'));
		await settle();
		assert.equal(returned, false);
		f.attempts[1].reject(Error('rank 2 offline'));
		const record = await started;
		assert.equal(record.lfbw.setup, 'failed');
		assert.deepEqual(record.lfbw.primaries.map(p => p.setupError), ['rank 1 offline', 'rank 2 offline']);
	} finally { await f.close(); }
});

test('a recovering wallet waits for both setup results', async () => {
	const f = await fixture({ recovery: true });
	try {
		let returned = false;
		const started = f.start().then(() => { returned = true; });
		await settle();
		f.attempts[0].resolve();
		await settle();
		assert.equal(returned, false);
		f.attempts[1].resolve();
		await started;
	} finally { await f.close(); }
});

test('finishing recovery installs the policy and trust while a secondary is still preparing', async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const tor = deferred();
	const f = await fixture({
		recovery: true, hosts: ['direct.test', 'peer.onion'],
		preparePrimaryDial: async host => { if (host === 'peer.onion') await tor.promise; }
	});
	try {
		const started = f.start();
		await settle();
		f.attempts[0].resolve();
		await settle();
		assert.deepEqual(f.fundingPolicies, []);
		assert.deepEqual(f.trustChanges, []);
		f.finishRecovery();
		t.mock.timers.tick(0);
		await settle();
		assert.equal(f.fundingPolicies.length, 1);
		assert.equal(f.fundingPolicies[0].lspHost, 'direct.test');
		assert.deepEqual(f.trustChanges, [['02' + 'ab'.repeat(32), true], ['03' + 'cd'.repeat(32), false]]);
		assert.deepEqual(f.dialled, ['direct.test']);
		tor.resolve();
		f.attempts[1].resolve();
		assert.equal((await started).lfbw.setup, 'ready');
		assert.deepEqual(f.dialled, ['direct.test', 'peer.onion']);
		assert.equal(f.fundingPolicies.length, 1);
	} finally { await f.close(); }
});

test('a direct primary can start while an onion peer prepares, and a closed wallet never dials it', async () => {
	const tor = deferred();
	const f = await fixture({
		hosts: ['direct.test', 'peer.onion'],
		preparePrimaryDial: async host => { if (host === 'peer.onion') await tor.promise; }
	});
	const started = f.start();
	await settle();
	assert.deepEqual(f.dialled, ['direct.test']);
	f.attempts[0].resolve();
	assert.equal((await started).lfbw.setup, 'ready');
	await f.close();
	const saved = f.storage.get('/wallet/registry.json');
	tor.resolve();
	await settle();
	assert.deepEqual(f.dialled, ['direct.test']);
	assert.equal(f.storage.get('/wallet/registry.json'), saved);
});

test('a pending secondary dial cannot overwrite wallet storage after the runtime closes', async () => {
	const f = await fixture();
	const started = f.start();
	await settle();
	f.attempts[0].resolve();
	await started;
	await f.close();
	const saved = f.storage.get('/wallet/registry.json');
	f.attempts[1].resolve();
	await settle();
	assert.equal(f.storage.get('/wallet/registry.json'), saved);
});

test('the runtime gives a reestablish reply buffered during suspension time to arrive', async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const f = await fixture({ hosts: ['peer.test'] });
	try {
		const started = f.start();
		f.attempts[0].resolve();
		const record = await started;
		const channel = { peerPubkey: record.lfbw.primaries[0].pubkey, state: 'AWAITING_REESTABLISH' };
		f.channels.push(channel);
		t.mock.timers.tick(7000);
		f.setAppBackgrounded(true);
		t.mock.timers.tick(600000);
		f.setAppBackgrounded(false);
		t.mock.timers.tick(7999);
		channel.state = 'NORMAL';
		t.mock.timers.tick(1);
		assert.deepEqual(f.seen.filter(event => event.phase === 'primary-redial'), []);
		assert.deepEqual(f.dialled, ['peer.test']);
	} finally { await f.close(); }
});
