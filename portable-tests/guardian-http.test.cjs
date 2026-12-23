const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');
const path = require('node:path');

const output = buildSync({
	entryPoints: [path.join(__dirname, '../portable/guardian-http.ts')],
	bundle: true,
	platform: 'node',
	format: 'cjs',
	write: false
}).outputFiles[0].text;
const shim = { exports: {} };
new Function('module', 'exports', 'require', output)(shim, shim.exports, require);
const guardianHttp = shim.exports;

function sendRequest(url, options, body, timeoutMs = 5000) {
	return new Promise((resolve, reject) => {
		const req = guardianHttp.request(new URL(url), options, (res) => {
			const chunks = [];
			res.on('data', (chunk) => chunks.push(chunk));
			res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
			res.on('error', reject);
		});
		req.setTimeout(timeoutMs, () => {
			req.destroy(new Error('guardian request timed out'));
		});
		req.on('error', reject);
		if (body) req.write(body);
		req.end();
	});
}

function withFetch(fake, run) {
	const original = globalThis.fetch;
	globalThis.fetch = fake;
	return run().finally(() => {
		globalThis.fetch = original;
	});
}

test('guardian HTTP shim sends binary POST protobuf payloads with headers and returns Buffer body', () =>
	withFetch(
		async (url, init) => {
			assert.equal(url, 'https://guardian.example/v1/recovery/put_state');
			assert.equal(init.method, 'POST');
			assert.equal(init.headers.Authorization, 'Bearer secret-token');
			assert.deepEqual([...Buffer.from(init.body)], [1, 2, 3, 4]);
			return new Response(new Uint8Array([9, 8, 7]), { status: 200 });
		},
		async () => {
			const res = await sendRequest(
				'https://guardian.example/v1/recovery/put_state',
				{
					method: 'POST',
					headers: {
						'Content-Type': 'application/x-protobuf',
						Authorization: 'Bearer secret-token'
					}
				},
				Buffer.from([1, 2, 3, 4])
			);
			assert.equal(res.status, 200);
			assert.ok(Buffer.isBuffer(res.body));
			assert.deepEqual([...res.body], [9, 8, 7]);
		}
	));

test('guardian HTTP shim forwards non-200 status codes without swallowing body', () =>
	withFetch(
		async () => new Response(new Uint8Array([42]), { status: 401 }),
		async () => {
			const res = await sendRequest(
				'https://guardian.example/v1/recovery/info',
				{ method: 'GET', headers: {} }
			);
			assert.equal(res.status, 401);
			assert.deepEqual([...res.body], [42]);
		}
	));

test('guardian HTTP shim aborts on timeout and refuses server helpers', async () => {
	await withFetch(
		(_url, { signal }) =>
			new Promise((_resolve, reject) => {
				signal.addEventListener('abort', () => reject(new Error('aborted')));
			}),
		() =>
			assert.rejects(
				sendRequest('https://guardian.example/v1/recovery/info', { method: 'GET', headers: {} }, undefined, 20),
				/timed out/
			)
	);
	assert.throws(() => guardianHttp.get('https://x'), /unavailable in an embedded wallet/);
	assert.throws(() => guardianHttp.createServer(), /unavailable in an embedded wallet/);
});
