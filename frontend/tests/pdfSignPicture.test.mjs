// engine/sign revisionDiff.js + xrefAudit.js: the comparison judges what the LIBRARY parsed, a reader is shown what
// a VIEWER resolves (fix round 4b; the reviewer's "the walk sees only what the library parsed" and "an indirect
// title under /DSS", the attacker's "an indirect /Length", and what was found on the way).
//
// Round 4 (M15) made every exception for what an object IS (the document information, the XMP packet, validation
// data under /DSS, the form, its lists) hold only for an object that nothing else in the signed document uses.
// "Nothing else uses it" was answered by a walk through the objects as the library parsed them. A viewer follows
// the cross-reference data instead, reads an object the library gives up on, resolves a /Length that is an object
// of its own, takes "15 1 R" for object 15, and of a key given twice it may keep the other value. Wherever the two
// pictures can differ the walk must give up, and the exception with it; and two definitions that the library reads
// as the same are the same only when every reader reads them the same way.
// The other direction has the same weight: honest files keep their exceptions.
//
// Fix round 5 (NOTES M29): a walk that gives up answers NOTHING. The exception is withheld, as before; but the
// object is not thereby known to be a part of the document, so the earlier signature reads "Cannot be verified"
// ("A part of the signed document cannot be read by the editor ..."), no longer Invalid. Real files do hold objects
// the library cannot parse, and for such a file any later honest revision (validation data, a timestamp, a second
// signature: each changes the document information or the form) made every earlier signature Invalid. Where
// another rule finds the change, or the walk IS confirmed and finds the other use, it stays Invalid.
import test from "node:test";
import assert from "node:assert/strict";
import { inspectSignatures, loadPkcs12, signPdf } from "../src/pages/pdfEditor/engine/sign/index.js";
import { looseReferenceNumbers, parseObject } from "../src/pages/pdfEditor/engine/sign/pdfScan.js";
import { describeCode } from "../src/pages/pdfEditor/messages.js";
import { bannerOf, describeIntegrity, integrityOf, levelOf, summarize } from "../src/pages/pdfEditor/signing/verdict.js";
import { pdfLib } from "./helpers/pdfTestKit.mjs";
import { CERTS, P12, PASSWORD } from "./helpers/pdfSignFixtures.mjs";
import {
  appendContentRevision, appendDocumentTimestamp, appendRaw, appendRevision, appendValidationData, fromLatin1, latin1, makeSignablePdf, makeTestCertificate, refreshProperties, replaceInPlace, withXmpPacket, xrefTable
} from "./helpers/pdfSignKit.mjs";

const { PDFDocument, PDFName, PDFNumber, PDFRef, PDFString } = pdfLib;
const SIGNED_AT = new Date("2026-11-16T01:00:00Z");
const NOW = new Date("2026-11-16T03:00:00Z");
// "Amount: 1000 USD" in the glyphs of the subset font of the generated page, and the same line with one more digit
const AMOUNT = "<00180024002500260007001C0019000400110014001400140004002700280021>";
const FORGED_AMOUNT = "<00180024002500260007001C00190004001100120014001400140004002700280021>";
const OBJECT_CHANGED = "Something inside the document was changed that is neither a page nor a form field.";
const PROPERTIES_CHANGED = "The document properties were changed after this signature, and no signature covers that change.";
const TWO_WAYS = "A part of the document is defined in two ways, so different programs may show different content.";
const SUPPLIED_LATER = "The signed document pointed at a part that did not exist yet. It was supplied later, so a viewer may show something else than what was signed.";
const UNREADABLE = "A part of the signed document cannot be read by the editor, so it could not determine what was changed after this signature.";
const UNDETERMINED = "This signature covers an earlier version of the document. What was changed afterwards could not be determined.";
const XOBJECT = { Type: "XObject", Subtype: "Form", BBox: [0, 0, 595, 842], Resources: { Font: { Helv: { Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" } } } };
const drawing = (amount) => `BT /Helv 24 Tf 60 120 Td (TOTAL: ${amount} USD) Tj ET`;

const made = {};
test.before(async () => {
  made.signer = await loadPkcs12(P12.aes256.bytes, PASSWORD);
  made.pdf = await makeSignablePdf({ objectStreams: false });
  const mallory = makeTestCertificate({ commonName: "Mallory TSA", extendedKeyUsage: ["1.3.6.1.5.5.7.3.8"] });
  made.tsa = { certificate: mallory.certificate, privateKeyPkcs8: mallory.privateKeyPkcs8 };
});

const t = (text, params = {}) => String(text).replace(/\{(\w+)\}/g, (whole, name) => (name in params ? String(params[name]) : whole));
const inspect = (bytes) => inspectSignatures(bytes, { trustedCertificates: [CERTS.rootCa], now: NOW });
const sign = async (bytes, options = {}) => (await signPdf(bytes, { signer: made.signer, signingTime: SIGNED_AT, ...options })).bytes;
const stamp = (bytes, options = {}) => appendDocumentTimestamp(bytes, { tsa: made.tsa, ...options });
const changes = (signature) => signature.changesAfterSigning.items.map((item) => `${item.allowed ? (item.warning ? "?" : "+") : "-"}${item.code}`);
const codes = (signature) => signature.problems.map((entry) => `${entry.code}:${entry.severity}`);
const words = (signature) => describeIntegrity(integrityOf(signature), t, (change) => describeCode(change.code, change.params));
const banner = (report) => bannerOf(summarize([{ sourceId: "s", name: "x.pdf", status: "done", report }])).tone;
/** What a reader is told about the first signature of a file: [verdict, level, tone of the banner]. */
async function told(bytes) {
  const report = await inspect(bytes);
  const [one] = report.signatures;
  return { one, summary: [one.verdict, levelOf(one), banner(report)] };
}
const VALID = ["valid", "valid", "success"];
const CHANGED = ["document-changed", "invalid", "error"];
const BROKEN = ["invalid", "invalid", "error"];
// "Cannot be verified": what was changed could not be determined (the banner is amber, never green, never red)
const UNKNOWN = ["document-changed", "unknown", "warning"];

/** Page 1 draws a form XObject through a map of its own; the XObject is also listed as a certificate under /DSS. */
async function prepareDrawing(mode) {
  const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
  const context = doc.context;
  const page = doc.getPages()[0];
  const drawn = context.register(context.stream(drawing(1000), XOBJECT));
  // "generation": the page names the XObject with a generation that no object has (a viewer that ignores
  // generations draws it all the same)
  const named = mode === "generation" ? PDFRef.of(drawn.objectNumber, 1) : drawn;
  // "twice": the map gives /X1 twice; the library keeps the last value (another object), other readers the first
  const decoy = mode === "twice" ? context.register(context.stream("", XOBJECT)) : null;
  const map = context.register(context.obj(mode === "unreadable" ? { X1: named, Zz: PDFNumber.of(0) } : mode === "twice" ? { X1: named, Zz: decoy } : { X1: named }));
  context.lookup(page.node.get(PDFName.of("Resources"))).set(PDFName.of("XObject"), map);
  page.node.set(PDFName.of("Contents"), context.obj([page.node.get(PDFName.of("Contents")), context.register(context.stream("q /X1 Do Q"))]));
  doc.catalog.set(PDFName.of("DSS"), context.obj({ Certs: [drawn] }));
  let bytes = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
  // "unreadable": a stray number where a key belongs. pdf.js skips it; the library gives up on the whole object.
  if (mode === "unreadable") replaceInPlace(bytes, "/Zz 0", "  0");
  if (mode === "twice") replaceInPlace(bytes, "/Zz", "/X1");
  // "hidden": a second definition of the map behind the end of the file, which no cross-reference table names.
  // The library keeps the last definition of an object number, a viewer the one the table names.
  if (mode === "hidden") bytes = new Uint8Array(Buffer.concat([Buffer.from(bytes), Buffer.from(`\n${map.objectNumber} 0 obj\n<< >>\nendobj\n`, "latin1")]));
  return { bytes, drawn, map };
}
const redraw = (bytes, drawn) => appendRevision(bytes, ({ context }) => {
  context.assign(drawn, context.stream(drawing(9000), XOBJECT));
  return { rewrite: [drawn] };
});

// (REWRITTEN in fix round 5, NOTES M29. Round 4b pinned Invalid with SIGN_CHANGE_OBJECT for the modes "unreadable"
// and "hidden": the walk gave up, the exception was withheld, and the changed object was called a change of the
// document. That condemned on a guess. Now: nothing is recorded for the object, and the answer is "unknown" with
// the reason "unreadable". The attack stays closed all the same: never "Valid", never "Valid, with warnings".)
test("picture: where the walk cannot be confirmed (an object the library cannot read, a second definition behind the end of the file) an object with a role is neither explained nor called a change: Cannot be verified (round 5, M29)", async () => {
  for (const mode of ["unreadable", "hidden"]) {
    const prepared = await prepareDrawing(mode);
    if (mode === "unreadable") {
      const parsed = await PDFDocument.load(prepared.bytes, { updateMetadata: false, throwOnInvalidObject: false });
      assert.ok(parsed.context.lookup(prepared.map) instanceof pdfLib.PDFInvalidObject, "the library gives up on the map");
    }
    for (const certify of [0, 1]) {
      const label = `${mode}${certify ? ", under a no-changes certification" : ""}`;
      const signed = await sign(prepared.bytes, certify ? { certify } : {});
      assert.deepEqual((await told(signed)).summary, VALID, label);
      const forged = await redraw(signed, prepared.drawn);
      for (const [after, bytes] of [["", forged], [" + a self-made timestamp", await stamp(forged)], [" + validation data", await appendValidationData(forged)], [" inside the revision of a self-made timestamp", await stamp(signed, { alongside: ({ context }) => {
        context.assign(prepared.drawn, context.stream(drawing(9000), XOBJECT));
        return { rewrite: [prepared.drawn] };
      } })]]) {
        const { one, summary } = await told(bytes);
        const where = `${label}${after}: ${changes(one).join(" ")}`;
        // never green, never amber "Valid, with warnings": the drawing is not explained as validation data ...
        assert.deepEqual(summary, UNKNOWN, where);
        assert.deepEqual([one.changesAfterSigning.classification, one.changesAfterSigning.reason], ["unknown", "unreadable"], where);
        assert.ok(changes(one).includes("+SIGN_CHANGE_UNDETERMINED"), where);
        assert.deepEqual(one.changesAfterSigning.items.find((item) => item.code === "SIGN_CHANGE_UNDETERMINED"), { code: "SIGN_CHANGE_UNDETERMINED", params: { reason: "unreadable" }, allowed: true }, where);
        assert.ok(!changes(one).includes("+SIGN_CHANGE_VALIDATION_DATA") || after.includes("validation"), `${where}: the drawing is no validation data`);
        // ... and it is not called a change of the document either: nothing is known to have changed
        assert.ok(!changes(one).includes("-SIGN_CHANGE_OBJECT") && one.changesAfterSigning.items.every((item) => item.allowed), where);
        assert.deepEqual(words(one), { tone: "unknown", text: UNDETERMINED, details: [UNREADABLE] }, where);
        // under a certification that allows no changes this alone is no violation (M29.3)
        assert.ok(!codes(one).includes("SIGN_DOCMDP_VIOLATION:error"), where);
      }
      // another rule that finds a change still makes it Invalid: the page content, next to the unreadable walk
      const { one, summary } = await told(await appendContentRevision(forged));
      assert.deepEqual(summary, certify ? BROKEN : CHANGED, `${label} + page content: ${changes(one).join(" ")}`);
      assert.ok(changes(one).includes("-SIGN_CHANGE_PAGE_CONTENT"), label);
    }
  }
});

test("picture: where the walk IS confirmed and finds the other use, the object is a part of the document: another generation, the other value of a key given twice (round 4b, M15; unchanged by M29)", async () => {
  for (const mode of ["generation", "twice"]) {
    const prepared = await prepareDrawing(mode);
    for (const certify of [0, 1]) {
      const label = `${mode}${certify ? ", under a no-changes certification" : ""}`;
      const signed = await sign(prepared.bytes, certify ? { certify } : {});
      assert.deepEqual((await told(signed)).summary, VALID, label);
      const forged = await redraw(signed, prepared.drawn);
      for (const [after, bytes] of [["", forged], [" + a self-made timestamp", await stamp(forged)], [" + validation data", await appendValidationData(forged)]]) {
        const { one, summary } = await told(bytes);
        assert.deepEqual(summary, certify ? BROKEN : CHANGED, `${label}${after}: ${changes(one).join(" ")}`);
        assert.ok(changes(one).includes("-SIGN_CHANGE_OBJECT"), `${label}${after}: ${changes(one).join(" ")}`);
        assert.ok(!changes(one).includes("+SIGN_CHANGE_VALIDATION_DATA") || after.includes("validation"), `${label}${after}: the drawing is no validation data`);
        assert.ok(words(one).details.includes(OBJECT_CHANGED), `${label}${after}`);
        assert.equal(codes(one).includes("SIGN_DOCMDP_VIOLATION:error"), Boolean(certify), `${label}${after}`);
      }
    }
  }
});

test("picture: the honest side of M29: a signed document with an object the library cannot read on the way from the catalog; validation data, a timestamp and a second signature leave the earlier signature Cannot be verified, never Invalid; nothing appended improves it (round 5)", async () => {
  // a page whose map of XObjects the library cannot read (some writer's stray token); nothing is listed anywhere else
  const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
  const context = doc.context;
  const page = doc.getPages()[0];
  const drawn = context.register(context.stream(drawing(1000), XOBJECT));
  const map = context.register(context.obj({ X1: drawn, Zz: PDFNumber.of(0) }));
  context.lookup(page.node.get(PDFName.of("Resources"))).set(PDFName.of("XObject"), map);
  page.node.set(PDFName.of("Contents"), context.obj([page.node.get(PDFName.of("Contents")), context.register(context.stream("q /X1 Do Q"))]));
  const bytes = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
  replaceInPlace(bytes, "/Zz 0", "  0");
  const levels = async (file) => {
    const report = await inspect(file);
    return { levels: report.signatures.map(levelOf), tone: banner(report), report };
  };
  const RANK = { valid: 0, warnings: 1, unverified: 2, unknown: 3, certificate: 4, invalid: 5 };
  const TONE = { success: 0, info: 0, warning: 1, error: 2 };
  for (const certify of [0, 1, 2]) {
    const label = certify ? `a certification of level ${certify}` : "a signature";
    const signed = await sign(bytes, certify ? { certify } : {});
    assert.deepEqual((await told(signed)).summary, VALID, label);
    const honest = [
      ["validation data with a new /ModDate (pyHanko)", await appendValidationData(signed)],
      ["a timestamp whose software sets a new /ModDate", await stamp(signed, { alongside: refreshProperties() })],
      ["validation data, a timestamp, more validation data", await appendValidationData(await stamp(await appendValidationData(signed), { alongside: refreshProperties({ modDate: "D:20261116040000Z" }) }), { vri: "ABABABABABABABABABABABABABABABABABABABAB", modDate: "D:20261116050000Z" })],
      ...(certify === 1 ? [] : [
        ["a second signature", (await signPdf(signed, { signer: made.signer, signingTime: new Date("2026-11-16T02:00:00Z"), fieldName: "Second" })).bytes],
        ["a second signature whose software first saves a new /ModDate", (await signPdf(await appendRevision(signed, refreshProperties()), { signer: made.signer, signingTime: new Date("2026-11-16T02:00:00Z"), fieldName: "Second" })).bytes]
      ])
    ];
    for (const [what, file] of honest) {
      const { one, summary } = await told(file);
      const where = `${label}: ${what}: ${changes(one).join(" ")}`;
      assert.notEqual(summary[1], "invalid", where);
      assert.ok(one.changesAfterSigning.items.every((item) => item.allowed), where);
      assert.ok(!codes(one).includes("SIGN_DOCMDP_VIOLATION:error"), where);
      // (a role object changed in each of them: the document information, or the form of the second signer)
      // (each of them changes an object with a role: the document information, or the list of fields of the form)
      assert.deepEqual([one.changesAfterSigning.classification, one.changesAfterSigning.reason, summary, words(one).details], ["unknown", "unreadable", UNKNOWN, [UNREADABLE]], where);
      // the property of M16.7 on these bases: nothing anybody can append improves a level
      const before = await levels(file);
      for (const [name, append] of [["white space", (data) => new Uint8Array(Buffer.concat([Buffer.from(data), Buffer.from("\r\n \n", "latin1")]))], ["a self-made timestamp", (data) => stamp(data, { fieldName: "TimestampX" })], ["validation data", (data) => appendValidationData(data, { vri: "CDCDCDCDCDCDCDCDCDCDCDCDCDCDCDCDCDCDCDCD" })]]) {
        const after = await levels(await append(file));
        const text = `${where} + ${name}: ${before.levels.join(",")} (${before.tone}) -> ${after.levels.join(",")} (${after.tone})`;
        before.levels.forEach((level, index) => assert.ok(RANK[after.levels[index]] >= RANK[level], text));
        assert.ok(TONE[after.tone] >= TONE[before.tone], text);
      }
    }
  }
});

test("picture: honest files keep their exceptions: an object only the /DSS uses, a document saved twice before it was signed, an object nobody reaches that the library cannot read", async () => {
  // the same shape without the second use: the stream is validation data and nothing else
  const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
  const cert = doc.context.register(doc.context.stream(Uint8Array.of(0x30, 0x03, 0x02, 0x01, 0x07)));
  doc.catalog.set(PDFName.of("DSS"), doc.context.obj({ Certs: [cert] }));
  // an object the library cannot read, which nothing refers to (a left-over of some writer)
  const orphan = doc.context.register(doc.context.obj({ Left: PDFNumber.of(1), Zz: PDFNumber.of(0) }));
  const first = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
  replaceInPlace(first, "/Zz 0", "  0");
  const parsed = await PDFDocument.load(first, { updateMetadata: false, throwOnInvalidObject: false });
  assert.ok(parsed.context.lookup(orphan) instanceof pdfLib.PDFInvalidObject);
  // ... and saved a second time before signing: the catalog and the document information have two definitions,
  // and the cross-reference data names the newer ones (the ones the library keeps too)
  const second = await appendRevision(first, ({ context, catalog, catalogRef, infoRef, name }) => {
    catalog.set(name("PageLayout"), name("OneColumn"));
    context.lookup(infoRef).set(name("Subject"), PDFString.of("second save"));
    return { rewrite: [catalogRef, infoRef] };
  });
  const signed = await sign(second);
  const later = await appendRevision(signed, (tools) => {
    tools.context.assign(cert, tools.context.stream(Uint8Array.of(0x30, 0x03, 0x02, 0x01, 0x08)));
    return { rewrite: [cert, ...refreshProperties({ modDate: "D:20261117080000Z" })(tools).rewrite] };
  });
  for (const [label, bytes] of [["validation data rewritten, a new /ModDate", later], ["+ a timestamp", await stamp(later)], ["a grown /DSS", await appendValidationData(signed)]]) {
    const { one, summary } = await told(bytes);
    assert.deepEqual(summary, VALID, `${label}: ${changes(one).join(" ")}`);
    assert.ok(changes(one).includes("+SIGN_CHANGE_VALIDATION_DATA"), label);
  }
  // a second signature in the same file: the form, its field list and the page's annotations change as always
  const twice = await sign(signed, { fieldName: "Second" });
  assert.deepEqual((await inspect(twice)).signatures.map((entry) => [entry.verdict, levelOf(entry)]), [["valid", "valid"], ["valid", "valid"]]);
});

test("picture: a title written as an object of its own is the title, also when it is listed under /DSS; what else the document information or the XMP stream refers to is a part of the document (round 4b, M15 / M16.2)", async () => {
  const prepare = async ({ underDss }) => {
    const doc = await PDFDocument.load(await withXmpPacket(made.pdf), { updateMetadata: false });
    const context = doc.context;
    const info = context.lookup(context.trailerInfo.Info);
    const title = context.register(PDFString.of("Contract 1000 USD"));
    const modified = context.register(PDFString.of("D:20261116010000Z"));
    const custom = context.register(context.obj({ Note: PDFString.of("draft") }));
    info.set(PDFName.of("Title"), title);
    info.set(PDFName.of("ModDate"), modified);
    info.set(PDFName.of("Custom"), custom);
    // the dictionary of the XMP stream refers to an object of its own
    const parms = context.register(context.obj({ Columns: 1 }));
    context.lookup(doc.catalog.get(PDFName.of("Metadata"))).dict.set(PDFName.of("DecodeParms"), parms);
    if (underDss) doc.catalog.set(PDFName.of("DSS"), context.obj({ Certs: [title, custom, parms] }));
    return { bytes: await doc.save({ useObjectStreams: false, updateFieldAppearances: false }), title, modified, custom, parms };
  };
  const rewrite = (bytes, ref, object) => appendRevision(bytes, ({ context }) => {
    context.assign(ref, typeof object === "function" ? object(context) : object);
    return { rewrite: [ref] };
  });
  for (const underDss of [true, false]) {
    const prepared = await prepare({ underDss });
    for (const certify of [0, 1]) {
      const label = `${underDss ? "listed under /DSS" : "used by the document information only"}${certify ? ", no-changes certification" : ""}`;
      const signed = await sign(prepared.bytes, certify ? { certify } : {});
      assert.deepEqual((await told(signed)).summary, VALID, label);
      // the title: document properties that nobody signed (a warning; a violation of "no changes")
      const retitled = await rewrite(signed, prepared.title, PDFString.of("PAID IN FULL 12000 USD"));
      for (const [after, bytes] of [["", retitled], [" + a self-made timestamp", await stamp(retitled)], [" + validation data", await appendValidationData(retitled)]]) {
        const { one, summary } = await told(bytes);
        assert.deepEqual(summary, certify ? BROKEN : ["valid-with-warnings", "warnings", "warning"], `${label}: the title${after}: ${changes(one).join(" ")}`);
        assert.ok(changes(one).includes("?SIGN_CHANGE_METADATA") && words(one).details.includes(PROPERTIES_CHANGED), `${label}: the title${after}`);
        assert.ok(!changes(one).includes("-SIGN_CHANGE_OBJECT"), `${label}: the title${after}: a title is a document property, not a part of a page`);
      }
      // a new date written into the object the document information names: what every save refreshes
      const dated = await appendValidationData(await rewrite(signed, prepared.modified, PDFString.of("D:20261117080000Z")), { modDate: null });
      // (alone such a version is data nobody signed: "covers: a version that holds nothing but new dates ...")
      assert.equal((await told(dated)).one.changesAfterSigning.items.some((item) => !item.allowed), false, `${label}: a new date`);
      // anything else the document information or the XMP stream refers to is no property text: a part of the document
      for (const [what, ref, object] of [["a dictionary in the document information", prepared.custom, (context) => context.obj({ Note: PDFString.of("PAID") })], ["what the dictionary of the XMP stream refers to", prepared.parms, (context) => context.obj({ Columns: 2 })]]) {
        const { one, summary } = await told(await stamp(await rewrite(signed, ref, object)));
        assert.deepEqual(summary, certify ? BROKEN : CHANGED, `${label}: ${what}: ${changes(one).join(" ")}`);
        assert.ok(changes(one).includes("-SIGN_CHANGE_OBJECT") && !changes(one).includes("+SIGN_CHANGE_VALIDATION_DATA"), `${label}: ${what}`);
      }
    }
  }
});

test("picture: a reference inside an object the library cannot read is a reference all the same: supplying its target later is not allowed (round 4b, sibling of the walk)", async () => {
  const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
  const context = doc.context;
  const page = doc.getPages()[0];
  const map = context.register(context.obj({ X1: PDFRef.of(500, 0), Zz: PDFNumber.of(0) }));
  context.lookup(page.node.get(PDFName.of("Resources"))).set(PDFName.of("XObject"), map);
  page.node.set(PDFName.of("Contents"), context.obj([page.node.get(PDFName.of("Contents")), context.register(context.stream("q /X1 Do Q"))]));
  const bytes = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
  replaceInPlace(bytes, "/Zz 0", "  0");
  const signed = await sign(bytes);
  assert.deepEqual((await told(signed)).summary, VALID);
  const supplied = await appendRevision(signed, ({ allocate }) => {
    let target = allocate();
    while (target.objectNumber < 500) target = allocate();
    const content = drawing(9000);
    return { add: [{ ref: target, body: `<< /Type /XObject /Subtype /Form /BBox [0 0 595 842] /Length ${content.length} >>\nstream\n${content}\nendstream` }] };
  });
  for (const [label, file] of [["alone", supplied], ["+ a self-made timestamp", await stamp(supplied)]]) {
    const { one, summary } = await told(file);
    assert.deepEqual(summary, CHANGED, `${label}: ${changes(one).join(" ")}`);
    assert.ok(changes(one).includes("-SIGN_CHANGE_DANGLING_REFERENCE") && words(one).details.includes(SUPPLIED_LATER), label);
  }
  // the tokens a lenient reader takes for a reference, wherever they stand
  const loose = (text) => [...looseReferenceNumbers(fromLatin1(text))].sort((a, b) => a - b);
  assert.deepEqual(loose("<< /A 12 0 R /B [7 0 R 8 1 R] (9 0 R) >>"), [7, 8, 9, 12]);
  assert.deepEqual(loose("<< /X1 500 %c\n 0 R  0 /K 13 0R /L 120e-1 0 R /M 014 0 R >>"), [13, 14, 500, 12].sort((a, b) => a - b));
  assert.deepEqual(loose("12 0 Rx 5 0 obj 1.5 0 R -3 0 R"), []);
});

// ---- two definitions that the library reads as the same ---------------------------------------------------------

/** The content of page 1 (decoded) and the number of its stream. */
async function pageContent(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const contents = doc.getPages()[0].node.get(PDFName.of("Contents"));
  const ref = contents instanceof PDFRef ? contents : contents.get(0);
  return { number: ref.objectNumber, text: Buffer.from(pdfLib.decodePDFRawStream(doc.context.lookup(ref)).decode()).toString("latin1") };
}

test("extent: a stream whose /Length is an object of its own, written again with the same bytes up to a decoy \"endstream\" and another tail behind it, is a changed page (round 4b: green before, also under a no-changes certification)", async () => {
  const { number, text } = await pageContent(made.pdf);
  assert.ok(text.includes(AMOUNT));
  const forged = `q 1 1 1 rg 0 0 595 842 re f Q\n${text.replace(AMOUNT, FORGED_AMOUNT)}`;
  const harmless = " ".repeat(forged.length);
  // the data a viewer reads is everything up to the SECOND "endstream" (that is what /Length says); the library
  // scans to the first one
  const stream = (tail) => `${number} 0 obj\n<< /Length 99 0 R >>\nstream\n${text}\nendstream\n${tail}\nendstream\nendobj\n`;
  const prepared = appendRaw(made.pdf, (start, facts) => {
    const first = stream(harmless);
    const length = `99 0 obj\n${`${text}\nendstream\n${forged}`.length}\nendobj\n`;
    return `${first}${length}${xrefTable(start + first.length + length.length, facts, [[number, start, 0, "n"], [99, start + first.length, 0, "n"]], { size: 100 })}`;
  });
  for (const certify of [0, 1]) {
    const label = certify ? "under a no-changes certification" : "a signature";
    const signed = await sign(prepared, certify ? { certify } : {});
    assert.deepEqual((await told(signed)).summary, VALID, label);
    // the same object again: the same dictionary, the same bytes up to the decoy, the forged page behind it;
    // written as a part of the version of a self-made timestamp (no end-of-file marker of its own)
    const again = appendRaw(signed, (start, facts) => {
      const body = stream(forged);
      return `${body}${xrefTable(start + body.length, facts, [[number, start, 0, "n"]], { startxref: false })}startxref\n${start + body.length}\n`;
    });
    const library = await PDFDocument.load(again, { updateMetadata: false });
    assert.equal(Buffer.from(library.context.lookup(PDFRef.of(number, 0)).getContents()).toString("latin1"), text, "the library reads both definitions as the signed content");
    for (const [after, bytes] of [["", again], [" + a self-made timestamp", await stamp(again)], [" + validation data", await appendValidationData(again)]]) {
      const { one, summary } = await told(bytes);
      assert.deepEqual(summary, certify ? BROKEN : CHANGED, `${label}${after}: ${changes(one).join(" ")}`);
      const item = one.changesAfterSigning.items.find((entry) => entry.code === "SIGN_CHANGE_XREF");
      assert.deepEqual(item, { code: "SIGN_CHANGE_XREF", params: { reason: "ambiguous", object: `${number} 0` }, allowed: false }, `${label}${after}`);
      assert.ok(words(one).details.includes(TWO_WAYS), `${label}${after}`);
    }
  }
});

/** One unsigned revision, typed by hand, that adds validation data: the catalog again with a /DSS, and one certificate stream. */
async function typedValidationData(signed, { catalogText = (text) => text, certificate }) {
  const doc = await PDFDocument.load(signed, { updateMetadata: false });
  const root = doc.context.trailerInfo.Root;
  const next = doc.context.largestObjectNumber + 1;
  doc.catalog.set(PDFName.of("DSS"), PDFRef.of(next, 0));
  const catalog = catalogText(doc.catalog.toString());
  return appendRaw(signed, (start, facts) => {
    const parts = [
      [root.objectNumber, `${root.objectNumber} 0 obj\n${catalog}\nendobj\n`],
      [next, `${next} 0 obj\n<< /Type /DSS /Certs [${next + 1} 0 R] >>\nendobj\n`],
      ...certificate(next + 1)
    ];
    let at = start;
    const entries = [];
    let body = "";
    for (const [objectNumber, textOf] of parts) {
      entries.push([objectNumber, at, 0, "n"]);
      body += textOf;
      at += textOf.length;
    }
    return `${body}${xrefTable(at, facts, entries, { size: next + 4 })}`;
  });
}

test("extent: an honest stream whose /Length is an object of its own stays what it is; one whose /Length says something else than its end is defined in two ways (round 4b)", async () => {
  const signed = await sign(made.pdf);
  const data = "0\u0003\u0002\u0001\u0007";
  const withLength = (length) => (number) => [
    [number, `${number} 0 obj\n<< /Length ${number + 1} 0 R >>\nstream\n${data}\nendstream\nendobj\n`],
    [number + 1, `${number + 1} 0 obj\n${length}\nendobj\n`]
  ];
  // what streaming writers produce: the length follows the stream as an object of its own, and says its length
  let { one, summary } = await told(await typedValidationData(signed, { certificate: withLength(data.length) }));
  assert.deepEqual([summary, changes(one)], [VALID, ["+SIGN_CHANGE_VALIDATION_DATA"]]);
  // a length that ends the data elsewhere than the "endstream" the library found: two readings
  ({ one, summary } = await told(await typedValidationData(signed, { certificate: withLength(data.length - 2) })));
  assert.deepEqual(summary, CHANGED, changes(one).join(" "));
  assert.ok(changes(one).includes("-SIGN_CHANGE_XREF") && words(one).details.includes(TWO_WAYS));
  // a length that is no object at all
  ({ one, summary } = await told(await typedValidationData(signed, { certificate: (number) => [[number, `${number} 0 obj\n<< /Length ${number + 7} 0 R >>\nstream\n${data}\nendstream\nendobj\n`]] })));
  assert.deepEqual(summary, CHANGED, changes(one).join(" "));
});

test("extent: a dictionary that gives a key twice with two values is defined in two ways: readers disagree about which one counts (round 4b, the open issue of round 4)", async () => {
  const signed = await sign(made.pdf);
  const plain = (number) => [[number, `${number} 0 obj\n<< /Length 5 >>\nstream\n0\u0003\u0002\u0001\u0007\nendstream\nendobj\n`]];
  // the catalog written again with a /DSS (validation data, explained) and with /Pages twice: first another page
  // tree, then the signed one. The library keeps the last, so nothing but the /DSS differs for it.
  const pagesOf = (text) => /\/Pages (\d+ \d+ R)/.exec(text)[1];
  const twice = await typedValidationData(signed, { catalogText: (text) => text.replace("/Pages", "/Pages 9999 0 R /Pages"), certificate: plain });
  const library = await PDFDocument.load(twice, { updateMetadata: false });
  const before = await PDFDocument.load(signed, { updateMetadata: false });
  assert.equal(pagesOf(library.catalog.toString()), pagesOf(before.catalog.toString()), "the library reads the signed page tree");
  let { one, summary } = await told(twice);
  assert.deepEqual(summary, CHANGED, changes(one).join(" "));
  assert.ok(changes(one).includes("-SIGN_CHANGE_XREF") && words(one).details.includes(TWO_WAYS));
  // the same key twice with the same value says one thing
  ({ one, summary } = await told(await typedValidationData(signed, { catalogText: (text) => text.replace(/\/Pages (\d+ \d+ R)/, "/Pages $1 /Pages $1"), certificate: plain })));
  assert.deepEqual([summary, changes(one)], [VALID, ["+SIGN_CHANGE_VALIDATION_DATA"]]);
  // the trailer is a dictionary too: one that names two catalogs (the library keeps the last, the signed one)
  const root = before.context.trailerInfo.Root;
  const twoRoots = appendRaw(signed, (start, last) => {
    const other = "9998 0 obj\n<< /Type /Catalog /Pages 9999 0 R >>\nendobj\n";
    return `${other}${xrefTable(start + other.length, last, [[9998, start, 0, "n"]], { size: 9999, root: "9998 0 R", extra: ` /Root ${root.objectNumber} ${root.generationNumber} R` })}`;
  });
  const kept = await PDFDocument.load(twoRoots, { updateMetadata: false });
  assert.equal(kept.context.trailerInfo.Root, root, "the library keeps the signed catalog");
  for (const bytes of [twoRoots, await stamp(twoRoots)]) {
    ({ one, summary } = await told(bytes));
    assert.deepEqual(summary, CHANGED, changes(one).join(" "));
    assert.ok(changes(one).includes("-SIGN_CHANGE_XREF") && words(one).details.includes(TWO_WAYS), changes(one).join(" "));
  }
  // the scanner marks what holds such a dictionary, and keeps the other value
  const scanned = parseObject(fromLatin1("<< /A [ << /K 1 0 R /K 2 0 R >> ] /B << /K 1 /K 1 >> >>"), 0);
  assert.equal(scanned.conflict, true);
  assert.equal(scanned.entries.get("B").conflict, undefined);
  assert.deepEqual(scanned.entries.get("A").items[0].others.map((node) => node.num), [2]);
  assert.equal(latin1(fromLatin1("ok")), "ok");
});
