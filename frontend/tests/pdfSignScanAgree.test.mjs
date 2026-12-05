// engine/sign pdfScan.js + xrefAudit.js: THE TWO PARSERS OF THE CHECK READ THE SAME OBJECT, OR THE OBJECT IS NOT
// CONFIRMED (fix round 5b; attack 5a "the check's two parsers disagree on reference byte-forms").
//
// The comparison judges what the PDF library parsed. What a viewer has of the signed document is confirmed object by
// object (xrefAudit.js signedPicture): the scanner of pdfScan.js finds where an object ends, whether a dictionary
// gives a key twice with two values, and what else it refers to; the library builds the object from those bytes.
// That is sound only while both read the same object. The tester showed forms of a reference the library reads and
// the scanner refuses (a sign, a comment between the numbers, a real number as the object number); those end in a
// refusal, which is the safe direction. The disagreements that say nothing are the ones that count, and there were
// some:
//   - names. The library decodes the "#xx" escapes of a name TWICE (once when it reads the name, once when it makes
//     the name object, the second time for upper-case digits only), a viewer once. "/X#2331" is "X#31" for pdf.js
//     and the key "X1" for the library. A dictionary with /X1 and /X#2331 gives the library one key twice (it keeps
//     the last value) and a viewer two keys: the scanner saw two keys as well, so no "key given twice", and the walk
//     through the signed document followed only what the library kept. An XObject that the page draws for a viewer
//     and that is also listed under /DSS then counted as validation data, and could be redrawn: green "Valid";
//   - the scanner took "#" and ONE hexadecimal digit for an escape and swallowed the character behind it;
//   - "1.2.3" is one number for the scanner and two for the library.
// Now: the scanner reads a name as every reader does; a key that is given twice for ANY of the readers (as written,
// or as the library decodes it) is a key given twice; and an object that the two parsers read differently in any
// other way is not confirmed at all (the walks give up, the audit calls the definition one that readers read in two
// ways).
import test from "node:test";
import assert from "node:assert/strict";
import { inspectSignatures, loadPkcs12, signPdf } from "../src/pages/pdfEditor/engine/sign/index.js";
import { parseObject } from "../src/pages/pdfEditor/engine/sign/pdfScan.js";
import { objectsOf, sameObject } from "../src/pages/pdfEditor/engine/sign/pictures.js";
import { signedPicture } from "../src/pages/pdfEditor/engine/sign/xrefAudit.js";
import { bannerOf, levelOf, summarize } from "../src/pages/pdfEditor/signing/verdict.js";
import { closePdf, openPdf, pdfLib } from "./helpers/pdfTestKit.mjs";
import { CERTS, P12, PASSWORD } from "./helpers/pdfSignFixtures.mjs";
import { appendHandSignature } from "./helpers/pdfSignEncryptKit.mjs";
import { appendDocumentTimestamp, appendRevision, appendValidationData, fromLatin1, issueCertificate, makeSignablePdf, makeTestCertificate, replaceInPlace } from "./helpers/pdfSignKit.mjs";

const { PDFContext, PDFDocument, PDFName, PDFNumber, PDFObjectParser } = pdfLib;
const SIGNED_AT = new Date("2026-11-16T01:00:00Z");
const NOW = new Date("2026-11-16T03:00:00Z");
const XOBJECT = { Type: "XObject", Subtype: "Form", BBox: [0, 0, 595, 842], Resources: { Font: { Helv: { Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" } } } };
const drawing = (amount) => `BT /Helv 24 Tf 60 120 Td (TOTAL: ${amount} USD) Tj ET`;

const made = {};
test.before(async () => {
  made.signer = await loadPkcs12(P12.aes256.bytes, PASSWORD);
  made.pdf = await makeSignablePdf({ objectStreams: false });
  const mallory = makeTestCertificate({ commonName: "Mallory TSA", extendedKeyUsage: ["1.3.6.1.5.5.7.3.8"] });
  made.tsa = { certificate: mallory.certificate, privateKeyPkcs8: mallory.privateKeyPkcs8 };
});

const inspect = (bytes) => inspectSignatures(bytes, { trustedCertificates: [CERTS.rootCa], now: NOW });
const sign = async (bytes, options = {}) => (await signPdf(bytes, { signer: made.signer, signingTime: SIGNED_AT, ...options })).bytes;
const changes = (signature) => signature.changesAfterSigning.items.map((item) => `${item.allowed ? (item.warning ? "?" : "+") : "-"}${item.code}`);
const banner = (report) => bannerOf(summarize([{ sourceId: "s", name: "x.pdf", status: "done", report }])).tone;
const scan = (text) => parseObject(fromLatin1(text), 0);
const library = (text) => PDFObjectParser.forBytes(fromLatin1(text), PDFContext.create()).parseObject();
/** The amounts pdf.js shows on page 1. */
async function shownAmounts(bytes) {
  const doc = await openPdf(bytes);
  try {
    const content = await (await doc.getPage(1)).getTextContent();
    return content.items.map((item) => item.str).join(" ").match(/TOTAL: \d+ USD/g) || [];
  } finally {
    await closePdf(doc);
  }
}

test("scan: a name is read as every reader reads it: \"#\" and two hexadecimal digits are one character, anything else is what it is", () => {
  const keys = (text) => [...scan(text).entries.keys()];
  assert.deepEqual(keys("<< /A#20B 1 /Cont#65nts 2 /N#2fM 3 >>"), ["A B", "Contents", "N/M"]);
  // (one digit, or none: no escape; the scanner took it for one and swallowed the character behind it)
  assert.deepEqual(keys("<< /A#2 5 /K#4z 6 /B# 7 /C#g1 8 >>"), ["A#2", "K#4z", "B#", "C#g1"]);
  assert.deepEqual(keys("<< /A#2/B >>"), ["A#2"], "the name ends at the solidus; /B is its value");
  assert.equal(scan("<< /A#2/B >>").entries.get("A#2").value, "B");
  // the same keys as the library reads from these bytes, where the library decodes once
  for (const text of ["<< /A#20B 1 /Cont#65nts 2 >>", "<< /A#2 5 /K#4z 6 /B# 7 >>"]) {
    assert.deepEqual(keys(text), library(text).entries().map(([key]) => key.decodeText()), text);
  }
});

test("scan: a key that is given twice for the PDF library (which decodes the escapes of a name twice) and once for a viewer is a key given twice: the dictionary says two things", () => {
  // "/X#2331": "#23" is "#", so the name is "X#31" for a viewer; the library decodes "#31" once more: "X1"
  assert.deepEqual(library("<< /X1 7 0 R /X#2331 9 0 R >>").entries().map(([key, value]) => `${key.decodeText()}=${value}`), ["X1=9 0 R"], "the library keeps one key, with the last value");
  const twice = scan("<< /X1 7 0 R /X#2331 9 0 R >>");
  assert.deepEqual([...twice.entries.keys()], ["X1", "X#31"], "a viewer has two keys");
  assert.equal(twice.conflict, true);
  // ... and everything that holds such a dictionary says two things as well
  assert.equal(scan("[ << /A << /X1 7 0 R /X#2331 9 0 R >> >> ]").conflict, true);
  // (Rewritten in fix round 6, NOTES M34.4. Until then two pins said "no conflict" here: the same value under both
  // names, and two names that no reader takes for one. A name that is ANOTHER NAME for the library says two things
  // by itself, whatever its value and whatever else the dictionary holds: the object written again as the library
  // read it gives pdf.js another key, or another value.)
  assert.equal(scan("<< /X1 7 0 R /X#2331 7 0 R >>").conflict, true);
  assert.equal(scan("<< /X1 7 0 R /X#2332 9 0 R >>").conflict, true);
  assert.deepEqual([...scan("<< /X1 7 0 R /X#2332 9 0 R >>").renamed], [["X#32", "X2"]]);
  // (lower-case digits are decoded by the library only once: "X#3a" stays a key of its own)
  assert.deepEqual(library("<< /X: 7 0 R /X#233a 9 0 R >>").entries().length, 2);
  assert.equal(scan("<< /X: 7 0 R /X#233a 9 0 R >>").conflict, undefined);
  // a key given twice as written stays what it was
  assert.equal(scan("<< /X1 7 0 R /X1 9 0 R >>").conflict, true);
});

/** Page 1 draws a form XObject through a map of its own; the XObject is also listed as a certificate under /DSS. */
async function prepareDrawing(second) {
  const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
  const context = doc.context;
  const page = doc.getPages()[0];
  const drawn = context.register(context.stream(drawing(1000), XOBJECT));
  const decoy = context.register(context.stream("", XOBJECT));
  // (the second key is written by hand below, over a key of the same length)
  const map = context.register(context.obj({ X1: drawn, Zzzzzz: second === null ? PDFNumber.of(0) : decoy }));
  context.lookup(page.node.get(PDFName.of("Resources"))).set(PDFName.of("XObject"), map);
  page.node.set(PDFName.of("Contents"), context.obj([page.node.get(PDFName.of("Contents")), context.register(context.stream("q /X1 Do Q"))]));
  doc.catalog.set(PDFName.of("DSS"), context.obj({ Certs: [drawn] }));
  const bytes = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
  if (second !== null) replaceInPlace(bytes, "/Zzzzzz", second);
  return { bytes, drawn, map, decoy };
}
const redraw = (bytes, drawn) => appendRevision(bytes, ({ context }) => {
  context.assign(drawn, context.stream(drawing(9000), XOBJECT));
  return { rewrite: [drawn] };
});

test("scan: an XObject that a page draws for a viewer through a key the library takes for another one is no validation data: redrawing it is a change of the document, never Valid (the sibling the tester did not find)", async () => {
  const prepared = await prepareDrawing("/X#2331");
  // what each reader has: the library the decoy (the key given "twice", the last value), pdf.js the drawing
  const parsed = await PDFDocument.load(prepared.bytes, { updateMetadata: false });
  assert.equal(parsed.context.lookup(prepared.map).get(PDFName.of("X1")), prepared.decoy, "the library keeps the decoy under /X1");
  assert.deepEqual(await shownAmounts(prepared.bytes), ["TOTAL: 1000 USD"], "pdf.js draws the XObject");
  for (const certify of [0, 1]) {
    const label = certify ? "under a no-changes certification" : "a signature";
    const signed = await sign(prepared.bytes, certify ? { certify } : {});
    assert.equal(levelOf((await inspect(signed)).signatures[0]), "valid", label);
    const forged = await redraw(signed, prepared.drawn);
    assert.deepEqual(await shownAmounts(forged), ["TOTAL: 9000 USD"], "pdf.js shows the forged amount");
    for (const [after, bytes] of [["alone", forged], ["then a self-made timestamp", await appendDocumentTimestamp(forged, { tsa: made.tsa })], ["then validation data", await appendValidationData(forged)], ["inside the revision of a self-made timestamp", await appendDocumentTimestamp(signed, { tsa: made.tsa, alongside: ({ context }) => {
      context.assign(prepared.drawn, context.stream(drawing(9000), XOBJECT));
      return { rewrite: [prepared.drawn] };
    } })]]) {
      const report = await inspect(bytes);
      const [one] = report.signatures;
      const where = `${label}, ${after}: ${one.changesAfterSigning.classification}/${one.changesAfterSigning.reason} ${changes(one).join(" ")}`;
      assert.deepEqual([one.changesAfterSigning.classification, levelOf(one), banner(report)], ["other", "invalid", "error"], where);
      assert.ok(changes(one).includes("-SIGN_CHANGE_OBJECT"), where);
      assert.ok(!changes(one).includes("+SIGN_CHANGE_VALIDATION_DATA") || after.includes("validation"), `${where}: the drawing is no validation data`);
    }
  }
});

test("scan: a reference under a key that the library does not keep (it takes a later key for the same one) is a reference all the same: supplying its target later is not allowed; and a page whose content hangs on such a key cannot be given other content unseen", async () => {
  const supplied = (number, amount) => ({ allocate }) => {
    let target = allocate();
    while (target.objectNumber < number) target = allocate();
    const content = drawing(amount);
    return { add: [{ ref: target, body: `<< /Type /XObject /Subtype /Form /BBox [0 0 595 842] /Resources << /Font << /Helv << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> /Length ${content.length} >>\nstream\n${content}\nendstream` }] };
  };
  // (1) the map names an object that does not exist yet under /X1, and the library keeps the decoy of "/X#2331";
  //     (2) the same with the key given twice as written, for readers that keep the first value
  for (const [form, viewerDraws] of [["/X#2331", true], ["/X1", false]]) {
    const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
    const context = doc.context;
    const page = doc.getPages()[0];
    const decoy = context.register(context.stream("", XOBJECT));
    const map = context.register(context.obj({ X1: pdfLib.PDFRef.of(500, 0), [form === "/X1" ? "Zz" : "Zzzzzz"]: decoy }));
    context.lookup(page.node.get(PDFName.of("Resources"))).set(PDFName.of("XObject"), map);
    page.node.set(PDFName.of("Contents"), context.obj([page.node.get(PDFName.of("Contents")), context.register(context.stream("q /X1 Do Q"))]));
    const bytes = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
    replaceInPlace(bytes, form === "/X1" ? "/Zz" : "/Zzzzzz", form);
    const parsed = await PDFDocument.load(bytes, { updateMetadata: false });
    assert.equal(parsed.context.lookup(map).get(PDFName.of("X1")), decoy, `${form}: the library keeps the decoy under /X1`);
    const signed = await sign(bytes);
    assert.equal(levelOf((await inspect(signed)).signatures[0]), "valid", form);
    assert.deepEqual(await shownAmounts(signed), [], `${form}: nothing is drawn yet`);
    for (const [after, file] of [["alone", await appendRevision(signed, supplied(500, 9000))], ["inside the revision of a self-made timestamp", await appendDocumentTimestamp(signed, { tsa: made.tsa, alongside: supplied(500, 9000) })]]) {
      if (viewerDraws) assert.deepEqual(await shownAmounts(file), ["TOTAL: 9000 USD"], `${form}, ${after}: pdf.js draws what was supplied`);
      const report = await inspect(file);
      const [one] = report.signatures;
      const where = `${form}, ${after}: ${one.changesAfterSigning.classification}/${one.changesAfterSigning.reason} ${changes(one).join(" ")}`;
      assert.deepEqual([one.changesAfterSigning.classification, levelOf(one), banner(report)], ["other", "invalid", "error"], where);
      assert.ok(changes(one).includes("-SIGN_CHANGE_DANGLING_REFERENCE"), where);
    }
  }
  // (3) a page whose /Contents a viewer takes from a key the library reads as a second /Contents: the page written
  //     again with another stream under the first key is the same object for the library
  const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
  const context = doc.context;
  const page = doc.getPages()[0];
  const real = context.register(context.stream(drawing(1000)));
  const decoy = context.register(context.stream(""));
  context.lookup(page.node.get(PDFName.of("Resources"))).set(PDFName.of("Font"), context.obj({ Helv: { Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" } }));
  page.node.set(PDFName.of("Contents"), real);
  page.node.set(PDFName.of("Zzzzzzzzzzzzz"), decoy);
  doc.catalog.set(PDFName.of("AcroForm"), context.register(context.obj({ Fields: [], SigFlags: 3 })));
  const bytes = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
  replaceInPlace(bytes, "/Zzzzzzzzzzzzz", "/Co#236Etents");
  const parsed = await PDFDocument.load(bytes, { updateMetadata: false });
  assert.equal(parsed.getPages()[0].node.get(PDFName.of("Contents")), decoy, "the library takes the decoy for the content of the page");
  assert.deepEqual(await shownAmounts(bytes), ["TOTAL: 1000 USD"], "pdf.js draws the real content");
  // (signed by a signer whose software does not write the page again: a field on no page. A writer built on the
  // library would write the page as the library read it, and the first key would be gone.)
  const root = issueCertificate({ commonName: "Scan Test Root", key: "ec", ca: true });
  const issued = issueCertificate({ commonName: "Scan Test Signer", key: "rsa", issuer: root.asIssuer });
  const signed = await appendHandSignature(bytes, { signer: { certificate: issued.certificate, privateKeyPkcs8: issued.privateKeyPkcs8, certificates: [issued.certificate, root.certificate] }, fieldName: "Approval1", placement: "off-page" });
  const trusting = (file) => inspectSignatures(file, { trustedCertificates: [root.certificate], now: NOW });
  assert.equal(levelOf((await trusting(signed)).signatures[0]), "valid");
  assert.deepEqual(await shownAmounts(signed), ["TOTAL: 1000 USD"], "the signed document shows the real content");
  const text = Buffer.from(signed).toString("latin1");
  const pageObject = new RegExp(`\\n(${page.ref.objectNumber} 0 obj\\n<<[^]*?>>\\nendobj\\n)`).exec(text)[1];
  const forged = await appendRevision(signed, ({ allocate }) => {
    const other = allocate();
    const content = drawing(9000);
    // (the page object typed by hand, with the first key naming the new stream: the library reads the same dictionary)
    return { add: [{ ref: other, body: `<< /Length ${content.length} >>\nstream\n${content}\nendstream` }, { ref: page.ref, body: pageObject.slice(pageObject.indexOf("<<"), pageObject.lastIndexOf(">>") + 2).replace(`/Contents ${real.objectNumber} 0 R`, `/Contents ${other.objectNumber} 0 R`) }] };
  });
  assert.equal((await PDFDocument.load(forged, { updateMetadata: false })).getPages()[0].node.get(PDFName.of("Contents")), decoy, "for the library the page still has the decoy as its content");
  assert.deepEqual(await shownAmounts(forged), ["TOTAL: 9000 USD"], "pdf.js shows the forged content");
  for (const [after, file] of [["alone", forged], ["then a self-made timestamp", await appendDocumentTimestamp(forged, { tsa: made.tsa })], ["then validation data", await appendValidationData(forged)]]) {
    const report = await trusting(file);
    const [one] = report.signatures;
    const where = `a page with two keys for its content, ${after}: ${one.changesAfterSigning.classification}/${one.changesAfterSigning.reason} ${changes(one).join(" ")}`;
    assert.deepEqual([one.changesAfterSigning.classification, levelOf(one), banner(report)], ["other", "invalid", "error"], where);
    assert.ok(changes(one).includes("-SIGN_CHANGE_XREF"), `${where}: the page is defined in two ways`);
  }
});

test("scan: a reference in a form the library reads and the scanner does not (a sign, a real number, a comment between the numbers): the object is not confirmed, so the answer is Cannot be verified, never Valid (attack 5a, pinned)", async () => {
  for (const form of ["+N 0 R", "N.0 0 R", "N%x\n0 R", "N 0%x\nR"]) {
    // the map names the drawing in that form (written by hand over a reference of the same length)
    const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
    const context = doc.context;
    const page = doc.getPages()[0];
    const drawn = context.register(context.stream(drawing(1000), XOBJECT));
    const map = context.register(context.obj({ X1: drawn, Pad: PDFName.of("x".repeat(12)) }));
    context.lookup(page.node.get(PDFName.of("Resources"))).set(PDFName.of("XObject"), map);
    page.node.set(PDFName.of("Contents"), context.obj([page.node.get(PDFName.of("Contents")), context.register(context.stream("q /X1 Do Q"))]));
    doc.catalog.set(PDFName.of("DSS"), context.obj({ Certs: [drawn] }));
    const bytes = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
    const written = form.replace("N", String(drawn.objectNumber));
    const plain = `/X1 ${drawn.objectNumber} 0 R\n/Pad /${"x".repeat(12)}`;
    replaceInPlace(bytes, plain, `/X1 ${written}\n/Pad /${"x".repeat(12 - (written.length - `${drawn.objectNumber} 0 R`.length))}`);
    const parsed = await PDFDocument.load(bytes, { updateMetadata: false });
    assert.equal(String(parsed.context.lookup(map).get(PDFName.of("X1"))), `${drawn.objectNumber} 0 R`, `${JSON.stringify(form)}: the library reads the reference`);
    assert.throws(() => scan(`<< /X1 ${written} >>`), `${JSON.stringify(form)}: the scanner refuses it`);
    const signed = await sign(bytes);
    assert.equal(levelOf((await inspect(signed)).signatures[0]), "valid");
    const forged = await redraw(signed, drawn);
    for (const [after, file] of [["alone", forged], ["then a self-made timestamp", await appendDocumentTimestamp(forged, { tsa: made.tsa })], ["then validation data", await appendValidationData(forged)]]) {
      const report = await inspect(file);
      const [one] = report.signatures;
      const where = `${JSON.stringify(form)}, ${after}: ${one.changesAfterSigning.classification}/${one.changesAfterSigning.reason} ${changes(one).join(" ")}`;
      assert.ok(!["valid", "warnings"].includes(levelOf(one)) && banner(report) !== "success", where);
      assert.deepEqual([one.changesAfterSigning.classification, one.changesAfterSigning.reason, levelOf(one)], ["unknown", "unreadable", "unknown"], where);
    }
  }
});

test("scan: an object that the scanner and the library read differently without either refusing it is not confirmed (the invariant, enforced)", async () => {
  // "1.2.3": one token for the scanner, two numbers for the library. Object 5 of a small file typed by hand.
  const file = (body) => {
    const objects = ["<< /Type /Catalog /Pages 2 0 R /Extra 5 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>", "<< /Producer (typed) >>", body];
    let text = "%PDF-1.7\n";
    const offsets = objects.map((object, index) => {
      const at = text.length;
      text += `${index + 1} 0 obj\n${object}\nendobj\n`;
      return at;
    });
    const xref = text.length;
    text += `xref\n0 6\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R /Info 4 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return fromLatin1(text);
  };
  const confirm = async (body) => {
    const bytes = file(body);
    const doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
    return signedPicture(bytes, objectsOf(doc).objects, sameObject).confirm(5);
  };
  assert.deepEqual(await confirm("[1.2 .3 7 0 R]"), { ok: true, more: [], key: "5 0", plain: true }, "an object both read the same way is confirmed");
  assert.deepEqual(await confirm("<< /A 1 /B [2 0 R] >>"), { ok: true, more: [], key: "5 0", plain: true });
  assert.equal(library("[1.2.3]").size(), 2, "the library reads two numbers");
  assert.equal(scan("[1.2.3]").items.length, 1, "the scanner reads one token");
  assert.equal((await confirm("[1.2.3]")).ok, false, "two readings of one object: not confirmed");
  assert.equal((await confirm("<< /A [1.2.3] /B 2 0 R >>")).ok, false);
  // a key given twice for the library only: confirmed as an object that says two things, with everything it refers to
  const twice = await confirm("<< /X1 2 0 R /X#2331 3 0 R >>");
  assert.deepEqual([twice.ok, twice.plain, [...twice.more].sort()], [true, false, ["2 0", "3 0"]]);
});
