const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { before, test } = require('node:test');
const { compileFunction } = require('node:vm');
const esbuild = require('esbuild');

// What a payment derives on the only JavaScript thread a phone has: the keys
// of the commitments it signs, and the shared secrets of its onion. Each is
// worked out once. The engine's own source is compiled with its curve module
// counted, so a second derivation shows as work and not only as time.
let engine;
before(async () => {
	const root = path.join(__dirname, '..');
	const curve = path.join(root, 'src/lightning/crypto/ecdh.ts');
	const { outputFiles } = await esbuild.build({
		stdin: {
			contents: `
				export * from './src/lightning/channel/commitment-builder';
				export { Channel } from './src/lightning/channel/channel';
				export { getPerCommitmentPoint } from './src/lightning/channel/channel-helpers';
				export { LightningNode } from './src/lightning/node/lightning-node';
				export { derivePublicKey, deriveRevocationPubkey } from './src/lightning/keys/derivation';
				export { computeSharedSecrets } from './src/lightning/onion/sphinx-crypto';
				export { constructOnionPacket } from './src/lightning/onion/construct';
				export { processOnionPacket } from './src/lightning/onion/process';
				export { getPublicKey, work } from './src/lightning/crypto/ecdh';`,
			resolveDir: root,
			loader: 'ts'
		},
		bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false,
		plugins: [{
			name: 'count-curve-work',
			setup(build) {
				build.onResolve({ filter: /crypto\/ecdh$/ }, () => ({ path: curve, namespace: 'counted' }));
				build.onLoad({ filter: /.*/, namespace: 'counted' }, () => ({
					contents: `import * as real from ${JSON.stringify(curve)};
						export * from ${JSON.stringify(curve)};
						let count = 0;
						export const work = run => { const from = count; run(); return count - from; };
						const counted = f => (...args) => { count++; return f(...args); };
						export const ecdh = counted(real.ecdh);
						export const getPublicKey = counted(real.getPublicKey);
						export const pointAdd = counted(real.pointAdd);
						export const pointMultiply = counted(real.pointMultiply);
						export const privateMultiply = counted(real.privateMultiply);`,
					resolveDir: root
				}));
			}
		}]
	});
	const bundle = { exports: {} };
	compileFunction(outputFiles[0].text, ['module', 'exports', 'require'])(bundle, bundle.exports, name =>
		name === 'better-sqlite3' ? class UnusedDatabase {} : require(name));
	engine = bundle.exports;
});

const point = () => engine.getPublicKey(crypto.randomBytes(32));
const side = () => ({
	revocationBasepoint: point(), paymentBasepoint: point(),
	delayedPaymentBasepoint: point(), htlcBasepoint: point()
});
const hex = keys => Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, v.toString('hex')]));
/** BOLT 3, written out again rather than read from what is under test. */
const expected = (local, remote, at, isLocal) => {
	const [holder, other] = isLocal ? [local, remote] : [remote, local];
	return hex({
		revocationPubkey: engine.deriveRevocationPubkey(other.revocationBasepoint, at),
		localDelayedPubkey: engine.derivePublicKey(holder.delayedPaymentBasepoint, at),
		remotePaymentPubkey: other.paymentBasepoint,
		localHtlcPubkey: engine.derivePublicKey(holder.htlcBasepoint, at),
		remoteHtlcPubkey: engine.derivePublicKey(other.htlcBasepoint, at)
	});
};

test("a commitment's keys are derived once, and are BOLT 3's", () => {
	const [a, b, at] = [side(), side(), point()];
	for (const isLocal of [true, false]) {
		const want = expected(a, b, at, isLocal);
		let keys;
		assert.ok(engine.work(() => { keys = engine.deriveCommitmentKeys(a, b, at, isLocal); }) > 0);
		assert.deepEqual(hex(keys), want);
		// Each caller has a copy: what one does to its keys reaches no other.
		for (const value of Object.values(keys)) value.fill(0);
		assert.equal(engine.work(() => { keys = engine.deriveCommitmentKeys(a, b, at, isLocal); }), 0);
		assert.deepEqual(hex(keys), want);
	}
});

test('kept keys are told apart by every basepoint, by the point and by the holder', () => {
	const [a, b, at] = [side(), side(), point()];
	engine.deriveCommitmentKeys(a, b, at, true);
	engine.deriveCommitmentKeys(a, b, at, false);
	for (const field of Object.keys(a))
		for (const [l, r] of [[{ ...a, [field]: point() }, b], [a, { ...b, [field]: point() }]])
			for (const isLocal of [true, false])
				assert.deepEqual(hex(engine.deriveCommitmentKeys(l, r, at, isLocal)), expected(l, r, at, isLocal));
	const other = point();
	assert.deepEqual(hex(engine.deriveCommitmentKeys(a, b, other, true)), expected(a, b, other, true));
});

test('the set unused the longest is the one dropped, and is derived again', () => {
	const [a, b] = [side(), side()];
	const points = Array.from({ length: 32 }, point);
	for (const at of points) engine.deriveCommitmentKeys(a, b, at, true);
	assert.equal(engine.work(() => engine.deriveCommitmentKeys(a, b, points[0], true)), 0);
	engine.deriveCommitmentKeys(a, b, point(), true);
	assert.equal(engine.work(() => engine.deriveCommitmentKeys(a, b, points[0], true)), 0);
	assert.ok(engine.work(() => engine.deriveCommitmentKeys(a, b, points[1], true)) > 0);
});

test("an onion built from the payer's own secrets is the same onion, with no curve work", () => {
	for (const count of [1, 2, 5]) {
		const secrets = Array.from({ length: count }, () => crypto.randomBytes(32));
		const hops = secrets.map((secret, i) => ({
			pubkey: engine.getPublicKey(secret),
			payload: { amountToForwardMsat: 1000n, outgoingCltvValue: 100 + i,
				...(i < count - 1 ? { shortChannelId: crypto.randomBytes(8) } : {}) }
		}));
		const [sessionKey, hash] = [crypto.randomBytes(32), crypto.randomBytes(32)];
		let shared, own, given;
		// One secret for each hop, and a new key for each hop but the last.
		assert.equal(engine.work(() => {
			shared = engine.computeSharedSecrets(sessionKey, hops.map(h => h.pubkey));
		}), 1 + count + 2 * (count - 1));
		assert.equal(engine.work(() => {
			given = engine.constructOnionPacket(sessionKey, hops, hash, shared);
		}), 0);
		own = engine.constructOnionPacket(sessionKey, hops, hash);
		assert.deepEqual(given, own);
		assert.equal(shared.sharedSecrets.length, count);
		assert.equal(shared.ephemeralKeys.length, count);
		// Each hop peels its own layer with its own key, to the last.
		let packet = given;
		secrets.forEach((secret, i) => {
			const peeled = engine.processOnionPacket(packet, secret, hash);
			assert.ok(peeled.sharedSecret.equals(shared.sharedSecrets[i]));
			assert.equal(peeled.hopPayload.outgoingCltvValue, 100 + i);
			packet = peeled.nextPacket;
		});
	}
});

/** A channel with the state its next commitments' keys come from. */
function channel(state = {}) {
	const c = Object.create(engine.Channel.prototype);
	c._state = {
		localBasepoints: side(), remoteBasepoints: side(),
		localPerCommitmentSeed: crypto.randomBytes(32), localCommitmentNumber: 7n,
		remoteCurrentPerCommitmentPoint: point(), remoteNextPerCommitmentPoint: point(),
		...state
	};
	return c;
}

test("the steps derive the peer's next commitment and our own next two", () => {
	const c = channel();
	const s = c._state;
	const steps = c.nextCommitmentKeySteps();
	assert.equal(steps.length, 3);
	const keys = [
		[s.remoteNextPerCommitmentPoint, false],
		[engine.getPerCommitmentPoint(s.localPerCommitmentSeed, 8n), true],
		[engine.getPerCommitmentPoint(s.localPerCommitmentSeed, 9n), true]
	];
	steps.forEach((step, i) => {
		assert.ok(engine.work(step) > 0);
		assert.equal(engine.work(() =>
			engine.deriveCommitmentKeys(s.localBasepoints, s.remoteBasepoints, ...keys[i])), 0);
	});
});

test('a step reads the channel when it runs, and does nothing without what it needs', () => {
	const c = channel({ remoteNextPerCommitmentPoint: null });
	const [peer, ours] = c.nextCommitmentKeySteps();
	// Before the first revocation the peer's current point is its next one.
	peer();
	assert.equal(engine.work(() => engine.deriveCommitmentKeys(c._state.localBasepoints,
		c._state.remoteBasepoints, c._state.remoteCurrentPerCommitmentPoint, false)), 0);
	c._state.localCommitmentNumber = 20n;
	ours();
	const at = engine.getPerCommitmentPoint(c._state.localPerCommitmentSeed, 21n);
	assert.equal(engine.work(() =>
		engine.deriveCommitmentKeys(c._state.localBasepoints, c._state.remoteBasepoints, at, true)), 0);
	const empty = channel({ remoteBasepoints: null });
	for (const step of empty.nextCommitmentKeySteps()) assert.equal(engine.work(step), 0);
	const pointless = channel({ remoteCurrentPerCommitmentPoint: null, remoteNextPerCommitmentPoint: null });
	assert.equal(engine.work(pointless.nextCommitmentKeySteps()[0]), 0);
});

test('the channel prepared is the one that can send the most', () => {
	const node = Object.create(engine.LightningNode.prototype);
	const at = (name, open, msat) => ({
		acceptsNewHtlcs: () => open, getSpendableOutboundMsat: () => msat, nextCommitmentKeySteps: () => [name]
	});
	const prepared = channels => {
		node.channelManager = { listChannels: () => channels };
		return node.prepareCommitmentKeys();
	};
	assert.deepEqual(prepared([at('small', true, 5n), at('large', true, 9n), at('closing', false, 99n)]), ['large']);
	assert.deepEqual(prepared([at('empty', true, 0n), at('closing', false, 99n)]), []);
	assert.deepEqual(prepared([]), []);
});
