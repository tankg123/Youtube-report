// The look at the bytes of a file for its document ID WITHOUT the PDF library (signing/esign/verify/docId.js
// scanEsignMarkers / findEsignMarkers; BRIEF-ROUND2 D8): what it must keep finding (the marker in clear, inside a
// Flate object stream as the editor's engine writes it, several markers, a file signed twice), what it cannot see
// by design, and that it never runs away: it searches bytes in pieces, pauses between them, and stops quietly
// with what it has when its budget (all inflated bytes together, its own working time; round 3: and a bound on the
// elapsed time, pauses included) is spent.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import zlib from "node:zlib";
import { SCAN_BUDGET, findEsignMarkers, scanEsignMarkers } from "../src/pages/pdfEditor/signing/esign/verify/docId.js";
import { pdfLib } from "../src/pages/pdfEditor/engine/lib.js";
import { writeMarker } from "../src/pages/pdfEditor/engine/esign/marker.js";
import { applyEsign } from "../src/pages/pdfEditor/engine/esign/index.js";
import { loadFont } from "./helpers/pdfTestKit.mjs";
import { DOC_ID, DOC_ID_2, exportedPdf, makeSpec } from "./helpers/pdfEsignKit.mjs";

const ID_A = "DOC-11111-22222-33333-44444";
const ID_B = "DOC-AAAAA-BBBBB-CCCCC-DDDDD";
const ID_C = "SIGN-7K2QX-M9D4R-T3B8N-W5H6P";
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** A distinct, valid document ID for a number below 1024. */
const idOf = (n) => `DOC-ZZZZZ-ZZZZZ-ZZZZZ-ZZZ${CROCKFORD[(n >> 5) & 31]}${CROCKFORD[n & 31]}`;

const ascii = (text) => Uint8Array.from(text, (char) => char.charCodeAt(0) & 0xff);
const concat = (...parts) => {
  const all = parts.map((part) => (typeof part === "string" ? ascii(part) : part));
  const out = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of all) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};
const contains = (bytes, text) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).includes(text, 0, "latin1");

/**
 * A file of object streams as the look sees it (not a complete PDF: the look reads no cross-reference table).
 * streams: [{ content (string | bytes), filter: "flate" (default) | "none" | "hex+flate" | "lzw", length?: "ref" }]
 */
function fileOf(streams, { clear = "", trailer = "trailer << /Info 1 0 R >>" } = {}) {
  const parts = ["%PDF-1.7\n%\xe2\xe3\xcf\xd3\n", clear ? `1 0 obj\n${clear}\nendobj\n` : ""];
  streams.forEach((stream, index) => {
    const content = typeof stream.content === "string" ? ascii(stream.content) : stream.content;
    const data = stream.filter === "none" ? content : zlib.deflateSync(content, { level: 9 });
    const filter = { flate: "/Filter /FlateDecode", none: "", "hex+flate": "/Filter [/ASCIIHexDecode /FlateDecode]", lzw: "/Filter /LZWDecode" }[stream.filter || "flate"];
    const length = stream.length === "ref" ? `/Length ${index + 900} 0 R` : `/Length ${data.length}`;
    parts.push(`${index + 10} 0 obj\n<< /Type /ObjStm /N 1 /First 6 ${length} ${filter} >>\nstream\n`, data, "\nendstream\nendobj\n");
  });
  parts.push(`${trailer}\nstartxref\n0\n%%EOF\n`);
  return concat(...parts);
}
const marker = (id) => `<< /ESignDocumentId (${id}) /Producer (x) >>`;

// ---- what it keeps finding ---------------------------------------------------------------------------------------

test("the marker in clear, and in a Flate object stream as the PDF library writes it", async () => {
  assert.deepEqual(await scanEsignMarkers(ascii(`%PDF-1.4\n1 0 obj ${marker(ID_A)} endobj\n%%EOF`)), [ID_A]);
  const doc = await pdfLib.PDFDocument.create();
  doc.addPage([200, 200]);
  writeMarker(doc, ID_B);
  const compressed = await doc.save({ useObjectStreams: true });
  assert.equal(contains(compressed, "ESignDocumentId"), false, "the marker is not in clear: only the object stream holds it");
  assert.deepEqual(await scanEsignMarkers(compressed), [ID_B]);
  assert.deepEqual(await scanEsignMarkers(await doc.save({ useObjectStreams: false })), [ID_B]);
  const plain = await pdfLib.PDFDocument.create();
  plain.addPage([200, 200]);
  assert.deepEqual(await scanEsignMarkers(await plain.save({ useObjectStreams: true })), []);
});

test("files e-signed by the editor's engine: once, and twice (the marker names the last signing)", async () => {
  const b0 = await exportedPdf([{ lines: ["One page"] }]);
  assert.deepEqual(await scanEsignMarkers(b0), []);
  const first = await applyEsign(b0, makeSpec(b0), { fonts: loadFont });
  assert.equal(contains(first.bytes, "ESignDocumentId"), false, "the engine writes the document information into an object stream");
  assert.deepEqual(await scanEsignMarkers(first.bytes), [DOC_ID]);
  const second = await applyEsign(first.bytes, makeSpec(first.bytes, { certificate: { docId: DOC_ID_2, previousDocId: DOC_ID } }), { fonts: loadFont });
  assert.deepEqual(await scanEsignMarkers(second.bytes), [DOC_ID_2]);
  // an incremental update that leaves the first revision in the file: both, in the order of the file
  const update = fileOf([{ content: `3 0 ${marker(DOC_ID_2)}` }]);
  assert.deepEqual(await scanEsignMarkers(concat(first.bytes, update)), [DOC_ID, DOC_ID_2]);
});

test("several markers: in clear first, then the object streams in the order of the file, without duplicates", async () => {
  const bytes = fileOf([{ content: `5 0 ${marker(ID_B)}` }, { content: `6 0 ${marker(ID_A)}` }, { content: `7 0 ${marker(ID_C)}` }, { content: `8 0 ${marker(ID_B)}` }], { clear: marker(ID_A) });
  assert.deepEqual(await scanEsignMarkers(bytes), [ID_A, ID_B, ID_C]);
});

test("a marker cut by the pieces in which an object stream is inflated is still found", async () => {
  // markers around every boundary a decompressor may cut at (16 KiB pieces and their multiples)
  const streams = [];
  let n = 0;
  for (const boundary of [16384, 32768, 65536]) {
    for (const before of [0, 1, 7, 16, 17, 25, 40, 60, 90]) {
      const at = boundary - before;
      const filler = "x".repeat(at);
      streams.push({ content: `${filler}/ESignDocumentId (${idOf(n)})${"y".repeat(2000)}` });
      n += 1;
    }
  }
  const found = await scanEsignMarkers(fileOf(streams));
  assert.deepEqual(found, Array.from({ length: n }, (_, index) => idOf(index)));
});

test("the value as a hex string, and with spaces inside the parentheses", async () => {
  const hex = Buffer.from(ID_C, "latin1").toString("hex").toUpperCase().replace(/(..)/g, "$1 ");
  assert.deepEqual(await scanEsignMarkers(ascii(`1 0 obj << /ESignDocumentId <${hex}> >> endobj`)), [ID_C]);
  assert.deepEqual(await scanEsignMarkers(ascii(`1 0 obj << /ESignDocumentId\r\n(  ${ID_A}\n) >> endobj`)), [ID_A]);
  assert.deepEqual(await scanEsignMarkers(fileOf([{ content: `<</ESignDocumentId<${Buffer.from(ID_B).toString("hex")}>>>` }])), [ID_B]);
});

test("a name the look cannot read a value from is still named: the engine decides (findEsignMarkers)", async () => {
  const reference = await findEsignMarkers(ascii("1 0 obj << /ESignDocumentId 12 0 R >> endobj"));
  assert.deepEqual([reference.ids, reference.named], [[], true]);
  const inStream = await findEsignMarkers(fileOf([{ content: "<< /ESignDocumentId (\xfe\xff\x00D\x00O\x00C) >>" }]));
  assert.deepEqual([inStream.ids, inStream.named], [[], true]);
  const plain = await findEsignMarkers(fileOf([{ content: "<< /Producer (x) >>" }]));
  assert.deepEqual([plain.ids, plain.named, plain.complete], [[], false, true]);
  assert.equal(plain.objectStreams, 1);
});

test("what the look cannot see, by design: #-escapes, other filters, another name", async () => {
  // (BRIEF-ROUND2 D8: such a file counts as one without a marker; leaving a marker out is always possible)
  const escaped = await findEsignMarkers(ascii(`1 0 obj << /ESign#44ocumentId (${ID_A}) >> endobj`));
  assert.deepEqual([escaped.ids, escaped.named], [[], false]);
  const hexThenFlate = await findEsignMarkers(fileOf([{ content: marker(ID_A), filter: "hex+flate" }]));
  assert.deepEqual([hexThenFlate.ids, hexThenFlate.named], [[], false]);
  const lzw = await findEsignMarkers(fileOf([{ content: marker(ID_A), filter: "lzw" }]));
  assert.deepEqual([lzw.ids, lzw.named], [[], false]);
  const longer = await findEsignMarkers(ascii(`1 0 obj << /ESignDocumentIdOld (${ID_A}) >> endobj`));
  assert.deepEqual([longer.ids, longer.named], [[], false]);
  // an object stream in clear is read by the search of the whole file
  assert.deepEqual(await scanEsignMarkers(fileOf([{ content: marker(ID_A), filter: "none" }])), [ID_A]);
  // a /Length that is a reference: the end of the stream is its keyword
  assert.deepEqual(await scanEsignMarkers(fileOf([{ content: marker(ID_B), length: "ref" }])), [ID_B]);
  assert.deepEqual(await scanEsignMarkers(new Uint8Array(0)), []);
  assert.deepEqual(await scanEsignMarkers("not bytes"), []);
});

test("a damaged object stream: what was inflated before the damage is searched, and the rest of the file too", async () => {
  // text that does not compress to nothing (a pseudo-random sequence of letters), the marker at its start
  let seed = 12345;
  const noise = Array.from({ length: 200000 }, () => {
    // xorshift32
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return String.fromCharCode(97 + ((seed >>> 0) % 26));
  }).join("");
  const damaged = fileOf([{ content: `${marker(ID_A)}${noise}` }, { content: marker(ID_B) }]);
  const keyword = Buffer.from(damaged.buffer, damaged.byteOffset, damaged.length).indexOf("stream\n", 0, "latin1");
  const dataStart = keyword + "stream\n".length;
  const dataLength = Number(/\/Length (\d+)/.exec(Buffer.from(damaged.subarray(0, keyword)).toString("latin1"))[1]);
  assert.ok(dataLength > 60000, String(dataLength));
  damaged[dataStart + 50000] ^= 0xff;
  damaged[dataStart + 50001] ^= 0xff;
  assert.deepEqual(await scanEsignMarkers(damaged), [ID_A, ID_B]);
});

// ---- it never runs away --------------------------------------------------------------------------------------------

/** The longest stretch in which the event loop got no turn while `work` ran (a setImmediate ping). */
async function longestStretch(work) {
  let last = performance.now();
  let longest = 0;
  let running = true;
  const ping = () => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
    if (running) setImmediate(ping);
  };
  setImmediate(ping);
  const started = performance.now();
  const result = await work();
  running = false;
  return { result, longest: Math.max(longest, performance.now() - last), total: performance.now() - started };
}

test("thousands of large object streams: the look ends within its budget and keeps what it found", async () => {
  // 3000 object streams of 1 MiB each once inflated (about 1 KB each in the file): 3 GB to inflate without a budget
  const big = new Uint8Array(1024 * 1024);
  const deflated = zlib.deflateSync(big, { level: 9 });
  const parts = ["%PDF-1.7\n"];
  for (let index = 0; index < 3000; index += 1) {
    const data = index === 2 ? zlib.deflateSync(concat(big.subarray(0, 4096), marker(ID_A))) : deflated;
    parts.push(`${index + 10} 0 obj\n<< /Type /ObjStm /N 1 /First 6 /Length ${data.length} /Filter /FlateDecode >>\nstream\n`, data, "\nendstream\nendobj\n");
  }
  const bytes = concat(...parts, "%%EOF\n");
  const report = await longestStretch(() => findEsignMarkers(bytes));
  const look = report.result;
  assert.deepEqual(look.ids, [ID_A], "what was found before the budget ran out");
  assert.equal(look.complete, false);
  assert.equal(look.stoppedBy, "inflated");
  assert.ok(look.inflatedBytes <= SCAN_BUDGET.maxInflatedBytes, String(look.inflatedBytes));
  assert.ok(look.objectStreams < 3000);
  assert.ok(report.total < SCAN_BUDGET.maxMillis, `${Math.round(report.total)} ms`);
  assert.ok(report.longest < 250, `the longest piece without a pause: ${Math.round(report.longest)} ms`);
  // the public page and the editor share these budgets; a caller may give smaller ones
  const small = await findEsignMarkers(bytes, { maxInflatedBytes: 3 * 1024 * 1024 });
  assert.equal(small.stoppedBy, "inflated");
  assert.ok(small.inflatedBytes <= 3 * 1024 * 1024);
  assert.deepEqual(small.ids, [ID_A]);
});

test("one object stream that inflates without end is cut at the budget of one stream; the rest of the file is read", async () => {
  const bomb = zlib.deflateSync(new Uint8Array(40 * 1024 * 1024), { level: 9 });
  const parts = ["%PDF-1.7\n", `10 0 obj\n<< /Type /ObjStm /N 1 /First 6 /Length ${bomb.length} /Filter /FlateDecode >>\nstream\n`, bomb, "\nendstream\nendobj\n"];
  const after = zlib.deflateSync(ascii(marker(ID_B)));
  parts.push(`11 0 obj\n<< /Type /ObjStm /N 1 /First 6 /Length ${after.length} /Filter /FlateDecode >>\nstream\n`, after, "\nendstream\nendobj\n%%EOF\n");
  const look = await findEsignMarkers(concat(...parts));
  assert.deepEqual(look.ids, [ID_B]);
  assert.ok(look.inflatedBytes <= SCAN_BUDGET.maxStreamBytes + 64 * 1024, String(look.inflatedBytes));
});

test("one large object stream of text is searched in pieces, never in one long piece", async () => {
  const lines = [];
  for (let index = 0; lines.length < 150000; index += 1) lines.push(`${index} 0 << /Type /Annot /Subtype /Link /Rect [40 800 300 812] /Border [0 0 0] >>`);
  const text = `${lines.join("\n")}\n${marker(ID_C)}`;
  const bytes = fileOf([{ content: text }]);
  const { result, longest } = await longestStretch(() => findEsignMarkers(bytes));
  assert.deepEqual(result.ids, [ID_C]);
  assert.ok(result.inflatedBytes > 10 * 1024 * 1024);
  // (a wall-clock bound loose enough for a busy machine, as in pdfEsignVerifySha256.test.mjs; the slices themselves
  // are pinned with the test's own clock below, and measured by the builder: about 4 to 16 ms)
  assert.ok(longest < 250, `the longest piece without a pause: ${Math.round(longest)} ms`);
});

test("object-stream dictionaries without an 'endstream' after them cost one pass over the bytes, in pieces (review of round 2)", async () => {
  // review-product/make-hostile2.mjs: thousands of such dictionaries (an indirect /Length, so the end of the data is
  // the keyword "endstream") and a long tail of the letter n, the second byte of "endstream", on which the search is
  // a loop per byte. Each dictionary searched the rest of the file in ONE unpaced piece, and the next one searched
  // the same tail again: the page froze piece after piece until the 8 s budget stopped the look (editor and public
  // page), and on a larger file one piece alone took seconds.
  // How much the look reads is counted, not timed (a busy machine runs the suites in parallel): its native searches
  // run on views of the bytes (subarray), which keep this class, so every indexOf / lastIndexOf adds what it read.
  let read = 0;
  class CountedBytes extends Uint8Array {
    indexOf(value, from = 0) {
      const at = super.indexOf(value, from);
      read += (at === -1 ? this.length : at + 1) - Math.max(0, from);
      return at;
    }
    lastIndexOf(value, from = this.length - 1) {
      const at = super.lastIndexOf(value, from);
      read += Math.min(from, this.length - 1) - at;
      return at;
    }
  }
  const counted = (bytes) => new CountedBytes(bytes.buffer, bytes.byteOffset, bytes.length);
  const look = async (bytes) => {
    read = 0;
    const report = await longestStretch(() => findEsignMarkers(counted(bytes)));
    return { ...report, passes: read / bytes.length };
  };

  const heads = Array.from({ length: 3000 }, (_, index) => `% << /Type /ObjStm /N 1 /First 4 /Length ${index + 9} 0 R /Filter /FlateDecode >> stream xx\n`).join("");
  const bytes = concat(fileOf([{ content: marker(ID_A) }]), heads, new Uint8Array(16 * 1024 * 1024).fill(0x6e), "\n");
  const report = await look(bytes);
  assert.deepEqual(report.result.ids, [ID_A]);
  assert.equal(report.result.complete, true, `stopped by ${report.result.stoppedBy} after ${Math.round(report.total)} ms`);
  assert.ok(report.passes < 8, `the look read the bytes ${report.passes.toFixed(1)} times`);
  assert.ok(report.longest < 250, `the longest piece without a pause: ${Math.round(report.longest)} ms`);
  // one dictionary whose "endstream" is far away, at the very end: found by a search in pieces, not in one piece
  const far = concat(fileOf([]), "% << /Type /ObjStm /N 1 /First 4 /Length 9 0 R /Filter /FlateDecode >> stream xx\n", new Uint8Array(32 * 1024 * 1024).fill(0x6e), "\nendstream\n");
  const farReport = await look(far);
  assert.deepEqual([farReport.result.complete, farReport.result.objectStreams], [true, 1]);
  assert.ok(farReport.passes < 8, `the look read the bytes ${farReport.passes.toFixed(1)} times`);
  assert.ok(farReport.longest < 250, `the longest piece without a pause: ${Math.round(farReport.longest)} ms`);
  // "/ObjStm" written over and over with no dictionary around it (each one looked 4 KB before and after itself):
  // one pass, and the object stream after it is still read
  const spam = concat(fileOf([]), new Uint8Array(Buffer.from("/ObjStm ".repeat(256 * 1024), "latin1")), fileOf([{ content: marker(ID_B) }]));
  const spamReport = await look(spam);
  assert.deepEqual([spamReport.result.ids, spamReport.result.complete], [[ID_B], true], `stopped by ${spamReport.result.stoppedBy} after ${Math.round(spamReport.total)} ms`);
  assert.ok(spamReport.passes < 8, `the look read the bytes ${spamReport.passes.toFixed(1)} times`);
  // the same file read with a signal is cancelled inside that search
  const controller = new AbortController();
  let pauses = 0;
  const cancelled = findEsignMarkers(far, { signal: controller.signal, sliceMillis: 1, yieldToBrowser: async () => { pauses += 1; if (pauses === 2) controller.abort(); } });
  await assert.rejects(cancelled, (error) => error?.name === "AbortError");
});

// (BRIEF-ROUND3 E2, changed on purpose: maxMillis was the ELAPSED time, pauses included, and is now the look's own
// working time; the elapsed time has a bound of its own, maxElapsedMillis, tested below. This test's clock moves only
// when the look reads it, that is while the look works, and its pause takes no time: it holds as it did, renamed.)
test("the working time is a budget: the look stops quietly with what it has (a clock of the test)", async () => {
  const streams = Array.from({ length: 300 }, (_, index) => ({ content: index === 1 ? marker(ID_A) : `<< /Producer (${index}) >>` }));
  let clock = 0;
  const look = await findEsignMarkers(fileOf(streams), { now: () => (clock += 1), maxMillis: 400, yieldToBrowser: async () => {} });
  assert.equal(look.complete, false);
  assert.equal(look.stoppedBy, "time");
  assert.deepEqual(look.ids, [ID_A]);
  assert.ok(look.objectStreams < 300);
});

test("the look pauses whenever a piece of work has used its slice (a clock of the test)", async () => {
  const streams = Array.from({ length: 200 }, (_, index) => ({ content: `<< /Producer (${index}) >>` }));
  let clock = 0;
  let pauses = 0;
  const now = () => (clock += 1);
  const look = await findEsignMarkers(fileOf(streams), { now, sliceMillis: 10, maxMillis: 1e9, yieldToBrowser: async () => { pauses += 1; } });
  assert.equal(look.complete, true);
  assert.ok(pauses > 10, String(pauses));
  assert.equal(look.pauses, pauses);
  assert.ok(look.longestSliceMs <= 10 + 12, `${look.longestSliceMs} ticks of the test clock between two pauses`);
});

test("a signal cancels the look (before it starts and while it runs)", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(scanEsignMarkers(ascii(marker(ID_A)), { signal: controller.signal }), (error) => error?.name === "AbortError");
  const running = new AbortController();
  const streams = Array.from({ length: 400 }, (_, index) => ({ content: `<< /Producer (${index}) >>` }));
  let clock = 0;
  let pauses = 0;
  const promise = findEsignMarkers(fileOf(streams), {
    signal: running.signal,
    now: () => (clock += 1),
    sliceMillis: 5,
    maxMillis: 1e9,
    yieldToBrowser: async () => {
      pauses += 1;
      if (pauses === 3) running.abort();
    }
  });
  await assert.rejects(promise, (error) => error?.name === "AbortError");
  assert.equal(pauses, 3, "nothing more after the cancellation");
});

test("the files of round2/big when they are on this machine (measured by the builder; skipped elsewhere)", async (context) => {
  const dir = process.env.ESIGN_BIG_DIR;
  if (!dir || !fs.existsSync(`${dir}/big-3000-marked.pdf`)) {
    context.skip("ESIGN_BIG_DIR is not set");
    return;
  }
  for (const [name, expected] of [["big-3000.pdf", []], ["big-3000-marked.pdf", ["DOC-ABCDE-FGHJK-MNPQR-STVWX"]], ["big-10000.pdf", []]]) {
    if (!fs.existsSync(`${dir}/${name}`)) continue;
    const look = await findEsignMarkers(new Uint8Array(fs.readFileSync(`${dir}/${name}`)));
    assert.deepEqual(look.ids, expected, name);
    assert.equal(look.complete, true, `${name}: the whole file within the budget`);
  }
});

test("the public page and the editor use the same look with the same budgets", () => {
  const read = (relative) => fs.readFileSync(new URL(relative, import.meta.url), "utf8");
  const page = read("../src/pages/VerifySignaturePage.jsx");
  const call = page.split("\n").find((line) => /scanEsignMarkers\(/.test(line)) || "";
  assert.match(call, /signal/, "the page cancels the look of a file it no longer shows");
  assert.doesNotMatch(call, /max(Inflated|Stream)Bytes|maxMillis|maxElapsedMillis|sliceMillis/, "no budgets of its own");
  const state = read("../src/pages/pdfEditor/signing/esign/verify/verifyState.js");
  assert.match(state, /findEsignMarkers/);
  // (BRIEF-ROUND3 E2 adds maxElapsedMillis to the budgets on purpose: the bound on the elapsed time)
  assert.deepEqual(Object.keys(SCAN_BUDGET).sort(), ["maxElapsedMillis", "maxInflatedBytes", "maxMillis", "maxStreamBytes", "sliceMillis"]);
  assert.ok(Object.isFrozen(SCAN_BUDGET));
});

// ---- round 3 (BRIEF-ROUND3 E2): the look counts its own working time, not the time it waits ---------------------------
// While the editor opens a document of thousands of pages the page is busy with its own long tasks; the look, which
// gives the page a turn every 12 ms, lost its whole budget WAITING and answered "nothing found" for a marker late in
// the file (round2/integrate make-late-marker.mjs). maxMillis is now the sum of the stretches in which the look itself
// runs; the time it waits (its pauses, the decompressor's answers, whatever the page does meanwhile) does not count. A
// second, generous bound on the elapsed time (maxElapsedMillis, 120 s) keeps a look from staying open for ever.

/** 300 object streams; the marker of `id` in stream `at` (default: the last one). */
const streamsWith = (id, at = 299) => fileOf(Array.from({ length: 300 }, (_, index) => ({ content: index === at ? marker(id) : `<< /Producer (${index}) >>` })));

test("round 3 (E2): the budgets: 8 s of the look's own work, 120 s elapsed", () => {
  assert.equal(SCAN_BUDGET.maxMillis, 8000);
  assert.equal(SCAN_BUDGET.maxElapsedMillis, 120000);
  assert.equal(SCAN_BUDGET.sliceMillis, 12, "the same pauses");
  assert.equal(SCAN_BUDGET.maxInflatedBytes, 64 * 1024 * 1024, "the same budgets of inflated bytes");
  assert.equal(SCAN_BUDGET.maxStreamBytes, 16 * 1024 * 1024);
});

test("round 3 (E2): a clock that jumps 30 s during every pause does not stop the look, and the marker at the end of the file is found", async () => {
  // some hundred pauses of 30 s each (round 2 stopped at the first: "time"); the elapsed bound is lifted here, the
  // test "the elapsed bound stops the look" shows it
  let clock = 0;
  const long = await findEsignMarkers(streamsWith(ID_B), {
    now: () => (clock += 1),
    maxElapsedMillis: 1e15,
    yieldToBrowser: async () => {
      clock += 30000;
    }
  });
  assert.ok(long.pauses > 50, `${long.pauses} pauses of 30 s`);
  assert.deepEqual([long.ids, long.complete, long.stoppedBy, long.objectStreams], [[ID_B], true, null, 300]);
  assert.ok(long.workMs > 0 && long.workMs < SCAN_BUDGET.maxMillis, `${long.workMs} ticks of the look's own work`);
});

test("round 3 (E2): while the look waits for the decompressor, the rest of the page runs: that time does not count either", async () => {
  // In Node a read of DecompressionStream gives other tasks a turn. Here every such turn of "the page" takes 30 s by
  // the clock of the test; the pauses of the look take no time at all, so only the decompressor's answers are waits.
  let offset = 0;
  let turns = 0;
  let busy = true;
  const page = () => {
    offset += 30000;
    turns += 1;
    if (busy) setImmediate(page);
  };
  setImmediate(page);
  let look;
  try {
    look = await findEsignMarkers(streamsWith(ID_B), { now: () => performance.now() + offset, maxElapsedMillis: 1e15, yieldToBrowser: async () => {} });
  } finally {
    busy = false;
  }
  assert.deepEqual([look.ids, look.complete, look.stoppedBy, look.objectStreams], [[ID_B], true, null, 300]);
  assert.ok(turns > 100, `the page ran ${turns} times while the look waited`);
  assert.ok(look.workMs < SCAN_BUDGET.maxMillis, `${Math.round(look.workMs)} ms of the look's own work`);
});

test("round 3 (E2): working time beyond maxMillis still stops the look with 'time' (the pauses not counted)", async () => {
  let clock = 0;
  const look = await findEsignMarkers(streamsWith(ID_A, 1), {
    now: () => (clock += 1),
    maxMillis: 400,
    maxElapsedMillis: 1e15,
    yieldToBrowser: async () => {
      clock += 30000;
    }
  });
  assert.deepEqual([look.complete, look.stoppedBy, look.ids], [false, "time", [ID_A]]);
  assert.ok(look.objectStreams < 300);
  // the look went on through many pauses of 30 s (round 2 stopped at the first): only its own ticks were counted
  assert.ok(look.pauses > 5, `${look.pauses} pauses`);
  assert.ok(look.workMs >= 400 && look.workMs < 400 + 2 * SCAN_BUDGET.sliceMillis, `${look.workMs} ticks of work`);
});

test("round 3 (E2): the elapsed bound stops the look with 'elapsed' (default 120 s, or the caller's)", async () => {
  const jumpy = () => {
    let clock = 0;
    return {
      now: () => (clock += 1),
      yieldToBrowser: async () => {
        clock += 30000;
      }
    };
  };
  // the default bound: four pauses of 30 s reach 120 s
  const look = await findEsignMarkers(streamsWith(ID_A, 1), jumpy());
  assert.deepEqual([look.complete, look.stoppedBy, look.ids, look.pauses], [false, "elapsed", [ID_A], 4]);
  assert.ok(look.workMs < SCAN_BUDGET.maxMillis, "its own work was far from its budget");
  // a caller's bound: two pauses reach 50 s
  const shorter = await findEsignMarkers(streamsWith(ID_A, 1), { ...jumpy(), maxElapsedMillis: 50000 });
  assert.deepEqual([shorter.stoppedBy, shorter.pauses], ["elapsed", 2]);
  // a clock that does not move stops nothing
  const calm = await findEsignMarkers(streamsWith(ID_A, 1), { now: () => 0 });
  assert.deepEqual([calm.complete, calm.stoppedBy], [true, null]);
});

// ---- review of round 3 (E2): an object stream that inflates to NOTHING ------------------------------------------------
// A Flate object stream whose data is a long run of empty deflate blocks inflates to 0 bytes (review round3/e2
// make-crafted.mjs). In Chrome the decompressor is a TransformStream whose transform runs synchronously INSIDE the
// feeder's write, and its readable side holds nothing: a piece that gives no output enqueues nothing, so nothing pushes
// back and the next write follows at once. The look waited for its first read while the whole stream was inflated in
// one chain of microtasks: one long task in proportion to the stream (476 ms for 90 MB on the public page, 1244 ms for
// 240 MB, 2164 ms at 4x throttling), counted neither as the look's work nor by a byte budget, the elapsed bound and the
// signal not looked at. Node's own DecompressionStream inflates on the thread pool and cannot show it, so these tests
// give the look a decompressor built as Chrome's is: a TransformStream (readable high-water mark 0) whose transform
// runs synchronously and costs one tick of the test's clock per piece of input; its output comes at the end.

/** zlib data of empty fixed-Huffman blocks (10 bits each, no output), about `bytes` long: it inflates to nothing. */
function inflatesToNothing(bytes) {
  const units = Math.max(1, Math.floor(bytes / 5));
  const body = new Uint8Array(units * 5);
  for (let index = 0; index < units; index += 1) body.set([0x02, 0x08, 0x20, 0x80, 0x00], index * 5);
  return concat(new Uint8Array([0x78, 0x01]), body, new Uint8Array([0x03, 0x00, 0x00, 0x00, 0x00, 0x01]));
}

/** A file whose first object stream inflates to nothing (`junkBytes` of data), then one that holds the marker of `id`. */
function nothingThenMarker(junkBytes, id) {
  const junk = inflatesToNothing(junkBytes);
  const after = zlib.deflateSync(ascii(`99 0 ${marker(id)}`));
  return concat(
    "%PDF-1.7\n",
    `5 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${junk.length} >>\nstream\n`,
    junk,
    "\nendstream\nendobj\n",
    `6 0 obj\n<< /Type /ObjStm /N 1 /First 5 /Filter /FlateDecode /Length ${after.length} >>\nstream\n`,
    after,
    "\nendstream\nendobj\n%%EOF\n"
  );
}

/**
 * Runs `work(clock)` with a decompressor built as Chrome's (see above) and a ping on every turn of the event loop.
 * clock.ticks is the test's clock (one tick per piece the decompressor inflates; the look's `now` reads it);
 * clock.longest is the longest stretch of ticks between two turns of the event loop: a long task, in ticks.
 */
async function withChromeLikeDecompressor(work) {
  const clock = { ticks: 0, longest: 0, pieces: 0 };
  class ChromeLikeDecompressionStream {
    constructor(format) {
      assert.equal(format, "deflate");
      const pieces = [];
      const stream = new TransformStream({
        transform(chunk) {
          clock.ticks += 1;
          clock.pieces += 1;
          pieces.push(Buffer.from(chunk));
        },
        flush(controller) {
          const out = zlib.inflateSync(Buffer.concat(pieces));
          if (out.length) controller.enqueue(new Uint8Array(out));
        }
      });
      this.readable = stream.readable;
      this.writable = stream.writable;
    }
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, "DecompressionStream");
  Object.defineProperty(globalThis, "DecompressionStream", { value: ChromeLikeDecompressionStream, configurable: true, writable: true });
  let last = 0;
  let running = true;
  const ping = () => {
    clock.longest = Math.max(clock.longest, clock.ticks - last);
    last = clock.ticks;
    if (running) setImmediate(ping);
  };
  setImmediate(ping);
  try {
    return await work(clock);
  } finally {
    running = false;
    clock.longest = Math.max(clock.longest, clock.ticks - last);
    if (original) Object.defineProperty(globalThis, "DecompressionStream", original);
    else delete globalThis.DecompressionStream;
  }
}
const turn = () => new Promise((resolve) => setImmediate(resolve));

test("review of round 3 (E2): an object stream that inflates to nothing is fed in slices: the page gets its turns, the inflating is the look's own work, the marker after it is found", async () => {
  const bytes = nothingThenMarker(4 * 1024 * 1024, ID_B); // 513 pieces of 8 KB: 513 ticks of inflating
  const { look, clock } = await withChromeLikeDecompressor(async (clock) => ({ clock, look: await findEsignMarkers(bytes, { now: () => clock.ticks, yieldToBrowser: turn }) }));
  assert.ok(clock.pieces >= 513, `${clock.pieces} pieces inflated`);
  assert.deepEqual([look.ids, look.complete, look.stoppedBy, look.objectStreams], [[ID_B], true, null, 2]);
  // round 3 as the reviewer found it: 513 ticks without a turn (one long task), 0 ticks of work
  assert.ok(clock.longest <= SCAN_BUDGET.sliceMillis + 2, `the longest stretch without a turn of the page: ${clock.longest} ticks (a slice is ${SCAN_BUDGET.sliceMillis})`);
  assert.ok(look.longestSliceMs <= SCAN_BUDGET.sliceMillis + 2, `${look.longestSliceMs} ticks between two pauses`);
  assert.ok(look.pauses >= Math.floor(513 / (SCAN_BUDGET.sliceMillis + 2)), `${look.pauses} pauses`);
  assert.ok(look.workMs >= 500, `the inflating inside the look's own writes is its work: ${look.workMs} ticks`);
});

test("review of round 3 (E2): while an object stream inflates to nothing, the working time, the elapsed bound and the signal stop the look inside it", async () => {
  const bytes = nothingThenMarker(4 * 1024 * 1024, ID_B);
  // the working time: 100 ticks, then "time", long before the 513 pieces are inflated
  const timed = await withChromeLikeDecompressor(async (clock) => ({ clock, look: await findEsignMarkers(bytes, { now: () => clock.ticks, maxMillis: 100, yieldToBrowser: turn }) }));
  assert.deepEqual([timed.look.complete, timed.look.stoppedBy, timed.look.ids], [false, "time", []]);
  assert.ok(timed.look.workMs >= 100 && timed.clock.pieces < 100 + 2 * SCAN_BUDGET.sliceMillis, `${timed.clock.pieces} pieces inflated, ${timed.look.workMs} ticks of work`);
  // the elapsed bound: every pause takes 30 s by the test's clock; four of them reach the default 120 s
  const elapsed = await withChromeLikeDecompressor(async (clock) => ({
    clock,
    look: await findEsignMarkers(bytes, {
      now: () => clock.ticks,
      yieldToBrowser: async () => {
        clock.ticks += 30000;
        await turn();
      }
    })
  }));
  assert.deepEqual([elapsed.look.complete, elapsed.look.stoppedBy, elapsed.look.pauses], [false, "elapsed", 4]);
  assert.ok(elapsed.clock.pieces < 5 * (SCAN_BUDGET.sliceMillis + 2), `${elapsed.clock.pieces} pieces inflated`);
  // the signal: cancelled at the third pause, the look rejects and inflates nothing more
  const controller = new AbortController();
  let pauses = 0;
  let piecesAtCancel = -1;
  await withChromeLikeDecompressor(async (clock) => {
    const promise = findEsignMarkers(bytes, {
      signal: controller.signal,
      now: () => clock.ticks,
      yieldToBrowser: async () => {
        pauses += 1;
        if (pauses === 3) {
          controller.abort();
          piecesAtCancel = clock.pieces;
        }
        await turn();
      }
    });
    await assert.rejects(promise, (error) => error?.name === "AbortError");
    for (let index = 0; index < 20; index += 1) await turn();
    assert.equal(pauses, 3, "nothing more after the cancellation");
    assert.ok(piecesAtCancel > 0 && clock.pieces <= piecesAtCancel + 1, `${piecesAtCancel} pieces at the cancellation, ${clock.pieces} at the end`);
  });
});
