const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');
const { directFundingConfig } = require('../portable/lfbw.cjs');

// Compile the actual engine API and policy persistence methods. The native
// database constructor stays external because this test supplies a small store.
const source = buildSync({
	stdin: {
		contents: `export { BeignetNode } from './src/cli/beignet-node'; export { LightningNode } from './src/lightning/node/lightning-node';
			export { DirectFundingRequestStore } from './src/lightning/direct-funding/requests';
			export { chainHashForNetwork, DfTransportType } from './src/lightning/direct-funding/types';
			export { decodeAndVerifyRequestEnvelope } from './src/lightning/direct-funding/envelope';
			export { getPublicKey } from './src/lightning/crypto/ecdh';`,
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
new Function('module', 'exports', 'require', source)(
	mod,
	mod.exports,
	(name) =>
		name === 'better-sqlite3' ? class UnusedDatabase {} : require(name)
);
const { BeignetNode, LightningNode } = mod.exports;

function fixture(rows) {
	const node = Object.create(LightningNode.prototype);
	node.directFunding = { policy: {}, receiver: { setConfig() {} } };
	node.storage = {
		saveWalletData: (key, value) => rows.set(key, value),
		loadWalletData: (key) => rows.get(key) ?? null
	};
	const api = Object.create(BeignetNode.prototype);
	api.node = node;
	return { node, api };
}
test('switching to Iroh-only and clearing fallback removes the stored address across restart', () => {
	const rows = new Map();
	let { node, api } = fixture(rows);
	const oldKey = '02' + 'a'.repeat(64),
		nextKey = '03' + 'b'.repeat(64);
	api.configureDirectFunding({
		lspPubkey: oldKey,
		lspHost: 'old.onion',
		lspPort: 9735,
		minAmountSat: 12000
	});
	const next = directFundingConfig(
		{ mode: 'external', trusted: true },
		{ pubkey: nextKey, relayPort: 0 }
	);
	api.configureDirectFunding(next);
	assert.equal(api.getDirectFundingConfig().lspHost, null);
	assert.equal(api.getDirectFundingConfig().lspPort, null);
	assert.equal(api.getDirectFundingConfig().lspPubkey, nextKey);
	assert.equal(api.getDirectFundingConfig().minAmountSat, 12000);
	({ node, api } = fixture(rows));
	node.restoreDirectFundingPolicy();
	assert.equal(api.getDirectFundingConfig().lspHost, null);
	assert.equal(api.getDirectFundingConfig().lspPort, null);
	api.configureDirectFunding({ lspHost: 'fallback.onion', lspPort: 9101 });
	api.configureDirectFunding(next);
	({ node, api } = fixture(rows));
	node.restoreDirectFundingPolicy();
	assert.equal(api.getDirectFundingConfig().lspHost, null);
	assert.equal(api.getDirectFundingConfig().lspPort, null);
});

test('a ranked Iroh primary without a fallback signs a usable, private request', () => {
	const {
		DirectFundingRequestStore,
		chainHashForNetwork,
		DfTransportType,
		decodeAndVerifyRequestEnvelope,
		getPublicKey
	} = mod.exports;
	const { entryToEngine } = require('../portable/primaries-record.cjs');
	const { node, api } = fixture(new Map());
	node.network = 'regtest';
	node.nodePrivkey = Buffer.alloc(32, 1);
	node.nodeId = getPublicKey(node.nodePrivkey).toString('hex');
	node.directFunding.requests = new DirectFundingRequestStore({});
	const pubkey = getPublicKey(Buffer.alloc(32, 2)).toString('hex');
	const endpointId = 'ab'.repeat(32);
	const relayUrl = 'https://relay.example/';
	const uri =
		pubkey + '@iroh:' + endpointId + '?relay=' + encodeURIComponent(relayUrl);
	api.configureDirectFunding(
		directFundingConfig(
			{ mode: 'external', trusted: true },
			{ pubkey, relayPort: 0 }
		)
	);
	api.primariesStore = () => ({
		get: () => ({ primaries: [entryToEngine({ uri })], fillThresholdSat: null })
	});
	api.primaryBalances = () => new Map();
	api.log = () => {};
	for (const publicIrohUri of [undefined, uri + 'x', uri]) {
		const { request } = api.createDirectFundingRequest({
			amountSats: 60000,
			publicIrohUri
		});
		const env = decodeAndVerifyRequestEnvelope(request, {
			expectedChainHash: chainHashForNetwork('regtest')
		});
		assert.equal(env.amountSat, 60000n);
		assert.deepEqual(
			env.transports.map((t) => t.type),
			[DfTransportType.IROH_ONION]
		);
		for (const t of env.transports) {
			assert.equal((t.introNodeId ?? t.relayNodeId).toString('hex'), pubkey);
			assert.deepEqual(
				t.iroh,
				publicIrohUri === uri ? { endpointId, relayUrl } : null
			);
		}
	}
});
