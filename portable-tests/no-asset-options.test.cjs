const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const { build } = require('esbuild');
const { createPortableRuntime } = require('../dist/portable.cjs');
const { createSqlJsDatabaseFactory } = require('../dist/sqljs.cjs');

const REGTEST_GENESIS_HEADER =
	'0100000000000000000000000000000000000000000000000000000000000000000000003ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4adae5494dffff7f2002000000';

// Minimal in-memory Electrum server answering genesis verification and basic
// header/balance queries so a real portable BeignetNode starts offline.
function fakeElectrumSocketFactory() {
	const replies = {
		'server.version': ['electrs', '1.4'],
		'server.ping': null,
		'blockchain.block.header': REGTEST_GENESIS_HEADER,
		'blockchain.headers.subscribe': { height: 101, hex: REGTEST_GENESIS_HEADER },
		'blockchain.scripthash.get_balance': { confirmed: 0, unconfirmed: 0 },
		'blockchain.scripthash.subscribe': null,
		'blockchain.scripthash.get_history': [],
		'blockchain.scripthash.listunspent': [],
		'blockchain.estimatefee': 0.00001
	};
	const answer = (req) => ({ jsonrpc: '2.0', id: req.id, result: replies[req.method] ?? null });
	return (target) => {
		const sock = new EventEmitter();
		let buf = '';
		let destroyed = false;
		sock.destroyed = false;
		sock.setNoDelay = () => {};
		sock.setKeepAlive = () => {};
		sock.setTimeout = () => {};
		sock.setEncoding = () => {};
		sock.destroy = () => {
			if (destroyed) return;
			destroyed = true;
			sock.destroyed = true;
			queueMicrotask(() => sock.emit('close'));
		};
		sock.end = () => sock.destroy();
		if (target && target.port !== 60001) {
			setImmediate(() => {
				if (!destroyed) {
					sock.emit('error', new Error('ECONNREFUSED'));
					sock.destroy();
				}
			});
			return sock;
		}
		sock.write = (chunk, callback) => {
			buf += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
			let nl;
			while ((nl = buf.indexOf('\n')) >= 0) {
				const line = buf.slice(0, nl).trim();
				buf = buf.slice(nl + 1);
				if (!line) continue;
				const parsed = JSON.parse(line);
				const payload = Array.isArray(parsed) ? parsed.map(answer) : answer(parsed);
				const reply = Buffer.from(JSON.stringify(payload) + '\n');
				setImmediate(() => {
					if (!destroyed) sock.emit('data', reply);
				});
			}
			callback?.();
			return true;
		};
		setImmediate(() => {
			if (!destroyed) sock.emit('connect');
		});
		return sock;
	};
}

const memoryVolume = () => {
	const files = new Map();
	return {
		read: (p) => files.get(p) ?? null,
		write: (p, bytes) => files.set(p, new Uint8Array(bytes)),
		remove: (p) => files.delete(p),
		rename: (a, b) => {
			files.set(b, files.get(a));
			files.delete(a);
		}
	};
};

test('phone wallet runtime reports 0.47.11-portable and exposes neither asset conversion nor asset payment routes', async () => {
	const volume = memoryVolume();
	const dbFactory = await createSqlJsDatabaseFactory({
		load: (p) => volume.read(p),
		save: (p, bytes) => volume.write(p, bytes)
	});
	const runtime = await createPortableRuntime({
		volume,
		databaseFactory: dbFactory,
		socketFactory: fakeElectrumSocketFactory(),
		electrum: { host: '127.0.0.1', port: 60001, tls: false },
		// Even if a caller passes asset options or extensions, the phone runtime keeps them off.
		nodeOptions: {
			extensions: ['fake-asset-extension'],
			finalTaprootWallet: true,
			finalCommitmentUpdates: true,
			assetConversion: true,
			assetSplice: true,
			assetSpliceRecovery: true,
			dualFundedAssets: true
		}
	});
	try {
		const config = await runtime.request({ path: '/api/config' });
		assert.equal(config.engineVersion, '0.47.11-portable');
		assert.equal(config.assetConversionAvailable, undefined);
		assert.equal(config.assetPaymentsAvailable, undefined);

		const created = await runtime.request({
			method: 'POST',
			path: '/api/wallets',
			body: {
				name: 'Phone Test',
				network: 'regtest',
				assetConversion: true,
				assetSplice: true,
				lfbw: {
					primaryUri: '02' + '11'.repeat(32) + '@127.0.0.1:9735'
				}
			}
		});
		const id = created.record.id;
		const info = await runtime.request({ path: `/wallets/${id}/api/info` });
		assert.equal(info.network, 'regtest');
		assert.equal(info.assetConversion, undefined);

		// Neither asset conversion nor asset splice routes exist on the phone runtime.
		for (const route of [
			'/channel/conversion-start',
			'/channel/conversion-cancel',
			'/channel/conversion-bump',
			'/channel/asset-splice'
		]) {
			await assert.rejects(
				runtime.request({ method: 'POST', path: `/wallets/${id}/api${route}`, body: {} }),
				(err) => err.code === 'NOT_FOUND' || err.status === 404
			);
		}
	} finally {
		await runtime.close();
	}
});

test('a phone BeignetNode advertises no asset conversion, asset channel, or profile payment feature bits', async () => {
	const root = path.join(__dirname, '..');
	const aliases = {
		crypto: 'crypto', fs: 'fs', net: 'net', tls: 'tls', dns: 'unsupported',
		http: 'unsupported', https: 'unsupported', os: 'unsupported',
		util: 'unsupported', v8: 'unsupported', zlib: 'zlib',
		'better-sqlite3': 'better-sqlite3'
	};
	for (const name in aliases) aliases[name] = path.join(root, 'portable', aliases[name] + '.ts');
	aliases.path = require.resolve('path-browserify');
	aliases.stream = require.resolve('stream-browserify');
	const built = await build({
		stdin: {
			resolveDir: root,
			contents: `
				export { configure, release } from './portable/state';
				export { createSqlJsDatabaseFactory } from './portable/sqljs';
				export { BeignetNode } from './src/cli/beignet-node';
				export { Feature } from './src/lightning/features/flags';
			`
		},
		bundle: true, platform: 'browser', format: 'cjs', target: 'es2020', write: false,
		alias: aliases, inject: [path.join(root, 'portable/globals.ts')],
		external: ['sql.js'], define: { 'process.env.NODE_ENV': '"production"' }
	});
	const mod = { exports: {} };
	new Function('module', 'exports', 'require', built.outputFiles[0].text)(mod, mod.exports, require);
	const { configure, release, createSqlJsDatabaseFactory: makeDb, BeignetNode, Feature } = mod.exports;

	const volume = memoryVolume();
	const dbFactory = await makeDb({
		load: (p) => volume.read(p),
		save: (p, bytes) => volume.write(p, bytes)
	});
	configure({
		volume,
		databaseFactory: dbFactory,
		socketFactory: fakeElectrumSocketFactory()
	});
	let node;
	try {
		node = await BeignetNode.create({
			mnemonic: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
			network: 'regtest',
			dataDir: '/wallet',
			allowMultipleInstances: true,
			electrumHost: '127.0.0.1',
			electrumPort: 60001,
			electrumTls: false,
			feeEstimationSource: 'electrum',
			autoBootstrap: false,
			autoGossipSync: false,
			autoReconnect: false,
			forwardingEnabled: false,
			finalTaprootWallet: false,
			finalCommitmentUpdates: false,
			dualFundedAssets: false,
			assetSplice: false,
			assetSpliceRecovery: false,
			assetConversion: false
		});
		const features = node.getNode().getLocalFeatures();
		const forbidden = [
			Feature.OPTION_SIMPLE_TAPROOT,
			Feature.OPTION_DUAL_FUNDED_ASSETS,
			Feature.OPTION_ASSET_SPLICE,
			Feature.OPTION_ASSET_SPLICE_RECOVERY,
			Feature.OPTION_ASSET_CONVERSION,
			Feature.OPTION_ASSET_SPLICE_PAYMENTS,
			Feature.OPTION_ASSET_CLOSE,
			Feature.OPTION_ASSET_FIXED_HTLC_OUTPUTS,
			Feature.OPTION_ASSET_CHILD_CUSTODY,
			Feature.OPTION_TAPROOT_OVERLAY
		];
		for (const bit of forbidden) {
			assert.equal(features.hasFeature(bit), false, `expected feature ${bit} to be off`);
		}
		assert.equal(node.getNode().supportsAssetConversion?.() ?? false, false);
	} finally {
		if (node) await node.destroy().catch(() => {});
		release();
	}
});
