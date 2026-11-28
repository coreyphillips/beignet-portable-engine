const esbuild = require('esbuild');
const path = require('node:path');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { transformSync } = require('@babel/core');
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
	http: 'unsupported',
	os: 'unsupported',
	zlib: 'zlib',
	'better-sqlite3': 'better-sqlite3'
};
for (const k in aliases)
	aliases[k] = path.resolve('portable', aliases[k] + '.ts');
aliases.path = require.resolve('path-browserify');
aliases.stream = require.resolve('stream-browserify');
// `https` resolves per importer: the Rapid Gossip Sync download gets a
// fetch-backed get (portable/rgs-https.ts), and every other importer keeps
// the explicit failure, so no other HTTPS client is quietly switched on.
const RGS_IMPORTER = path.resolve('src/lightning/gossip/rapid-sync.ts');
const httpsPerImporter = {
	name: 'https-per-importer',
	setup(build) {
		build.onResolve({ filter: /(?:^|\/)iroh-node$/ }, () => ({ path: path.resolve('portable/iroh-node.ts') }));
		build.onResolve({ filter: /^https$/ }, (args) => ({
			path: path.resolve(
				'portable',
				path.resolve(args.importer) === RGS_IMPORTER
					? 'rgs-https.ts'
					: 'unsupported.ts'
			)
		}));
	}
};
// A Worklets runtime has no module loader. Place the calculator and its
// dependencies inside a single worklet so the host only transfers its input.
async function buildSpliceOutWorker() {
	const bundle = await esbuild.build({
		stdin: {
			contents: "export { calculateSpliceOutQuote } from './src/lightning/channel/splice-out-quote';",
			resolveDir: process.cwd()
		},
		bundle: true,
		platform: 'browser',
		format: 'iife',
		globalName: 'quoteKernel',
		target: 'es2020',
		minify: true,
		alias: { crypto: aliases.crypto },
		inject: ['portable/quote-globals.ts'],
		define: { global: 'globalThis', process: 'globalThis.process', 'process.env.NODE_ENV': '"production"' },
		write: false
	});
	// Hermes' runtime compiler gives loop-captured bindings a shared slot.
	// This affects the getters in esbuild's CommonJS interop and dependencies
	// that close over a loop variable. Emit a closure for each iteration.
	const kernel = transformSync(bundle.outputFiles[0].text, {
		babelrc: false,
		configFile: false,
		plugins: [require.resolve('@babel/plugin-transform-block-scoping')],
		compact: true
	}).code;
	// Keep curve tables in the worker between reviews and replace them if
	// a fresh bundle loads into that runtime during development.
	const key = '__beignetSpliceOutQuote_' + createHash('sha256').update(kernel).digest('hex').slice(0, 16);
	fs.writeFileSync('dist/splice-out-quote.js', `function calculateSpliceOutQuote(snapshot) {
	'worklet';
	if (!globalThis.${key}) {
		${kernel}
		globalThis.${key} = quoteKernel.calculateSpliceOutQuote;
	}
	return globalThis.${key}(snapshot);
}
exports.calculateSpliceOutQuote = calculateSpliceOutQuote;
`);
}
(async () => {
	fs.mkdirSync('dist', { recursive: true });
	await buildSpliceOutWorker();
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
