import { EventEmitter } from 'events';
import { Buffer } from 'buffer';

/**
 * Fetch-backed HTTP/HTTPS request shim scoped exclusively to
 * src/lightning/recovery/guardian-client.ts (scripts/build-portable.cjs).
 * Every other http/https import in the bundle stays mapped to
 * portable/unsupported.ts (except Rapid Gossip Sync on portable/rgs-https.ts).
 *
 * Implements the narrow slice of Node's http.request / https.request used by
 * nodeGuardianTransport: method, headers, write/end binary body, setTimeout,
 * destroy, response statusCode, and data/end/error events.
 */
class GuardianResponse extends EventEmitter {
	statusCode = 0;
	resume(): void {}
}

class GuardianRequest extends EventEmitter {
	readonly controller = new AbortController();
	private readonly chunks: Buffer[] = [];
	private timer: ReturnType<typeof setTimeout> | null = null;
	private finished = false;
	private started = false;
	private readonly url: string;
	private readonly method: string;
	private readonly headers: Record<string, string>;
	private readonly onResponse: (res: GuardianResponse) => void;

	constructor(
		url: string | URL,
		options: { method?: string; headers?: Record<string, string> } | undefined,
		onResponse: (res: GuardianResponse) => void
	) {
		super();
		this.url = typeof url === 'string' ? url : url.toString();
		this.method = (options?.method || 'GET').toUpperCase();
		this.headers = { ...(options?.headers || {}) };
		this.onResponse = onResponse;
	}

	write(chunk: Uint8Array | Buffer | string): boolean {
		if (this.finished || this.started) return false;
		this.chunks.push(
			typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk)
		);
		return true;
	}

	setTimeout(ms: number, onTimeout: () => void): this {
		this.clearTimer();
		if (ms > 0) this.timer = setTimeout(onTimeout, ms);
		return this;
	}

	destroy(error?: Error): void {
		if (this.finished) return;
		this.finish();
		this.controller.abort();
		if (error) this.emit('error', error);
	}

	end(chunk?: Uint8Array | Buffer | string): this {
		if (chunk !== undefined) this.write(chunk);
		if (this.finished || this.started) return this;
		this.started = true;
		const body =
			this.method === 'GET' || this.method === 'HEAD'
				? undefined
				: this.chunks.length > 0
				? Buffer.concat(this.chunks)
				: undefined;
		Promise.resolve()
			.then(async () => {
				const init: RequestInit = {
					method: this.method,
					headers: this.headers,
					signal: this.controller.signal,
					...(body !== undefined ? { body: new Uint8Array(body) } : {})
				};
				const answer = await fetch(this.url, init);
				if (this.finished) return;
				const res = new GuardianResponse();
				res.statusCode = answer.status;
				this.onResponse(res);
				const bytes = Buffer.from(await answer.arrayBuffer());
				if (!this.finish()) return;
				if (bytes.length > 0) res.emit('data', bytes);
				res.emit('end');
			})
			.catch((error) => {
				if (!this.finish()) return;
				this.emit(
					'error',
					error instanceof Error ? error : new Error(String(error))
				);
			});
		return this;
	}

	finish(): boolean {
		if (this.finished) return false;
		this.finished = true;
		this.clearTimer();
		return true;
	}

	private clearTimer(): void {
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
	}
}

export function request(
	url: string | URL,
	options: { method?: string; headers?: Record<string, string> },
	onResponse: (res: GuardianResponse) => void
): GuardianRequest {
	return new GuardianRequest(url, options, onResponse);
}

const unavailable = () => {
	throw new Error('This server-side service is unavailable in an embedded wallet');
};

export const get = unavailable;
export const createServer = unavailable;
export default { request, get, createServer };
