'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { btc, wait, makeVolume } = require('./regtest-harness.cjs');
const { createPortableRuntime } = require('../dist/portable.cjs');
const { createSqlJsDatabaseFactory } = require('../dist/sqljs.cjs');

// The phone and primary use native QUIC and BOLT 8. As in the upstream
// Iroh loopback tests, pass the primary's addresses in memory so the test
// uses neither public discovery nor a public relay.
async function main() {
	assert.equal(JSON.parse(btc('getblockchaininfo')).chain, 'regtest');
	const source = process.env.BEIGNET_SOURCE_DIR;
	const core = process.env.BEIGNET_WALLET_CORE_DIR;
	assert.ok(
		source && core,
		'Set BEIGNET_SOURCE_DIR and BEIGNET_WALLET_CORE_DIR'
	);
	const { BeignetNode } = require(path.resolve(
		source,
		'dist/cli/beignet-node.js'
	));
	const { createNodeIrohEndpoint } = require(path.resolve(
		source,
		'dist/lightning/transport/iroh-node.js'
	));
	const { EmbeddedWalletClient } = await import(
		require('node:url').pathToFileURL(path.resolve(core, 'src/index.js')).href
	);
	const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-iroh-'));
	const volume = makeVolume(path.join(temp, 'phone'));
	const databaseFactory = await createSqlJsDatabaseFactory({
		load: volume.read,
		save: volume.write
	});

	let primary, runtime;
	try {
		primary = await BeignetNode.create({
			network: 'regtest',
			dataDir: path.join(temp, 'primary'),
			allowMultipleInstances: true,
			electrumHost: '127.0.0.1',
			electrumPort: 60001,
			electrumTls: false,
			iroh: true,
			irohRelays: [],
			irohDiscovery: false,
			autoBootstrap: false,
			autoGossipSync: false,
			forwardingEnabled: true,
			jitReceive: { enabled: true, flatFeeSat: 0, feePpm: 0 },
			dfRelay: true,
			logger: { debug() {}, info() {}, warn() {}, error() {} }
		});
		await wait(
			'regtest Electrum',
			() => primary.getHealth().electrumConnected,
			25000
		);
		const ep = primary.node.peerManager.irohEndpoint;
		const primaryUri =
			primary.getInfo().nodeId + '@iroh:' + ep.address().endpointId;
		const directAddresses = await wait(
			'local primary addresses',
			() =>
				ep.address().directAddresses?.length && ep.address().directAddresses,
			10000
		);
		const electrum = { host: '127.0.0.1', port: 60001, tls: false };
		const factory = async (options) => {
			const endpoint = await createNodeIrohEndpoint({
				...options,
				discovery: false,
				relays: []
			});
			return {
				address: () => endpoint.address(),
				listen: (...a) => endpoint.listen(...a),
				close: () => endpoint.close(),
				stopListening: () => endpoint.stopListening(),
				connect: (address, timeout) => {
					assert.equal(address.endpointId, ep.address().endpointId);
					return endpoint.connect({ ...address, directAddresses }, timeout);
				}
			};
		};
		runtime = await createPortableRuntime({
			volume,
			databaseFactory,
			electrum,
			iroh: { factory, discovery: false, relays: [] },
			socketFactory: (target) => {
				assert.equal(target.host, electrum.host);
				assert.equal(target.port, electrum.port);
				return net.connect(electrum);
			}
		});
		const client = new EmbeddedWalletClient({ runtime });
		const { id } = await client.createWallet({
			name: 'Local Iroh',
			network: 'regtest',
			primaryUri,
			electrum
		});
		const rpc = (route) =>
			runtime.request({ path: '/wallets/' + id + '/api' + route });
		const info = await rpc('/info');
		await wait(
			'connected over Iroh',
			() =>
				primary
					.listPeers()
					.some((p) => p.pubkey === info.nodeId && p.transport === 'iroh'),
			20000
		);
		primary.addTrustedPeer(info.nodeId);
		const address = await primary.getNewAddress();
		assert.match(address, /^bcrt1/);
		btc('sendtoaddress', address, '0.00500000');
		btc('-generate', '1');
		await wait(
			'regtest primary funded',
			async () => {
				await primary.refreshWallet();
				return primary.getBalance().onchain >= 500000;
			},
			25000
		);
		const quote = await client.quoteReceive({
			amountSats: 60000,
			description: 'Iroh regtest'
		});
		const request = await client.receive(quote);
		const url = new URL(request.uri);
		assert.ok(url.searchParams.has('lightning'));
		const envelope = url.searchParams.get('bgnq');
		assert.ok(envelope, 'missing bgnq: ' + JSON.stringify(request.warnings));
		console.log('PASS BIP21 with Lightning and bgnq');
		const result = await primary.sendDirectFunding({
			request: envelope,
			amountSats: 60000,
			feeHeadroomSats: 2000
		});
		assert.equal(result.attested, true);
		const txid = result.fundingTxid || result.spentTxid;
		assert.ok(txid);
		await wait('funding broadcast', () =>
			JSON.parse(btc('getrawmempool')).includes(txid)
		);
		btc('-generate', '6');
		await wait(
			'60,000 sats of usable Lightning balance over Iroh',
			async () => {
				const channels = await rpc('/channels');
				return channels.some(
					(c) => c.htlcUsable && c.localBalanceSats >= 60000
				);
			},
			60000
		);
	} finally {
		await runtime?.close();
		await primary?.gracefulShutdown(5000);
		fs.rmSync(temp, { recursive: true, force: true });
	}
}
main()
	.then(() => process.exit(0))
	.catch((e) => {
		console.error(e.message);
		process.exit(1);
	});
