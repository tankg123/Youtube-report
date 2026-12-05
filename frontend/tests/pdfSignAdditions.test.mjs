// engine/sign inspectSignatures + signing/verdict.js: what may be ADDED to a file after a signature.
//
// A signature that covers an earlier version of the file stays good only when everything that came later is a
// later signature that verifies (its field, its widget, the appearance of that widget), a document timestamp or
// validation data. The files here are the forgeries of the second signing review, rebuilt with the test kit:
// an unsigned signature field whose appearance paints over the signed page (on an ordinary, a visible, a
// twice-signed and a certified document), a field that points at an earlier signature, an existing empty field
// that is given a page-sized appearance, changed document properties, bytes that are not a revision; and the
// honest neighbours that must keep their level (a second signature, validation data, a signer whose software
// updates the document properties in its own revision).
// Every case is judged twice: by the engine (verdict, items, problems) and by what the card says (level and
// sentences, with the signer's root trusted: the level that used to be green).
import test from "node:test";
import assert from "node:assert/strict";
import { getLanguage, setLanguage } from "../src/i18n/index.js";
import { buildTimeStampRequest } from "../src/pages/pdfEditor/engine/sign/cms.js";
import { SUBFILTER_PADES, SUBFILTER_PKCS7, createSelfSigned, inspectSignatures, loadPkcs12, signPdf } from "../src/pages/pdfEditor/engine/sign/index.js";
import { classifyChangesAfter } from "../src/pages/pdfEditor/engine/sign/revisionDiff.js";
import { describeCode } from "../src/pages/pdfEditor/messages.js";
import { bannerOf, describeIntegrity, integrityOf, levelOf, summarize } from "../src/pages/pdfEditor/signing/verdict.js";
import { pdfLib } from "./helpers/pdfTestKit.mjs";
import { CERTS, KEYS, P12, PASSWORD } from "./helpers/pdfSignFixtures.mjs";
import {
  COVER_CONTENT, appendDocumentTimestamp, appendRevision, appendSignatureField, appendTypedSignatureField, craftSignedPdf, derAt, derChildren, derRaw, fakeTsa, fromLatin1, handMadeCms, latin1,
  makeFormPdf, makeSignablePdf, makeTestCertificate, quadrantPng, replaceInPlace, sameBytes, sha256, timestampToken
} from "./helpers/pdfSignKit.mjs";

const SIGNED_AT = new Date("2026-11-16T01:00:00Z");
const LATER = new Date("2026-11-16T02:00:00Z");
const NOW = new Date("2026-11-16T03:00:00Z");
const STAMP = quadrantPng();
const VISIBLE = { pageIndex: 0, rect: [60, 60, 240, 120], png: STAMP };

const signers = {};
const made = {};
test.before(async () => {
  signers.one = await loadPkcs12(P12.aes256.bytes, PASSWORD);
  signers.two = await loadPkcs12(P12.signer2.bytes, PASSWORD);
  made.pdf = await makeSignablePdf({ objectStreams: false });
  made.signed = (await signPdf(made.pdf, { signer: signers.one, signingTime: SIGNED_AT })).bytes;
  made.visible = (await signPdf(made.pdf, { signer: signers.one, signingTime: SIGNED_AT, appearance: VISIBLE })).bytes;
  made.signedStream = (await signPdf(await makeSignablePdf({ objectStreams: true }), { signer: signers.one, signingTime: SIGNED_AT })).bytes;
  made.twice = (await signPdf(made.signed, { signer: signers.two, signingTime: LATER })).bytes;
  made.twiceVisible = (await signPdf(made.signed, { signer: signers.two, signingTime: LATER, appearance: VISIBLE })).bytes;
});

const inspect = (bytes) => inspectSignatures(bytes, { trustedCertificates: [CERTS.rootCa], now: NOW });
const facts = (signature) => [signature.digestMatches, signature.signatureValid, signature.coverage.status, signature.verdict];
const codes = (signature) => signature.problems.map((entry) => `${entry.code}:${entry.severity}`);
/** "+CODE" an addition that is accepted, "-CODE" a change that is not allowed. */
const changes = (signature) => signature.changesAfterSigning.items.map((item) => `${item.allowed ? "+" : "-"}${item.code}`);
const unexplained = (signature) => signature.changesAfterSigning.items.filter((item) => item.warning).map((item) => item.code);
const t = (text, params = {}) => String(text).replace(/\{(\w+)\}/g, (whole, name) => (name in params ? String(params[name]) : whole));
/** The integrity line of the card and the lines under it, in English. */
const words = (signature) => describeIntegrity(integrityOf(signature), t, (change) => describeCode(change.code, change.params));
const certified = async (level, options = {}) => (await signPdf(options.input || made.pdf, { signer: signers.one, signingTime: SIGNED_AT, certify: level })).bytes;
const changeInfo = (bytes) => appendRevision(bytes, ({ context, infoRef, name }) => {
  context.lookup(infoRef).set(name("Title"), pdfLib.PDFString.of("FORGED TITLE"));
  return { rewrite: [infoRef] };
});
const addValidationData = (bytes) => appendRevision(bytes, ({ catalog, catalogRef, name, allocate }) => {
  const dss = allocate();
  catalog.set(name("DSS"), dss);
  return { rewrite: [catalogRef], add: [{ ref: dss, body: "<< /Type /DSS /Certs [] >>" }] };
});
/** Changes one letter of the name of the newest signature field: a byte inside the range the newest signature covers. */
function breakNewestSignature(bytes, fieldName) {
  const out = Uint8Array.from(bytes);
  const at = latin1(out).lastIndexOf(`/T (${fieldName})`);
  assert.ok(at > 0, `the field ${fieldName} is written in clear`);
  out[at + 4] = "s".charCodeAt(0); // "Signature2" -> "signature2"
  return out;
}

test("additions: an unsigned signature field that paints over the signed page is a change that is not allowed (signing#1)", async () => {
  for (const [label, source] of [["after an invisible signature", made.signed], ["after a visible signature", made.visible], ["in a file with cross-reference streams", made.signedStream]]) {
    const report = await inspect(await appendSignatureField(source));
    const [signature] = report.signatures;
    assert.deepEqual(facts(signature), [true, true, "revision", "document-changed"], label);
    assert.deepEqual([signature.changesAfterSigning.classification, changes(signature)], ["other", ["-SIGN_CHANGE_SIGNATURE_FIELD_UNSIGNED"]], label);
    assert.equal(signature.changesAfterSigning.items[0].params.page, 1, label);
    assert.deepEqual(codes(signature), ["SIGN_CHANGED_AFTER_SIGNING:warning"], label);
    assert.deepEqual(report.unsignedFields.map((field) => [field.name, field.pageIndex, field.visible]), [["Signature9", 0, true]], label);
    // the signer is still who the certificate says: it is the document that no longer is what was signed
    assert.equal(signature.trust.status, "trusted", label);
    assert.equal(levelOf(signature), "invalid", label);
    const said = words(signature);
    assert.equal(said.tone, "bad", label);
    assert.deepEqual(said.details, ["A signature field that draws on page 1 was added after this signature, and no signature that verifies fills it. Nobody signed what it shows."], label);
    assert.doesNotMatch(JSON.stringify(said), /data for checking signatures/, label);
  }
  // "whatever its /Rect": an appearance stream draws where its own matrix puts it
  const noSize = (await inspect(await appendSignatureField(made.signed, { rect: [0, 0, 0, 0] }))).signatures[0];
  assert.deepEqual([noSize.verdict, changes(noSize)], ["document-changed", ["-SIGN_CHANGE_SIGNATURE_FIELD_UNSIGNED"]]);
  // on the second page: the sentence names that page
  const second = (await inspect(await appendSignatureField(made.signed, { pageIndex: 1 }))).signatures[0];
  assert.match(words(second).details[0], /^A signature field that draws on page 2 was added/);
});

test("additions: after two signatures the same forgery takes both down; nothing that came before the first is blamed", async () => {
  const report = await inspect(await appendSignatureField(made.twice));
  const [one, two] = report.signatures;
  assert.deepEqual([facts(one), facts(two)], [[true, true, "revision", "document-changed"], [true, true, "revision", "document-changed"]]);
  assert.deepEqual(changes(two), ["-SIGN_CHANGE_SIGNATURE_FIELD_UNSIGNED"]);
  // the first signature: the second one is named as what it is, the forgery as what it is
  assert.ok(changes(one).includes("+SIGN_CHANGE_SIGNATURE_FIELD_ADDED") && changes(one).includes("-SIGN_CHANGE_SIGNATURE_FIELD_UNSIGNED"), JSON.stringify(changes(one)));
  assert.deepEqual([levelOf(one), levelOf(two)], ["invalid", "invalid"]);
});

test("additions: a new field that points at a signature made earlier is not a signature (the reviewer's f4b)", async () => {
  const earlier = /\/V (\d+ \d+ R)/.exec(latin1(made.signed))[1];
  for (const appearance of [COVER_CONTENT, null]) {
    const report = await inspect(await appendSignatureField(made.signed, { value: earlier, appearance }));
    assert.equal(report.signatures.length, 1);
    const [signature] = report.signatures;
    assert.deepEqual([signature.verdict, changes(signature)], ["document-changed", ["-SIGN_CHANGE_SIGNATURE_FIELD_REUSED"]]);
    assert.equal(levelOf(signature), "invalid");
    assert.match(words(signature).details[0], /^A signature field was added after this signature that points at a signature made earlier\./);
  }
});

test("additions: an empty signature field that cannot draw, changed document properties and bytes that are no revision are warnings, each with its name", async () => {
  const cases = [
    ["an empty field without an appearance", await appendSignatureField(made.signed, { appearance: null }), "SIGN_CHANGE_SIGNATURE_FIELD_EMPTY", /^An empty signature field was added on page 1 after this signature\./],
    ["the same without a size", await appendSignatureField(made.signed, { appearance: null, rect: [0, 0, 0, 0] }), "SIGN_CHANGE_SIGNATURE_FIELD_EMPTY", /^An empty signature field was added/],
    ["a changed title (the reviewer's f2b)", await changeInfo(made.signed), "SIGN_CHANGE_METADATA", /^The document properties were changed after this signature, and no signature covers that change\./],
    ["bytes that are not a revision (f1)", new Uint8Array([...made.signed, ...Buffer.from("\n% trailing junk that no signature covers\n", "latin1")]), "SIGN_CHANGE_UNEXPLAINED_DATA", /^Data was appended to the file after this signature without changing the document\./]
  ];
  for (const [label, bytes, code, sentence] of cases) {
    const [signature] = (await inspect(bytes)).signatures;
    assert.deepEqual(facts(signature), [true, true, "revision", "valid-with-warnings"], label);
    assert.deepEqual([signature.changesAfterSigning.classification, changes(signature), unexplained(signature)], ["signatures-only", [`+${code}`], [code]], label);
    assert.deepEqual(codes(signature), ["SIGN_LATER_REVISIONS:info", `${code}:warning`], label);
    assert.equal(signature.changesAfterSigning.onlyValidationData, false, label);
    assert.equal(levelOf(signature), "warnings", label);
    const said = words(signature);
    assert.equal(said.tone, "warn", label);
    assert.equal(said.text, "This signature covers an earlier version of the document. What was added afterwards is not covered by any signature.", label);
    assert.equal(said.details.length, 1, label);
    assert.match(said.details[0], sentence, label);
  }
});

test("additions: what stays green: a second signature, a visible one (said), validation data (said only when the engine says so)", async () => {
  let [one, two] = (await inspect(made.twice)).signatures;
  assert.deepEqual([facts(one), facts(two)], [[true, true, "revision", "valid"], [true, true, "whole-file", "valid"]]);
  assert.deepEqual([changes(one).sort(), unexplained(one), codes(one)], [["+SIGN_CHANGE_SIGNATURE_FIELD_ADDED", "+SIGN_CHANGE_SIGNATURE_WIDGET_ADDED"], [], ["SIGN_LATER_REVISIONS:info"]]);
  assert.deepEqual([levelOf(one), levelOf(two)], ["valid", "valid"]);
  assert.deepEqual(words(one), { tone: "info", text: "This signature covers an earlier version of the document. Added later: 1 signature.", details: [] });

  [one] = (await inspect(made.twiceVisible)).signatures;
  assert.deepEqual([one.verdict, levelOf(one)], ["valid", "valid"]);
  const placed = one.changesAfterSigning.items.find((item) => item.code === "SIGN_CHANGE_SIGNATURE_WIDGET_ADDED");
  assert.deepEqual([placed.params.page, placed.params.visible], [1, true]);
  assert.deepEqual(words(one).details, ["A signature was placed on page 1."], "a visible signature draws on the page: that is said");

  const [only] = (await inspect(await addValidationData(made.signed))).signatures;
  assert.deepEqual([facts(only), changes(only), unexplained(only), only.changesAfterSigning.onlyValidationData], [[true, true, "revision", "valid"], ["+SIGN_CHANGE_VALIDATION_DATA"], [], true]);
  assert.equal(levelOf(only), "valid");
  assert.equal(words(only).text, "This signature covers an earlier version of the document. Added later: data for checking signatures.");
  // a signature AND validation data: both are named, neither by a guess
  [one] = (await inspect(await addValidationData(made.twice))).signatures;
  assert.deepEqual([one.verdict, one.changesAfterSigning.onlyValidationData, levelOf(one)], ["valid", false, "valid"]);
  assert.equal(words(one).text, "This signature covers an earlier version of the document. Added later: 1 signature.");
  assert.deepEqual(words(one).details, ["Information for checking signatures later was added (certificates and their revocation status)."]);
});

test("additions: document properties that a later signer's software updates in its own revision are covered by that signature; after it they are not", async () => {
  // as iText and Acrobat write it: the revision of the second signature carries a new /Info
  const signedOver = (await signPdf(await changeInfo(made.signed), { signer: signers.two, signingTime: LATER })).bytes;
  let [one, two] = (await inspect(signedOver)).signatures;
  assert.deepEqual([facts(one), facts(two)], [[true, true, "revision", "valid"], [true, true, "whole-file", "valid"]]);
  assert.deepEqual([changes(one).includes("+SIGN_CHANGE_METADATA"), unexplained(one), codes(one)], [true, [], ["SIGN_LATER_REVISIONS:info"]]);
  assert.deepEqual(one.changesAfterSigning.items.find((item) => item.code === "SIGN_CHANGE_METADATA").params, { what: "info", covered: true });
  assert.equal(levelOf(one), "valid");
  assert.deepEqual(words(one).details, ["The document properties were updated."]);
  // the same change AFTER the last signature: nobody signed it, and every signature before it says so
  [one, two] = (await inspect(await changeInfo(made.twice))).signatures;
  assert.deepEqual([one.verdict, two.verdict], ["valid-with-warnings", "valid-with-warnings"]);
  assert.deepEqual([unexplained(one), unexplained(two)], [["SIGN_CHANGE_METADATA"], ["SIGN_CHANGE_METADATA"]]);
  assert.deepEqual([levelOf(one), levelOf(two)], ["warnings", "warnings"]);
  assert.equal(words(one).text, "This signature covers an earlier version of the document. Added later: 1 signature.");
  assert.deepEqual(words(one).details, ["The document properties were changed after this signature, and no signature covers that change."]);
});

test("additions: a later signature vouches for its own appearance only as long as nothing was changed behind it", async () => {
  // an unsigned revision redefines the appearance stream of the SECOND signature: an object the first signature never saw
  const repainted = await appendRevision(made.twiceVisible, ({ context, catalog, name }) => {
    const fields = context.lookup(context.lookup(catalog.get(name("AcroForm"))).get(name("Fields")));
    const field = context.lookup(fields.get(fields.size() - 1));
    const stream = context.lookup(field.get(name("AP"))).get(name("N"));
    return { add: [{ ref: stream, body: `<< /Type /XObject /Subtype /Form /BBox [0 0 595 842] /Length ${COVER_CONTENT.length} >>\nstream\n${COVER_CONTENT}\nendstream` }] };
  });
  const [one, two] = (await inspect(repainted)).signatures;
  assert.deepEqual([facts(two), changes(two)], [[true, true, "revision", "document-changed"], ["-SIGN_CHANGE_OBJECT"]]);
  assert.deepEqual(facts(one), [true, true, "revision", "document-changed"]);
  assert.ok(changes(one).includes("-SIGN_CHANGE_OBJECT"), JSON.stringify(changes(one)));
  assert.deepEqual([levelOf(one), levelOf(two)], ["invalid", "invalid"]);
});

test("additions: a later signature that cannot be checked here, or does not verify, explains nothing", async () => {
  const second = (hash) => craftSignedPdf(made.signed, {
    prepare: { subFilter: SUBFILTER_PKCS7, signingTime: LATER },
    container: (signed) => handMadeCms(signed, { certificate: CERTS.signer1, privateKeyPkcs8: KEYS.signer1, certificates: [CERTS.signer1, CERTS.intermediateCa, CERTS.rootCa], hash })
  });
  // control: the same construction with a hash the platform has
  let [one, two] = (await inspect(await second("sha256"))).signatures;
  assert.deepEqual([one.verdict, two.verdict, levelOf(one)], ["valid", "valid", "valid"]);
  // SHA-224: the platform cannot compute it
  [one, two] = (await inspect(await second("sha224"))).signatures;
  assert.equal(two.verdict, "unknown");
  assert.deepEqual([facts(one), unexplained(one)], [[true, true, "revision", "valid-with-warnings"], ["SIGN_CHANGE_SIGNATURE_UNVERIFIED"]]);
  assert.deepEqual(one.changesAfterSigning.items.find((item) => item.warning).params.reason, "unchecked");
  assert.ok(codes(one).includes("SIGN_CHANGE_SIGNATURE_UNVERIFIED:warning"));
  assert.equal(levelOf(one), "warnings");
  assert.deepEqual(words(one).details, ["A signature was added afterwards that could not be checked here, so what it added is not confirmed."]);
  // a second signature whose signed bytes were changed: invisible, it only fails to explain the addition ...
  [one, two] = (await inspect(breakNewestSignature(made.twice, "Signature2"))).signatures;
  assert.deepEqual([two.digestMatches, two.verdict], [false, "invalid"]);
  assert.deepEqual([facts(one), unexplained(one)], [[true, true, "revision", "valid-with-warnings"], ["SIGN_CHANGE_SIGNATURE_UNVERIFIED"]]);
  assert.equal(one.changesAfterSigning.items.find((item) => item.warning).params.reason, "failed");
  assert.deepEqual(words(one).details, ["A signature was added afterwards that does not verify, so nobody stands behind what it added."]);
  // ... with an appearance it is a field that draws and that no signature fills
  [one, two] = (await inspect(breakNewestSignature(made.twiceVisible, "Signature2"))).signatures;
  assert.equal(two.verdict, "invalid");
  assert.deepEqual([facts(one), changes(one)], [[true, true, "revision", "document-changed"], ["-SIGN_CHANGE_SIGNATURE_FIELD_UNSIGNED"]]);
  assert.equal(levelOf(one), "invalid");
});

test("additions: an existing empty field: signed later it is fine; given a page-sized appearance without a signature it is not", async () => {
  const form = await makeFormPdf({ fields: [{ name: "Approval", rect: [300, 500, 450, 550] }] });
  const one = (await signPdf(form, { signer: signers.one, signingTime: SIGNED_AT })).bytes;
  const filled = (await inspect((await signPdf(one, { signer: signers.two, signingTime: LATER, fieldName: "Approval", appearance: VISIBLE })).bytes)).signatures[0];
  assert.deepEqual([filled.verdict, changes(filled), levelOf(filled)], ["valid", ["+SIGN_CHANGE_SIGNATURE_FIELD_FILLED"], "valid"]);
  // the signature now shows where the empty field was: that is said
  assert.deepEqual([filled.changesAfterSigning.items[0].params.page, filled.changesAfterSigning.items[0].params.visible], [1, true]);
  assert.deepEqual(words(filled), { tone: "info", text: "This signature covers an earlier version of the document. Added later: 1 signature.", details: ["A signature field that already existed on page 1 was signed."] });
  // the empty field is moved over the whole page and given something to draw; nobody signs it
  const altered = await appendRevision(one, ({ context, catalog, name, allocate }) => {
    const fields = context.lookup(context.lookup(catalog.get(name("AcroForm"))).get(name("Fields")));
    const field = context.lookup(fields.get(0));
    const stream = allocate();
    field.set(name("Rect"), context.obj([0, 0, 595, 842]));
    field.set(name("AP"), context.obj({ N: stream }));
    return { rewrite: [fields.get(0)], add: [{ ref: stream, body: `<< /Type /XObject /Subtype /Form /BBox [0 0 595 842] /Length ${COVER_CONTENT.length} >>\nstream\n${COVER_CONTENT}\nendstream` }] };
  });
  const [signature] = (await inspect(altered)).signatures;
  assert.deepEqual([facts(signature), changes(signature)], [[true, true, "revision", "document-changed"], ["-SIGN_CHANGE_SIGNATURE_FIELD_ALTERED"]]);
  assert.deepEqual([...signature.changesAfterSigning.items[0].params.keys].sort(), ["AP", "Rect"]);
  assert.equal(levelOf(signature), "invalid");
  assert.deepEqual(words(signature).details, ["A signature field that already existed was altered."]);
});

test("additions: an empty field whose widget is an object of its own: the widget follows the rules of its field", async () => {
  // field and widget as two objects (as form designers write them)
  const { PDFDocument, PDFName, PDFString } = pdfLib;
  const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
  const page = doc.getPages()[0];
  const fieldRef = doc.context.nextRef();
  const widgetRef = doc.context.nextRef();
  doc.context.assign(fieldRef, doc.context.obj({ FT: "Sig", T: PDFString.of("Approval"), Kids: [widgetRef] }));
  doc.context.assign(widgetRef, doc.context.obj({ Type: "Annot", Subtype: "Widget", F: 4, Rect: [300, 500, 450, 550], P: page.ref, Parent: fieldRef }));
  page.node.set(PDFName.of("Annots"), doc.context.obj([widgetRef]));
  doc.catalog.set(PDFName.of("AcroForm"), doc.context.register(doc.context.obj({ Fields: [fieldRef] })));
  const form = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
  const one = (await signPdf(form, { signer: signers.one, signingTime: SIGNED_AT })).bytes;
  // only the WIDGET object is rewritten: a page-sized rectangle and an appearance, no signature
  const altered = await appendRevision(one, ({ context, ref, allocate, name }) => {
    const stream = allocate();
    const widget = context.lookup(ref(widgetRef.objectNumber));
    widget.set(name("Rect"), context.obj([0, 0, 595, 842]));
    widget.set(name("AP"), context.obj({ N: stream }));
    return { rewrite: [ref(widgetRef.objectNumber)], add: [{ ref: stream, body: `<< /Type /XObject /Subtype /Form /BBox [0 0 595 842] /Length ${COVER_CONTENT.length} >>\nstream\n${COVER_CONTENT}\nendstream` }] };
  });
  const [signature] = (await inspect(altered)).signatures;
  assert.deepEqual([signature.verdict, changes(signature)], ["document-changed", ["-SIGN_CHANGE_SIGNATURE_FIELD_ALTERED"]]);
  // signed later by a signature that verifies, the same two objects change and nothing is wrong
  const filled = (await inspect((await signPdf(one, { signer: signers.two, signingTime: LATER, fieldName: "Approval", appearance: VISIBLE })).bytes)).signatures;
  assert.deepEqual(filled.map((entry) => [entry.fieldName, entry.verdict]), [["Signature1", "valid"], ["Approval", "valid"]]);
  assert.ok(filled[0].changesAfterSigning.items.every((item) => item.allowed && !item.warning), JSON.stringify(filled[0].changesAfterSigning.items));
  assert.ok(changes(filled[0]).includes("+SIGN_CHANGE_SIGNATURE_FIELD_FILLED"));
});

test("additions: a certification is checked against everything that came later, whatever its level", async () => {
  for (const level of [1, 2, 3]) {
    const base = await certified(level);
    // the forgery: a violation at every level
    let [signature] = (await inspect(await appendSignatureField(base))).signatures;
    assert.deepEqual([signature.isCertification, signature.docMdp.level, signature.digestMatches, signature.signatureValid], [true, level, true, true], `level ${level}`);
    assert.equal(signature.verdict, level === 1 ? "invalid" : "document-changed", `level ${level}`);
    assert.deepEqual(changes(signature), ["-SIGN_CHANGE_SIGNATURE_FIELD_UNSIGNED"], `level ${level}`);
    assert.equal(codes(signature).includes("SIGN_DOCMDP_VIOLATION:error"), level === 1, `level ${level}`);
    assert.equal(levelOf(signature), "invalid", `level ${level}`);
    // validation data is allowed at every level
    [signature] = (await inspect(await addValidationData(base))).signatures;
    assert.deepEqual([signature.verdict, codes(signature), levelOf(signature)], ["valid", ["SIGN_LATER_REVISIONS:info"], "valid"], `level ${level}`);
    // what is harmless but explained by nothing: a warning, and under "no changes" a broken lock
    for (const [what, bytes] of [["an empty field", await appendSignatureField(base, { appearance: null })], ["new properties", await changeInfo(base)]]) {
      [signature] = (await inspect(bytes)).signatures;
      assert.equal(signature.verdict, level === 1 ? "invalid" : "valid-with-warnings", `level ${level}, ${what}`);
      assert.equal(levelOf(signature), level === 1 ? "invalid" : "warnings", `level ${level}, ${what}`);
      if (level === 1) assert.deepEqual(signature.problems.find((entry) => entry.code === "SIGN_DOCMDP_VIOLATION"), { code: "SIGN_DOCMDP_VIOLATION", severity: "error", params: { what: "other" } }, what);
    }
  }
  // The certification is judged by what the signature itself declares: an unsigned revision that takes the
  // catalog's pointer to it away (/Perms) does not switch the check off.
  const unpinned = await appendRevision(await certified(1), ({ catalog, catalogRef, name }) => {
    catalog.delete(name("Perms"));
    return { rewrite: [catalogRef] };
  });
  const report = await inspect(unpinned);
  const [lock] = report.signatures;
  assert.deepEqual([report.document.certification, lock.isCertification, lock.docMdp], [null, false, { level: 1, inCatalog: false }]);
  assert.deepEqual([facts(lock), changes(lock), unexplained(lock)], [[true, true, "revision", "invalid"], ["+SIGN_CHANGE_CATALOG_ENTRY"], ["SIGN_CHANGE_CATALOG_ENTRY"]]);
  assert.ok(codes(lock).includes("SIGN_DOCMDP_VIOLATION:error"));
  assert.equal(levelOf(lock), "invalid");
  assert.equal(describeCode("SIGN_DOCMDP_VIOLATION", { what: "other" }), "This signature locked the document against every change, but the file was changed afterwards. That breaks the lock.");
  assert.notEqual(describeCode("SIGN_DOCMDP_VIOLATION", { what: "signature" }), describeCode("SIGN_DOCMDP_VIOLATION", { what: "other" }));
});

test("additions: safety property: no single-byte change in the revision of a later VISIBLE signature leaves the earlier signature good while the later one fails", async () => {
  const good = (signature) => Boolean(signature) && (signature.verdict === "valid" || signature.verdict === "valid-with-warnings");
  let seed = 20261129;
  const random = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const outcomes = new Set();
  for (let i = 0; i < 160; i++) {
    const offset = made.signed.length + Math.floor(random() * (made.twiceVisible.length - made.signed.length));
    const mutated = Uint8Array.from(made.twiceVisible);
    mutated[offset] ^= 1 << Math.floor(random() * 8);
    const report = await inspect(mutated); // must not throw
    const [earlier, ...rest] = report.signatures;
    const later = rest.at(-1) || null;
    outcomes.add(`${earlier.verdict}|${later ? later.verdict : "gone"}`);
    const label = `byte ${offset}: the first signature is ${earlier.verdict}, the later one ${later ? later.verdict : "gone"}`;
    // plain "valid" only next to a later signature that verifies ...
    if (earlier.verdict === "valid") assert.ok(good(later), label);
    // ... and a warning at best when the engine itself says that the later one explains nothing (it could not be
    // checked, or it fails and the change took away what its field could paint)
    if (earlier.verdict === "valid-with-warnings" && !good(later)) assert.ok(unexplained(earlier).some((code) => code === "SIGN_CHANGE_SIGNATURE_UNVERIFIED" || code === "SIGN_CHANGE_SIGNATURE_FIELD_EMPTY"), label);
    // the first signature's own bytes were never touched
    assert.deepEqual([earlier.digestMatches, earlier.signatureValid], [true, true]);
  }
  assert.ok(outcomes.has("document-changed|invalid") && outcomes.has("valid|valid"), [...outcomes].join(", "));
});

test("additions: every finding of this kind has a sentence of its own in English and in Vietnamese", () => {
  const cases = [
    ["SIGN_CHANGE_SIGNATURE_FIELD_UNSIGNED", { page: 3, object: "12 0" }, /draws on page 3/, /trang 3/],
    ["SIGN_CHANGE_SIGNATURE_FIELD_UNSIGNED", { page: null, object: "12 0" }, /can draw on a page/, /có thể vẽ nội dung lên trang/],
    ["SIGN_CHANGE_SIGNATURE_FIELD_REUSED", { page: 1, object: "12 0" }, /points at a signature made earlier/, /chữ ký số đã có từ trước/],
    ["SIGN_CHANGE_TIMESTAMP_DRAWS", { page: 3, object: "12 0" }, /^A timestamp that shows on page 3 was added after this signature\. A timestamp says when, not who: nobody signed what it shows\.$/, /^Một dấu thời gian hiển thị trên trang 3 .* chỉ cho biết thời điểm, không cho biết ai ký/],
    ["SIGN_CHANGE_TIMESTAMP_DRAWS", { page: null, object: "12 0" }, /^A timestamp that can show on a page was added after this signature\. A timestamp says when, not who: nobody signed what it shows\.$/, /^Một dấu thời gian có thể hiển thị trên trang .* chỉ cho biết thời điểm, không cho biết ai ký/],
    ["SIGN_CHANGE_SIGNATURE_FIELD_EMPTY", { page: 2, object: "12 0" }, /^An empty signature field was added on page 2/, /^Một trường chữ ký trống đã được thêm vào trang 2/],
    ["SIGN_CHANGE_SIGNATURE_FIELD_EMPTY", { page: null, object: "12 0" }, /^An empty signature field was added after this signature/, /^Một trường chữ ký trống đã được thêm sau/],
    ["SIGN_CHANGE_SIGNATURE_UNVERIFIED", { page: 1, object: "12 0", reason: "unchecked" }, /^A signature was added afterwards that could not be checked here/, /^Sau đó có một chữ ký số .*không kiểm tra được tại đây/],
    ["SIGN_CHANGE_SIGNATURE_UNVERIFIED", { page: 1, object: "12 0", reason: "failed" }, /does not verify/, /không xác minh được/],
    ["SIGN_CHANGE_SIGNATURE_UNVERIFIED", { page: 1, object: "12 0", reason: "timestamp-failed" }, /^A timestamp was added afterwards that does not verify, so nothing stands behind what its version changed\.$/, /^Sau đó có một dấu thời gian được thêm vào nhưng không xác minh được, nên không có gì bảo đảm cho những gì phiên bản đó thay đổi\.$/],
    ["SIGN_CHANGE_ANNOTATION_ORDER", { page: 3 }, /^The order of the comments, links or form fields on page 3 was changed after this signature, so something else may now lie on top\.$/, /^Thứ tự của các ghi chú, liên kết hoặc trường biểu mẫu trên trang 3 đã bị thay đổi sau chữ ký số này, nên nội dung khác có thể đang nằm đè lên trên\.$/],
    ["SIGN_CHANGE_SIGNATURE_WIDGET_ADDED", { page: 2, object: "12 0", visible: true, signature: "12 0", signerVerified: true }, /^A signature was placed on page 2\.$/, /^Một chữ ký số đã được đặt ở trang 2\.$/],
    ["SIGN_CHANGE_SIGNATURE_WIDGET_ADDED", { page: 2, object: "12 0", visible: true, signature: "12 0", signerVerified: false }, /^A signature whose signer is not verified was placed on page 2\.$/, /^Một chữ ký số chưa xác minh người ký đã được đặt ở trang 2\.$/],
    ["SIGN_CHANGE_SIGNATURE_FIELD_FILLED", { page: 2, object: "12 0", visible: true, signature: "12 0", signerVerified: true }, /^A signature field that already existed on page 2 was signed\.$/, /^Một trường chữ ký có sẵn ở trang 2 đã được ký\.$/],
    ["SIGN_CHANGE_SIGNATURE_FIELD_FILLED", { page: 2, object: "12 0", visible: true, signature: "12 0", signerVerified: false }, /^A signature field that already existed on page 2 was signed by a signer who is not verified\.$/, /^Một trường chữ ký có sẵn ở trang 2 đã được ký, nhưng người ký chưa được xác minh\.$/],
    ["SIGN_CHANGE_SIGNATURE_FIELD_FILLED", { page: null, object: "12 0", visible: false, signature: "12 0", signerVerified: false }, /^A signature field that already existed was signed by a signer who is not verified\.$/, /^Một trường chữ ký có sẵn đã được ký, nhưng người ký chưa được xác minh\.$/],
    ["SIGN_CHANGE_METADATA", { what: "info", covered: false, housekeeping: true }, /^The document properties were updated\.$/, /^Thuộc tính tài liệu đã được cập nhật\.$/],
    ["SIGN_CHANGE_UNEXPLAINED_DATA", {}, /^Data was appended to the file/, /tệp được nối thêm dữ liệu/],
    ["SIGN_CHANGE_METADATA", { what: "info", covered: false }, /no signature covers that change/, /^Thuộc tính tài liệu đã bị thay đổi/],
    ["SIGN_CHANGE_METADATA", { what: "xmp", covered: true }, /^The document properties were updated\.$/, /^Thuộc tính tài liệu đã được cập nhật\.$/],
    ["SIGN_CHANGE_CATALOG_ENTRY", { key: "Perms", covered: false }, /^A document setting was changed after this signature/, /^Một thiết lập của tài liệu đã bị thay đổi/],
    ["SIGN_CHANGE_CATALOG_ENTRY", { key: "Version", covered: true }, /that signing may update/, /việc ký được phép cập nhật/],
    ["SIGN_DOCMDP_VIOLATION", { what: "signature" }, /another signature was added later/, /một chữ ký số khác/],
    ["SIGN_DOCMDP_VIOLATION", { what: "other" }, /the file was changed afterwards/, /tệp vẫn bị thay đổi/],
    ["SIGN_DOCMDP_VISIBLE_SIGNATURE", {}, /^A visible signature was added after the certification\./, /^Một chữ ký hiển thị đã được thêm sau khi tài liệu được chứng thực\./]
  ];
  const before = getLanguage();
  try {
    for (const [code, params, english, vietnamese] of cases) {
      setLanguage("en");
      const en = describeCode(code, params);
      setLanguage("vi");
      const vi = describeCode(code, params);
      assert.match(en, english, `${code} ${JSON.stringify(params)}`);
      assert.match(vi, vietnamese, `${code} ${JSON.stringify(params)}`);
      // an object number, a key of the file format or an enumeration value is never printed
      for (const text of [en, vi]) assert.doesNotMatch(text, /12 0|Perms|Version|unchecked|failed|info|xmp|[{}?]/, text);
    }
  } finally {
    setLanguage(before);
  }
});

test("additions: a document timestamp is allowed after any signature, also after a certification that allows no changes", async () => {
  /** A document timestamp (ETSI.RFC3161) of a time-stamp authority in memory, appended to `input`. */
  const stamp = (input, patch = () => {}) => craftSignedPdf(input, {
    prepare: { subFilter: SUBFILTER_PADES, signingTime: LATER },
    patch: (prepared) => {
      replaceInPlace(prepared.bytes, "/SubFilter /ETSI.CAdES.detached", "/SubFilter /ETSI.RFC3161");
      patch(prepared);
    },
    container: async (signed) => {
      const response = Buffer.from(await fakeTsa({ certificate: CERTS.signer1, privateKeyPkcs8: KEYS.signer1 }).request(buildTimeStampRequest(new Uint8Array(sha256(signed)))));
      return new Uint8Array(derRaw(response, derChildren(response, derAt(response, 0))[1]));
    }
  });
  let [one, two] = (await inspect(await stamp(made.signed))).signatures;
  assert.deepEqual([two.kind, two.digestMatches, two.signatureValid, two.coverage.status], ["document-timestamp", true, true, "whole-file"]);
  assert.deepEqual([facts(one), unexplained(one), codes(one), one.changesAfterSigning.laterSignatures.map((entry) => entry.kind)], [[true, true, "revision", "valid"], [], ["SIGN_LATER_REVISIONS:info"], ["document-timestamp"]]);
  assert.equal(levelOf(one), "valid");
  assert.equal(words(one).text, "This signature covers an earlier version of the document. Added later: 1 timestamp.");
  // "no changes allowed": the signer refuses to extend such a document, so the revision is built on a copy that
  // claims level 2 and the original byte is put back before the timestamp is computed
  const locked = await certified(1);
  const level = latin1(locked).lastIndexOf("/P 1 /V /1.2") + 3;
  const pretending = Uint8Array.from(locked);
  pretending[level] = "2".charCodeAt(0);
  const stamped = await stamp(pretending, (prepared) => void (prepared.bytes[level] = "1".charCodeAt(0)));
  assert.ok(sameBytes(stamped.subarray(0, locked.length), locked));
  [one, two] = (await inspect(stamped)).signatures;
  assert.deepEqual([one.isCertification, one.docMdp.level, two.kind], [true, 1, "document-timestamp"]);
  assert.deepEqual([facts(one), codes(one), levelOf(one)], [[true, true, "revision", "valid"], ["SIGN_LATER_REVISIONS:info"], "valid"]);
  // ... and validation data on top of it changes nothing
  [one] = (await inspect(await addValidationData(stamped))).signatures;
  assert.deepEqual([one.verdict, codes(one)], ["valid", ["SIGN_LATER_REVISIONS:info"]]);
});

test("additions: a certified document that later got a visible signature in a NEW field: a warning on the certification, never green, never invalid (signing#3)", async () => {
  for (const level of [2, 3]) {
    const base = await certified(level);
    const visible = (await inspect((await signPdf(base, { signer: signers.two, signingTime: LATER, appearance: VISIBLE })).bytes)).signatures;
    assert.deepEqual(visible.map(facts), [[true, true, "revision", "valid-with-warnings"], [true, true, "whole-file", "valid"]], `level ${level}`);
    assert.deepEqual(codes(visible[0]), ["SIGN_LATER_REVISIONS:info", "SIGN_DOCMDP_VISIBLE_SIGNATURE:warning"], `level ${level}`);
    assert.deepEqual(visible.map(levelOf), ["warnings", "valid"], `level ${level}`);
    // the invisible signature keeps the certification as it was (strict validators agree)
    const invisible = (await inspect((await signPdf(base, { signer: signers.two, signingTime: LATER })).bytes)).signatures;
    assert.deepEqual([invisible.map((entry) => entry.verdict), codes(invisible[0]), invisible.map(levelOf)], [["valid", "valid"], ["SIGN_LATER_REVISIONS:info"], ["valid", "valid"]], `level ${level}`);
  }
  assert.equal(describeCode("SIGN_DOCMDP_VISIBLE_SIGNATURE", {}), "A visible signature was added after the certification. Strict programs treat that as a change the certification does not allow.");
  // a visible signature in a field the certified document already had is what the certification foresaw
  const form = await makeFormPdf({ fields: [{ name: "Approval", rect: [300, 500, 450, 550] }] });
  const base = await certified(2, { input: form });
  const filled = (await inspect((await signPdf(base, { signer: signers.two, signingTime: LATER, fieldName: "Approval", appearance: VISIBLE })).bytes)).signatures;
  assert.deepEqual([filled.map((entry) => entry.verdict), codes(filled[0])], [["valid", "valid"], ["SIGN_LATER_REVISIONS:info"]]);
});

// ---- fix round 3 (NOTES M11): a document timestamp never stands for what a page shows ----------------------------
//
// A timestamp says WHEN. Whoever composes a revision chooses what the widget of its timestamp field paints, and a
// time-stamp service stamps the hash it is sent for everybody (here: a self-made one). So a later timestamp
// explains its own field only as long as that field cannot show anything on a page.

const PAGE_SIZED = [0, 0, 595, 842];
const TIMESTAMP_DRAWS = "A timestamp that shows on page 1 was added after this signature. A timestamp says when, not who: nobody signed what it shows.";
let anyTsa = null;
/** A time-stamp authority anybody can set up: a self-signed certificate that nobody trusts. */
const selfMadeTsa = () => {
  if (!anyTsa) {
    const mallory = makeTestCertificate({ commonName: "Mallory TSA", extendedKeyUsage: ["1.3.6.1.5.5.7.3.8"] });
    anyTsa = { certificate: mallory.certificate, privateKeyPkcs8: mallory.privateKeyPkcs8 };
  }
  return anyTsa;
};
/** A document timestamp written by the product's own writer (the construction of the coordinator's probe). */
const stampWithWriter = (input, appearance = null, prepare = {}) => craftSignedPdf(input, {
  prepare: { subFilter: SUBFILTER_PADES, signingTime: LATER, ...(appearance ? { appearance } : {}), ...prepare },
  patch: (prepared) => void replaceInPlace(prepared.bytes, "/SubFilter /ETSI.CAdES.detached", "/SubFilter /ETSI.RFC3161"),
  container: timestampToken(selfMadeTsa())
});
/** A document timestamp whose field and widget are typed by hand. */
const stampByHand = (input, options = {}) => appendDocumentTimestamp(input, { tsa: selfMadeTsa(), ...options });
const bannerWords = (report) => {
  const banner = bannerOf(summarize([{ sourceId: "s", name: "x.pdf", status: "done", report }]));
  return [banner.tone, t(banner.text, banner.params)];
};

test("timestamp: one that cannot show anything on a page keeps the earlier signature valid, whoever runs the service (M11)", async () => {
  const cases = [
    ["invisible, as the product's writer makes it", await stampWithWriter(made.signed)],
    ["invisible, typed by hand", await stampByHand(made.signed)],
    ["a zero rectangle with an EMPTY appearance stream (what PDF/A writers produce)", await stampByHand(made.signed, { appearance: "" })],
    ["a zero rectangle with an appearance stream that has content", await stampByHand(made.signed, { appearance: COVER_CONTENT })],
    ["a zero rectangle with appearance characteristics", await stampByHand(made.signed, { mk: "<< /BG [1 1 1] /BC [1 0 0] >>" })],
    ["a rectangle with a width but no height, with an appearance", await stampByHand(made.signed, { rect: [0, 0, 595, 0], appearance: COVER_CONTENT })],
    ["a rectangle with an area, but neither appearance nor appearance characteristics", await stampByHand(made.signed, { rect: PAGE_SIZED })],
    ["the widget as a kid of the field, nothing to show", await stampByHand(made.signed, { placement: "kid", appearance: "" })],
    ["in a file with cross-reference streams", await stampByHand(made.signedStream, { appearance: "" })]
  ];
  for (const [label, bytes] of cases) {
    const report = await inspect(bytes);
    const [one, two] = report.signatures;
    assert.deepEqual([two.kind, two.digestMatches, two.signatureValid, two.coverage.status, two.verdict], ["document-timestamp", true, true, "whole-file", "valid"], label);
    // nobody vouches for the service: the timestamp's own card says so, and it changes nothing for the signature
    assert.deepEqual([two.trust.status, levelOf(two)], ["untrusted", "unverified"], label);
    assert.deepEqual([facts(one), unexplained(one), codes(one)], [[true, true, "revision", "valid"], [], ["SIGN_LATER_REVISIONS:info"]], label);
    assert.deepEqual([one.changesAfterSigning.classification, one.changesAfterSigning.items.every((item) => item.allowed && !item.warning)], ["signatures-only", true], label);
    assert.equal(levelOf(one), "valid", label);
    // nothing says "A signature was placed on page N" (or "was signed") about a timestamp
    assert.deepEqual(words(one), { tone: "info", text: "This signature covers an earlier version of the document. Added later: 1 timestamp.", details: [] }, label);
    assert.ok(one.changesAfterSigning.items.every((item) => item.params.visible !== true), label);
    assert.deepEqual(bannerWords(report), ["success", "This document has 1 digital signature. It is valid."], label);
  }
});

test("timestamp: one that shows on a page is a change that is not allowed: the earlier signature is invalid and the banner red (M11)", async () => {
  const stream = (await signPdf(await makeSignablePdf({ objectStreams: true }), { signer: signers.one, signingTime: SIGNED_AT })).bytes;
  const cases = [
    ["page-sized, as the product's writer makes it (the forgery of the probe)", await stampWithWriter(made.signed, { pageIndex: 0, rect: PAGE_SIZED, png: STAMP, fit: "stretch" }), 1],
    ["small, as the product's writer makes it", await stampWithWriter(made.signed, VISIBLE), 1],
    ["page-sized, typed by hand, on the second page", await stampByHand(made.signed, { rect: PAGE_SIZED, appearance: COVER_CONTENT, pageIndex: 1 }), 2],
    ["an EMPTY appearance stream in a rectangle with an area", await stampByHand(made.signed, { rect: [60, 60, 240, 120], appearance: "" }), 1],
    ["appearance characteristics only (/MK), in a rectangle with an area", await stampByHand(made.signed, { rect: PAGE_SIZED, mk: "<< /BG [1 1 1] /BC [1 0 0] >>" }), 1],
    ["the widget is a kid of the field", await stampByHand(made.signed, { rect: PAGE_SIZED, appearance: COVER_CONTENT, placement: "kid" }), 1],
    ["the widget is the 70th kid of the field", await stampByHand(made.signed, { rect: PAGE_SIZED, appearance: COVER_CONTENT, placement: "kid", kidsBefore: 69 }), 1],
    ["the widget names the field as its /Parent without being one of its /Kids", await stampByHand(made.signed, { rect: PAGE_SIZED, appearance: COVER_CONTENT, placement: "stray" }), 1],
    ["a rectangle of five numbers (viewers that read the first four draw it)", await stampByHand(made.signed, { rect: "[0 0 595 842 0]", appearance: COVER_CONTENT }), 1],
    ["on no page at all", await stampByHand(made.signed, { rect: PAGE_SIZED, appearance: COVER_CONTENT, placement: "off-page" }), null],
    ["a token that could not be checked here (SHA-224)", await stampByHand(made.signed, { rect: PAGE_SIZED, appearance: COVER_CONTENT, tsaOptions: { imprintHash: "sha224" } }), 1],
    ["in a file with cross-reference streams", await stampByHand(stream, { rect: PAGE_SIZED, appearance: COVER_CONTENT }), 1]
  ];
  for (const [label, bytes, page] of cases) {
    const report = await inspect(bytes);
    const [one, two] = report.signatures;
    assert.equal(two.kind, "document-timestamp", label);
    assert.deepEqual(facts(one), [true, true, "revision", "document-changed"], label);
    assert.deepEqual([one.changesAfterSigning.classification, changes(one)], ["other", ["-SIGN_CHANGE_TIMESTAMP_DRAWS"]], label);
    assert.deepEqual([Object.keys(one.changesAfterSigning.items[0].params).sort(), one.changesAfterSigning.items[0].params.page], [["object", "page"], page], label);
    assert.deepEqual(codes(one), ["SIGN_CHANGED_AFTER_SIGNING:warning"], label);
    // the signer is still who the certificate says: it is the document that no longer is what was signed
    assert.equal(one.trust.status, "trusted", label);
    assert.equal(levelOf(one), "invalid", label);
    const said = words(one);
    assert.equal(said.tone, "bad", label);
    assert.deepEqual(said.details, [page === null ? "A timestamp that can show on a page was added after this signature. A timestamp says when, not who: nobody signed what it shows." : TIMESTAMP_DRAWS.replace("page 1", `page ${page}`)], label);
    assert.doesNotMatch(JSON.stringify(said), /A signature was placed|A signature field that already existed/, label);
    assert.deepEqual(bannerWords(report), ["error", "This document has 1 digital signature. It is invalid."], label);
  }
  // the timestamp itself is what it was: a stamp of a service nobody vouches for (its card says so)
  const [, stampEntry] = (await inspect(cases[0][1])).signatures;
  assert.deepEqual([stampEntry.verdict, levelOf(stampEntry)], ["valid", "unverified"]);
  // a token that does not verify explains nothing at all: the field is one that draws and that nothing fills (round 2)
  const [failing] = (await inspect(await stampByHand(made.signed, { rect: PAGE_SIZED, appearance: COVER_CONTENT, tsaOptions: { wrongImprint: true } }))).signatures;
  assert.deepEqual([failing.verdict, changes(failing)], ["document-changed", ["-SIGN_CHANGE_SIGNATURE_FIELD_UNSIGNED"]]);
});

// REWRITTEN in fix round 4b. Regression pass 3 pinned here that such a timestamp "keeps today's warning"
// (SIGN_CHANGE_SIGNATURE_UNVERIFIED, reason "timestamp-unchecked"). Round 3 had decided (M11.1) that a timestamp
// "whether it verifies or could not be checked here" explains its own field while that field cannot show, and
// round 4 (M16) that a timestamp covers nothing either way: whether it could be checked says nothing about the
// document, it is a fact of the timestamp's own card. The warning made honest files read "Valid, with warnings"
// (a TSA on a brainpool curve, a token without its certificate) and a no-changes certification "Invalid".
test("timestamp: one that could not be checked here and cannot show explains its own field like one that verifies; its own card says that it could not be checked (M11.1, M16.6; round 4b)", async () => {
  const form = await makeFormPdf({ fields: [{ name: "Approval", rect: [300, 500, 450, 550] }] });
  const formSigned = (await signPdf(form, { signer: signers.one, signingTime: SIGNED_AT })).bytes;
  const locked = (await signPdf(made.pdf, { signer: signers.one, signingTime: SIGNED_AT, certify: 1 })).bytes;
  const cases = [
    ["a new invisible timestamp field, a checksum the browser lacks", await stampByHand(made.signed, { tsaOptions: { imprintHash: "sha224" } })],
    ["an existing empty field that the timestamp fills, nothing to show", await stampByHand(formSigned, { fill: "Approval", tsaOptions: { imprintHash: "sha224" } })],
    ["after a certification that allows no changes", await stampByHand(locked, { tsaOptions: { imprintHash: "sha224" } })]
  ];
  for (const [label, bytes] of cases) {
    const report = await inspect(bytes);
    const [one, two] = report.signatures;
    assert.deepEqual([two.kind, two.verdict, levelOf(two)], ["document-timestamp", "unknown", "unknown"], label);
    assert.deepEqual([facts(one), unexplained(one), codes(one)], [[true, true, "revision", "valid"], [], ["SIGN_LATER_REVISIONS:info"]], label);
    assert.equal(levelOf(one), "valid", label);
    assert.deepEqual(words(one), { tone: "info", text: "This signature covers an earlier version of the document. Added later: 1 timestamp.", details: [] }, label);
    assert.deepEqual(bannerWords(report), ["success", "This document has 1 digital signature. It is valid."], label);
  }
  // what such a timestamp may not do is what no timestamp may: show on a page, or carry an action
  const [shows] = (await inspect(await stampByHand(locked, { rect: PAGE_SIZED, appearance: COVER_CONTENT, tsaOptions: { imprintHash: "sha224" } }))).signatures;
  assert.deepEqual([changes(shows), codes(shows).includes("SIGN_DOCMDP_VIOLATION:error"), levelOf(shows)], [["-SIGN_CHANGE_TIMESTAMP_DRAWS"], true, "invalid"]);
  const [acts] = (await inspect(await stampByHand(made.signed, { extra: "/A << /S /JavaScript /JS (1) >>", tsaOptions: { imprintHash: "sha224" } }))).signatures;
  assert.deepEqual([changes(acts), levelOf(acts)], [["-SIGN_CHANGE_ANNOTATION_ADDED"], "invalid"]);
  // a SIGNATURE that could not be checked here keeps its warning (accepted in round 3), and one that does not
  // verify explains nothing: both sentences in "additions: every finding of this kind has a sentence of its own ..."
});

test("timestamp: an empty signature field of the signed document that a timestamp fills (M11)", async () => {
  const form = await makeFormPdf({ fields: [{ name: "Approval", rect: [300, 500, 450, 550] }] });
  const one = (await signPdf(form, { signer: signers.one, signingTime: SIGNED_AT })).bytes;
  const shows = [
    ["it is given an appearance, typed by hand", await stampByHand(one, { fill: "Approval", appearance: COVER_CONTENT })],
    ["it is moved over the whole page and given an appearance", await stampByHand(one, { fill: "Approval", rect: PAGE_SIZED, appearance: COVER_CONTENT })],
    ["the product's writer stamps it", await stampWithWriter(one, VISIBLE, { fieldName: "Approval" })],
    ["it is given appearance characteristics", await stampByHand(one, { fill: "Approval", mk: "<< /BG [1 0 0] >>" })]
  ];
  for (const [label, bytes] of shows) {
    const report = await inspect(bytes);
    const [signature, stampEntry] = report.signatures;
    assert.deepEqual([stampEntry.kind, stampEntry.fieldName, stampEntry.verdict], ["document-timestamp", "Approval", "valid"], label);
    assert.deepEqual([facts(signature), changes(signature)], [[true, true, "revision", "document-changed"], ["-SIGN_CHANGE_TIMESTAMP_DRAWS"]], label);
    assert.equal(signature.changesAfterSigning.items[0].params.page, 1, label);
    assert.equal(levelOf(signature), "invalid", label);
    assert.deepEqual(words(signature).details, [TIMESTAMP_DRAWS], label);
    assert.equal(bannerWords(report)[0], "error", label);
  }
  // the field keeps its rectangle and gets nothing to show: a viewer paints nothing for it, and nothing is said about it
  const report = await inspect(await stampByHand(one, { fill: "Approval" }));
  const [quiet] = report.signatures;
  assert.deepEqual([facts(quiet), changes(quiet), levelOf(quiet)], [[true, true, "revision", "valid"], ["+SIGN_CHANGE_SIGNATURE_FIELD_FILLED"], "valid"]);
  assert.deepEqual(words(quiet), { tone: "info", text: "This signature covers an earlier version of the document. Added later: 1 timestamp.", details: [] });
  // control: the same field signed by a signature that verifies is what round 2 decided (said, and fine)
  const [signedLater] = (await inspect((await signPdf(one, { signer: signers.two, signingTime: LATER, fieldName: "Approval", appearance: VISIBLE })).bytes)).signatures;
  assert.deepEqual([signedLater.verdict, words(signedLater).details], ["valid", ["A signature field that already existed on page 1 was signed."]]);
});

test("timestamp: a visible one between two signatures takes the first one down; the last signature covers the whole file and stays valid (M11)", async () => {
  const between = (await signPdf(await stampWithWriter(made.signed, { pageIndex: 0, rect: PAGE_SIZED, png: STAMP, fit: "stretch" }), { signer: signers.two, signingTime: NOW })).bytes;
  let report = await inspect(between);
  let [one, stampEntry, last] = report.signatures;
  assert.deepEqual(report.signatures.map((entry) => entry.kind), ["signature", "document-timestamp", "signature"]);
  assert.deepEqual([facts(one), levelOf(one)], [[true, true, "revision", "document-changed"], "invalid"]);
  assert.ok(changes(one).includes("-SIGN_CHANGE_TIMESTAMP_DRAWS"), JSON.stringify(changes(one)));
  assert.deepEqual(words(one).details, [TIMESTAMP_DRAWS]);
  // the last signer signed the file as it is, the painted page included
  assert.deepEqual([facts(last), levelOf(last)], [[true, true, "whole-file", "valid"], "valid"]);
  assert.deepEqual([stampEntry.verdict, stampEntry.coverage.status], ["valid", "revision"]);
  assert.deepEqual(bannerWords(report), ["error", "This document has 2 digital signatures. 1 is invalid."]);
  // behind a second signature the same timestamp takes both down
  report = await inspect(await stampByHand(made.twice, { rect: PAGE_SIZED, appearance: COVER_CONTENT }));
  assert.deepEqual(report.signatures.map((entry) => [entry.kind, entry.verdict]), [["signature", "document-changed"], ["signature", "document-changed"], ["document-timestamp", "valid"]]);
  assert.deepEqual(bannerWords(report), ["error", "This document has 2 digital signatures. 2 are invalid."]);
  // control: an invisible timestamp between two signatures leaves everything as it was
  report = await inspect((await signPdf(await stampWithWriter(made.signed), { signer: signers.two, signingTime: NOW })).bytes);
  [one, stampEntry, last] = report.signatures;
  assert.deepEqual([one.verdict, stampEntry.verdict, last.verdict, levelOf(one), levelOf(last)], ["valid", "valid", "valid", "valid", "valid"]);
  assert.deepEqual(words(one), { tone: "info", text: "This signature covers an earlier version of the document. Added later: 1 signature, 1 timestamp.", details: [] });
  assert.deepEqual(bannerWords(report), ["success", "This document has 2 digital signatures. All are valid."]);
});

test("timestamp: a certification follows by itself: a timestamp that shows breaks it at every level, one that cannot show never does (M11)", async () => {
  for (const level of [1, 2, 3]) {
    const base = await certified(level);
    let [lock] = (await inspect(await stampByHand(base, { rect: PAGE_SIZED, appearance: COVER_CONTENT }))).signatures;
    assert.deepEqual([lock.isCertification, lock.docMdp.level, changes(lock)], [true, level, ["-SIGN_CHANGE_TIMESTAMP_DRAWS"]], `level ${level}`);
    assert.equal(lock.verdict, level === 1 ? "invalid" : "document-changed", `level ${level}`);
    assert.equal(codes(lock).includes("SIGN_DOCMDP_VIOLATION:error"), level === 1, `level ${level}`);
    assert.equal(levelOf(lock), "invalid", `level ${level}`);
    // invisible, with the empty appearance of a PDF/A writer, and with a rectangle that shows nothing: allowed
    // after every certification, and never the warning about a VISIBLE SIGNATURE
    for (const options of [{}, { appearance: "" }, { rect: PAGE_SIZED }]) {
      [lock] = (await inspect(await stampByHand(base, options))).signatures;
      assert.deepEqual([lock.verdict, codes(lock), levelOf(lock)], ["valid", ["SIGN_LATER_REVISIONS:info"], "valid"], `level ${level} ${JSON.stringify(options)}`);
    }
  }
});

test("timestamp: nor does it stand for what a field does: a timestamp field that carries an action is a form field nobody signed (sibling of M11)", async () => {
  const pageOpen = "/AA << /PO << /S /JavaScript /JS (1) >> >>";
  const cases = [
    ["an action when the page opens, on a widget without an area", await stampByHand(made.signed, { extra: pageOpen }), "A comment, a link or a form field was added to page 1."],
    ["an activation action", await stampByHand(made.signed, { extra: "/A << /S /JavaScript /JS (1) >>" }), "A comment, a link or a form field was added to page 1."],
    ["on the widget that is a kid of the field", await stampByHand(made.signed, { extra: pageOpen, placement: "kid" }), "A comment, a link or a form field was added to page 1."],
    ["on a field that is on no page", await stampByHand(made.signed, { extra: pageOpen, placement: "off-page" }), "A form field was added."]
  ];
  for (const [label, bytes, sentence] of cases) {
    const report = await inspect(bytes);
    const [one, two] = report.signatures;
    assert.deepEqual([two.kind, two.verdict], ["document-timestamp", "valid"], label);
    assert.deepEqual([facts(one), one.changesAfterSigning.classification, levelOf(one)], [[true, true, "revision", "document-changed"], "other", "invalid"], label);
    assert.deepEqual(changes(one), [sentence.includes("page 1") ? "-SIGN_CHANGE_ANNOTATION_ADDED" : "-SIGN_CHANGE_FIELD_ADDED"], label);
    assert.deepEqual(words(one).details, [sentence], label);
    assert.equal(bannerWords(report)[0], "error", label);
  }
  // an empty field of the signed document that a timestamp fills, while a NEW widget is hung on it: with an action,
  // with something to show, and (the control) with neither
  const form = await makeFormPdf({ fields: [{ name: "Approval", rect: [300, 500, 450, 550] }] });
  const one = (await signPdf(form, { signer: signers.one, signingTime: SIGNED_AT })).bytes;
  const hung = async (options) => (await inspect(await stampByHand(one, { fill: "Approval", placement: "stray", ...options }))).signatures[0];
  let first = await hung({ extra: pageOpen });
  assert.deepEqual([first.verdict, changes(first), levelOf(first)], ["document-changed", ["-SIGN_CHANGE_SIGNATURE_FIELD_ALTERED"], "invalid"]);
  first = await hung({ rect: PAGE_SIZED, appearance: COVER_CONTENT });
  assert.deepEqual([first.verdict, changes(first), words(first).details], ["document-changed", ["-SIGN_CHANGE_TIMESTAMP_DRAWS"], [TIMESTAMP_DRAWS]]);
  first = await hung({});
  assert.deepEqual([first.verdict, levelOf(first), words(first).details], ["valid", "valid", []]);
});

test("additions: the page a sentence names is the page that lists the widget, not the page the widget claims (sibling of M11)", async () => {
  // the widget sits in the /Annots of page 1 and says /P = page 2 (the last /P of the dictionary is the one the parser keeps)
  // (round 4b: a dictionary that gives a key twice with two values is ALSO reported for what it is, "defined in two
  // ways": readers disagree about which /P counts. The page the sentence names is still the one that lists the widget.)
  const TWO_WAYS = "A part of the document is defined in two ways, so different programs may show different content.";
  const doc = await pdfLib.PDFDocument.load(made.signed, { updateMetadata: false });
  const second = doc.getPages()[1].ref;
  const lying = `/P ${second.objectNumber} 0 R`;
  const [stampedOver] = (await inspect(await stampByHand(made.signed, { rect: PAGE_SIZED, appearance: COVER_CONTENT, extra: lying }))).signatures;
  assert.deepEqual([changes(stampedOver), stampedOver.changesAfterSigning.items[0].params.page], [["-SIGN_CHANGE_TIMESTAMP_DRAWS", "-SIGN_CHANGE_XREF"], 1]);
  assert.deepEqual(words(stampedOver).details, [TIMESTAMP_DRAWS, TWO_WAYS]);
  const [unsigned] = (await inspect(await appendTypedSignatureField(made.signed, { rect: PAGE_SIZED, appearance: COVER_CONTENT, extra: lying }))).signatures;
  assert.deepEqual([changes(unsigned), unsigned.changesAfterSigning.items[0].params.page], [["-SIGN_CHANGE_SIGNATURE_FIELD_UNSIGNED", "-SIGN_CHANGE_XREF"], 1]);
  // a widget that no page lists: its own claim is all there is
  const [offPage] = (await inspect(await appendTypedSignatureField(made.signed, { rect: PAGE_SIZED, appearance: COVER_CONTENT, placement: "off-page", extra: lying }))).signatures;
  // (its dictionary has one /P only: nothing is defined in two ways)
  assert.deepEqual([changes(offPage), offPage.changesAfterSigning.items[0].params.page], [["-SIGN_CHANGE_SIGNATURE_FIELD_UNSIGNED"], 2]);
  assert.deepEqual(unsigned.changesAfterSigning.items[1].params.reason, "ambiguous");
});

test("additions: a widget that names an unsigned field as its /Parent, or hides behind many kids, is judged with that field (round 3, sibling of M11)", async () => {
  const cases = [
    ["a widget on the page that is not one of the /Kids of the empty field", await appendTypedSignatureField(made.signed, { rect: PAGE_SIZED, appearance: COVER_CONTENT, placement: "stray" })],
    ["the 70th kid of the empty field", await appendTypedSignatureField(made.signed, { rect: PAGE_SIZED, appearance: COVER_CONTENT, placement: "kid", kidsBefore: 69 })]
  ];
  for (const [label, bytes] of cases) {
    const [signature] = (await inspect(bytes)).signatures;
    assert.deepEqual([facts(signature), changes(signature)], [[true, true, "revision", "document-changed"], ["-SIGN_CHANGE_SIGNATURE_FIELD_UNSIGNED"]], label);
    assert.equal(signature.changesAfterSigning.items[0].params.page, 1, label);
    assert.equal(levelOf(signature), "invalid", label);
    assert.deepEqual(words(signature).details, ["A signature field that draws on page 1 was added after this signature, and no signature that verifies fills it. Nobody signed what it shows."], label);
  }
  // control: the same shapes without anything to draw stay the warning they were
  const [quiet] = (await inspect(await appendTypedSignatureField(made.signed, { placement: "stray" }))).signatures;
  assert.deepEqual([quiet.verdict, changes(quiet), levelOf(quiet)], ["valid-with-warnings", ["+SIGN_CHANGE_SIGNATURE_FIELD_EMPTY"], "warnings"]);
});

// ---- fix round 3 (NOTES M13): a form that the signed document did not have --------------------------------------

test("form: a form that is added to a document that had none is judged like a changed form, entry by entry (M13)", async () => {
  // any file is "the signed document" here: the comparison is asked directly what a later revision did to it
  const base = made.pdf;
  assert.ok(!latin1(base).includes("/AcroForm"), "the document has no form");
  /** One later revision that gives the document a form: as an object of its own, or inside the catalog. */
  const withForm = (entries, { direct = false } = {}) => appendRevision(base, ({ context, catalog, catalogRef, name, allocate }) => {
    const add = [];
    let form = `<< /Fields [] ${entries} >>`;
    if (entries.includes("XFA_STREAM")) {
      const stream = allocate();
      add.push({ ref: stream, body: ["<< /Length 11 >>", "stream", "<template/>", "endstream"].join("\n") });
      form = form.replace("XFA_STREAM", `${stream.objectNumber} 0 R`);
    }
    if (direct) catalog.set(name("AcroForm"), pdfLib.PDFObjectParser.forBytes(new Uint8Array(Buffer.from(form, "latin1")), context).parseObject());
    else {
      const ref = allocate();
      catalog.set(name("AcroForm"), ref);
      add.push({ ref, body: form });
    }
    return { rewrite: [catalogRef], add };
  });
  const judge = async (bytes) => {
    const result = await classifyChangesAfter(bytes, base.length);
    return [result.classification, result.items.map((item) => `${item.allowed ? "+" : "-"}${item.code}${item.params.key ? `(${item.params.key})` : ""}`)];
  };
  const refused = [
    ["/NeedAppearances true", ["NeedAppearances"]],
    ["/NeedAppearances false", ["NeedAppearances"]],
    ["/XFA [(template) XFA_STREAM]", ["XFA"]],
    ["/CO []", ["CO"]],
    ["/Q 1 /SigFlags 3", ["Q"]],
    ["/DA (/Helv 0 Tf 0 g) /XFA [(template) XFA_STREAM] /NeedAppearances true", ["XFA", "NeedAppearances"]]
  ];
  for (const [entries, keys] of refused) {
    for (const direct of [false, true]) {
      const label = `${entries}${direct ? " (inside the catalog)" : ""}`;
      assert.deepEqual(await judge(await withForm(entries, { direct })), ["other", keys.map((key) => `-SIGN_CHANGE_FORM_ENTRY(${key})`)], label);
    }
  }
  assert.equal(describeCode("SIGN_CHANGE_FORM_ENTRY", { key: "XFA" }), "A setting of the form was changed.");
  // the entries signing itself writes are what they were: no change of the form (nobody signed the revision, so
  // it is data that no signature covers)
  for (const entries of ["", "/SigFlags 3", "/SigFlags 3 /DA (/Helv 0 Tf 0 g) /DR << /Font << >> >>"]) {
    for (const direct of [false, true]) assert.deepEqual(await judge(await withForm(entries, { direct })), ["signatures-only", ["+SIGN_CHANGE_UNEXPLAINED_DATA"]], entries);
  }
  // a field of such a form is judged as a field of any form: a text field is a form field that was added
  const textField = await appendRevision(base, ({ catalog, catalogRef, name, allocate }) => {
    const form = allocate();
    const field = allocate();
    catalog.set(name("AcroForm"), form);
    return { rewrite: [catalogRef], add: [{ ref: form, body: `<< /Fields [${field.objectNumber} 0 R] >>` }, { ref: field, body: "<< /FT /Tx /T (Amount) /V (9999) >>" }] };
  });
  assert.deepEqual(await judge(textField), ["other", ["-SIGN_CHANGE_FIELD_ADDED"]]);
  // ... and what a real signature does to a document without a form (it brings the form along) stays explained
  const signed = (await signPdf(base, { signer: signers.one, signingTime: SIGNED_AT })).bytes;
  const result = await classifyChangesAfter(signed, base.length, null, { signatureState: () => "verified", covered: true });
  const found = result.items.map((item) => item.code);
  assert.deepEqual([result.classification, result.items.every((item) => item.allowed && !item.warning)], ["signatures-only", true], JSON.stringify(result.items));
  assert.ok(found.includes("SIGN_CHANGE_SIGNATURE_FIELD_ADDED") && found.includes("SIGN_CHANGE_SIGNATURE_WIDGET_ADDED") && !found.includes("SIGN_CHANGE_FORM_ENTRY"), found.join(" "));
});

// ---- fix round 4 (NOTES M17): the order of the annotations is part of the page ---------------------------------
//
// A viewer paints the annotations of a page in the order of its /Annots list: what comes later lies on top. The
// party that prepares a document puts two opaque stamps on the same rectangle; after an honest signature the list
// is swapped, or the lower stamp is listed again at its end, and the page shows the other amount.

const ORDER_CHANGED = "The order of the comments, links or form fields on page 1 was changed after this signature, so something else may now lie on top.";
/** Two opaque stamps on the same rectangle of page 1 ("PAY 12000 USD" under "PAY 1000 USD"); indirect: /Annots is an object of its own. */
async function twoStampsPdf({ indirect = false } = {}) {
  const doc = await pdfLib.PDFDocument.load(made.pdf, { updateMetadata: false });
  const context = doc.context;
  const font = context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" });
  const look = (text) => context.register(context.stream(`1 1 1 rg 0 0 300 40 re f 0 0 0 rg BT /Helv 22 Tf 6 12 Td (${text}) Tj ET`, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 300, 40], Resources: { Font: { Helv: font } } }));
  const annotation = (text) => context.register(context.obj({ Type: "Annot", Subtype: "Stamp", Rect: [50, 600, 350, 640], F: 4, AP: { N: look(text) } }));
  const list = context.obj([annotation("PAY 12000 USD"), annotation("PAY 1000 USD")]);
  doc.getPages()[0].node.set(pdfLib.PDFName.of("Annots"), indirect ? context.register(list) : list);
  return doc.save({ useObjectStreams: false, updateFieldAppearances: false });
}
/** An unsigned revision that writes the /Annots list of page 1 again in another order (where it is: in the page or in its own object). */
const relist = (bytes, order) => appendRevision(bytes, ({ context, pages, name }) => {
  const entry = pages[0].dict.get(name("Annots"));
  const next = context.obj(order(context.lookup(entry).asArray()));
  if (entry instanceof pdfLib.PDFRef) {
    context.assign(entry, next);
    return { rewrite: [entry] };
  }
  pages[0].dict.set(name("Annots"), next);
  return { rewrite: [pages[0].ref] };
});

test("order: the /Annots list of a page may only grow at its end: swapped or listed twice is a change that is not allowed (M17)", async () => {
  for (const indirect of [false, true]) {
    const where = indirect ? "the list as an object of its own" : "the list inside the page";
    const signed = (await signPdf(await twoStampsPdf({ indirect }), { signer: signers.one, signingTime: SIGNED_AT })).bytes;
    let report = await inspect(signed);
    assert.deepEqual([report.signatures[0].verdict, report.signatures[0].coverage.status, bannerWords(report)[0]], ["valid", "whole-file", "success"], where);
    const swapped = await relist(signed, (list) => [list[1], list[0], ...list.slice(2)]);
    const repeated = await relist(signed, (list) => [...list, list[0]]);
    const cases = [
      ["the two stamps swapped", swapped],
      ["the lower stamp listed again at the end", repeated],
      ["the lower stamp moved to the end", await relist(signed, (list) => [...list.slice(1), list[0]])],
      ["listed again, then an invisible timestamp of a self-made authority", await stampByHand(repeated)],
      ["swapped inside the revision of such a timestamp", await stampByHand(signed, { alongside: ({ context, pages, name }) => {
        // (the timestamp's own widget was appended to the list a moment ago: the first two entries change places)
        const entry = pages[0].dict.get(name("Annots"));
        const list = context.lookup(entry);
        const first = list.get(0);
        list.set(0, list.get(1));
        list.set(1, first);
        return { rewrite: [entry instanceof pdfLib.PDFRef ? entry : pages[0].ref] };
      } })]
    ];
    for (const [label, bytes] of cases) {
      report = await inspect(bytes);
      const [one] = report.signatures;
      assert.deepEqual(facts(one), [true, true, "revision", "document-changed"], `${where}: ${label}`);
      assert.equal(one.changesAfterSigning.classification, "other", `${where}: ${label}`);
      assert.deepEqual(one.changesAfterSigning.items.filter((item) => !item.allowed), [{ code: "SIGN_CHANGE_ANNOTATION_ORDER", params: { page: 1 }, allowed: false }], `${where}: ${label}`);
      assert.deepEqual([levelOf(one), bannerWords(report)], ["invalid", ["error", "This document has 1 digital signature. It is invalid."]], `${where}: ${label}`);
      const said = words(one);
      assert.deepEqual([said.tone, said.details], ["bad", [ORDER_CHANGED]], `${where}: ${label}`);
      assert.doesNotMatch(JSON.stringify(said), /without changing the document/, `${where}: ${label}`);
    }
    // an entry that is gone keeps its own code
    const [fewer] = (await inspect(await relist(signed, (list) => list.slice(1)))).signatures;
    assert.deepEqual(changes(fewer), ["-SIGN_CHANGE_ANNOTATION_REMOVED"], where);
    // under a certification that allows no changes, without and with the timestamp
    const certifiedStamps = (await signPdf(await twoStampsPdf({ indirect }), { signer: signers.one, signingTime: SIGNED_AT, certify: 1 })).bytes;
    const again = await relist(certifiedStamps, (list) => [...list, list[0]]);
    for (const bytes of [again, await stampByHand(again)]) {
      report = await inspect(bytes);
      const [lock] = report.signatures;
      assert.deepEqual([lock.verdict, levelOf(lock), bannerWords(report)[0]], ["invalid", "invalid", "error"], where);
      assert.ok(changes(lock).includes("-SIGN_CHANGE_ANNOTATION_ORDER") && codes(lock).includes("SIGN_DOCMDP_VIOLATION:error"), `${where}: ${changes(lock).join(" ")}`);
    }
    // The other direction: a later signature that verifies appends its widget at the end, as every signer does.
    const [first, second] = (await inspect((await signPdf(signed, { signer: signers.two, signingTime: LATER, appearance: VISIBLE })).bytes)).signatures;
    assert.deepEqual([first.verdict, second.verdict, levelOf(first)], ["valid", "valid", "valid"], where);
    assert.deepEqual(changes(first).sort(), ["+SIGN_CHANGE_SIGNATURE_FIELD_ADDED", "+SIGN_CHANGE_SIGNATURE_WIDGET_ADDED"], where);
    assert.deepEqual(words(first).details, ["A signature was placed on page 1."], where);
  }
});

test("order: a later signature that verifies but puts its widget in FRONT of the signed annotations does not explain that (M17: no honest signer writes it)", async () => {
  const signed = (await signPdf(await twoStampsPdf(), { signer: signers.one, signingTime: SIGNED_AT })).bytes;
  /** A second signature of a trusted signer; `patch` may reorder the /Annots list its revision writes, before the revision is signed. */
  const signedOver = (patch) => craftSignedPdf(signed, {
    prepare: { subFilter: SUBFILTER_PKCS7, signingTime: LATER },
    patch,
    container: (bytes) => handMadeCms(bytes, { certificate: CERTS.signer1, privateKeyPkcs8: KEYS.signer1, certificates: [CERTS.signer1, CERTS.intermediateCa, CERTS.rootCa] })
  });
  const toFront = (prepared, text) => {
    const at = text.lastIndexOf("/Annots [");
    const end = text.indexOf("]", at);
    assert.ok(at > signed.length, "the revision of the second signature writes the list of page 1");
    const refs = text.slice(at, end).match(/\d+ \d+ R/g);
    assert.equal(refs.length, 4, "two stamps and two signature widgets");
    const order = [refs[3], refs[0], refs[1], refs[2]];
    let index = 0;
    prepared.bytes.set(fromLatin1(text.slice(at, end).replace(/\d+ \d+ R/g, () => order[index++])), at);
  };
  // control: the same construction with the list as the signer wrote it
  let [one, two] = (await inspect(await signedOver(() => {}))).signatures;
  assert.deepEqual([one.verdict, two.verdict, two.coverage.status, levelOf(one)], ["valid", "valid", "whole-file", "valid"]);
  [one, two] = (await inspect(await signedOver(toFront))).signatures;
  assert.deepEqual([two.verdict, two.coverage.status], ["valid", "whole-file"], "the second signature itself verifies and covers the file");
  assert.deepEqual([facts(one), levelOf(one)], [[true, true, "revision", "document-changed"], "invalid"]);
  assert.ok(changes(one).includes("-SIGN_CHANGE_ANNOTATION_ORDER"), changes(one).join(" "));
  assert.deepEqual(words(one).details, [ORDER_CHANGED]);
});

test("order: the /Fields list of the form holds no entry twice (M17)", async () => {
  // any file is "the signed document" here: the comparison is asked directly what a later revision did to its form
  const base = await makeFormPdf({ fields: [{ name: "Approval", rect: [300, 500, 450, 550] }, { name: "Amount", type: "Tx", rect: [50, 400, 250, 430] }] });
  /** A later revision of a signer that verifies: its field comes into the list, which is written as order(old entries, new field). */
  const judge = async (order) => {
    const bytes = await appendRevision(base, ({ context, catalog, name, allocate }) => {
      const entry = catalog.get(name("AcroForm"));
      const dict = context.lookup(entry);
      const field = allocate();
      const value = allocate();
      dict.set(name("Fields"), context.obj(order(context.lookup(dict.get(name("Fields"))).asArray(), field)));
      return { rewrite: [entry], add: [{ ref: value, body: "<< /Type /Sig >>" }, { ref: field, body: `<< /FT /Sig /T (Later) /V ${value.objectNumber} 0 R >>` }] };
    });
    const result = await classifyChangesAfter(bytes, base.length, null, { signatureState: () => "verified", covered: true });
    return [result.classification, result.items.map((item) => `${item.allowed ? "+" : "-"}${item.code}`).sort()];
  };
  assert.deepEqual(await judge((list, field) => [...list, field]), ["signatures-only", ["+SIGN_CHANGE_SIGNATURE_FIELD_ADDED"]], "the new field once, at the end");
  assert.deepEqual(await judge((list, field) => [...list, field, field]), ["other", ["+SIGN_CHANGE_SIGNATURE_FIELD_ADDED", "-SIGN_CHANGE_FIELD_ADDED"]], "the new field twice");
  assert.deepEqual(await judge((list, field) => [...list, field, list[1]]), ["other", ["+SIGN_CHANGE_SIGNATURE_FIELD_ADDED", "-SIGN_CHANGE_FIELD_ADDED"]], "a field of the signed form listed again");
  assert.deepEqual(await judge((list, field) => [list[1], list[0], field]), ["other", ["-SIGN_CHANGE_FIELD_REMOVED"]], "the signed entries in another order");
});

// ---- fix round 4 (NOTES M18): the defaults of a form are part of what its fields show ---------------------------

test("form: an existing /DA may not change or disappear, /DR may only gain entries; a later signer that adds a font stays explained (M18)", async () => {
  const doc = await pdfLib.PDFDocument.load(await makeFormPdf({ fields: [{ name: "Approval", rect: [300, 500, 450, 550] }, { name: "Amount", type: "Tx", rect: [50, 400, 250, 430], value: "1000 USD" }] }), { updateMetadata: false });
  const context = doc.context;
  const helvetica = context.register(context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" }));
  const formDict = context.lookup(doc.catalog.get(pdfLib.PDFName.of("AcroForm")));
  formDict.set(pdfLib.PDFName.of("DA"), pdfLib.PDFString.of("/Helv 0 Tf 0 g"));
  formDict.set(pdfLib.PDFName.of("DR"), context.obj({ Font: { Helv: helvetica }, ProcSet: ["PDF", "Text"] }));
  const signed = (await signPdf(await doc.save({ useObjectStreams: false, updateFieldAppearances: false }), { signer: signers.one, signingTime: SIGNED_AT })).bytes;
  assert.equal((await inspect(signed)).signatures[0].verdict, "valid");
  /** One unsigned revision that edits the form dictionary. */
  const editForm = (edit, base = signed) => appendRevision(base, (tools) => {
    const { context: later, catalog, catalogRef, name } = tools;
    const entry = catalog.get(name("AcroForm"));
    const add = edit(later.lookup(entry), tools) || [];
    return { rewrite: [entry instanceof pdfLib.PDFRef ? entry : catalogRef], add };
  });
  const courier = "<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>";
  const refused = {
    "/DA with white text": ["DA", (dict, { name }) => void dict.set(name("DA"), pdfLib.PDFString.of("/Helv 0 Tf 1 1 1 rg"))],
    "/DA taken away": ["DA", (dict, { name }) => void dict.delete(name("DA"))],
    "the font of /DR points at another font": ["DR", (dict, { context: later, name, allocate }) => {
      const other = allocate();
      later.lookup(dict.get(name("DR"))).set(name("Font"), later.obj({ Helv: other }));
      return [{ ref: other, body: courier }];
    }],
    "the font of /DR taken away": ["DR", (dict, { context: later, name }) => void later.lookup(dict.get(name("DR"))).set(name("Font"), later.obj({}))],
    "a category of /DR taken away": ["DR", (dict, { context: later, name }) => void later.lookup(dict.get(name("DR"))).delete(name("Font"))],
    "a category of /DR that is a list changed": ["DR", (dict, { context: later, name }) => void later.lookup(dict.get(name("DR"))).set(name("ProcSet"), later.obj(["PDF"]))],
    "/DR taken away": ["DR", (dict, { name }) => void dict.delete(name("DR"))]
  };
  for (const [label, [key, edit]] of Object.entries(refused)) {
    const changed = await editForm(edit);
    for (const bytes of [changed, await stampByHand(changed)]) {
      const report = await inspect(bytes);
      const [one] = report.signatures;
      assert.deepEqual([facts(one), one.changesAfterSigning.items.filter((item) => !item.allowed)], [[true, true, "revision", "document-changed"], [{ code: "SIGN_CHANGE_FORM_ENTRY", params: { key }, allowed: false }]], label);
      assert.deepEqual([levelOf(one), bannerWords(report)[0], words(one).details], ["invalid", "error", ["A setting of the form was changed."]], label);
    }
  }
  // what honest software does: fonts and categories are ADDED, the rest is left alone
  const gains = (dict, { context: later, name, allocate }) => {
    const other = allocate();
    const resources = later.lookup(dict.get(name("DR")));
    later.lookup(resources.get(name("Font"))).set(name("ZaDb"), other);
    resources.set(name("XObject"), later.obj({}));
    return [{ ref: other, body: "<< /Type /Font /Subtype /Type1 /BaseFont /ZapfDingbats >>" }];
  };
  // nobody signed the revision: data that no signature covers, but no change of the form
  let [one] = (await inspect(await editForm(gains))).signatures;
  assert.deepEqual([one.verdict, changes(one)], ["valid-with-warnings", ["+SIGN_CHANGE_UNEXPLAINED_DATA"]]);
  // a second signer whose software added the font before it signed: explained, the first signature stays valid
  const [first, second] = (await inspect((await signPdf(await editForm(gains), { signer: signers.two, signingTime: LATER })).bytes)).signatures;
  assert.deepEqual([first.verdict, second.verdict, levelOf(first)], ["valid", "valid", "valid"]);
  assert.ok(first.changesAfterSigning.items.every((item) => item.allowed && !item.warning), JSON.stringify(first.changesAfterSigning.items));
  // a form that had no /DA and no /DR may get them (the form the signer of made.signed wrote has neither)
  [one] = (await inspect(await editForm((dict, { context: later, name }) => {
    dict.set(name("DA"), pdfLib.PDFString.of("/Helv 0 Tf 0 g"));
    dict.set(name("DR"), later.obj({ Font: {} }));
  }, made.signed))).signatures;
  assert.deepEqual([one.verdict, changes(one)], ["valid-with-warnings", ["+SIGN_CHANGE_UNEXPLAINED_DATA"]]);
});

test("form: a /DR, or a category of it, written as an object of its own may only gain entries too, and only while nothing else uses it (check round 4-1)", async () => {
  /** A form whose /DR (and its /Font category) are objects of their own; `shared`: the same /DR is also the /Resources of page 1. */
  const prepare = async ({ shared = false } = {}) => {
    const doc = await pdfLib.PDFDocument.load(await makeFormPdf({ fields: [{ name: "Approval", rect: [300, 500, 450, 550] }, { name: "Amount", type: "Tx", rect: [50, 400, 250, 430], value: "1000 USD" }] }), { updateMetadata: false });
    const context = doc.context;
    const helvetica = context.register(context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" }));
    const fonts = context.register(context.obj({ Helv: helvetica }));
    const resources = shared ? doc.getPages()[0].node.get(pdfLib.PDFName.of("Resources")) : null;
    let dr;
    if (resources instanceof pdfLib.PDFRef) {
      context.lookup(resources).set(pdfLib.PDFName.of("Font"), context.lookup(resources).get(pdfLib.PDFName.of("Font")) || fonts);
      dr = resources;
    } else if (shared) {
      dr = context.register(doc.getPages()[0].node.get(pdfLib.PDFName.of("Resources")) || context.obj({}));
      doc.getPages()[0].node.set(pdfLib.PDFName.of("Resources"), dr);
    } else dr = context.register(context.obj({ Font: fonts }));
    context.lookup(doc.catalog.get(pdfLib.PDFName.of("AcroForm"))).set(pdfLib.PDFName.of("DR"), dr);
    const signed = (await signPdf(await doc.save({ useObjectStreams: false, updateFieldAppearances: false }), { signer: signers.one, signingTime: SIGNED_AT })).bytes;
    return { signed, dr };
  };
  const { signed, dr } = await prepare();
  assert.equal((await inspect(signed)).signatures[0].verdict, "valid");
  const fontsKey = (context) => context.lookup(dr).get(pdfLib.PDFName.of("Font"));
  const zapf = "<< /Type /Font /Subtype /Type1 /BaseFont /ZapfDingbats >>";
  // what honest software does before it signs: a font is added to /DR (the object of /DR, or the object of its /Font)
  const honest = {
    "a category added to the /DR object": (tools) => {
      tools.context.lookup(dr).set(tools.name("XObject"), tools.context.obj({}));
      return { rewrite: [dr] };
    },
    "a font added to the /Font object of /DR": (tools) => {
      const other = tools.allocate();
      tools.context.lookup(fontsKey(tools.context)).set(tools.name("ZaDb"), other);
      return { rewrite: [fontsKey(tools.context)], add: [{ ref: other, body: zapf }] };
    }
  };
  for (const [label, edit] of Object.entries(honest)) {
    const changed = await appendRevision(signed, edit);
    // nobody signed it: data no signature covers, but no change of the form
    let [one] = (await inspect(changed)).signatures;
    assert.deepEqual([one.verdict, one.changesAfterSigning.items.filter((item) => !item.allowed)], ["valid-with-warnings", []], label);
    // a second signer whose software did it: the first signature stays valid
    const [first, second] = (await inspect((await signPdf(changed, { signer: signers.two, signingTime: LATER })).bytes)).signatures;
    assert.deepEqual([first.verdict, second.verdict, levelOf(first)], ["valid", "valid", "valid"], label);
  }
  // what changes how fields are drawn: an entry of the /DR object or of its /Font object taken away or replaced
  const refused = {
    "the /Font category taken out of the /DR object": (tools) => {
      tools.context.lookup(dr).delete(tools.name("Font"));
      return { rewrite: [dr] };
    },
    "the font of the /Font object replaced": (tools) => {
      const other = tools.allocate();
      tools.context.lookup(fontsKey(tools.context)).set(tools.name("Helv"), other);
      return { rewrite: [fontsKey(tools.context)], add: [{ ref: other, body: "<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>" }] };
    }
  };
  for (const [label, edit] of Object.entries(refused)) {
    const changed = await appendRevision(signed, edit);
    for (const bytes of [changed, (await signPdf(changed, { signer: signers.two, signingTime: LATER })).bytes]) {
      const [one] = (await inspect(bytes)).signatures;
      assert.deepEqual([one.verdict, levelOf(one), one.changesAfterSigning.items.filter((item) => !item.allowed)], ["document-changed", "invalid", [{ code: "SIGN_CHANGE_FORM_ENTRY", params: { key: "DR" }, allowed: false }]], label);
      assert.deepEqual(words(one).details, ["A setting of the form was changed."], label);
    }
  }
  // the rule at the top of NOTES 4: a /DR that is also the /Resources of a page is a part of that page
  const sharing = await prepare({ shared: true });
  const grown = await appendRevision(sharing.signed, (tools) => {
    // (a category the page's resources did not have: the signed /XObject category is an empty dictionary already)
    tools.context.lookup(sharing.dr).set(tools.name("Pattern"), tools.context.obj({}));
    return { rewrite: [sharing.dr] };
  });
  for (const bytes of [grown, (await signPdf(grown, { signer: signers.two, signingTime: LATER })).bytes]) {
    const [one] = (await inspect(bytes)).signatures;
    assert.deepEqual([one.verdict, levelOf(one), one.changesAfterSigning.items.filter((item) => !item.allowed).map((item) => item.code)], ["document-changed", "invalid", ["SIGN_CHANGE_OBJECT"]]);
  }
});

// ---- fix round 4 (NOTES M19): an unsigned field that can act -----------------------------------------------------

test("additions: a signature field added after signing that carries an action, and that no signature that verifies fills, is a form field nobody signed (M19)", async () => {
  const pageOpen = "/AA << /PO << /S /JavaScript /JS (1) >> >>";
  const garbage = "<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached >>";
  const cases = [
    ["an empty field with an action when the page opens", { extra: pageOpen }, "-SIGN_CHANGE_ANNOTATION_ADDED", "A comment, a link or a form field was added to page 1."],
    ["an empty field with an activation action", { extra: "/A << /S /JavaScript /JS (1) >>" }, "-SIGN_CHANGE_ANNOTATION_ADDED", "A comment, a link or a form field was added to page 1."],
    ["the action on a widget that is a kid of the field", { extra: pageOpen, placement: "kid" }, "-SIGN_CHANGE_ANNOTATION_ADDED", "A comment, a link or a form field was added to page 1."],
    ["the action on a widget that only names the field as its /Parent", { extra: pageOpen, placement: "stray" }, "-SIGN_CHANGE_ANNOTATION_ADDED", "A comment, a link or a form field was added to page 1."],
    ["on a field that is on no page", { extra: pageOpen, placement: "off-page" }, "-SIGN_CHANGE_FIELD_ADDED", "A form field was added."],
    ["a field whose value is no signature at all", { extra: pageOpen, dictionary: garbage }, "-SIGN_CHANGE_ANNOTATION_ADDED", "A comment, a link or a form field was added to page 1."]
  ];
  for (const [label, options, expected, sentence] of cases) {
    const bytes = await appendTypedSignatureField(made.signed, options);
    for (const file of [bytes, await stampByHand(bytes)]) {
      const report = await inspect(file);
      const [one] = report.signatures;
      assert.deepEqual([facts(one), one.changesAfterSigning.classification, levelOf(one)], [[true, true, "revision", "document-changed"], "other", "invalid"], label);
      assert.deepEqual(one.changesAfterSigning.items.filter((item) => !item.allowed).map((item) => `-${item.code}`), [expected], label);
      assert.deepEqual([words(one).details, bannerWords(report)[0]], [[sentence], "error"], label);
    }
  }
  // control: the same fields without an action are what they were (a field for the next signer carries none)
  for (const options of [{}, { placement: "kid" }, { placement: "off-page" }]) {
    const [quiet] = (await inspect(await appendTypedSignatureField(made.signed, options))).signatures;
    assert.deepEqual([quiet.verdict, changes(quiet), levelOf(quiet)], ["valid-with-warnings", ["+SIGN_CHANGE_SIGNATURE_FIELD_EMPTY"], "warnings"], JSON.stringify(options));
  }
  // a field that draws AND acts keeps the sentence about what it shows
  const [both] = (await inspect(await appendTypedSignatureField(made.signed, { rect: PAGE_SIZED, appearance: COVER_CONTENT, extra: pageOpen }))).signatures;
  assert.deepEqual(changes(both), ["-SIGN_CHANGE_SIGNATURE_FIELD_UNSIGNED"]);
  // under a certification that allows signing it is a change like any other that is not allowed
  const [lock] = (await inspect(await appendTypedSignatureField(await certified(2), { extra: pageOpen }))).signatures;
  assert.deepEqual([lock.verdict, changes(lock), levelOf(lock)], ["document-changed", ["-SIGN_CHANGE_ANNOTATION_ADDED"], "invalid"]);
});

// ---- fix round 4 (NOTES M20): words ---------------------------------------------------------------------------

test("words: a document timestamp that does not verify is called a timestamp in the card of the earlier signature (M20.1)", async () => {
  const FAILED = "A timestamp was added afterwards that does not verify, so nothing stands behind what its version changed.";
  const form = await makeFormPdf({ fields: [{ name: "Approval", rect: [300, 500, 450, 550] }] });
  const formSigned = (await signPdf(form, { signer: signers.one, signingTime: SIGNED_AT })).bytes;
  const cases = [
    ["a new invisible timestamp field whose token belongs to other bytes", await stampByHand(made.signed, { tsaOptions: { wrongImprint: true } }), 1],
    ["an existing empty field that such a timestamp fills", await stampByHand(formSigned, { fill: "Approval", tsaOptions: { wrongImprint: true } }), null]
  ];
  for (const [label, bytes, page] of cases) {
    const report = await inspect(bytes);
    const [one, two] = report.signatures;
    assert.deepEqual([two.kind, two.verdict, levelOf(two)], ["document-timestamp", "invalid", "invalid"], label);
    assert.deepEqual([facts(one), unexplained(one)], [[true, true, "revision", "valid-with-warnings"], ["SIGN_CHANGE_SIGNATURE_UNVERIFIED"]], label);
    const found = one.changesAfterSigning.items.find((item) => item.warning);
    assert.deepEqual([found.params.reason, found.params.page], ["timestamp-failed", page], label);
    assert.equal(levelOf(one), "warnings", label);
    const said = words(one);
    assert.deepEqual(said, { tone: "warn", text: "This signature covers an earlier version of the document. Added later: 1 timestamp.", details: [FAILED] }, label);
    assert.doesNotMatch(JSON.stringify(said), /A signature was added|A signature was placed/, label);
    assert.deepEqual(bannerWords(report), ["error", "A timestamp of this document is invalid."], label);
  }
  // (a SIGNATURE that does not verify is still called a signature: "additions: a later signature that cannot be checked here ...")
});

test("words: a later signature that shows on a page and whose signer is not verified is announced as such; the level of the earlier signature stays (M20.3)", async () => {
  // anybody's certificate: a self-signed one, as the product itself makes them
  const stranger = await createSelfSigned({ commonName: "Mallory", keyType: "P-256", now: new Date("2026-01-01T00:00:00Z"), years: 2 });
  let report = await inspect((await signPdf(made.signed, { signer: stranger, signingTime: LATER, appearance: VISIBLE })).bytes);
  let [one, two] = report.signatures;
  assert.deepEqual([two.verdict, two.trust.status, levelOf(two)], ["valid", "untrusted", "unverified"]);
  // the later signature verifies and explains its own appearance (round 2): the level stays, the card says who placed it
  assert.deepEqual([facts(one), levelOf(one)], [[true, true, "revision", "valid"], "valid"]);
  const placed = one.changesAfterSigning.items.find((item) => item.code === "SIGN_CHANGE_SIGNATURE_WIDGET_ADDED");
  assert.deepEqual([placed.params.page, placed.params.visible, placed.params.signature, placed.params.signerVerified], [1, true, two.object, false]);
  assert.deepEqual(words(one), { tone: "info", text: "This signature covers an earlier version of the document. Added later: 1 signature.", details: ["A signature whose signer is not verified was placed on page 1."] });
  // the banner is never green
  assert.deepEqual(bannerWords(report), ["warning", "This document has 2 digital signatures. 1 has a signer that is not verified."]);
  // a field that already existed, signed by the stranger
  const form = await makeFormPdf({ fields: [{ name: "Approval", rect: [300, 500, 450, 550] }] });
  const formSigned = (await signPdf(form, { signer: signers.one, signingTime: SIGNED_AT })).bytes;
  [one, two] = (await inspect((await signPdf(formSigned, { signer: stranger, signingTime: LATER, fieldName: "Approval", appearance: VISIBLE })).bytes)).signatures;
  const filled = one.changesAfterSigning.items.find((item) => item.code === "SIGN_CHANGE_SIGNATURE_FIELD_FILLED");
  assert.deepEqual([filled.params.signature, filled.params.signerVerified, levelOf(one)], [two.object, false, "valid"]);
  assert.deepEqual(words(one).details, ["A signature field that already existed on page 1 was signed by a signer who is not verified."]);
  // with the signer verified the sentences of round 2 stay
  [one, two] = (await inspect(made.twiceVisible)).signatures;
  const trusted = one.changesAfterSigning.items.find((item) => item.code === "SIGN_CHANGE_SIGNATURE_WIDGET_ADDED");
  assert.deepEqual([trusted.params.signature, trusted.params.signerVerified, words(one).details], [two.object, true, ["A signature was placed on page 1."]]);
  // an invisible signature of the stranger shows nothing: nothing is said (the banner still counts its signer)
  report = await inspect((await signPdf(made.signed, { signer: stranger, signingTime: LATER })).bytes);
  assert.deepEqual([words(report.signatures[0]).details, bannerWords(report)[0]], [[], "warning"]);
  // a reader who trusts nobody is told the same about every signature
  const nobody = await inspectSignatures(made.twiceVisible, { now: NOW });
  assert.deepEqual(words(nobody.signatures[0]).details, ["A signature whose signer is not verified was placed on page 1."]);
});
