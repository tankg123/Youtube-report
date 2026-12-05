// SHA-256 of a document, in the browser and in Node, with and without WebCrypto.
//
//   sha256Hex(bytes, options)   -> 64 lower-case hexadecimal characters
//   createSha256()              -> { update(bytes), digest() }: the pure JavaScript hash, fed in pieces
//   bytesToHex(bytes)
//
// Why a pure JavaScript fall-back: the owner reaches the development server over plain http on the LAN, and a
// page that is not a secure context has no crypto.subtle. WebCrypto is used whenever it exists (it is faster
// and does not block the page); the fall-back hashes in slices and gives the event loop a turn between them,
// so that a large file does not freeze the page and a cancel (AbortSignal) is seen.
//
// This module imports nothing but ../errors.js: the public verification page can load it without the PDF
// library. tests/pdfEsignEngine.test.mjs compares both ways with node:crypto (empty input, 1, 55, 56, 63, 64,
// 65 bytes, 5 MB).
import { throwIfAborted } from "../errors.js";

const K = Int32Array.of(
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
);

const INITIAL = Int32Array.of(0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19);

/** One 64-byte block of `data` starting at `offset` into `state` (8 words); `w` is scratch space of 64 words. */
function compress(state, w, data, offset) {
  for (let t = 0; t < 16; t += 1) {
    const at = offset + 4 * t;
    w[t] = (data[at] << 24) | (data[at + 1] << 16) | (data[at + 2] << 8) | data[at + 3];
  }
  for (let t = 16; t < 64; t += 1) {
    const x = w[t - 15];
    const y = w[t - 2];
    const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
    const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
    w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
  }
  let a = state[0];
  let b = state[1];
  let c = state[2];
  let d = state[3];
  let e = state[4];
  let f = state[5];
  let g = state[6];
  let h = state[7];
  for (let t = 0; t < 64; t += 1) {
    const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const t1 = (h + s1 + ((e & f) ^ (~e & g)) + K[t] + w[t]) | 0;
    const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
    h = g;
    g = f;
    f = e;
    e = (d + t1) | 0;
    d = c;
    c = b;
    b = a;
    a = (t1 + t2) | 0;
  }
  state[0] = (state[0] + a) | 0;
  state[1] = (state[1] + b) | 0;
  state[2] = (state[2] + c) | 0;
  state[3] = (state[3] + d) | 0;
  state[4] = (state[4] + e) | 0;
  state[5] = (state[5] + f) | 0;
  state[6] = (state[6] + g) | 0;
  state[7] = (state[7] + h) | 0;
}

/** Lower-case hexadecimal of bytes. */
export function bytesToHex(bytes) {
  let out = "";
  for (let index = 0; index < bytes.length; index += 1) out += bytes[index].toString(16).padStart(2, "0");
  return out;
}

/**
 * The pure JavaScript SHA-256, fed in pieces (the whole document is never copied).
 * @returns {{ update(bytes: Uint8Array): void, digest(): Uint8Array }}  digest() may be called once
 */
export function createSha256() {
  const state = Int32Array.from(INITIAL);
  const w = new Int32Array(64);
  const pending = new Uint8Array(64); // the start of a block that is not full yet
  let pendingLength = 0;
  let total = 0; // bytes hashed so far (a double: exact far beyond any file a browser can hold)
  let done = false;

  function update(bytes) {
    if (done) throw new Error("sha256: digest() was already called");
    let offset = 0;
    const length = bytes.length;
    total += length;
    if (pendingLength > 0) {
      const take = Math.min(64 - pendingLength, length);
      pending.set(bytes.subarray(0, take), pendingLength);
      pendingLength += take;
      offset = take;
      if (pendingLength < 64) return;
      compress(state, w, pending, 0);
      pendingLength = 0;
    }
    for (; offset + 64 <= length; offset += 64) compress(state, w, bytes, offset);
    if (offset < length) {
      pending.set(bytes.subarray(offset), 0);
      pendingLength = length - offset;
    }
  }

  function digest() {
    if (done) throw new Error("sha256: digest() was already called");
    done = true;
    // 0x80, zeros, then the length in bits as a 64-bit big-endian number at the end of the last block
    const tail = new Uint8Array(pendingLength < 56 ? 64 : 128);
    tail.set(pending.subarray(0, pendingLength));
    tail[pendingLength] = 0x80;
    const bits = total * 8;
    const high = Math.floor(bits / 4294967296);
    const low = bits >>> 0;
    const end = tail.length;
    tail[end - 8] = high >>> 24;
    tail[end - 7] = (high >>> 16) & 0xff;
    tail[end - 6] = (high >>> 8) & 0xff;
    tail[end - 5] = high & 0xff;
    tail[end - 4] = low >>> 24;
    tail[end - 3] = (low >>> 16) & 0xff;
    tail[end - 2] = (low >>> 8) & 0xff;
    tail[end - 1] = low & 0xff;
    for (let offset = 0; offset < end; offset += 64) compress(state, w, tail, offset);
    const out = new Uint8Array(32);
    for (let index = 0; index < 8; index += 1) {
      const word = state[index];
      out[4 * index] = word >>> 24;
      out[4 * index + 1] = (word >>> 16) & 0xff;
      out[4 * index + 2] = (word >>> 8) & 0xff;
      out[4 * index + 3] = word & 0xff;
    }
    return out;
  }

  return { update, digest };
}

const SLICE = 1 << 20; // 1 MB per turn of the event loop: about 5 to 10 ms of hashing
const nextTurn = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The pure JavaScript hash of a whole document, in slices, with a turn of the event loop between them. */
export async function sha256Js(bytes, { signal } = {}) {
  const hash = createSha256();
  for (let offset = 0; offset < bytes.length; offset += SLICE) {
    throwIfAborted(signal);
    hash.update(bytes.subarray(offset, Math.min(bytes.length, offset + SLICE)));
    if (offset + SLICE < bytes.length) await nextTurn();
  }
  throwIfAborted(signal);
  return hash.digest();
}

/** The WebCrypto of this page, or null (a page that is not a secure context has none). */
function platformSubtle() {
  try {
    const subtle = globalThis.crypto?.subtle;
    return subtle && typeof subtle.digest === "function" ? subtle : null;
  } catch {
    return null;
  }
}

/**
 * SHA-256 of `bytes` as 64 lower-case hexadecimal characters.
 * @param {Uint8Array} bytes  only read
 * @param {{ signal?: AbortSignal, subtle?: object | null }} [options]  subtle: the WebCrypto to use; null forces the
 *        pure JavaScript hash (tests); absent = the platform's when it has one. When WebCrypto refuses (a browser
 *        that cannot digest so many bytes at once), the pure JavaScript hash takes over.
 * @returns {Promise<string>}
 */
export async function sha256Hex(bytes, { signal, subtle } = {}) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError("sha256Hex: a Uint8Array is expected");
  throwIfAborted(signal);
  const crypto = subtle === undefined ? platformSubtle() : subtle;
  if (crypto) {
    let digest;
    try {
      digest = new Uint8Array(await crypto.digest("SHA-256", bytes));
    } catch {
      digest = null; // fall through to the pure JavaScript hash
    }
    throwIfAborted(signal);
    if (digest && digest.length === 32) return bytesToHex(digest);
  }
  return bytesToHex(await sha256Js(bytes, { signal }));
}
