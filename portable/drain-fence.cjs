'use strict';

/** Count admitted wallet mutations synchronously, before their first await. */
function drainFence({ active, failure }) {
	let pending = 0;
	const requireUndrained = () => {
		if (active()) failure('DRAIN_IN_PROGRESS', 'Wait for the wallet drain transactions to be sent before changing this wallet', 409);
	};
	return {
		pending: () => pending,
		async run(input, execute) {
			const method = String(input.method ?? 'GET').toUpperCase();
			const path = String(input.path ?? '').split('?')[0];
			const control = /^\/wallets\/[^/]+\/api\/drain\/(quote|send|cancel)$/.test(path) ||
				/^\/api\/wallets\/[^/]+\/(start|stop)$/.test(path);
			// Offline receive quoting can reserve capacity, despite using GET.
			const guarded = !control && (method !== 'GET' || /^\/wallets\/[^/]+\/api\/receive\/quote$/.test(path));
			if (guarded) requireUndrained();
			// A splice-out review only prices public state. A pending worker
			// must leave drains free to start, and a new drain supersedes its result.
			const spliceReview = method === 'POST' && input.body?.direction === 'out' &&
				/^\/wallets\/[^/]+\/api\/channel\/splice-quote$/.test(path);
			const mutation = guarded && !spliceReview;
			if (mutation) pending++;
			try {
				const result = await execute(input);
				if (spliceReview) requireUndrained();
				return result;
			} finally {
				if (mutation) pending--;
			}
		}
	};
}

module.exports = { drainFence };
