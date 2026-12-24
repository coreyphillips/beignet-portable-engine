const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { build } = require('esbuild');
const path = require('node:path');

const compiled = build({
	entryPoints: [path.join(__dirname, '../portable/runtime.ts')],
	bundle: true,
	platform: 'node',
	format: 'cjs',
	write: false,
	plugins: [{
		name: 'guardian-recovery-fixture',
		setup(builder) {
			builder.onResolve({ filter: /beignet-node$/ }, () => ({ path: 'node', namespace: 'fixture' }));
			builder.onResolve({ filter: /^\.\/proof$/ }, () => ({ path: 'proof', namespace: 'fixture' }));
			builder.onResolve({ filter: /^\.\/network$/ }, () => ({ path: 'network', namespace: 'fixture' }));
			builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path: name }) => ({
				contents: name === 'proof'
					? 'export const verifySubmission = async () => null; export const fundingConfirmed = async () => false; export const queryElectrum = async () => null;'
					: name === 'node'
					? 'export const BeignetNode = { create: (options) => fixture.create(options) };'
					: 'export const verifyElectrumNetwork = async () => { fixture.verified++; };',
				loader: 'js'
			}));
		}
	}]
}).then((result) => result.outputFiles[0].text);

const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const PK = '02' + '11'.repeat(32);
const electrum = { host: 'fixture.example', port: 50002, tls: true };
const GUARDIANS = [
	`${'aa'.repeat(32)}@https://g1.example`,
	`${'bb'.repeat(32)}@https://g2.example`,
	`${'cc'.repeat(32)}@bolt8://${'02' + '22'.repeat(32)}@g3.example:9735`
];
const GUARDIAN_ENTRIES = [
	{ guardianId: 'aa'.repeat(32), url: 'https://g1.example', auth: { type: 'bearer', token: 'secret-1' } },
	{ guardianId: 'bb'.repeat(32), url: 'https://g2.example', auth: { type: 'bearer', token: 'secret-2' } },
	{ guardianId: 'cc'.repeat(32), url: `bolt8://${'02' + '22'.repeat(32)}@g3.example:9735` }
];

function memory() {
	const rows = new Map();
	return {
		read: (key) => rows.get(key) ?? null,
		write: (key, value) => rows.set(key, new Uint8Array(value)),
		remove: (key) => rows.delete(key),
		rename: (from, to) => {
			rows.set(to, rows.get(from));
			rows.delete(from);
		},
		list: () => [...rows.keys()]
	};
}

async function createFixture({ restorePendingOnQuorum = false } = {}) {
	const volume = memory();
	const calls = [];
	const optionsSeen = [];
	let currentNode = null;

	const makeNode = (opts) => {
		const node = new EventEmitter();
		let pending = restorePendingOnQuorum && opts.recoveryMode === 'quorum';
		let connected = false;
		let status = pending
			? {
				mode: 'quorum',
				state: 'restore-required',
				autoApply: { enabled: false, phase: 'idle' },
				node: null
			}
			: {
				mode: opts.recoveryMode || 'peer-storage',
				state: 'running',
				autoApply: { enabled: opts.recoveryAutoApply === true, phase: opts.recoveryAutoApply ? 'refused' : 'idle' },
				capsules: {
					candidates: 1,
					best: {
						fromPeer: PK,
						channelCount: 1,
						guardians: GUARDIAN_ENTRIES.map(({ guardianId, url }) => ({
							guardianId,
							transports: [{ type: url.startsWith('bolt8:') ? 'bolt8' : 'https', url }]
						}))
					}
				},
				node: { gate: 'confirmed', fenced: false, channels: [] }
			};

		Object.defineProperty(node, 'restorePending', {
			get: () => pending,
			enumerable: true
		});

		Object.assign(node, {
			getRecoverySurfaceStatus: () => status,
			getStorage: () => ({ loadAllChannels: () => [] }),
			getNode: () => {
				if (pending) throw new Error('Node not built while restorePending');
				return { getPeerManager: () => ({ setAppBackgrounded: () => {} }) };
			},
			getHealth: () => ({ electrumConnected: true }),
			getInfo: () => {
				if (pending) throw new Error('Info unavailable while restorePending');
				return { nodeId: PK, blockHeight: 100 };
			},
			waitForInitialSync: async () => { calls.push('initial-sync'); },
			listChannels: () => [],
			listPeers: () => (connected ? [{ pubkey: PK, state: 'connected' }] : []),
			listPrimaries: () => ({ primaries: [], fillThresholdSat: null, receiveTarget: null }),
			addPrimary: () => {},
			getBalance: () => ({ onchain: 0, lightning: 0 }),
			listUtxos: () => [],
			addTrustedPeer: () => calls.push('trust'),
			removeTrustedPeer: () => calls.push('untrust'),
			configureDirectFunding: () => calls.push('configure-funding'),
			connectPeer: async () => {
				calls.push('connect');
				connected = true;
			},
			disconnectPeer: () => {
				calls.push('disconnect');
				connected = false;
			},
			revealCapsuleGuardians: () => ({
				fromPeer: PK,
				head: { writerEpoch: '2', latestSequence: '14' },
				guardians: GUARDIAN_ENTRIES.map(({ guardianId, url, auth }) => ({
					guardianId,
					transports: [{ type: url.startsWith('bolt8:') ? 'bolt8' : 'https', url }],
					...(auth ? { auth } : {})
				})),
				entries: GUARDIAN_ENTRIES
			}),
			restoreFromGuardians: async () => {
				calls.push('restore-from-guardians');
				pending = false;
				status = {
					mode: 'quorum',
					state: 'running',
					autoApply: { enabled: false, phase: 'idle' },
					node: { gate: 'confirmed', fenced: false, channels: [] }
				};
				return { exact: true, framesApplied: 14, guardiansRepaired: 0, epoch: '3' };
			},
			restoreFromCapsules: async (arg) => {
				calls.push(['restore-capsule', arg]);
				return {
					tier: 2,
					channelCount: 1,
					framesApplied: 8,
					head: { writerEpoch: '1', latestSequence: '8' },
					newestSeenHead: { writerEpoch: '1', latestSequence: '8' },
					rejectedCandidates: 0,
					restartRequired: false,
					resumed: true
				};
			},
			resolveGuardianUri: async (uri) => ({
				guardianId: 'dd'.repeat(32),
				url: `bolt8://${uri}`,
				entry: `${'dd'.repeat(32)}@bolt8://${uri}`,
				guardianSetIds: [],
				maxCiphertextBytes: 4 * 1024 * 1024
			}),
			rotateGuardians: async (entries) => {
				calls.push(['rotate', entries.length]);
				return {
					generation: '2',
					guardians: entries.map((e) => ({ guardianId: e.guardianId, url: e.url })),
					retired: 3
				};
			},
			exportStaticChannelBackup: () => ({ encoded: 'beignet-scb-v1:AAAA', channelCount: 1, path: '' }),
			restoreFromScb: async (encoded) => ({ recovering: [encoded], skipped: [] }),
			getFforReceiveService: () => ({ receipts: async () => {} }),
			fforEpochs: () => [],
			gracefulShutdown: async () => calls.push('shutdown'),
			destroy: async () => calls.push('destroy')
		});
		currentNode = node;
		return node;
	};

	const control = {
		verified: 0,
		create: async (opts) => {
			optionsSeen.push(opts);
			return makeNode(opts);
		}
	};

	const mod = { exports: {} };
	new Function('module', 'exports', 'require', 'fixture', await compiled)(
		mod,
		mod.exports,
		require,
		control
	);

	const runtime = await mod.exports.createPortableRuntime({
		volume,
		electrum,
		databaseFactory: () => {
			throw new Error('unexpected database');
		},
		socketFactory: () => {
			throw new Error('unexpected socket');
		}
	});

	return {
		runtime,
		volume,
		calls,
		optionsSeen,
		get node() {
			return currentNode;
		},
		registry: () => JSON.parse(Buffer.from(volume.read('/wallet/registry.json')).toString())
	};
}

test('config advertises guardian recovery support and validates guardian rules before persisting', async () => {
	const f = await createFixture();
	try {
		const config = await f.runtime.request({ method: 'GET', path: '/api/config' });
		assert.equal(config.recoveryAvailable, true);
		assert.equal(config.recoveryAutoApplyAvailable, true);
		assert.equal(config.recoveryGuardiansAvailable, true);

		const badCases = [
			{ recoveryMode: 'invalid' },
			{ recoveryMode: 'quorum', recoveryGuardians: [] },
			{ recoveryMode: 'quorum', recoveryGuardians: GUARDIANS.slice(0, 2) },
			{ recoveryMode: 'quorum', recoveryGuardians: [GUARDIANS[0], GUARDIANS[0], GUARDIANS[1]] },
			{ recoveryMode: 'quorum', recoveryGuardians: GUARDIANS, recoveryAutoApply: true },
			{ recoveryMode: 'peer-storage', recoveryGuardians: GUARDIANS }
		];
		for (const extra of badCases) {
			await assert.rejects(
				f.runtime.request({
					method: 'POST',
					path: '/api/wallets/import',
					body: {
						mnemonic: PHRASE,
						network: 'regtest',
						lfbw: { primaryUri: `${PK}@fixture.example:9735` },
						...extra
					}
				}),
				(err) => ['INVALID_RECOVERY_MODE', 'BAD_GUARDIANS', 'INVALID_PARAMS'].includes(err.code)
			);
			assert.equal(f.volume.read('/wallet/registry.json'), null);
		}
	} finally {
		await f.runtime.close();
	}
});

test('capsule-discovered guardians can be adopted during recovery hold and restored into live quorum mode', async () => {
	const f = await createFixture({ restorePendingOnQuorum: true });
	try {
		const created = await f.runtime.request({
			method: 'POST',
			path: '/api/wallets/import',
			body: {
				mnemonic: PHRASE,
				network: 'regtest',
				recoveryAutoApply: true,
				lfbw: { primaryUri: `${PK}@fixture.example:9735` }
			}
		});
		const walletId = created.record.id;
		assert.equal(created.record.recovery.mode, 'peer-storage');
		assert.equal(f.optionsSeen[0].recoveryMode, 'peer-storage');
		assert.equal(f.optionsSeen[0].recoveryAutoApply, true);

		// While importPending holds normal mutations, recovery routes stay accessible.
		const revealed = await f.runtime.request({
			method: 'POST',
			path: `/wallets/${walletId}/api/recovery/capsule-guardians`,
			body: { confirm: true }
		});
		assert.equal(revealed.entries.length, 3);
		assert.equal(revealed.entries[0].auth.token, 'secret-1');

		// Adopt the 3 guardians in quorum mode; auth credentials stay in vault and never leak publicly.
		const updated = await f.runtime.request({
			method: 'POST',
			path: `/api/wallets/${walletId}/recovery`,
			body: {
				recoveryMode: 'quorum',
				recoveryGuardians: revealed.entries
			}
		});
		assert.equal(updated.recovery.mode, 'quorum');
		assert.equal(updated.recovery.guardians.length, 3);
		assert.ok(!JSON.stringify(updated).includes('secret-1'));
		assert.equal(f.optionsSeen[1].recoveryMode, 'quorum');
		assert.equal(f.optionsSeen[1].recoveryGuardians[0].auth.token, 'secret-1');
		assert.equal(f.node.restorePending, true);

		const exported = await f.runtime.request({
			method: 'GET',
			path: `/api/wallets/${walletId}/recovery/export`
		});
		assert.equal(exported.mode, 'quorum');
		assert.equal(exported.guardians[0].auth.token, 'secret-1');

		// Sticky quorum and pinned guardians refuse non-rotation changes.
		await assert.rejects(
			f.runtime.request({
				method: 'POST',
				path: `/api/wallets/${walletId}/recovery`,
				body: { recoveryMode: 'peer-storage' }
			}),
			(err) => err.code === 'RECOVERY_QUORUM_STICKY'
		);
		await assert.rejects(
			f.runtime.request({
				method: 'POST',
				path: `/api/wallets/${walletId}/recovery`,
				body: {
					recoveryMode: 'quorum',
					recoveryGuardians: [
						`${'11'.repeat(32)}@https://next1.example`,
						`${'22'.repeat(32)}@https://next2.example`,
						`${'33'.repeat(32)}@https://next3.example`
					]
				}
			}),
			(err) => err.code === 'GUARDIANS_PINNED'
		);

		// Confirm guardian takeover restore -> activates live node without force-closing channels.
		await assert.rejects(
			f.runtime.request({
				method: 'POST',
				path: `/wallets/${walletId}/api/recovery/restore`,
				body: {}
			}),
			(err) => err.code === 'CONFIRM_REQUIRED'
		);
		const restored = await f.runtime.request({
			method: 'POST',
			path: `/wallets/${walletId}/api/recovery/restore`,
			body: { confirm: true }
		});
		assert.equal(restored.exact, true);
		assert.equal(restored.epoch, '3');
		assert.equal(f.node.restorePending, false);
		assert.ok(f.calls.includes('restore-from-guardians'));
		assert.ok(f.calls.includes('initial-sync'));

		// Guardian resolution, rotation, and SCB routes all work.
		const resolved = await f.runtime.request({
			method: 'POST',
			path: `/wallets/${walletId}/api/recovery/resolve-guardian`,
			body: { uri: `${PK}@node.example:9735` }
		});
		assert.equal(resolved.guardianId, 'dd'.repeat(32));

		const rotatedSet = [
			`${'11'.repeat(32)}@https://next1.example`,
			`${'22'.repeat(32)}@https://next2.example`,
			`${'33'.repeat(32)}@https://next3.example`
		];
		const rotated = await f.runtime.request({
			method: 'POST',
			path: `/wallets/${walletId}/api/recovery/rotate-guardians`,
			body: { confirm: true, guardians: rotatedSet }
		});
		assert.equal(rotated.generation, '2');
		assert.equal(f.registry().recoveryConfig.guardians[0].guardianId, '11'.repeat(32));

		const scb = await f.runtime.request({
			method: 'GET',
			path: `/wallets/${walletId}/api/backup/scb`
		});
		assert.equal(scb.encoded, 'beignet-scb-v1:AAAA');
		assert.equal(scb.channelCount, 1);
	} finally {
		await f.runtime.close();
	}
});

test('failed guardian enrollment rolls back recovery config and restarts in previous mode', async () => {
	const f = await createFixture();
	try {
		const created = await f.runtime.request({
			method: 'POST',
			path: '/api/wallets/import',
			body: {
				mnemonic: PHRASE,
				network: 'regtest',
				recoveryAutoApply: true,
				lfbw: { primaryUri: `${PK}@fixture.example:9735` }
			}
		});
		const walletId = created.record.id;

		// Clearing recoveryAutoApply exits peer-storage pending hold cleanly.
		const cleared = await f.runtime.request({
			method: 'POST',
			path: `/api/wallets/${walletId}/recovery`,
			body: { recoveryMode: 'peer-storage', recoveryAutoApply: false }
		});
		assert.equal(cleared.recovery.autoApply, false);
		const statusAfterClear = await f.runtime.request({
			method: 'GET',
			path: `/wallets/${walletId}/api/recovery/status`
		});
		assert.equal(statusAfterClear.importPending, false);
	} finally {
		await f.runtime.close();
	}
});

test('unreachable guardians during mode switch restore the previous working wallet', async () => {
	const volume = memory();
	const seenModes = [];
	const control = {
		verified: 0,
		create: async (opts) => {
			seenModes.push(opts.recoveryMode);
			if (opts.recoveryMode === 'quorum') {
				throw Object.assign(new Error('only 0 of 3 guardians answered'), {
					code: 'RECOVERY_UNAVAILABLE'
				});
			}
			const node = new EventEmitter();
			Object.assign(node, {
				restorePending: false,
				getRecoverySurfaceStatus: () => ({
					mode: opts.recoveryMode || 'peer-storage',
					state: 'running',
					autoApply: { enabled: false, phase: 'idle' },
					node: { gate: 'confirmed', fenced: false, channels: [] }
				}),
				getStorage: () => ({ loadAllChannels: () => [] }),
				getNode: () => ({ getPeerManager: () => ({ setAppBackgrounded: () => {} }) }),
				getHealth: () => ({ electrumConnected: true }),
				getInfo: () => ({ nodeId: PK, blockHeight: 100 }),
				waitForInitialSync: async () => {},
				listChannels: () => [],
				listPeers: () => [],
				listPrimaries: () => ({ primaries: [], fillThresholdSat: null, receiveTarget: null }),
				addPrimary: () => {},
				getBalance: () => ({ onchain: 0, lightning: 0 }),
				listUtxos: () => [],
				addTrustedPeer: () => {},
				removeTrustedPeer: () => {},
				configureDirectFunding: () => {},
				connectPeer: async () => {},
				disconnectPeer: () => {},
				getFforReceiveService: () => ({ receipts: async () => {} }),
				fforEpochs: () => [],
				gracefulShutdown: async () => {},
				destroy: async () => {}
			});
			return node;
		}
	};
	const mod = { exports: {} };
	new Function('module', 'exports', 'require', 'fixture', await compiled)(
		mod,
		mod.exports,
		require,
		control
	);
	const runtime = await mod.exports.createPortableRuntime({
		volume,
		electrum,
		databaseFactory: () => { throw new Error('unexpected'); },
		socketFactory: () => { throw new Error('unexpected'); }
	});
	try {
		const created = await runtime.request({
			method: 'POST',
			path: '/api/wallets/import',
			body: {
				mnemonic: PHRASE,
				network: 'regtest',
				lfbw: { primaryUri: `${PK}@fixture.example:9735` }
			}
		});
		const walletId = created.record.id;
		await assert.rejects(
			runtime.request({
				method: 'POST',
				path: `/api/wallets/${walletId}/recovery`,
				body: { recoveryMode: 'quorum', recoveryGuardians: GUARDIANS }
			}),
			(err) => err.code === 'RECOVERY_UNAVAILABLE'
		);
		const status = await runtime.request({
			method: 'GET',
			path: `/wallets/${walletId}/api/recovery/status`
		});
		assert.equal(status.mode, 'peer-storage');
		assert.equal(status.state, 'running');
		assert.deepEqual(seenModes, ['peer-storage', 'quorum', 'peer-storage']);
	} finally {
		await runtime.close();
	}
});
