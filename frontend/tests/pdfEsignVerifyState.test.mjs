// The state of the section "Certificate of signing" (signing/esign/verify/verifyState.js) with fakes for the
// HTTP client, the hash and the marker reader: every answer of BRIEF-ESIGN 2.5, the cancellation when the
// document closes (also of a server that answers afterwards), "Try again", one check per opened file.
import test from "node:test";
import assert from "node:assert/strict";
import {
  STATUS,
  causeOf,
  changedSinceOpened,
  createEsignVerifier,
  fileInUse,
  readCertificate,
  readLookup
} from "../src/pages/pdfEditor/signing/esign/verify/verifyState.js";

const DOC_ID = "DOC-7K2QX-M9D4R-T3B8N-W5H6P";
const SHA = "a".repeat(64);
const OTHER_SHA = "b".repeat(64);
const ascii = (text) => Uint8Array.from(text, (char) => char.charCodeAt(0));
const MARKED = ascii("%PDF-1.7 1 0 obj << /ESignDocumentId (" + DOC_ID + ") >> endobj %%EOF");
const PLAIN = ascii("%PDF-1.7 1 0 obj << /Title (x) >> endobj %%EOF");

// The PUBLIC form of a certificate, as the server answers a match from round 2 on (BRIEF-ROUND2 D2: exactly these
// 15 keys; no userAgent, originalSha256, previousSha256, signedPages, signedBytes, locale). Round 1's fake answered
// the whole record (20 keys); changed on purpose with the contract.
const PUBLIC_KEYS = ["docId", "status", "signerName", "signerEmail", "emailVerified", "ip", "method", "page", "pageCount", "previousDocId", "createdAt", "completedAt", "consentAt", "signedSha256", "verifyUrl"];
const certificate = (extra = {}) => ({
  docId: DOC_ID,
  status: "completed",
  signerName: "Nguyễn Văn A",
  signerEmail: "a@example.com",
  emailVerified: true,
  ip: "203.0.113.7",
  method: "type",
  page: 1,
  pageCount: 2,
  previousDocId: null,
  createdAt: "2026-12-02T07:03:05.000Z",
  completedAt: "2026-12-02T07:03:07.000Z",
  consentAt: "2026-12-02T07:03:05.000Z",
  signedSha256: SHA,
  verifyUrl: null,
  ...extra
});
/** `previous` of a lookup on a match (round 2): never the earlier record in full. */
const previousOf = (docId, previousMatches) => ({ docId, status: "completed", signerName: "Trần Thị B", createdAt: "2026-11-30T01:00:00.000Z", previousMatches });

const apiError = (code, status) => Object.assign(new Error(code), { name: "EsignApiError", code, status });

/** A controllable world: idle callbacks wait until run, the api answers when told. */
function world({ marker = DOC_ID, hash = SHA, signedIn } = {}) {
  const idles = [];
  const calls = { lookup: [], sha: 0, marker: 0, load: 0 };
  const pending = [];
  const api = {
    lookupCertificate(docId, sha256) {
      calls.lookup.push([docId, sha256]);
      return new Promise((resolve, reject) => pending.push({ resolve, reject }));
    }
  };
  const verifier = createEsignVerifier({
    load: async () => {
      calls.load += 1;
      return {
        api,
        sha256: async (bytes, options) => {
          calls.sha += 1;
          assert.ok(bytes instanceof Uint8Array);
          assert.ok(options?.signal, "the hash gets the signal of the check");
          return hash;
        },
        readMarker: async () => {
          calls.marker += 1;
          return marker;
        }
      };
    },
    idle: (callback) => {
      const entry = { callback, cancelled: false };
      idles.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
    signedIn
  });
  const runIdle = async () => {
    for (const entry of idles.splice(0)) if (!entry.cancelled) entry.callback();
    await settle();
  };
  return { verifier, calls, pending, runIdle, idles };
}

// (round 2: the look at the bytes before the engine is asynchronous and may pause for a turn of the event loop
// when the machine is slow: a few turns instead of one)
const settle = async () => {
  for (let turn = 0; turn < 4; turn += 1) {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

const open = (verifier, { sourceId = "s1", bytes = MARKED, pristine = true } = {}) => verifier.documentOpened({ sourceId, pristine, getBytes: () => bytes });

test("a match shows what the server holds", async () => {
  const { verifier, calls, pending, runIdle } = world();
  const seen = [];
  verifier.subscribe(() => seen.push(verifier.getSnapshot().status));
  open(verifier);
  assert.equal(verifier.getSnapshot().status, STATUS.READING);
  assert.equal(calls.load, 0, "nothing is loaded before idle time");
  await runIdle();
  assert.equal(verifier.getSnapshot().status, STATUS.CHECKING);
  assert.deepEqual(calls.lookup, [[DOC_ID, SHA]]);
  pending[0].resolve({ found: true, matches: true, certificate: certificate(), previous: null });
  await settle();
  const snapshot = verifier.getSnapshot();
  assert.equal(snapshot.status, STATUS.MATCH);
  assert.equal(snapshot.docId, DOC_ID);
  assert.equal(snapshot.sha256, SHA);
  assert.equal(snapshot.certificate.signerName, "Nguyễn Văn A");
  assert.equal(snapshot.certificate.ip, "203.0.113.7");
  assert.equal(snapshot.certificate.emailVerified, true);
  assert.ok(Object.isFrozen(snapshot));
  assert.deepEqual(seen, ["reading", "reading", "checking", "checking", "match"]);
});

test("a mismatch keeps nothing of the server's certificate but the ID and its status", async () => {
  const { verifier, pending, runIdle } = world();
  open(verifier);
  await runIdle();
  pending[0].resolve({ found: true, matches: false, certificate: { docId: DOC_ID, status: "completed", signerName: "Somebody", createdAt: "2026-01-01T00:00:00Z" }, previous: null });
  await settle();
  const snapshot = verifier.getSnapshot();
  assert.equal(snapshot.status, STATUS.MISMATCH);
  assert.deepEqual({ ...snapshot.certificate }, { docId: DOC_ID, status: "completed" });
});

test("an unknown ID is 'not found'", async () => {
  const { verifier, pending, runIdle } = world();
  open(verifier);
  await runIdle();
  pending[0].resolve({ found: false, matches: false, certificate: null, previous: null });
  await settle();
  assert.equal(verifier.getSnapshot().status, STATUS.NOT_FOUND);
  assert.equal(verifier.getSnapshot().certificate, null);
});

test("offline, rate limited, server, refused: 'could not be made' with its cause, and Try again", async () => {
  for (const [code, cause] of [
    ["ESIGN_API_OFFLINE", "offline"],
    ["ESIGN_API_RATE_LIMITED", "rate-limited"],
    ["ESIGN_API_SERVER", "server"],
    ["ESIGN_API_REFUSED", "refused"],
    ["SOMETHING_ELSE", "unknown"]
  ]) {
    const { verifier, calls, pending, runIdle } = world();
    open(verifier);
    await runIdle();
    pending[0].reject(apiError(code, 0));
    await settle();
    assert.equal(verifier.getSnapshot().status, STATUS.FAILED, code);
    assert.equal(verifier.getSnapshot().cause, cause, code);
    assert.equal(verifier.retry(), true);
    assert.equal(verifier.getSnapshot().status, STATUS.CHECKING);
    await settle();
    assert.equal(calls.lookup.length, 2);
    assert.equal(calls.sha, 1, "the fingerprint is computed once per file");
    pending[1].resolve({ found: true, matches: true, certificate: certificate(), previous: null });
    await settle();
    assert.equal(verifier.getSnapshot().status, STATUS.MATCH);
    assert.equal(verifier.getSnapshot().cause, null);
  }
});

test("signed out: no request; a sign-in checks again by itself", async () => {
  const { verifier, calls, pending, runIdle } = world({ signedIn: false });
  open(verifier);
  await runIdle();
  assert.equal(verifier.getSnapshot().status, STATUS.SIGNED_OUT);
  assert.equal(calls.lookup.length, 0);
  assert.equal(verifier.accountChanged(true), true);
  await settle();
  assert.equal(calls.lookup.length, 1);
  pending[0].resolve({ found: true, matches: true, certificate: certificate(), previous: null });
  await settle();
  assert.equal(verifier.getSnapshot().status, STATUS.MATCH);
  assert.equal(verifier.accountChanged(true), false, "nothing more to do");
});

test("the server says signed out: 'signed out', and the next sign-in checks again", async () => {
  const { verifier, calls, pending, runIdle } = world();
  open(verifier);
  await runIdle();
  pending[0].reject(apiError("ESIGN_API_SIGNED_OUT", 401));
  await settle();
  assert.equal(verifier.getSnapshot().status, STATUS.SIGNED_OUT);
  verifier.accountChanged(false);
  verifier.accountChanged(true);
  await settle();
  assert.equal(calls.lookup.length, 2);
});

test("a file without a marker is never checked; the engine is not even loaded for a plain file", async () => {
  const { verifier, calls, runIdle } = world();
  open(verifier, { bytes: PLAIN });
  await runIdle();
  assert.equal(verifier.getSnapshot().status, STATUS.NONE);
  assert.equal(calls.load, 0);
  assert.equal(calls.lookup.length, 0);
  assert.equal(verifier.retry(), false);

  const marked = world({ marker: null });
  open(marked.verifier);
  await marked.runIdle();
  assert.equal(marked.verifier.getSnapshot().status, STATUS.NONE);
  assert.equal(marked.calls.lookup.length, 0);

  const malformed = world({ marker: "DOC-NOT-AN-ID" });
  open(malformed.verifier);
  await malformed.runIdle();
  assert.equal(malformed.verifier.getSnapshot().status, STATUS.NONE);
  assert.equal(malformed.calls.lookup.length, 0);
});

// ---- BRIEF-ROUND2 D8: no PDF library for a file that carries no document ID ---------------------------------------

/** A real PDF with object streams (as most PDFs of today), with or without the marker. */
async function pdfWithObjectStreams(markerId) {
  const { pdfLib } = await import("../src/pages/pdfEditor/engine/lib.js");
  const { writeMarker } = await import("../src/pages/pdfEditor/engine/esign/marker.js");
  const doc = await pdfLib.PDFDocument.create();
  for (let index = 0; index < 3; index += 1) doc.addPage([200, 200]);
  if (markerId) writeMarker(doc, markerId);
  const bytes = await doc.save({ useObjectStreams: true });
  assert.ok(Buffer.from(bytes).includes("ObjStm"), "a file with object streams");
  return bytes;
}

test("a file with object streams and no marker: the verifier's load() is never called (neither engine nor PDF library)", async () => {
  const { verifier, calls, runIdle } = world();
  open(verifier, { bytes: await pdfWithObjectStreams(null) });
  await runIdle();
  assert.equal(verifier.getSnapshot().status, STATUS.NONE);
  assert.equal(calls.load, 0, "load() pulls in the engine and the PDF library");
  assert.equal(calls.marker, 0);
  assert.equal(calls.lookup.length, 0);
});

test("a file with the marker inside an object stream: load() is called and the engine's reading decides", async () => {
  const bytes = await pdfWithObjectStreams(DOC_ID);
  const believed = world({ marker: DOC_ID });
  open(believed.verifier, { bytes });
  await believed.runIdle();
  assert.equal(believed.calls.load, 1);
  assert.equal(believed.calls.marker, 1);
  assert.equal(believed.verifier.getSnapshot().status, STATUS.CHECKING);
  assert.deepEqual(believed.calls.lookup, [[DOC_ID, SHA]]);
  // a candidate is not the answer: the engine that reads the file as the writer does says there is none
  const refused = world({ marker: null });
  open(refused.verifier, { bytes });
  await refused.runIdle();
  assert.equal(refused.calls.load, 1);
  assert.equal(refused.verifier.getSnapshot().status, STATUS.NONE);
  assert.equal(refused.calls.lookup.length, 0);
});

test("the look runs with the signal of the check: closing the document cancels it, and a failed look is no marker", async () => {
  const signals = [];
  let release;
  const idles = [];
  let loads = 0;
  const verifier = createEsignVerifier({
    load: async () => {
      loads += 1;
      return { api: { lookupCertificate: async () => ({ found: false }) }, sha256: async () => SHA, readMarker: async () => DOC_ID };
    },
    idle: (callback) => (idles.push(callback), () => {}),
    scan: (bytes, options) => {
      signals.push(options?.signal);
      return new Promise((resolve) => {
        release = resolve;
      });
    }
  });
  open(verifier);
  idles.shift()();
  await settle();
  assert.equal(signals.length, 1);
  assert.equal(signals[0].aborted, false);
  verifier.documentClosed();
  assert.equal(signals[0].aborted, true);
  release({ ids: [DOC_ID], named: true });
  await settle();
  assert.equal(loads, 0, "an answer after the close starts nothing");
  assert.equal(verifier.getSnapshot().status, STATUS.IDLE);

  const failing = createEsignVerifier({
    load: async () => {
      loads += 1;
      return { api: { lookupCertificate: async () => ({ found: false }) }, sha256: async () => SHA, readMarker: async () => DOC_ID };
    },
    idle: (callback) => (setTimeout(callback, 0), () => {}),
    scan: async () => {
      throw new Error("the look failed");
    }
  });
  open(failing);
  await settle();
  assert.equal(failing.getSnapshot().status, STATUS.NONE);
  assert.equal(loads, 0);
});

test("the look's answer: a list of IDs (scanEsignMarkers) or { ids, named } (findEsignMarkers) both count", async () => {
  for (const [answer, loaded] of [[[], 0], [[DOC_ID], 1], [{ ids: [], named: false }, 0], [{ ids: [], named: true }, 1], [{ ids: [DOC_ID], named: true }, 1], [null, 0]]) {
    let loads = 0;
    const idles = [];
    const verifier = createEsignVerifier({
      load: async () => {
        loads += 1;
        return { api: { lookupCertificate: async () => ({ found: false }) }, sha256: async () => SHA, readMarker: async () => null };
      },
      idle: (callback) => (idles.push(callback), () => {}),
      scan: async () => answer
    });
    open(verifier);
    idles.shift()();
    await settle();
    assert.equal(loads, loaded, JSON.stringify(answer));
    assert.equal(verifier.getSnapshot().status, STATUS.NONE, JSON.stringify(answer));
  }
});

test("a document of several files together is not checked", async () => {
  const { verifier, calls, runIdle, idles } = world();
  open(verifier, { sourceId: "s1", pristine: false });
  open(verifier, { sourceId: "s2", pristine: false });
  assert.equal(idles.length, 0);
  await runIdle();
  assert.equal(verifier.getSnapshot().status, STATUS.IDLE);
  assert.equal(calls.load, 0);
});

test("the document closes while the server is answering: the late answer is dropped", async () => {
  const { verifier, pending, runIdle } = world();
  open(verifier);
  await runIdle();
  assert.equal(verifier.getSnapshot().status, STATUS.CHECKING);
  verifier.documentClosed();
  assert.equal(verifier.getSnapshot().status, STATUS.IDLE);
  pending[0].resolve({ found: true, matches: true, certificate: certificate(), previous: null });
  await settle();
  assert.equal(verifier.getSnapshot().status, STATUS.IDLE);
  assert.equal(verifier.getSnapshot().certificate, null);
  assert.equal(verifier.retry(), false);
});

test("the document closes before idle time: nothing is read", async () => {
  const { verifier, calls, runIdle, idles } = world();
  open(verifier);
  verifier.documentClosed();
  assert.equal(idles[0].cancelled, true);
  await runIdle();
  assert.equal(calls.marker, 0);
  assert.equal(verifier.getSnapshot().status, STATUS.IDLE);
});

test("another file opened while the first is checked: the first answer never reaches the second file", async () => {
  const { verifier, calls, pending, runIdle } = world();
  open(verifier, { sourceId: "s1" });
  await runIdle();
  open(verifier, { sourceId: "s2" });
  assert.equal(verifier.getSnapshot().sourceId, "s2");
  pending[0].resolve({ found: true, matches: true, certificate: certificate(), previous: null });
  await settle();
  assert.equal(verifier.getSnapshot().status, STATUS.READING);
  await runIdle();
  assert.equal(calls.lookup.length, 2);
  pending[1].resolve({ found: false, matches: false, certificate: null, previous: null });
  await settle();
  assert.deepEqual([verifier.getSnapshot().sourceId, verifier.getSnapshot().status], ["s2", STATUS.NOT_FOUND]);
});

test("a file added to the checked document keeps the check (the section says 'changed')", async () => {
  const { verifier, pending, runIdle } = world();
  open(verifier, { sourceId: "s1" });
  await runIdle();
  open(verifier, { sourceId: "s2", pristine: false });
  pending[0].resolve({ found: true, matches: true, certificate: certificate(), previous: null });
  await settle();
  assert.deepEqual([verifier.getSnapshot().sourceId, verifier.getSnapshot().status], ["s1", STATUS.MATCH]);
});

test("one check per opened file: Try again is refused while a check runs and after a final answer", async () => {
  const { verifier, calls, pending, runIdle } = world();
  open(verifier);
  await runIdle();
  assert.equal(verifier.retry(), false);
  pending[0].resolve({ found: true, matches: false, certificate: { docId: DOC_ID, status: "pending" } });
  await settle();
  assert.equal(verifier.retry(), false);
  assert.equal(calls.lookup.length, 1);
});

test("an answer that does not hang together is never a match", () => {
  const wrongId = readLookup({ found: true, matches: true, certificate: certificate({ docId: "DOC-AAAAA-AAAAA-AAAAA-AAAAA" }) }, DOC_ID, SHA);
  assert.deepEqual([wrongId.status, wrongId.cause], [STATUS.FAILED, "server"]);
  const wrongHash = readLookup({ found: true, matches: true, certificate: certificate({ signedSha256: OTHER_SHA }) }, DOC_ID, SHA);
  assert.equal(wrongHash.status, STATUS.FAILED);
  const pendingMatch = readLookup({ found: true, matches: true, certificate: certificate({ status: "pending" }) }, DOC_ID, SHA);
  assert.equal(pendingMatch.status, STATUS.FAILED);
  assert.equal(readLookup(null, DOC_ID, SHA).status, STATUS.FAILED);
  assert.equal(readLookup({ found: "yes" }, DOC_ID, SHA).status, STATUS.FAILED);
});

test("the certificate it follows is kept only when it is the one the certificate names", () => {
  // (round 2: `previous` is { docId, status, signerName, createdAt, previousMatches }, never the earlier record)
  const previousId = "DOC-11111-22222-33333-44444";
  const answer = readLookup({ found: true, matches: true, certificate: certificate({ previousDocId: previousId }), previous: previousOf(previousId, true) }, DOC_ID, SHA);
  assert.equal(answer.previous.docId, previousId);
  assert.equal(answer.previous.previousMatches, true);
  const broken = readLookup({ found: true, matches: true, certificate: certificate({ previousDocId: previousId }), previous: previousOf(previousId, false) }, DOC_ID, SHA);
  assert.equal(broken.previous.previousMatches, false);
  const stranger = readLookup({ found: true, matches: true, certificate: certificate({ previousDocId: previousId }), previous: previousOf(DOC_ID, true) }, DOC_ID, SHA);
  assert.equal(stranger.previous, null);
});

test("readCertificate keeps plain values only", () => {
  // (round 2: signedPages is no longer part of the answer and no longer read; consentAt is read as text)
  const read = readCertificate({ ...certificate(), signerName: { toString: () => "<b>x</b>" }, ip: 7, method: "hack", emailVerified: "true", signedPages: -1, consentAt: 5 });
  assert.equal(read.signerName, null);
  assert.equal(read.ip, null);
  assert.equal(read.method, null);
  assert.equal(read.emailVerified, false);
  assert.equal("signedPages" in read, false);
  assert.equal(read.consentAt, null);
  assert.equal(readCertificate(null), null);
});

test("readCertificate reads the public form of round 2: consentAt, and nothing the form does not hold", () => {
  const read = readCertificate(certificate());
  assert.equal(read.consentAt, "2026-12-02T07:03:05.000Z");
  for (const key of Object.keys(read)) assert.ok(PUBLIC_KEYS.includes(key), `${key} is not in the public form`);
  for (const key of ["signedPages", "signedBytes", "userAgent", "originalSha256", "previousSha256", "locale"]) assert.equal(key in read, false, key);
  // a record made before round 2 has no consent: null, never invented
  assert.equal(readCertificate(certificate({ consentAt: null })).consentAt, null);
  const older = certificate();
  delete older.consentAt;
  assert.equal(readCertificate(older).consentAt, null);
  // a match of the public form is a match
  const answer = readLookup({ found: true, matches: true, certificate: certificate() }, DOC_ID, SHA);
  assert.equal(answer.status, STATUS.MATCH);
  assert.equal(answer.certificate.consentAt, "2026-12-02T07:03:05.000Z");
});

test("causeOf maps the codes of the HTTP client", () => {
  assert.equal(causeOf({ code: "ESIGN_API_SIGNED_OUT" }), "signed-out");
  assert.equal(causeOf({ code: "ESIGN_API_RATE_LIMITED" }), "rate-limited");
  assert.equal(causeOf(new Error("x")), "unknown");
  assert.equal(causeOf(undefined), "unknown");
});

test("a load that fails shows nothing for that file, and the next file loads again", async () => {
  let attempts = 0;
  const idles = [];
  const verifier = createEsignVerifier({
    load: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("chunk failed");
      return { api: { lookupCertificate: async () => ({ found: false }) }, sha256: async () => SHA, readMarker: async () => DOC_ID };
    },
    idle: (callback) => {
      idles.push(callback);
      return () => {};
    }
  });
  open(verifier);
  idles.shift()();
  await settle();
  // the marker could not be read: the file says nothing
  assert.equal(verifier.getSnapshot().status, STATUS.NONE);
  open(verifier, { sourceId: "s2" });
  idles.shift()();
  await settle();
  assert.equal(verifier.getSnapshot().status, STATUS.NOT_FOUND);
  assert.equal(attempts, 2);
});

test("a hash that is not 64 hex characters is 'could not be made'", async () => {
  const { verifier, calls, runIdle } = world({ hash: "nope" });
  open(verifier);
  await runIdle();
  assert.equal(verifier.getSnapshot().status, STATUS.FAILED);
  assert.equal(calls.lookup.length, 0);
});

test("the store no longer holds the bytes: nothing is shown", async () => {
  const { verifier, runIdle } = world();
  verifier.documentOpened({ sourceId: "s1", pristine: true, getBytes: () => null });
  await runIdle();
  assert.equal(verifier.getSnapshot().status, STATUS.NONE);
});

// (round 2, integration: round 1's cheap look mayCarryMarker and its test went together, once nothing in src used it
// any more; the look of round 2 and its candidates are pinned in tests/pdfEsignVerifyScan.test.mjs, the verifier's
// use of it above, and the flow's in tests/pdfEsignFlow.test.mjs "round 2 (D8, integration)")

test("changedSinceOpened / fileInUse follow the document", () => {
  const page = (id, sourceIndex, extra = {}) => ({ id, kind: "pdf", sourceId: "s1", sourceIndex, rotation: 0, objectIds: [], ...extra });
  const sources = { s1: { id: "s1", pageCount: 2 } };
  const pristine = { pages: [page("p1", 0), page("p2", 1)], sources, objects: {} };
  assert.equal(changedSinceOpened(pristine, "s1"), false);
  assert.equal(fileInUse(pristine, "s1"), true);
  const removed = { pages: [page("p1", 0)], sources, objects: {} };
  assert.equal(changedSinceOpened(removed, "s1"), true);
  assert.equal(fileInUse(removed, "s1"), true);
  const withObject = { pages: [page("p1", 0, { objectIds: ["o1"] }), page("p2", 1)], sources, objects: { o1: {} } };
  assert.equal(changedSinceOpened(withObject, "s1"), true);
  const gone = { pages: [{ id: "b1", kind: "blank", rotation: 0, objectIds: [] }], sources, objects: {} };
  assert.equal(fileInUse(gone, "s1"), false);
  assert.equal(changedSinceOpened(pristine, null), false);
});

test("with the real engine (when engine/esign exists): a marked PDF is read and checked, an unmarked one is not", async (context) => {
  const fs = await import("node:fs");
  const crypto = await import("node:crypto");
  const markerUrl = new URL("../src/pages/pdfEditor/engine/esign/marker.js", import.meta.url);
  const indexUrl = new URL("../src/pages/pdfEditor/engine/esign/index.js", import.meta.url);
  if (!fs.existsSync(markerUrl) || !fs.existsSync(indexUrl)) {
    context.skip("engine/esign is not there yet");
    return;
  }
  const { pdfLib } = await import(new URL("../src/pages/pdfEditor/engine/lib.js", import.meta.url).href);
  const { writeMarker } = await import(markerUrl.href);
  const engine = await import(indexUrl.href);
  const { sha256HexChunked } = await import("../src/pages/pdfEditor/signing/esign/verify/sha256.js");
  const { findEsignMarkers } = await import("../src/pages/pdfEditor/signing/esign/verify/docId.js");
  const make = async (marker, options) => {
    const doc = await pdfLib.PDFDocument.create();
    doc.addPage([200, 200]);
    if (marker) writeMarker(doc, marker);
    return doc.save(options);
  };
  for (const options of [{ useObjectStreams: true }, { useObjectStreams: false }]) {
    const marked = await make(DOC_ID, options);
    const plain = await make(null, options);
    // (round 2: the look without the PDF library reads the engine's own marker, in an object stream and in clear;
    // round 1 asked mayCarryMarker here)
    assert.deepEqual((await findEsignMarkers(marked)).ids, [DOC_ID], JSON.stringify(options));
    assert.deepEqual((await findEsignMarkers(plain)).ids, [], JSON.stringify(options));
    const lookups = [];
    const verifier = createEsignVerifier({
      load: async () => ({
        api: { lookupCertificate: async (docId, sha256) => (lookups.push([docId, sha256]), { found: false, matches: false, certificate: null, previous: null }) },
        sha256: (bytes, { signal } = {}) => sha256HexChunked(bytes, { signal, subtle: null }),
        readMarker: engine.readEsignMarker
      }),
      idle: (callback) => (setTimeout(callback, 0), () => {})
    });
    verifier.documentOpened({ sourceId: "m", pristine: true, getBytes: () => marked });
    for (let i = 0; i < 200 && verifier.getSnapshot().status !== STATUS.NOT_FOUND; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(verifier.getSnapshot().status, STATUS.NOT_FOUND, JSON.stringify(options));
    assert.deepEqual(lookups, [[DOC_ID, crypto.createHash("sha256").update(marked).digest("hex")]]);
    verifier.documentOpened({ sourceId: "p", pristine: true, getBytes: () => plain });
    for (let i = 0; i < 200 && verifier.getSnapshot().status === STATUS.READING; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(verifier.getSnapshot().status, STATUS.NONE);
    assert.equal(lookups.length, 1);
  }
});
