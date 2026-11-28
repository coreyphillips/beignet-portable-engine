import { Buffer } from 'buffer';

// Hermes may return a plain Uint8Array from inherited subarray(), ignoring
// Buffer's species. Beignet needs Node's zero-copy Buffer view semantics.
const byteSubarray = Uint8Array.prototype.subarray;
Buffer.prototype.subarray = function (start?: number, end?: number) {
	const view = byteSubarray.call(this, start, end);
	Object.setPrototypeOf(view, Buffer.prototype);
	return view as Buffer;
};
export { Buffer };
