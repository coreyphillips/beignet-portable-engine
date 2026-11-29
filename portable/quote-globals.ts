import { Buffer } from './hermes-buffer';
export { Buffer };

// The worker does not inherit text encoding globals from the host runtime.
// The hash library uses only the UTF-8 forms of these two operations.
export class TextEncoder {
	encode(value: string): Uint8Array { return Buffer.from(value, 'utf8'); }
}
export class TextDecoder {
	decode(value: Uint8Array): string { return Buffer.from(value).toString('utf8'); }
}
