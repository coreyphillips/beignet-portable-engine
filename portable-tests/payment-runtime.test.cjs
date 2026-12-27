const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { before, test } = require('node:test');
const { compileFunction } = require('node:vm');
const esbuild = require('esbuild');

// What the runtime adds around a payment: the keys derived while the payer
// reads the quote, the news that one settled, a direct funding that cannot
// pay an invoice twice or lose its record, and the dial on return to the app.
// The node is a stand-in; the runtime is the shipped source.
let createPortableRuntime, envelopes;
before(async () => {
	const { outputFiles } = await esbuild.build({
		stdin: {
			contents: `export { createPortableRuntime } from './portable/runtime';
				export { mintRequestEnvelope, encodeRequestEnvelope } from './src/lightning/direct-funding/envelope';
				export { signMessageWithKey } from './src/lightning/crypto/message-signing';
				export { getPublicKey } from './src/lightning/crypto/ecdh';`,
			resolveDir: require('node:path').join(__dirname, '..'),
			loader: 'ts'
		},
		format: 'cjs', platform: 'node', packages: 'external', bundle: true, write: false,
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
	envelopes = bundle.exports;
});

/** A direct-funding request as a receiver makes it, and the id inside it. */
function fundingRequest(fill) {
	const key = Buffer.alloc(32, 7);
	const requestId = Buffer.alloc(16, fill);
	const request = envelopes.encodeRequestEnvelope(envelopes.mintRequestEnvelope({
		requestId, chainHash: Buffer.alloc(32, 1), receiverNodeId: envelopes.getPublicKey(key),
		expiresAt: Date.now() + 60000, amountSat: 10000n, receiptHash: Buffer.alloc(32, 2),
		encryptionKey: envelopes.getPublicKey(Buffer.alloc(32, 9)), transports: []
	}, message => envelopes.signMessageWithKey(message, key)));
	return { request, requestId: requestId.toString('hex') };
}

const settle = () => new Promise(resolve => setImmediate(resolve));
const KEYS = ['02' + 'ab'.repeat(32), '03' + 'cd'.repeat(32)];

/**
 * A started wallet with two primaries. `node` adds to the stand-in node, the
 * hosts in `down` do not answer, and `storage` is what an earlier one left.
 */
async function wallet({ node: extra = {}, down = [], storage: left } = {}) {
	const rows = KEYS.map((pubkey, index) => ({
		pubkey, uri: `${pubkey}@${'ab'[index]}.test:9735`, rank: index + 1, setup: 'ready', trusted: index === 0
	}));
	const node = new EventEmitter();
	const peers = new Set(), refused = new Set(down);
	const dialled = [], seen = [];
	Object.assign(node, {
		getHealth: () => ({ electrumConnected: true }),
		getInfo: () => ({ nodeId: rows[0].pubkey }),
		getNode: () => ({ getPeerManager: () => undefined }),
		getRecoverySurfaceStatus: () => ({}),
		waitForInitialSync: async () => {},
		listPrimaries: () => ({ primaries: rows, receiveTarget: rows[0].pubkey, fillThresholdSat: null }),
		listPeers: () => [...peers].map(pubkey => ({ pubkey, state: 'connected' })),
		listChannels: () => [],
		fforEpochs: () => [],
		configureDirectFunding() {}, addTrustedPeer() {}, removeTrustedPeer() {},
		disconnectPeer: pubkey => peers.delete(pubkey),
		gracefulShutdown: async () => {}, destroy: async () => {},
		connectPeer: async (pubkey, host) => {
			dialled.push(host);
			if (refused.has(host)) throw Error('peer timeout');
			peers.add(pubkey);
			node.emit('peer:connect', { pubkey });
		}
	}, extra);
	const storage = left ?? new Map([['/wallet/registry.json', Buffer.from(JSON.stringify({
		record: {
			id: 'test', nodeId: rows[0].pubkey, network: 'regtest', electrum: { host: 'electrum.test', port: 60001 },
			lfbw: { enabled: true, mode: 'external', primariesSyncedAt: 1, primaries: rows, primaryUri: rows[0].uri }
		},
		mnemonic: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
	}))]]);
	const disk = { writes: 0, failing: () => false };
	const runtime = await createPortableRuntime({
		nodeOptions: { testNode: node },
		volume: {
			read: key => storage.get(key) ?? null,
			write: (key, value) => {
				if (key === '/wallet/activity.json' && disk.failing(++disk.writes))
					throw Object.assign(Error('disk I/O error'), { code: 'SQLITE_IOERR' });
				storage.set(key, value);
			}
		},
		onDiagnostic: event => seen.push(event),
		databaseFactory() { throw Error('Unexpected database open'); },
		socketFactory() { throw Error('Unexpected socket'); }
	});
	const ask = (method, path, body) => runtime.request({ method, path, body });
	await ask('POST', '/api/wallets/test/start');
	await settle();
	return {
		node, peers, refused, dialled, seen, disk, runtime, storage,
		api: (method, path, body) => ask(method, `/wallets/test/api${path}`, body),
		activity: () => ask('GET', '/api/wallets/test/activity'),
		stop: () => ask('POST', '/api/wallets/test/stop'),
		saved: () => JSON.parse(storage.get('/wallet/activity.json') ?? '[]'),
		close: () => runtime.close()
	};
}

test('a quote has the next keys derived one step at a time, with a pause before each', async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const ran = [];
	const w = await wallet({ node: {
		estimatePayment: () => ({ estimatedFeeSats: 1 }),
		listPayments: () => [],
		prepareCommitmentKeys: () => [1, 2, 3].map(step => () => ran.push(step))
	} });
	try {
		await w.api('POST', '/payment/estimate', { bolt11: 'lnbcrt1' });
		assert.deepEqual(ran, []);
		for (const want of [[], [1], [1, 2], [1, 2, 3], [1, 2, 3]]) {
			assert.deepEqual(ran, want);
			t.mock.timers.tick(49);
			assert.deepEqual(ran, want);
			t.mock.timers.tick(1);
		}
	} finally { await w.close(); }
});

test('a quote with no route, a failing step and a stopped wallet derive nothing and say nothing', async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	// A step set from inside a tick is due after it, so the clock moves in turns.
	const wait = () => { for (let i = 0; i < 4; i++) t.mock.timers.tick(50); };
	let ran = 0, steps = [];
	const w = await wallet({ node: {
		estimatePayment: body => body === 'route' ? { estimatedFeeSats: 1 } : null,
		decodeInvoice: () => { throw Error('not an invoice'); },
		prepareCommitmentKeys: () => steps
	} });
	try {
		steps = [() => { ran++; }];
		await assert.rejects(w.api('POST', '/payment/estimate', { bolt11: 'none' }));
		wait();
		assert.equal(ran, 0);
		steps = [() => { ran++; throw Error('no key'); }, () => { ran++; }];
		await w.api('POST', '/payment/estimate', { bolt11: 'route' });
		wait();
		assert.equal(ran, 1);
		await w.api('POST', '/payment/estimate', { bolt11: 'route' });
		await w.stop();
		wait();
		assert.equal(ran, 1);
	} finally { await w.close(); }
});

test('a payment that settles is passed on as news with nothing about it', async () => {
	const w = await wallet();
	try {
		for (const event of ['payment:received', 'payment:sent', 'payment:failed'])
			w.node.emit(event, { paymentHash: 'ab'.repeat(32), amountSats: 5 });
		assert.deepEqual(w.seen.filter(event => /^payment:/.test(event.phase)), [
			{ phase: 'payment:received', message: '' },
			{ phase: 'payment:sent', message: '' },
			{ phase: 'payment:failed', message: '' }
		]);
	} finally { await w.close(); }
});

const send = (w, request, more = {}) =>
	w.api('POST', '/direct-funding/send', { requestId: 'request-0001', request, amountSats: 10000, ...more });

test('a direct funding is refused while its invoice can still be paid over Lightning', async () => {
	let outcome, sent = 0;
	const asked = [];
	const w = await wallet({ node: {
		paymentOutcome: hash => { asked.push(hash); return outcome; },
		listDirectFundingPayments: () => [],
		sendDirectFunding: async () => { sent++; return { offerId: 'offer', status: 'SIGNED_PENDING' }; }
	} });
	try {
		const { request } = fundingRequest(1);
		for (outcome of ['live', 'settled'])
			await assert.rejects(send(w, request, { paymentHash: 'hash' }), { code: 'DUPLICATE_PAYMENT', status: 409 });
		assert.equal(sent, 0);
		assert.deepEqual(await w.activity(), []);
		outcome = 'gone';
		assert.equal((await send(w, request, { paymentHash: 'hash' })).status, 'pending');
		assert.deepEqual(asked, ['hash', 'hash', 'hash']);
		// A request without an invoice has no payment to be asked about.
		await send(w, fundingRequest(2).request, { requestId: 'request-0002' });
		assert.deepEqual([sent, asked.length], [2, 3]);
	} finally { await w.close(); }
});

test('a direct funding that could not be written down first is refused, and is not sent', async () => {
	let sent = 0;
	const w = await wallet({ node: { sendDirectFunding: async () => { sent++; } } });
	try {
		w.disk.failing = () => true;
		await assert.rejects(send(w, fundingRequest(1).request), { code: 'PERSISTENCE_ERROR' });
		assert.equal(sent, 0);
		assert.deepEqual(w.saved(), []);
	} finally { await w.close(); }
});

test("the engine's refusal of a direct funding keeps its code and fails the row", async () => {
	const w = await wallet({ node: {
		sendDirectFunding: async () => { throw Object.assign(Error('offer declined'), { code: 'OFFER_DECLINED' }); }
	} });
	try {
		await assert.rejects(send(w, fundingRequest(1).request), { code: 'OFFER_DECLINED' });
		const [row] = await w.activity();
		assert.equal(row.status, 'failed');
		assert.equal(row.statusNote, 'offer declined');
	} finally { await w.close(); }
});

test('a signed funding whose answer did not save is uncertain, and is found again by its request', async () => {
	const { request, requestId } = fundingRequest(3);
	const [offerId, txid] = ['dd'.repeat(16), 'ef'.repeat(32)];
	let status = 'SIGNED_PENDING';
	const extra = {
		sendDirectFunding: async () => ({ offerId, fundingTxid: txid, status: 'SIGNED_PENDING' }),
		listDirectFundingPayments: () => [
			// An older request had the same coin and amount, and so the same offer id.
			{ requestId: '11'.repeat(16), offerId, status: 'ABORTED', reason: 'declined' },
			{ requestId, offerId, fundingTxid: txid, status }
		]
	};
	// The answer's first write fails and the second lands: the row has it.
	const half = await wallet({ node: extra });
	try {
		half.disk.failing = write => write === 2;
		await assert.rejects(send(half, request), { code: 'RESULT_UNCERTAIN' });
		const [row] = half.saved();
		assert.deepEqual([row.status, row.offerId, row.txid], ['pending', offerId, txid]);
	} finally { await half.close(); }
	const first = await wallet({ node: extra });
	try {
		// Only the row's first write lands: neither write of the answer does.
		first.disk.failing = write => write > 1;
		await assert.rejects(send(first, request), { code: 'RESULT_UNCERTAIN' });
		assert.equal(first.saved()[0].status, 'uncertain');
		assert.equal(first.saved()[0].offerId, undefined);
	} finally { await first.close(); }
	// A failed write stops the wallet until it is opened again.
	const w = await wallet({ node: extra, storage: first.storage });
	try {
		const [row] = await w.activity();
		assert.deepEqual([row.status, row.offerId, row.txid], ['pending', offerId, txid]);
		assert.deepEqual([w.saved()[0].status, w.saved()[0].offerId], ['pending', offerId]);
		status = 'CONFIRMED';
		assert.equal((await w.activity())[0].status, 'completed');
	} finally { await w.close(); }
});

test('a row saved without its answer takes the offer and the state of its own request', async () => {
	const { request, requestId } = fundingRequest(4);
	let answer;
	const w = await wallet({ node: {
		sendDirectFunding: () => new Promise((_, reject) => { answer = reject; }),
		listDirectFundingPayments: () => [{ requestId, offerId: 'offer', status: 'OFFERED' }]
	} });
	try {
		const sending = send(w, request);
		sending.catch(() => {});
		await settle();
		// While the send waits, its record reads as a decline. It is not one.
		assert.equal((await w.activity())[0].status, 'uncertain');
		answer(Object.assign(Error('no answer'), { code: 'TIMEOUT' }));
		await assert.rejects(sending, { code: 'TIMEOUT' });
	} finally { await w.close(); }
});

test('a return to the app dials every ready primary that is not connected, now', async () => {
	const w = await wallet();
	try {
		assert.deepEqual(w.dialled, ['a.test', 'b.test']);
		w.runtime.redialPrimaries();
		await settle();
		assert.equal(w.dialled.length, 2);
		w.peers.delete(KEYS[1]);
		w.runtime.redialPrimaries();
		await settle();
		assert.deepEqual(w.dialled, ['a.test', 'b.test', 'b.test']);
	} finally { await w.close(); }
	w.peers.clear();
	w.runtime.redialPrimaries();
	await settle();
	assert.equal(w.dialled.length, 3);
});

test('a failed setup is run again on return only while no primary answers', async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const w = await wallet({ down: ['b.test'] });
	try {
		assert.deepEqual(w.dialled, ['a.test', 'b.test']);
		// The first answers, so the failed one waits for its own retry.
		w.runtime.redialPrimaries();
		await settle();
		assert.equal(w.dialled.length, 2);
		w.peers.clear();
		w.refused.clear();
		w.runtime.redialPrimaries();
		await settle();
		await settle();
		assert.deepEqual(w.dialled.slice(2).sort(), ['a.test', 'b.test']);
	} finally { await w.close(); }
});
