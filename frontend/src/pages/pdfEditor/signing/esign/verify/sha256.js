// SHA-256 for the verification, in pieces: the fingerprint of a file that may be 100 MB, computed on the main
// thread without freezing the page, with progress, cancellable, and also WITHOUT a secure context (plain http
// on the LAN has no crypto.subtle: then a pure JavaScript SHA-256 runs over the file piece by piece and yields
// to the browser between the pieces).
//
//   createSha256()                              -> { update(bytes), digestHex() }   incremental, pure JavaScript
//   sha256HexChunked(bytes, options)            -> Promise<64 lower-case hex>       a Uint8Array in memory
//   sha256HexOfBlob(blob, options)              -> Promise<64 lower-case hex>       a File / Blob, read in pieces
//   options: { signal, onProgress(fraction 0..1), subtle (default crypto.subtle when the context is secure;
//             null forces the JavaScript path), chunkSize, yieldToBrowser }
//
// With WebCrypto the digest itself runs off the main thread (one call: WebCrypto has no incremental digest);
// files above SUBTLE_MAX_BYTES take the incremental path so that no second copy of a huge file is held.
// Cancelled work rejects with an Error whose name is "AbortError". No user text here: this module is
// imported by node tests too.

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01,
  0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
  0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08,
  0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

export const DEFAULT_CHUNK_BYTES = 4 * 1024 * 1024;
/** Above this size a file is hashed incrementally even where WebCrypto exists (no second copy in memory). */
export const SUBTLE_MAX_BYTES = 256 * 1024 * 1024;

/** An incremental SHA-256 (FIPS 180-4). */
export function createSha256() {
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const block = new Uint8Array(64);
  let buffered = 0;
  let length = 0; // bytes; a Number is exact far beyond any file a browser can hold
  let finished = false;

  const compress = (data, offset) => {
    for (let i = 0; i < 16; i += 1) {
      const p = offset + i * 4;
      w[i] = (data[p] << 24) | (data[p + 1] << 16) | (data[p + 2] << 8) | data[p + 3];
    }
    for (let i = 16; i < 64; i += 1) {
      const x = w[i - 15];
      const y = w[i - 2];
      const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let a = h[0];
    let b = h[1];
    let c = h[2];
    let d = h[3];
    let e = h[4];
    let f = h[5];
    let g = h[6];
    let hh = h[7];
    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[i] + w[i]) | 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) | 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    h[0] = (h[0] + a) | 0;
    h[1] = (h[1] + b) | 0;
    h[2] = (h[2] + c) | 0;
    h[3] = (h[3] + d) | 0;
    h[4] = (h[4] + e) | 0;
    h[5] = (h[5] + f) | 0;
    h[6] = (h[6] + g) | 0;
    h[7] = (h[7] + hh) | 0;
  };

  return {
    update(bytes) {
      if (finished) throw new Error("sha256: update after digest");
      if (!(bytes instanceof Uint8Array)) throw new TypeError("sha256: bytes must be a Uint8Array");
      let offset = 0;
      length += bytes.length;
      if (buffered) {
        const take = Math.min(64 - buffered, bytes.length);
        block.set(bytes.subarray(0, take), buffered);
        buffered += take;
        offset = take;
        if (buffered < 64) return this;
        compress(block, 0);
        buffered = 0;
      }
      for (; offset + 64 <= bytes.length; offset += 64) compress(bytes, offset);
      if (offset < bytes.length) {
        block.set(bytes.subarray(offset), 0);
        buffered = bytes.length - offset;
      }
      return this;
    },
    digestHex() {
      if (finished) throw new Error("sha256: digest twice");
      finished = true;
      const bits = length * 8;
      block[buffered] = 0x80;
      block.fill(0, buffered + 1);
      if (buffered + 1 > 56) {
        compress(block, 0);
        block.fill(0);
      }
      const high = Math.floor(bits / 0x100000000);
      const low = bits >>> 0;
      block[56] = high >>> 24;
      block[57] = (high >>> 16) & 0xff;
      block[58] = (high >>> 8) & 0xff;
      block[59] = high & 0xff;
      block[60] = low >>> 24;
      block[61] = (low >>> 16) & 0xff;
      block[62] = (low >>> 8) & 0xff;
      block[63] = low & 0xff;
      compress(block, 0);
      let hex = "";
      for (let i = 0; i < 8; i += 1) hex += (h[i] >>> 0).toString(16).padStart(8, "0");
      return hex;
    }
  };
}

const abortError = () => {
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
};

const throwIfAborted = (signal) => {
  if (signal?.aborted) throw abortError();
};

/** Gives the browser a turn (input, painting) between two pieces of work. */
export function yieldToBrowser() {
  if (typeof MessageChannel === "function") {
    return new Promise((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        resolve();
      };
      channel.port2.postMessage(null);
    });
  }
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** WebCrypto's digest, when the page has it (a secure context), else null. */
export function defaultSubtle() {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== "function") return null;
  if (globalThis.isSecureContext === false) return null;
  return subtle;
}

const toHex = (buffer) => {
  const bytes = new Uint8Array(buffer);
  let hex = "";
  for (let i = 0; i < bytes.length; i += 1) hex += bytes[i].toString(16).padStart(2, "0");
  return hex;
};

const readOptions = (options = {}) => ({
  signal: options.signal || null,
  onProgress: typeof options.onProgress === "function" ? options.onProgress : () => {},
  subtle: options.subtle === undefined ? defaultSubtle() : options.subtle,
  chunkSize: Number.isInteger(options.chunkSize) && options.chunkSize > 0 ? options.chunkSize : DEFAULT_CHUNK_BYTES,
  pause: typeof options.yieldToBrowser === "function" ? options.yieldToBrowser : yieldToBrowser
});

/**
 * SHA-256 of bytes in memory, without freezing the page.
 * @param {Uint8Array} bytes   only read
 * @returns {Promise<string>}
 */
export async function sha256HexChunked(bytes, options) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError("sha256HexChunked: bytes must be a Uint8Array");
  const { signal, onProgress, subtle, chunkSize, pause } = readOptions(options);
  throwIfAborted(signal);
  if (subtle && bytes.length <= SUBTLE_MAX_BYTES) {
    // a copy: WebCrypto must not see the caller's array change under it, and some callers hand a view
    const digest = await subtle.digest("SHA-256", bytes.slice());
    throwIfAborted(signal);
    onProgress(1);
    return toHex(digest);
  }
  const hash = createSha256();
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    hash.update(bytes.subarray(offset, Math.min(bytes.length, offset + chunkSize)));
    onProgress(Math.min(1, (offset + chunkSize) / bytes.length));
    await pause();
    throwIfAborted(signal);
  }
  onProgress(1);
  return hash.digestHex();
}

const readPiece = async (blob, start, end) => {
  const piece = blob.slice(start, end);
  return new Uint8Array(await piece.arrayBuffer());
};

/**
 * SHA-256 of a File or Blob, read in pieces (the reading is the slow part of a large file: progress follows it).
 * @param {Blob} blob
 * @returns {Promise<string>}
 */
export async function sha256HexOfBlob(blob, options) {
  if (!blob || typeof blob.slice !== "function" || typeof blob.size !== "number") throw new TypeError("sha256HexOfBlob: a Blob is needed");
  const { signal, onProgress, subtle, chunkSize, pause } = readOptions(options);
  throwIfAborted(signal);
  const size = blob.size;
  onProgress(0);
  if (subtle && size <= SUBTLE_MAX_BYTES) {
    const all = new Uint8Array(size);
    for (let offset = 0; offset < size; offset += chunkSize) {
      const piece = await readPiece(blob, offset, Math.min(size, offset + chunkSize));
      throwIfAborted(signal);
      all.set(piece, offset);
      // the digest is the last step: reading counts for 90 %
      onProgress(Math.min(0.9, (0.9 * (offset + piece.length)) / size));
    }
    const digest = await subtle.digest("SHA-256", all);
    throwIfAborted(signal);
    onProgress(1);
    return toHex(digest);
  }
  const hash = createSha256();
  for (let offset = 0; offset < size; offset += chunkSize) {
    const piece = await readPiece(blob, offset, Math.min(size, offset + chunkSize));
    throwIfAborted(signal);
    hash.update(piece);
    onProgress(Math.min(1, (offset + piece.length) / size));
    await pause();
    throwIfAborted(signal);
  }
  onProgress(1);
  return hash.digestHex();
}

/** true for the rejection of cancelled work. */
export const isAbortError = (error) => error?.name === "AbortError";
