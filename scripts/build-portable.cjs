const esbuild = require('esbuild');
const path = require('node:path');
const fs = require('node:fs');
// The portable bundle reports the upstream Beignet release it was cut from.
// Recorded once in package.json so /api/config cannot drift from the source.
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
const engineVersion = `${pkg.upstreamVersion}-portable`;
const aliases = {
	crypto: 'crypto',
	fs: 'fs',
	net: 'net',
	tls: 'tls',
	dns: 'unsupported',
	os: 'unsupported',
	util: 'unsupported',
	v8: 'unsupported',
	zlib: 'zlib',
	'better-sqlite3': 'better-sqlite3'
};
for (const k in aliases)
	aliases[k] = path.resolve('portable', aliases[k] + '.ts');
aliases.path = require.resolve('path-browserify');
aliases.stream = require.resolve('stream-browserify');
// `http` and `https` resolve per importer: Rapid Gossip Sync gets the
// fetch-backed GET shim (portable/rgs-https.ts), the Recovery Protocol
// guardian client gets the fetch-backed request shim (portable/guardian-http.ts),
// and every other importer keeps the explicit failure.
const RGS_IMPORTER = path.resolve('src/lightning/gossip/rapid-sync.ts');
const GUARDIAN_IMPORTER = path.resolve('src/lightning/recovery/guardian-client.ts');
const httpsPerImporter = {
	name: 'https-per-importer',
	setup(build) {
		build.onResolve({ filter: /(?:^|\/)iroh-node$/ }, () => ({ path: path.resolve('portable/iroh-node.ts') }));
		build.onResolve({ filter: /^https?$/ }, (args) => {
			const importer = path.resolve(args.importer);
			if (args.path === 'https' && importer === RGS_IMPORTER) {
				return { path: path.resolve('portable', 'rgs-https.ts') };
			}
			if (importer === GUARDIAN_IMPORTER) {
				return { path: path.resolve('portable', 'guardian-http.ts') };
			}
			return { path: path.resolve('portable', 'unsupported.ts') };
		});
	}
};
(async () => {
	fs.mkdirSync('dist', { recursive: true });
	for (const format of ['esm', 'cjs'])
		await esbuild
			.build({
				entryPoints: ['portable/runtime.ts'],
				bundle: true,
				platform: 'browser',
				format,
				target: 'es2020',
				outfile: `dist/portable.${format === 'esm' ? 'mjs' : 'cjs'}`,
				alias: aliases,
				plugins: [httpsPerImporter],
				inject: ['portable/globals.ts'],
				define: {
					'process.env.NODE_ENV': '"production"',
					__BEIGNET_ENGINE_VERSION__: JSON.stringify(engineVersion)
				},
				metafile: true
			})
			.then((r) =>
				fs.writeFileSync('dist/meta.json', JSON.stringify(r.metafile))
			);
	for (const format of ['esm', 'cjs'])
		await esbuild.build({
			entryPoints: ['portable/sqljs.ts'],
			bundle: true,
			platform: 'browser',
			format,
			target: 'es2020',
			outfile: `dist/sqljs.${format === 'esm' ? 'mjs' : 'cjs'}`,
			external: ['sql.js']
		});
	for (const format of ['cjs'])
		await esbuild.build({
			entryPoints: ['portable/crypto.ts'],
			bundle: true,
			platform: 'browser',
			format,
			target: 'es2020',
			outfile: 'dist/crypto-test.cjs'
		});
	await esbuild.build({
		entryPoints: ['portable/receipts.ts'], bundle: true, platform: 'node',
		format: 'cjs', target: 'es2020', outfile: 'dist/receipts.cjs'
	});
	await esbuild.build({entryPoints:['portable/receive-requests.ts'],bundle:true,platform:'node',format:'cjs',
		target:'es2020',outfile:'dist/receive-requests.cjs'});
})();
