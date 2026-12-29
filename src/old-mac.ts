// Functions that WebKit has only since macOS 14.4. PDF.js needs them, and its build for older systems does not bring them.
// This must be the first import of the page and of the PDF worker.
Promise.withResolvers ??= function <T>() {
  let resolve!: (value: T | PromiseLike<T>) => void, reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((ok, no) => ([resolve, reject] = [ok, no]));
  return { promise, resolve, reject };
};
AbortSignal.any ??= (signals: Iterable<AbortSignal>) => {
  const all = new AbortController();
  for (const s of signals) {
    if (s.aborted) {
      all.abort(s.reason);
      break;
    }
    s.addEventListener("abort", () => all.abort(s.reason), { once: true, signal: all.signal });
  }
  return all.signal;
};
// A copy in place of a move: the caller does not use the old buffer again.
ArrayBuffer.prototype.transferToFixedLength ??= function (this: ArrayBuffer, size = this.byteLength) {
  const next = new ArrayBuffer(size);
  new Uint8Array(next).set(new Uint8Array(this, 0, Math.min(size, this.byteLength)));
  return next;
};
ArrayBuffer.prototype.transfer ??= ArrayBuffer.prototype.transferToFixedLength;
export {};
