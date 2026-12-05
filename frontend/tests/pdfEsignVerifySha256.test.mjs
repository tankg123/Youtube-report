// The SHA-256 of the verification in pieces (signing/esign/verify/sha256.js): the pure JavaScript path (no
// secure context) against node:crypto for every length around the block edges and for random pieces; the
// WebCrypto path; progress; cancellation; a Blob read in pieces.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { createSha256, isAbortError, sha256HexChunked, sha256HexOfBlob } from "../src/pages/pdfEditor/signing/esign/verify/sha256.js";

const nodeHex = (bytes) => createHash("sha256").update(bytes).digest("hex");
const bytesOf = (length, seed = 1) => {
  const out = new Uint8Array(length);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < length; i += 1) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    out[i] = x & 0xff;
  }
  return out;
};
const noPause = () => Promise.resolve();

test("known answers", () => {
  const hex = (text) => createSha256().update(Uint8Array.from(text, (c) => c.charCodeAt(0))).digestHex();
  assert.equal(hex(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"), "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
});

test("every length from 0 to 300 bytes, in one piece and byte by byte", () => {
  for (let length = 0; length <= 300; length += 1) {
    const bytes = bytesOf(length, length + 7);
    assert.equal(createSha256().update(bytes).digestHex(), nodeHex(bytes), `length ${length}`);
    const hash = createSha256();
    for (let i = 0; i < length; i += 1) hash.update(bytes.subarray(i, i + 1));
    assert.equal(hash.digestHex(), nodeHex(bytes), `byte by byte, length ${length}`);
  }
});

test("random pieces of a 1 MB buffer", () => {
  const bytes = bytesOf(1024 * 1024 + 13, 99);
  const expected = nodeHex(bytes);
  for (let round = 0; round < 5; round += 1) {
    const hash = createSha256();
    let offset = 0;
    let x = round + 3;
    while (offset < bytes.length) {
      x = (x * 1103515245 + 12345) >>> 0;
      const size = 1 + (x % 70000);
      hash.update(bytes.subarray(offset, offset + size));
      offset += size;
    }
    assert.equal(hash.digestHex(), expected);
  }
});

test("sha256HexChunked without WebCrypto: in pieces, with progress, the same digest", async () => {
  const bytes = bytesOf(5 * 1024 * 1024 + 1, 5);
  const progress = [];
  const pauses = [];
  const hex = await sha256HexChunked(bytes, { subtle: null, chunkSize: 1024 * 1024, onProgress: (value) => progress.push(value), yieldToBrowser: () => (pauses.push(1), Promise.resolve()) });
  assert.equal(hex, nodeHex(bytes));
  assert.equal(pauses.length, 6, "the page gets a turn after every piece");
  assert.equal(progress.at(-1), 1);
  for (let i = 1; i < progress.length; i += 1) assert.ok(progress[i] >= progress[i - 1]);
});

test("sha256HexChunked with WebCrypto, and the input is not changed", async () => {
  const bytes = bytesOf(70000, 11);
  const before = nodeHex(bytes);
  assert.equal(await sha256HexChunked(bytes, { subtle: webcrypto.subtle }), before);
  assert.equal(nodeHex(bytes), before);
  assert.equal(await sha256HexChunked(new Uint8Array(0), { subtle: null }), nodeHex(new Uint8Array(0)));
});

test("cancelled: rejects with an AbortError", async () => {
  const controller = new AbortController();
  const bytes = bytesOf(4 * 1024 * 1024, 2);
  const promise = sha256HexChunked(bytes, { subtle: null, chunkSize: 1024 * 1024, signal: controller.signal, yieldToBrowser: () => (controller.abort(), Promise.resolve()) });
  await assert.rejects(promise, (error) => isAbortError(error));
  controller.abort();
  await assert.rejects(sha256HexChunked(bytes, { signal: controller.signal, subtle: null }), (error) => isAbortError(error));
});

test("a Blob read in pieces, both paths", async () => {
  const bytes = bytesOf(3 * 1024 * 1024 + 5, 8);
  const blob = new Blob([bytes]);
  const progress = [];
  assert.equal(await sha256HexOfBlob(blob, { subtle: null, chunkSize: 512 * 1024, onProgress: (value) => progress.push(value), yieldToBrowser: noPause }), nodeHex(bytes));
  assert.equal(progress[0], 0);
  assert.equal(progress.at(-1), 1);
  assert.ok(progress.length >= 8);
  const subtleProgress = [];
  assert.equal(await sha256HexOfBlob(blob, { subtle: webcrypto.subtle, chunkSize: 1024 * 1024, onProgress: (value) => subtleProgress.push(value) }), nodeHex(bytes));
  assert.ok(subtleProgress.some((value) => value > 0 && value < 1), "reading reports progress before the digest");
  assert.equal(subtleProgress.at(-1), 1);
  assert.equal(await sha256HexOfBlob(new Blob([]), { subtle: null }), nodeHex(new Uint8Array(0)));
  await assert.rejects(sha256HexOfBlob("x"), TypeError);
});

test("a 100 MB file without WebCrypto never blocks for long", async (context) => {
  // what the public page does over plain http: the longest stretch without a turn for the browser stays short
  const size = 100 * 1024 * 1024;
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i += 4096) bytes[i] = i & 0xff;
  let last = performance.now();
  let longest = 0;
  const started = performance.now();
  const hex = await sha256HexChunked(bytes, {
    subtle: null,
    yieldToBrowser: () => {
      const now = performance.now();
      longest = Math.max(longest, now - last);
      return new Promise((resolve) => setTimeout(() => {
        last = performance.now();
        resolve();
      }, 0));
    }
  });
  assert.equal(hex, nodeHex(bytes));
  const total = performance.now() - started;
  context.diagnostic(`100 MB: ${Math.round(total)} ms in all, longest piece ${Math.round(longest)} ms`);
  assert.ok(longest < 250, `the longest piece took ${Math.round(longest)} ms`);
});
