// engine/sign inspectSignatures + signing/verdict.js: WHITE SPACE after the signed part of a file (fix round 3, M12).
//
// Mail systems, upload pipelines and padding tools append line ends and NUL bytes to a file. Bytes after the end
// of what a signature covers that are ONLY PDF white space (NUL, HT, LF, FF, CR, SP), however many, can hold
// nothing: they are not a later revision and not a change. The signature is reported as covering the whole file,
// and verdict, level, card and banner are the ones of the same file without those bytes, at every certification
// level and for the last of several signatures. One byte that is not white space is what round 2 decided: data
// that no signature covers (a warning; a violation under a certification that allows no changes).
import test from "node:test";
import assert from "node:assert/strict";
import { SUBFILTER_PKCS7, inspectSignatures, loadPkcs12, signPdf } from "../src/pages/pdfEditor/engine/sign/index.js";
import { describeCode } from "../src/pages/pdfEditor/messages.js";
import { bannerOf, describeIntegrity, integrityOf, levelOf, summarize } from "../src/pages/pdfEditor/signing/verdict.js";
import { CERTS, KEYS, P12, PASSWORD } from "./helpers/pdfSignFixtures.mjs";
import {
  appendContentRevision, appendDocumentTimestamp, appendTypedSignatureField, craftSignedPdf, fromLatin1, handMadeCms, latin1, makeFormPdf, makeSignablePdf, quadrantPng
} from "./helpers/pdfSignKit.mjs";

const SIGNED_AT = new Date("2026-11-16T01:00:00Z");
const LATER = new Date("2026-11-16T02:00:00Z");
const NOW = new Date("2026-11-16T03:00:00Z");
const NUL = String.fromCharCode(0);
const FORM_FEED = String.fromCharCode(12);
/** Tails that are white space and nothing else. */
const WHITE_TAILS = [
  ["one line feed", "\n"],
  ["carriage return + line feed", "\r\n"],
  ["512 NUL bytes", NUL.repeat(512)],
  ["spaces and tabs", "  \t \n"],
  ["every kind of PDF white space", `${NUL}\t\n${FORM_FEED}\r `],
  ["200 000 spaces (however many)", " ".repeat(200000)]
];

const signers = {};
const made = {};
test.before(async () => {
  signers.one = await loadPkcs12(P12.aes256.bytes, PASSWORD);
  signers.two = await loadPkcs12(P12.signer2.bytes, PASSWORD);
  made.pdf = await makeSignablePdf({ objectStreams: false });
  const sign = (input, options = {}) => signPdf(input, { signer: signers.one, signingTime: SIGNED_AT, ...options }).then((result) => result.bytes);
  made.plain = await sign(made.pdf);
  made.visible = await sign(made.pdf, { appearance: { pageIndex: 0, rect: [60, 60, 240, 120], png: quadrantPng() } });
  made.stream = await sign(await makeSignablePdf({ objectStreams: true }));
  made.certified = { 1: await sign(made.pdf, { certify: 1 }), 2: await sign(made.pdf, { certify: 2 }), 3: await sign(made.pdf, { certify: 3 }) };
  made.twice = (await signPdf(made.plain, { signer: signers.two, signingTime: LATER })).bytes;
});

const plus = (bytes, tail) => new Uint8Array(Buffer.concat([Buffer.from(bytes), Buffer.from(tail, "latin1")]));
const inspect = (bytes) => inspectSignatures(bytes, { trustedCertificates: [CERTS.rootCa], now: NOW });
const t = (text, params = {}) => String(text).replace(/\{(\w+)\}/g, (whole, name) => (name in params ? String(params[name]) : whole));
const words = (signature) => describeIntegrity(integrityOf(signature), t, (change) => describeCode(change.code, change.params));
const codes = (signature) => signature.problems.map((entry) => `${entry.code}:${entry.severity}`);
/** Everything a reader is told about a file: per signature the verdict, level, coverage, findings and card; and the banner. */
function told(report) {
  const banner = bannerOf(summarize([{ sourceId: "s", name: "x.pdf", status: "done", report }]));
  return {
    signatures: report.signatures.map((signature) => ({
      kind: signature.kind,
      verdict: signature.verdict,
      level: levelOf(signature),
      coverage: signature.coverage.status,
      facts: [signature.digestMatches, signature.signatureValid, signature.trust.status, signature.isCertification],
      problems: codes(signature),
      changes: signature.changesAfterSigning ? signature.changesAfterSigning.items.map((item) => `${item.allowed ? "+" : "-"}${item.code}`) : null,
      card: words(signature)
    })),
    certification: report.document.certification,
    banner: banner ? [banner.tone, banner.level, t(banner.text, banner.params)] : null
  };
}

test("trailing white space: after a signed file it is not a later revision and not a change (M12)", async () => {
  const bases = [["a plain signed file", made.plain], ["a visible signature", made.visible], ["a file with cross-reference streams", made.stream]];
  for (const [what, base] of bases) {
    const clean = told(await inspect(base));
    assert.deepEqual([clean.signatures[0].verdict, clean.signatures[0].level, clean.signatures[0].coverage, clean.banner[0]], ["valid", "valid", "whole-file", "success"], what);
    for (const [label, tail] of WHITE_TAILS) {
      const report = await inspect(plus(base, tail));
      const [signature] = report.signatures;
      // verdict, level, card and banner are the ones of the same file without those bytes
      assert.deepEqual(told(report), clean, `${what} + ${label}`);
      assert.deepEqual([signature.verdict, levelOf(signature), signature.coverage.status], ["valid", "valid", "whole-file"], `${what} + ${label}`);
      assert.deepEqual(codes(signature), [], `${what} + ${label}: no warning for it`);
      assert.equal(signature.changesAfterSigning, undefined, `${what} + ${label}: nothing came later`);
      // the card says that the document was not modified
      assert.deepEqual(words(signature), { tone: "ok", text: "Not modified since signing", details: [] }, `${what} + ${label}`);
      // the count stays a fact of the report
      assert.deepEqual([signature.coverage.trailingWhiteSpace, signature.coverage.bytesAfter, signature.coverage.laterRevisions], [tail.length, tail.length, 0], `${what} + ${label}`);
    }
    assert.equal((await inspect(base)).signatures[0].coverage.trailingWhiteSpace, 0, what);
  }
});

test("trailing white space: a certification of every level keeps its level, also the one that allows no changes (M12)", async () => {
  for (const level of [1, 2, 3]) {
    const base = made.certified[level];
    const clean = told(await inspect(base));
    assert.deepEqual([clean.signatures[0].verdict, clean.signatures[0].level, clean.certification.level], ["valid", "valid", level], `level ${level}`);
    for (const [label, tail] of WHITE_TAILS) {
      const report = await inspect(plus(base, tail));
      const [lock] = report.signatures;
      assert.deepEqual(told(report), clean, `level ${level} + ${label}`);
      assert.deepEqual([lock.isCertification, lock.docMdp.level, lock.verdict, levelOf(lock), codes(lock)], [true, level, "valid", "valid", []], `level ${level} + ${label}`);
      assert.equal(words(lock).text, "Not modified since signing", `level ${level} + ${label}`);
    }
  }
});

test("trailing white space: after the second of two signatures both read as they did, and after a document timestamp too (M12)", async () => {
  const clean = told(await inspect(made.twice));
  assert.deepEqual(clean.signatures.map((entry) => [entry.verdict, entry.level, entry.coverage]), [["valid", "valid", "revision"], ["valid", "valid", "whole-file"]]);
  for (const [label, tail] of WHITE_TAILS) {
    const report = await inspect(plus(made.twice, tail));
    assert.deepEqual(told(report), clean, label);
    const [one, two] = report.signatures;
    assert.deepEqual([one.verdict, two.verdict, levelOf(one), levelOf(two)], ["valid", "valid", "valid", "valid"], label);
    assert.equal(words(two).text, "Not modified since signing", label);
    assert.equal(words(one).text, "This signature covers an earlier version of the document. Added later: 1 signature.", label);
    assert.deepEqual([one.coverage.trailingWhiteSpace, two.coverage.trailingWhiteSpace], [0, tail.length], label);
  }
  const stamped = await appendDocumentTimestamp(made.plain, { tsa: { certificate: CERTS.signer1, privateKeyPkcs8: KEYS.signer1 } });
  const cleanStamped = told(await inspect(stamped));
  assert.deepEqual(cleanStamped.signatures.map((entry) => [entry.kind, entry.facts[0], entry.facts[1], entry.coverage]), [["signature", true, true, "revision"], ["document-timestamp", true, true, "whole-file"]]);
  assert.deepEqual([cleanStamped.signatures[0].verdict, cleanStamped.signatures[0].level], ["valid", "valid"]);
  assert.deepEqual(told(await inspect(plus(stamped, "\r\n\r\n"))), cleanStamped);
});

test("trailing white space: one byte that is not white space is data that no signature covers, as before (M12)", async () => {
  const tails = [
    ["a per cent sign", "%"],
    ["a per cent sign after white space", "\n \n%"],
    ["a letter after white space", `\r\n${NUL.repeat(64)}x`],
    ["a letter between white space", "\n\nx\n\n"],
    ["a comment line", "% hello\n"],
    ["a byte that only looks like a space (0xA0)", `\n${String.fromCharCode(0xa0)}\n`],
    ["a vertical tab (white space in other formats, not in PDF)", `\n${String.fromCharCode(11)}`]
  ];
  for (const [label, tail] of tails) {
    const [signature] = (await inspect(plus(made.plain, tail))).signatures;
    assert.deepEqual([signature.digestMatches, signature.signatureValid, signature.coverage.status, signature.verdict], [true, true, "revision", "valid-with-warnings"], label);
    assert.deepEqual(codes(signature), ["SIGN_LATER_REVISIONS:info", "SIGN_CHANGE_UNEXPLAINED_DATA:warning"], label);
    assert.deepEqual([signature.coverage.trailingWhiteSpace, levelOf(signature)], [0, "warnings"], label);
    assert.deepEqual(words(signature).details, ["Data was appended to the file after this signature without changing the document. No signature covers that data."], label);
    // under "no changes" the same data breaks the lock
    const [lock] = (await inspect(plus(made.certified[1], tail))).signatures;
    assert.deepEqual([lock.coverage.status, lock.verdict, levelOf(lock)], ["revision", "invalid", "invalid"], label);
    assert.deepEqual(lock.problems.find((entry) => entry.code === "SIGN_DOCMDP_VIOLATION"), { code: "SIGN_DOCMDP_VIOLATION", severity: "error", params: { what: "other" } }, label);
    // a certification that allows more keeps the warning it had
    const [open] = (await inspect(plus(made.certified[2], tail))).signatures;
    assert.deepEqual([open.verdict, levelOf(open)], ["valid-with-warnings", "warnings"], label);
  }
});

test("trailing white space: white space BEFORE a later revision is not this case, and changes nothing either", async () => {
  // a signed file that picked up a line end on its way, and was then signed by somebody else
  const padded = plus(made.plain, "\r\n");
  const twice = (await signPdf(padded, { signer: signers.two, signingTime: LATER })).bytes;
  const [one, two] = (await inspect(twice)).signatures;
  assert.deepEqual([one.coverage.status, one.coverage.trailingWhiteSpace, one.verdict, levelOf(one)], ["revision", 0, "valid", "valid"]);
  assert.deepEqual([two.coverage.status, two.verdict, levelOf(two)], ["whole-file", "valid", "valid"]);
  // ... and an unsigned change after white space is the change it always was
  const [changed] = (await inspect(await appendContentRevision(padded))).signatures;
  assert.deepEqual([changed.coverage.status, changed.verdict, levelOf(changed)], ["revision", "document-changed", "invalid"]);
});

test("trailing white space: a signed range that itself ends in white space after the end-of-file marker still ends at a revision", async () => {
  // A writer that leaves more than one line end after %%EOF, and signs all of it: the signed range ends two bytes
  // behind the marker. A second signature must not turn the first into "covers only a part of the file".
  const form = await makeFormPdf({ fields: [] });
  const signedWithTail = async (tail) => {
    const contentsBytes = 8192;
    const base = await appendTypedSignatureField(form, {
      fieldName: "Signature1",
      dictionary: `<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /${SUBFILTER_PKCS7} /ByteRange [0 0000000000 0000000000 0000000000] /Contents <${"0".repeat(contentsBytes * 2)}> >>`
    });
    const bytes = plus(base, tail);
    const text = latin1(bytes);
    const rangeAt = text.lastIndexOf("/ByteRange [");
    const rangeEnd = text.indexOf("]", rangeAt);
    const contentsStart = text.indexOf("<", text.indexOf("/Contents", rangeEnd));
    const contentsEnd = text.indexOf(">", contentsStart) + 1;
    const byteRange = [0, contentsStart, contentsEnd, bytes.length - contentsEnd];
    bytes.set(fromLatin1(`/ByteRange [${byteRange.join(" ")}`.padEnd(rangeEnd - rangeAt, " ")), rangeAt);
    const signed = Buffer.concat([Buffer.from(bytes.subarray(0, contentsStart)), Buffer.from(bytes.subarray(contentsEnd))]);
    const cms = handMadeCms(new Uint8Array(signed), { certificate: CERTS.signer1, privateKeyPkcs8: KEYS.signer1, certificates: [CERTS.signer1, CERTS.intermediateCa, CERTS.rootCa] });
    bytes.set(fromLatin1(Buffer.from(cms).toString("hex")), contentsStart + 1);
    return bytes;
  };
  for (const tail of ["", "\n", "\r\n\r\n", ` \n${NUL}${NUL}`]) {
    const label = JSON.stringify(tail);
    const first = await signedWithTail(tail);
    const [alone] = (await inspect(first)).signatures;
    assert.deepEqual([alone.coverage.status, alone.verdict, levelOf(alone)], ["whole-file", "valid", "valid"], label);
    const twice = (await signPdf(first, { signer: signers.two, signingTime: LATER })).bytes;
    const [one, two] = (await inspect(twice)).signatures;
    assert.deepEqual([one.coverage.status, one.coverage.endsAtRevisionBoundary, one.verdict, levelOf(one)], ["revision", true, "valid", "valid"], label);
    assert.deepEqual([two.coverage.status, two.verdict], ["whole-file", "valid"], label);
  }
  // a signed range that ends in the middle of a later revision is still what it was: a part of the file
  const cut = await craftSignedPdf(made.plain, {
    prepare: { subFilter: SUBFILTER_PKCS7, signingTime: LATER },
    patch: (prepared) => [prepared.byteRange[0], prepared.byteRange[1], prepared.byteRange[2], prepared.byteRange[3] - 20],
    container: (signed) => handMadeCms(signed, { certificate: CERTS.signer1, privateKeyPkcs8: KEYS.signer1 })
  });
  const part = (await inspect(cut)).signatures.at(-1);
  assert.deepEqual([part.coverage.status, part.verdict], ["partial", "invalid"]);
  assert.ok(codes(part).includes("SIGN_COVERAGE_NOT_A_REVISION:error"));
});
