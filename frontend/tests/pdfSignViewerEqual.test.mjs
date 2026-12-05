// engine/sign: LIBRARY-EQUAL IS NOT VIEWER-EQUAL (fix round 6, NOTES M34.4; findings of the coordinator, of attack 6a
// and of review 6).
//
// The comparison of revisions judges what the PDF library parsed; a reader sees what pdf.js parsed. The two read some
// tokens differently, so an object can be written again "as the library read it", in a clean spelling, and show
// something else, while every rule that asks "did this object change?" answers no:
//   - a NUMBER: "/F 3.00000000000000000000000" (23 zeros) is 3 for the library and 3.0000000000000004 for pdf.js,
//     which is no integer, so pdf.js reads no annotation flags and draws the annotation; written again as "/F 3" it
//     is hidden;
//   - a NAME used as a VALUE: "/AS /X#2331" is the state "X1" for the library and "X#31" for pdf.js, which then
//     finds no appearance and paints nothing;
//   - a NAME with an escape that is cut short: "/X#1#6c" is "X#1#6c" for pdf.js and "X#1l" for the library, so a
//     dictionary can hold one key twice for pdf.js and two keys for the library;
//   - the TEXT OF A STRING in the document information: an octal escape above \377, "\" with CR LF behind it, the
//     bytes the two PDFDocEncoding tables read differently.
// Every case below read "Valid" (green, banner success) inside the revision of a self-made timestamp on the tree
// before round 6, also under a no-changes certification. Now: a definition with a token that has two readings is no
// definition anybody speaks for (Invalid, "defined in two ways"), and the document information is the same only
// when it is the same for both readers. The honest side stands next to each case: spellings that every reader reads
// the same way keep "Valid".
import test from "node:test";
import assert from "node:assert/strict";
import { inspectSignatures, loadPkcs12, signPdf } from "../src/pages/pdfEditor/engine/sign/index.js";
import { bannerOf, levelOf, summarize } from "../src/pages/pdfEditor/signing/verdict.js";
import { closePdf, makeTextPdf, openPdf, pdfjs, pdfLib } from "./helpers/pdfTestKit.mjs";
import { CERTS, P12, PASSWORD } from "./helpers/pdfSignFixtures.mjs";
import { appendHandSignature } from "./helpers/pdfSignEncryptKit.mjs";
import { rawPdf, streamBody } from "./helpers/pdfExportFixtures.mjs";
import { appendDocumentTimestamp, appendRevision, appendValidationData, issueCertificate, makeSignablePdf, makeTestCertificate, replaceInPlace } from "./helpers/pdfSignKit.mjs";

const { PDFDocument, PDFName, PDFRef } = pdfLib;
const SIGNED_AT = new Date("2026-11-16T01:00:00Z");
const NOW = new Date("2026-11-16T03:00:00Z");
const BACKSLASH = String.fromCharCode(0x5c);

const made = {};
test.before(async () => {
  made.signer = await loadPkcs12(P12.aes256.bytes, PASSWORD);
  made.pdf = await makeSignablePdf({ objectStreams: false });
  const mallory = makeTestCertificate({ commonName: "Mallory TSA", extendedKeyUsage: ["1.3.6.1.5.5.7.3.8"] });
  made.tsa = { certificate: mallory.certificate, privateKeyPkcs8: mallory.privateKeyPkcs8 };
  // a signer whose software does not write any object of the document again (a field on no page)
  made.root = issueCertificate({ commonName: "Round6 Test Root", key: "ec", ca: true });
  const issued = issueCertificate({ commonName: "Round6 Signer", key: "rsa", issuer: made.root.asIssuer });
  made.hand = { certificate: issued.certificate, privateKeyPkcs8: issued.privateKeyPkcs8, certificates: [issued.certificate, made.root.certificate] };
});

const inspect = (bytes, roots = [CERTS.rootCa]) => inspectSignatures(bytes, { trustedCertificates: roots, now: NOW });
const sign = async (bytes, options = {}) => (await signPdf(bytes, { signer: made.signer, signingTime: SIGNED_AT, ...options })).bytes;
const changes = (signature) => signature.changesAfterSigning.items.map((item) => `${item.allowed ? (item.warning ? "?" : "+") : "-"}${item.code}`);
const banner = (report) => bannerOf(summarize([{ sourceId: "s", name: "x.pdf", status: "done", report }])).tone;
/** What the panel says about the first signature: [classification, level, banner] and a line for a failure message. */
async function panel(bytes, roots) {
  const report = await inspect(bytes, roots);
  const [one] = report.signatures;
  const after = one.changesAfterSigning;
  return { answer: [after.classification, levelOf(one), banner(report)], items: changes(one), line: `${after.classification}/${after.reason} ${changes(one).join(" ")}` };
}
const INVALID = ["other", "invalid", "error"];
async function withPdfJs(bytes, read) {
  const doc = await openPdf(bytes);
  try {
    return await read(doc);
  } finally {
    await closePdf(doc);
  }
}
const viewerTitle = (bytes) => withPdfJs(bytes, async (doc) => (await doc.getMetadata()).info.Title ?? null);
const shownAmounts = (bytes) => withPdfJs(bytes, async (doc) => (await (await doc.getPage(1)).getTextContent()).items.map((item) => item.str).join(" ").match(/TOTAL: \d+ USD/g) || []);

// ---------------------------------------------------------------------------------------------------------------
// a number

const COVER = "1 1 1 rg 0 0 280 40 re f 0 0 0 rg BT /F1 14 Tf 10 12 Td (COVER: pay 100 USD) Tj ET";
/** A page that says "REAL: pay 900000 USD" under a stamp annotation that says "COVER: pay 100 USD"; the stamp's /F and /Rect as given. */
const coveredPage = (flags, rect = "[10 90 290 130]") => rawPdf([
  { num: 1, body: "<< /Type /Catalog /Pages 2 0 R /AcroForm 7 0 R >>" },
  { num: 2, body: "<< /Type /Pages /Kids [4 0 R] /Count 1 >>" },
  { num: 3, body: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>" },
  { num: 4, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 3 0 R >> >> /Contents 16 0 R /Annots [ 9 0 R ] >>" },
  { num: 7, body: "<< /Fields [] /SigFlags 3 >>" },
  { num: 9, body: `<< /Type /Annot /Subtype /Stamp /Rect ${rect} /F ${flags} /AP << /N 10 0 R >> >>` },
  { num: 10, body: streamBody("/Type /XObject /Subtype /Form /BBox [0 0 280 40] /Resources << /Font << /F1 3 0 R >> >>", COVER) },
  { num: 16, body: streamBody("", "BT /F1 14 Tf 20 100 Td (REAL: pay 900000 USD) Tj ET") }
]);
/** The flags pdf.js reads for the stamp, and whether it draws it. */
const stampOf = (bytes) => withPdfJs(bytes, async (doc) => {
  const page = await doc.getPage(1);
  const [stamp] = (await page.getAnnotations({ intent: "display" })).filter((annotation) => annotation.subtype === "Stamp");
  const list = await page.getOperatorList({ intent: "display" });
  return { flags: stamp.annotationFlags, operators: list.fnArray.length };
});
/** Every placement of "object `number` written again as the library read it" behind a signature nobody else covers. */
async function writtenAgain(signed, number) {
  const again = () => ({ rewrite: [PDFRef.of(number, 0)] });
  const alone = await appendRevision(signed, again);
  return [
    ["alone", alone],
    ["then validation data", await appendValidationData(alone)],
    ["inside the revision of a self-made timestamp", await appendDocumentTimestamp(signed, { tsa: made.tsa, alongside: again })]
  ];
}

test("two readers: an annotation whose flags are a number pdf.js reads as no integer, written again as the library read it, is hidden for pdf.js: Invalid in every placement, never Valid (coordinator-3, NOTES M34.4)", async () => {
  const bytes = coveredPage(`3.${"0".repeat(23)}`);
  const before = await stampOf(bytes);
  assert.equal(before.flags, 0, "pdf.js reads no flags from the long spelling: the cover is drawn");
  for (const certify of [0, 1]) {
    const label = certify ? "under a no-changes certification" : "a signature";
    const signed = await appendHandSignature(bytes, { signer: made.hand, fieldName: "Approval1", placement: "off-page", certify });
    assert.equal(levelOf((await inspect(signed, [made.root.certificate])).signatures[0]), "valid", label);
    for (const [where, file] of await writtenAgain(signed, 9)) {
      const after = await stampOf(file);
      assert.equal(after.flags, 2, `${label}, ${where}: pdf.js reads the flags "hidden" now`);
      assert.ok(after.operators < before.operators, `${label}, ${where}: pdf.js no longer draws the cover`);
      const told = await panel(file, [made.root.certificate]);
      assert.deepEqual(told.answer, INVALID, `${label}, ${where}: ${told.line}`);
      assert.ok(told.items.includes("-SIGN_CHANGE_XREF"), `${label}, ${where}: the annotation is defined in two ways (${told.line})`);
    }
  }
});

test("two readers, the honest side: numbers that every reader reads the same way (an integer with a few zeros, a real number printed with 17 digits) written again are no change", async () => {
  for (const [flags, rect] of [["0.0000", "[10 90 290 130]"], ["0", "[10.000000000000002 90.30000000000000004 290.1 130.12345678901234567]"], ["+0", "[10 90. 290 .5]"]]) {
    const bytes = coveredPage(flags, rect);
    assert.equal((await stampOf(bytes)).flags, 0, flags);
    for (const certify of [0, 1]) {
      const signed = await appendHandSignature(bytes, { signer: made.hand, fieldName: "Approval1", placement: "off-page", certify });
      const [[, alone], , [, stamped]] = await writtenAgain(signed, 9);
      // (an object written again without a change is data nobody signed: a warning alone, nothing next to a timestamp)
      const told = await panel(alone, [made.root.certificate]);
      assert.deepEqual([told.answer[0], told.items], ["signatures-only", ["?SIGN_CHANGE_UNEXPLAINED_DATA"]], `${flags} ${rect}, alone: ${told.line}`);
      const inside = await panel(stamped, [made.root.certificate]);
      assert.deepEqual(inside.answer, ["signatures-only", "valid", "success"], `${flags} ${rect}, level ${certify}, inside a timestamp's revision: ${inside.line}`);
    }
  }
});

// ---------------------------------------------------------------------------------------------------------------
// a name used as a value

/** Page 1 with one widget whose /AP /N holds the state `state` (a red box) and whose /AS selects it. */
async function widgetDocument(state = "X1") {
  const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
  const context = doc.context;
  const page = doc.getPages()[0];
  const box = context.register(context.stream("1 0 0 rg 0 0 100 50 re f", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 100, 50] }));
  const widget = context.register(context.obj({ Type: "Annot", Subtype: "Widget", FT: "Btn", Rect: [100, 700, 200, 750], P: page.ref, AS: PDFName.of(state), AP: context.obj({ N: context.obj({ [state]: box }) }) }));
  page.node.set(PDFName.of("Annots"), context.obj([widget]));
  // (a form for the signer who signs by hand; the widget is an annotation of the page, not a field of the form)
  doc.catalog.set(PDFName.of("AcroForm"), context.register(context.obj({ Fields: [], SigFlags: 3 })));
  const bytes = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
  const body = (as, key = as) => `<< /Type /Annot /Subtype /Widget /FT /Btn /Rect [100 700 200 750] /P ${page.ref.objectNumber} 0 R /AS ${as} /AP << /N << ${key} ${box.objectNumber} 0 R >> >> >>`;
  return { bytes, widget, body };
}
/** Does pdf.js draw the appearance of the widget (a form XObject painted for an annotation)? */
const widgetDrawn = (bytes) => withPdfJs(bytes, async (doc) => {
  const page = await doc.getPage(1);
  const list = await page.getOperatorList({ intent: "display" });
  return list.fnArray.includes(pdfjs.OPS.beginAnnotation);
});

test("two readers: a widget whose /AS is written again as a name the library reads as the signed one and pdf.js as another (\"/X#2331\") loses its appearance for pdf.js: Invalid, never Valid (attack 6a)", async () => {
  const { bytes, widget, body } = await widgetDocument();
  for (const certify of [0, 1]) {
    const label = certify ? "under a no-changes certification" : "a signature";
    const signed = await sign(bytes, certify ? { certify } : {});
    assert.equal(levelOf((await inspect(signed)).signatures[0]), "valid", label);
    assert.equal(await widgetDrawn(signed), true, "pdf.js draws the signed appearance");
    const respelled = () => ({ add: [{ ref: widget, body: body("/X#2331", "/X1") }] });
    for (const [where, file] of [["alone", await appendRevision(signed, respelled)], ["inside the revision of a self-made timestamp", await appendDocumentTimestamp(signed, { tsa: made.tsa, alongside: respelled })]]) {
      assert.equal(await widgetDrawn(file), false, `${label}, ${where}: pdf.js finds no appearance for the state "X#31"`);
      const told = await panel(file);
      assert.deepEqual(told.answer, INVALID, `${label}, ${where}: ${told.line}`);
    }
    // the control the library sees as well reads as before
    const off = await panel(await appendDocumentTimestamp(signed, { tsa: made.tsa, alongside: () => ({ add: [{ ref: widget, body: body("/Off", "/X1") }] }) }));
    assert.deepEqual(off.answer, INVALID, `${label}, /AS /Off: ${off.line}`);
  }
  // the other direction: the signed widget holds the name with two readings, the later one the clean name
  const two = await widgetDocument();
  const prepared = await appendRevision(two.bytes, () => ({ add: [{ ref: two.widget, body: two.body("/X#2331", "/X1") }] }));
  const signed = await appendHandSignature(prepared, { signer: made.hand, fieldName: "Approval1", placement: "off-page" });
  assert.equal(await widgetDrawn(signed), false, "pdf.js draws nothing for the signed widget");
  const cleaned = await panel(await appendDocumentTimestamp(signed, { tsa: made.tsa, alongside: () => ({ add: [{ ref: two.widget, body: two.body("/X1") }] }) }), [made.root.certificate]);
  assert.deepEqual(cleaned.answer, INVALID, `the signed name has two readings, the later one is clean: ${cleaned.line}`);
});

test("two readers, the honest side: a name with an escape that every reader decodes the same way (\"/On#20A\") written again is no change", async () => {
  const { bytes, widget, body } = await widgetDocument("On A");
  for (const certify of [0, 1]) {
    const signed = await sign(bytes, certify ? { certify } : {});
    assert.equal(await widgetDrawn(signed), true);
    const again = () => ({ add: [{ ref: widget, body: body("/On#20A") }] });
    const told = await panel(await appendDocumentTimestamp(signed, { tsa: made.tsa, alongside: again }));
    assert.deepEqual(told.answer, ["signatures-only", "valid", "success"], `level ${certify}: ${told.line}`);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// a name whose escape is cut short

const XOBJECT = { Type: "XObject", Subtype: "Form", BBox: [0, 0, 595, 842], Resources: { Font: { Helv: { Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" } } } };
const drawing = (amount) => `BT /Helv 24 Tf 60 120 Td (TOTAL: ${amount} USD) Tj ET`;

test("two readers: an XObject map that gives one key twice for pdf.js (\"/X#231#236c\" and \"/X#1#6c\") and two keys for the library, respelled after signing, makes pdf.js draw 9000 USD: Invalid, never Valid (review 6)", async () => {
  const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
  const context = doc.context;
  const page = doc.getPages()[0];
  const a = context.register(context.stream(drawing(1000), XOBJECT));
  const b = context.register(context.stream(drawing(9000), XOBJECT));
  // (placeholders of the lengths of the names typed below)
  const map = context.register(context.obj({ Zaaaaaaaaa: b, Zbbbbb: a }));
  context.lookup(page.node.get(PDFName.of("Resources"))).set(PDFName.of("XObject"), map);
  page.node.set(PDFName.of("Contents"), context.obj([page.node.get(PDFName.of("Contents")), context.register(context.stream("q /X#1#6c Do Q"))]));
  const bytes = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
  replaceInPlace(bytes, "/Zaaaaaaaaa", "/X#231#236c");
  replaceInPlace(bytes, "/Zbbbbb", "/X#1#6c");
  assert.deepEqual(await shownAmounts(bytes), ["TOTAL: 1000 USD"], "pdf.js reads one key twice and keeps the last value");
  const respelled = () => ({ add: [{ ref: map, body: `<< /X#231#236c ${b.objectNumber} 0 R /X#231l ${a.objectNumber} 0 R >>` }] });
  for (const certify of [0, 1]) {
    const label = certify ? "under a no-changes certification" : "a signature";
    const signed = await sign(bytes, certify ? { certify } : {});
    assert.equal(levelOf((await inspect(signed)).signatures[0]), "valid", label);
    const files = [
      ["alone", await appendRevision(signed, respelled)],
      ["inside the revision of a self-made timestamp", await appendDocumentTimestamp(signed, { tsa: made.tsa, fieldName: "TsX", alongside: respelled })],
      ["after validation data", await appendRevision(await appendValidationData(signed), respelled)]
    ];
    for (const [where, file] of files) {
      assert.deepEqual(await shownAmounts(file), ["TOTAL: 9000 USD"], `${label}, ${where}: pdf.js draws the other XObject`);
      const told = await panel(file);
      assert.deepEqual(told.answer, INVALID, `${label}, ${where}: ${told.line}`);
    }
  }
});

// ---------------------------------------------------------------------------------------------------------------
// the text of a string in the document information

/** A one-page document whose document information holds the given /Title (the string as it is written). */
async function titled(title) {
  const base = await makeTextPdf([{ lines: ["Amount: 1000 USD"] }], { title: "placeholder", useObjectStreams: false });
  return appendRevision(base, ({ infoRef }) => ({ add: [{ ref: infoRef, body: `<< /Title ${title} /Producer (p) >>` }] }));
}
const retitle = (title) => ({ infoRef }) => ({ add: [{ ref: infoRef, body: `<< /Title ${title} /Producer (p) >>` }] });

test("two readers: a title that the library decodes to the same text and pdf.js to another (an octal escape above \\377, a line continuation with CR LF, bytes of the PDFDocEncoding table) is a change of the document properties, never housekeeping (attack 6a, review 6)", async () => {
  const pairs = [
    ["an octal escape above 377", `(Report A${BACKSLASH}377)`, `(Report A${BACKSLASH}777)`],
    ["an octal escape that hides a digit", `(PAID ${BACKSLASH}471000 USD)`, "(PAID 9000 USD)"],
    ["a line continuation with CR LF", `(PAID 9000${BACKSLASH}\r\n USD)`, `(PAID 9000${BACKSLASH}n USD)`],
    ["two bytes the library reads as one replacement character", `(Report ${BACKSLASH}237)`, `(Report ${BACKSLASH}255)`],
    ["two control bytes the library's table reads as one", `(Report A${BACKSLASH}026B)`, `(Report A${BACKSLASH}027B)`]
  ];
  for (const [what, signedTitle, laterTitle] of pairs) {
    const prepared = await titled(signedTitle);
    for (const certify of [0, 1]) {
      const label = `${what}, ${certify ? "under a no-changes certification" : "a signature"}`;
      const signed = await sign(prepared, certify ? { certify } : {});
      assert.equal(levelOf((await inspect(signed)).signatures[0]), "valid", label);
      const files = [["alone", await appendRevision(signed, retitle(laterTitle))], ["inside the revision of a self-made timestamp", await appendDocumentTimestamp(signed, { tsa: made.tsa, alongside: retitle(laterTitle) })]];
      for (const [where, file] of files) {
        const [was, now] = [await viewerTitle(signed), await viewerTitle(file)];
        assert.notEqual(was, now, `${label}, ${where}: pdf.js shows another title (${JSON.stringify(was)} -> ${JSON.stringify(now)})`);
        const report = await inspect(file);
        const [one] = report.signatures;
        const line = `${label}, ${where}: ${one.changesAfterSigning.classification} ${changes(one).join(" ")}`;
        const metadata = one.changesAfterSigning.items.find((item) => item.code === "SIGN_CHANGE_METADATA" && item.params.what === "info");
        assert.ok(metadata && metadata.warning === true && metadata.params.housekeeping !== true, `${line}: the properties were changed, and no signature covers that`);
        assert.equal(levelOf(one), certify ? "invalid" : "warnings", line);
        assert.notEqual(banner(report), "success", line);
      }
    }
  }
});

test("two readers, the honest side: a title written again in another spelling that says the same to every reader (a literal as a hexadecimal string, PDFDocEncoding as UTF-16, an escaped parenthesis) stays housekeeping: Valid", async () => {
  const hex = (text) => `<${Buffer.from(text, "latin1").toString("hex").toUpperCase()}>`;
  const utf16 = (text) => `<FEFF${[...text].map((char) => char.charCodeAt(0).toString(16).padStart(4, "0")).join("").toUpperCase()}>`;
  const pairs = [
    ["a literal as a hexadecimal string", "(Contract 1000 USD)", hex("Contract 1000 USD")],
    ["PDFDocEncoding as UTF-16", `(Report ${BACKSLASH}226 2026)`, utf16(`Report ${String.fromCharCode(0x152)} 2026`)],
    ["escapes every reader knows", "(Fee (net) 10)", `(Fee ${BACKSLASH}(net${BACKSLASH}) ${BACKSLASH}061${BACKSLASH}60)`],
    ["a line continuation with LF alone", `(Contract ${BACKSLASH}\n1000)`, "(Contract 1000)"]
  ];
  for (const [what, signedTitle, laterTitle] of pairs) {
    const prepared = await titled(signedTitle);
    for (const certify of [0, 1]) {
      const label = `${what}, level ${certify}`;
      const signed = await sign(prepared, certify ? { certify } : {});
      const file = await appendDocumentTimestamp(signed, { tsa: made.tsa, alongside: retitle(laterTitle) });
      assert.equal(await viewerTitle(file), await viewerTitle(signed), `${label}: pdf.js shows the same title`);
      const told = await panel(file);
      assert.deepEqual(told.answer, ["signatures-only", "valid", "success"], `${label}: ${told.line}`);
      assert.ok(told.items.includes("+SIGN_CHANGE_METADATA"), `${label}: ${told.line}`);
    }
  }
});

// ---------------------------------------------------------------------------------------------------------------
// the text of a string in the values picture of an encrypted file (a sibling found in fix round 6)

test("two readers: where the comparison writes every string the same way (the values picture of an encrypted file), a string the two readers read as other bytes stays as it is written: respelled as the library read it, it is a change", async () => {
  // The cipher is the identity here: what is tested is the picture a reader is shown, in which the same text
  // compares equal however it is written (NOTES M28), with a file that every tool of the kit can write.
  const { classifyChangesAfter } = await import("../src/pages/pdfEditor/engine/sign/revisionDiff.js");
  const same = (objectNumber, generation, bytes) => bytes;
  const reading = { encrypted: true, access: { decryptString: same, decryptStream: same }, facts: { version: 5, strings: "aes256", streams: "aes256", aes: true, encryptMetadata: true, attachmentsDiffer: false }, encryptKey: null };
  const note = (text) => `<< /Type /Annot /Subtype /Text /Rect [10 10 30 30] /Contents ${text} >>`;
  const pairs = [
    ["an octal escape above 377", `(PAID ${BACKSLASH}471000 USD)`, "(PAID 9000 USD)", "other"],
    ["a line continuation with CR LF", `(PAID 9000${BACKSLASH}\r\n USD)`, `(PAID 9000${BACKSLASH}n USD)`, "other"],
    ["a hexadecimal string with a character that is no digit", "<50414g4944>", "<5041044944>", "other"],
    // the honest side: two spellings every reader reads as the same bytes are the same value
    ["an octal escape every reader knows", `(PAID ${BACKSLASH}071000 USD)`, "(PAID 9000 USD)", "signatures-only"],
    ["a literal as a hexadecimal string", "(PAID)", "<50414944>", "signatures-only"]
  ];
  for (const [what, signedText, laterText, expected] of pairs) {
    const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
    const context = doc.context;
    const annotation = context.register(context.obj({ Type: "Annot", Subtype: "Text", Rect: [10, 10, 30, 30] }));
    doc.getPages()[0].node.set(PDFName.of("Annots"), context.obj([annotation]));
    doc.catalog.set(PDFName.of("AcroForm"), context.register(context.obj({ Fields: [], SigFlags: 3 })));
    const prepared = await appendRevision(await doc.save({ useObjectStreams: false, updateFieldAppearances: false }), () => ({ add: [{ ref: annotation, body: note(signedText) }] }));
    const signed = await appendHandSignature(prepared, { signer: made.hand, fieldName: "Approval1", placement: "off-page" });
    const later = await appendRevision(signed, () => ({ add: [{ ref: annotation, body: note(laterText) }] }));
    const shown = await classifyChangesAfter(later, signed.length, null, { reading });
    assert.equal(shown.classification, expected, `${what}: ${shown.classification} ${shown.items.map((item) => item.code).join(" ")}`);
    if (expected === "other") assert.ok(shown.items.some((item) => item.code === "SIGN_CHANGE_OBJECT" && !item.allowed), what);
    // (without encryption a string is compared as it is written: any other spelling is a change, as it always was)
    assert.equal((await classifyChangesAfter(later, signed.length)).classification, "other", `${what}, a file without encryption`);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// a keyword glued to the token behind it (a sibling found in fix round 6)

test("two readers: a keyword with the next token glued to it (\"null15 0 R\") is one unknown word for pdf.js and a null and a reference for the library: a page written again as the library read it shows content the signer never saw: Invalid, never Valid", async () => {
  const hidden = (contents) => rawPdf([
    { num: 1, body: "<< /Type /Catalog /Pages 2 0 R /AcroForm 7 0 R >>" },
    { num: 2, body: "<< /Type /Pages /Kids [4 0 R] /Count 1 >>" },
    { num: 3, body: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>" },
    { num: 4, body: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contents} >>` },
    { num: 7, body: "<< /Fields [] /SigFlags 3 >>" },
    { num: 15, body: streamBody("", "BT /F1 14 Tf 20 60 Td (HIDDEN: pay 900000 USD) Tj ET") },
    { num: 16, body: streamBody("", "BT /F1 14 Tf 20 100 Td (SHOWN: pay 100 USD) Tj ET") }
  ]);
  const shownText = (bytes) => withPdfJs(bytes, async (doc) => (await (await doc.getPage(1)).getTextContent()).items.map((item) => item.str).join(" "));
  for (const contents of ["[ 16 0 R null15 0 R ]", "[ 16 0 R true15 0 R ]", "[ 16 0 R false15 0 R ]"]) {
    const bytes = hidden(contents);
    assert.doesNotMatch(await shownText(bytes), /HIDDEN/, `${contents}: pdf.js draws the first stream alone`);
    const read = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
    assert.equal(read.getPage(0).node.get(PDFName.of("Contents")).size(), 3, `${contents}: the library reads a keyword and two references`);
    for (const certify of [0, 1]) {
      const signed = await appendHandSignature(bytes, { signer: made.hand, fieldName: "Approval1", placement: "off-page", certify });
      assert.equal(levelOf((await inspect(signed, [made.root.certificate])).signatures[0]), "valid", contents);
      for (const [where, file] of await writtenAgain(signed, 4)) {
        if (contents.includes("null")) assert.match(await shownText(file), /HIDDEN/, `${contents}, ${where}: pdf.js draws the hidden stream now`);
        const told = await panel(file, [made.root.certificate]);
        assert.deepEqual(told.answer, INVALID, `${contents}, level ${certify}, ${where}: ${told.line}`);
      }
    }
  }
  // the honest side: keywords with a delimiter or white space behind them are what they are for every reader
  const honest = rawPdf([
    { num: 1, body: "<< /Type /Catalog /Pages 2 0 R /AcroForm 7 0 R >>" },
    { num: 2, body: "<< /Type /Pages /Kids [4 0 R] /Count 1 >>" },
    { num: 3, body: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>" },
    { num: 4, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 3 0 R >> >> /Contents 16 0 R /Flags [true false null] /A true/B null/C [true(x)null<00>false] >>" },
    { num: 7, body: "<< /Fields [] /SigFlags 3 >>" },
    { num: 16, body: streamBody("", "BT /F1 14 Tf 20 100 Td (SHOWN: pay 100 USD) Tj ET") }
  ]);
  const signed = await appendHandSignature(honest, { signer: made.hand, fieldName: "Approval1", placement: "off-page" });
  const [, , [, inTimestamp]] = await writtenAgain(signed, 4);
  const told = await panel(inTimestamp, [made.root.certificate]);
  assert.deepEqual(told.answer, ["signatures-only", "valid", "success"], told.line);
});
