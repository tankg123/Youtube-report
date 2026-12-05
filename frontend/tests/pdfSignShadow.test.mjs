// engine/sign revisionDiff.js: an exception for what an object IS never covers what else it is used for
// (fix round 4, NOTES M15 and M21; the attacker's "shadow" documents of the third attack).
//
// The comparison accepts some changes because of the role an object has in the signed document: the document
// information, the XMP packet of the catalog, everything under the /DSS (validation data may grow), the form
// dictionary and its /Fields list (judged entry by entry). The party that prepares a document can give such an
// object a second use BEFORE an honest signer signs: the content stream of page 1 listed under /DSS, the page as
// the /Info of the trailer. Afterwards the object is rewritten and the page shows something else.
// So every such exception holds only for an object that has no other use in the signed document; one that the
// document also uses is judged as the part of the document it is. The other direction is tested with the same
// weight: real validation data (new certificates, a grown /VRI, a replaced /DSS dictionary) stays explained.
import test from "node:test";
import assert from "node:assert/strict";
import { inspectSignatures, loadPkcs12, signPdf } from "../src/pages/pdfEditor/engine/sign/index.js";
import { classifyChangesAfter } from "../src/pages/pdfEditor/engine/sign/revisionDiff.js";
import { describeCode } from "../src/pages/pdfEditor/messages.js";
import { bannerOf, describeIntegrity, integrityOf, levelOf, summarize } from "../src/pages/pdfEditor/signing/verdict.js";
import { pdfLib } from "./helpers/pdfTestKit.mjs";
import { CERTS, P12, PASSWORD } from "./helpers/pdfSignFixtures.mjs";
import { appendDocumentTimestamp, appendRevision, appendValidationData, latin1, makeSignablePdf, makeTestCertificate } from "./helpers/pdfSignKit.mjs";

const { PDFDocument, PDFName, PDFRef, PDFString } = pdfLib;
const SIGNED_AT = new Date("2026-11-16T01:00:00Z");
const NOW = new Date("2026-11-16T03:00:00Z");
// "Amount: 1000 USD" in the glyphs of the subset font of the generated page, and the same line with one more digit
const AMOUNT = "<00180024002500260007001C0019000400110014001400140004002700280021>";
const FORGED_AMOUNT = "<00180024002500260007001C00190004001100120014001400140004002700280021>";
const OBJECT_CHANGED = "Something inside the document was changed that is neither a page nor a form field.";
const CONTENT_CHANGED = "The content of page 1 was changed.";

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
const changes = (signature) => signature.changesAfterSigning.items.map((item) => `${item.allowed ? "+" : "-"}${item.code}`);
const codes = (signature) => signature.problems.map((entry) => `${entry.code}:${entry.severity}`);
const words = (signature) => describeIntegrity(integrityOf(signature), t, (change) => describeCode(change.code, change.params));
const banner = (report) => bannerOf(summarize([{ sourceId: "s", name: "x.pdf", status: "done", report }])).tone;
const refOf = (text) => PDFRef.of(...text.split(" ").map(Number));

/** The first content stream of page 1 of the generated document, decoded. */
async function pageContent(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const contents = doc.getPages()[0].node.get(PDFName.of("Contents"));
  const ref = contents instanceof PDFRef ? contents : contents.get(0);
  return { ref: `${ref.objectNumber} ${ref.generationNumber}`, text: Buffer.from(pdfLib.decodePDFRawStream(doc.context.lookup(ref)).decode()).toString("latin1") };
}

/**
 * The document as the party that hands it over prepares it: an object the page shows gets a second use.
 *   dss        the content stream of page 1 is listed as a certificate under the catalog's /DSS
 *   dss-page   page 1 itself is an entry of /DSS /VRI
 *   metadata   the content stream is the /Metadata of the catalog
 *   info       page 1 is the /Info of the trailer
 * -> { bytes, content: "6 0", page: "4 0", forged: the content with the other amount }
 */
async function prepare(mode) {
  const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
  const page = doc.getPages()[0];
  const contents = page.node.get(PDFName.of("Contents"));
  const content = contents instanceof PDFRef ? contents : contents.get(0);
  if (mode === "dss") doc.catalog.set(PDFName.of("DSS"), doc.context.obj({ Certs: [content] }));
  if (mode === "dss-page") doc.catalog.set(PDFName.of("DSS"), doc.context.obj({ VRI: doc.context.obj({ ABC: page.ref }) }));
  if (mode === "metadata") doc.catalog.set(PDFName.of("Metadata"), content);
  if (mode === "info") doc.context.trailerInfo.Info = page.ref;
  const original = Buffer.from(pdfLib.decodePDFRawStream(doc.context.lookup(content)).decode()).toString("latin1");
  assert.ok(original.includes(AMOUNT), "the generated page writes the amount with the glyphs this test knows");
  return {
    bytes: await doc.save({ useObjectStreams: false, updateFieldAppearances: false }),
    content: `${content.objectNumber} ${content.generationNumber}`,
    page: `${page.ref.objectNumber} ${page.ref.generationNumber}`,
    forged: original.replace(AMOUNT, FORGED_AMOUNT)
  };
}
/** The attacker's revision: the content stream is written again under its number, with the other amount. */
const redefineContent = (signed, prepared) => appendRevision(signed, ({ context }) => {
  context.assign(refOf(prepared.content), context.stream(prepared.forged));
  return { rewrite: [refOf(prepared.content)] };
});
/** The attacker's revision: the page object is written again and points at a new content stream. */
const replaceContent = (signed, prepared) => appendRevision(signed, ({ context, name, allocate }) => {
  const stream = allocate();
  context.lookup(refOf(prepared.page)).set(name("Contents"), stream);
  return { rewrite: [refOf(prepared.page)], add: [{ ref: stream, body: `<< /Length ${prepared.forged.length} >>\nstream\n${prepared.forged}\nendstream` }] };
});
const forge = (mode, signed, prepared) => (mode === "dss" || mode === "metadata" ? redefineContent(signed, prepared) : replaceContent(signed, prepared));
const SHADOWS = [["dss", "-SIGN_CHANGE_OBJECT", OBJECT_CHANGED], ["dss-page", "-SIGN_CHANGE_PAGE_CONTENT", CONTENT_CHANGED], ["metadata", "-SIGN_CHANGE_OBJECT", OBJECT_CHANGED], ["info", "-SIGN_CHANGE_PAGE_CONTENT", CONTENT_CHANGED]];

test("shadow: a page object that is also listed under /DSS, or is the /Info or the /Metadata, may not be rewritten: invalid, red banner (M15)", async () => {
  for (const [mode, expected, sentence] of SHADOWS) {
    const prepared = await prepare(mode);
    const signed = await sign(prepared.bytes);
    // control: the prepared document, signed by an honest signer, is what it is
    let report = await inspect(signed);
    assert.deepEqual([report.signatures[0].verdict, report.signatures[0].coverage.status, levelOf(report.signatures[0]), banner(report)], ["valid", "whole-file", "valid", "success"], mode);
    // the page now shows another amount
    const forged = await forge(mode, signed, prepared);
    assert.ok((await pageContent(forged)).text.includes(FORGED_AMOUNT), `${mode}: the forged revision is what a viewer reads`);
    for (const [label, bytes] of [["no timestamp", forged], ["an invisible timestamp of a self-made authority", await stamp(forged)]]) {
      report = await inspect(bytes);
      const [one] = report.signatures;
      const where = `${mode}, ${label}`;
      assert.deepEqual([one.digestMatches, one.signatureValid, one.coverage.status, one.verdict], [true, true, "revision", "document-changed"], where);
      assert.equal(one.changesAfterSigning.classification, "other", where);
      assert.ok(changes(one).includes(expected), `${where}: ${changes(one).join(" ")}`);
      assert.ok(!changes(one).includes("+SIGN_CHANGE_VALIDATION_DATA"), `${where}: nothing of it is called validation data`);
      assert.deepEqual([levelOf(one), banner(report)], ["invalid", "error"], where);
      const said = words(one);
      assert.equal(said.tone, "bad", where);
      assert.ok(said.details.includes(sentence), `${where}: ${JSON.stringify(said.details)}`);
      assert.doesNotMatch(JSON.stringify(said), /data for checking signatures|properties were updated/, where);
    }
  }
});

test("shadow: the same under a certification that allows no changes, without and with a timestamp (M15)", async () => {
  for (const [mode, expected] of SHADOWS) {
    const prepared = await prepare(mode);
    const certified = await sign(prepared.bytes, { certify: 1 });
    const forged = await forge(mode, certified, prepared);
    for (const bytes of [forged, await stamp(forged)]) {
      const report = await inspect(bytes);
      const [lock] = report.signatures;
      assert.deepEqual([lock.docMdp.level, lock.verdict, levelOf(lock), banner(report)], [1, "invalid", "invalid", "error"], mode);
      assert.ok(changes(lock).includes(expected) && codes(lock).includes("SIGN_DOCMDP_VIOLATION:error"), `${mode}: ${changes(lock).join(" ")} | ${codes(lock).join(" ")}`);
    }
  }
});

test("shadow: the catalog, a font and an annotation are parts of the document whatever else points at them (siblings of M15)", async () => {
  /** A document prepared with `prepareDoc`, signed, then changed by `edit`: what the comparison says. */
  const judged = async (prepareDoc, edit) => {
    const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
    const handles = await prepareDoc(doc);
    const signed = await sign(await doc.save({ useObjectStreams: false, updateFieldAppearances: false }));
    const [one] = (await inspect(await appendRevision(signed, (tools) => edit(tools, handles)))).signatures;
    return [one.verdict, changes(one), one.changesAfterSigning.items.map((item) => item.params.key || item.params.objectType || "")];
  };
  // the catalog as an entry of its own /DSS, and as the /Info of the trailer: a setting of the document changes
  for (const shadow of ["dss", "info"]) {
    const result = await judged((doc) => {
      if (shadow === "dss") doc.catalog.set(PDFName.of("DSS"), doc.context.obj({ VRI: doc.context.obj({ X: doc.context.trailerInfo.Root }) }));
      else doc.context.trailerInfo.Info = doc.context.trailerInfo.Root;
    }, ({ catalog, catalogRef, name }) => {
      catalog.set(name("PageLayout"), name("TwoColumnLeft"));
      return { rewrite: [catalogRef] };
    });
    assert.equal(result[0], "document-changed", shadow);
    assert.ok(result[1].includes("-SIGN_CHANGE_CATALOG_OTHER_ENTRY") && result[2].includes("PageLayout"), `${shadow}: ${result[1].join(" ")}`);
    assert.ok(!result[1].includes("+SIGN_CHANGE_VALIDATION_DATA"), shadow);
  }
  // a font of page 1 under the /DSS, eight dictionaries deep (no limit of depth decides what is validation data)
  const deepFont = await judged((doc) => {
    const font = doc.context.lookup(doc.context.lookup(doc.getPages()[0].node.get(PDFName.of("Resources"))).get(PDFName.of("Font"))).entries()[0][1];
    assert.ok(font instanceof PDFRef, "the font of the page is an object of its own");
    let nested = doc.context.obj({ Cert: [font] });
    for (let depth = 0; depth < 8; depth++) nested = doc.context.obj({ Deeper: nested });
    doc.catalog.set(PDFName.of("DSS"), doc.context.obj({ VRI: nested }));
    return font;
  }, ({ context, name }, font) => {
    context.lookup(font).set(name("BaseFont"), name("Other"));
    return { rewrite: [font] };
  });
  assert.deepEqual(deepFont.slice(0, 2), ["document-changed", ["-SIGN_CHANGE_OBJECT"]]);
});

test("shadow: an object that ONLY the /DSS uses is validation data however deep it lies; real validation data stays explained (M15, the honest side)", async () => {
  const signed = await sign(made.pdf);
  // as the tools for long-term validation write it: certificates and a /VRI entry (the revision gives the document
  // information a new /ModDate), then more of them in the same store, then a new /DSS dictionary object
  let bytes = await appendValidationData(signed);
  const steps = [["new certificates", bytes]];
  bytes = await appendValidationData(bytes, { certificates: [Uint8Array.of(1, 2, 3), Uint8Array.of(4, 5, 6)], vri: "FFEEDDCCBBAA99887766554433221100FFEEDDCC", modDate: "D:20261116040000Z" });
  steps.push(["a grown store and a grown /VRI", bytes]);
  bytes = await appendValidationData(bytes, { replace: true, vri: "00112233445566778899AABBCCDDEEFF00112233", modDate: "D:20261116050000Z" });
  steps.push(["a replaced /DSS dictionary", bytes]);
  for (const [label, file] of steps) {
    const report = await inspect(file);
    const [one] = report.signatures;
    assert.deepEqual([one.verdict, one.changesAfterSigning.classification, one.changesAfterSigning.onlyValidationData, codes(one)], ["valid", "signatures-only", true, ["SIGN_LATER_REVISIONS:info"]], label);
    assert.ok(one.changesAfterSigning.items.every((item) => item.allowed && !item.warning), `${label}: ${changes(one).join(" ")}`);
    assert.deepEqual([levelOf(one), banner(report)], ["valid", "success"], label);
    assert.deepEqual(words(one), { tone: "info", text: "This signature covers an earlier version of the document. Added later: data for checking signatures.", details: [] }, label);
  }
  // the /DSS, its lists and a deeply nested entry as objects of their own, signed; then all of them grow or change
  const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
  const context = doc.context;
  const stream = context.register(context.stream("certificate"));
  const deep = context.register(context.obj({ Note: PDFString.of("signed") }));
  let nested = context.obj({ Leaf: deep });
  for (let depth = 0; depth < 8; depth++) nested = context.obj({ Deeper: nested });
  const certs = context.register(context.obj([stream]));
  const vri = context.register(context.obj({ AA: nested }));
  doc.catalog.set(PDFName.of("DSS"), context.register(context.obj({ Type: "DSS", Certs: certs, VRI: vri })));
  const stored = await sign(await doc.save({ useObjectStreams: false, updateFieldAppearances: false }));
  const grown = await appendValidationData(await appendRevision(stored, (tools) => {
    tools.context.lookup(deep).set(tools.name("Note"), PDFString.of("renewed"));
    tools.context.assign(stream, tools.context.stream("another certificate"));
    return { rewrite: [deep, stream] };
  }), { modDate: null });
  const [one] = (await inspect(grown)).signatures;
  assert.deepEqual([one.verdict, levelOf(one), [...new Set(changes(one))]], ["valid", "valid", ["+SIGN_CHANGE_VALIDATION_DATA"]]);
  assert.equal(one.changesAfterSigning.onlyValidationData, true);
  for (const key of [deep, stream, certs, vri]) assert.ok(one.changesAfterSigning.items.some((item) => item.params.object === `${key.objectNumber} 0`), `object ${key.objectNumber} is reported as validation data`);
});

test("shadow: a form dictionary or a /Fields list that something else uses as well is not judged entry by entry (M15.3)", async () => {
  // any file is "the signed document" here: the comparison is asked directly what a later revision did to it
  const judge = async (base, edit, options = {}) => {
    const result = await classifyChangesAfter(await appendRevision(base, edit), base.length, null, options);
    return [result.classification, result.items.map((item) => `${item.allowed ? "+" : "-"}${item.code}${item.params.key ? `(${item.params.key})` : ""}${item.params.objectType ? `(${item.params.objectType})` : ""}`)];
  };
  /** A form with a font in its /DR; shared: page 1 draws with the very same dictionary as its /Resources. */
  const formDocument = async (shared) => {
    const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
    const page = doc.getPages()[0];
    const resources = doc.context.lookup(page.node.get(PDFName.of("Resources")));
    const form = doc.context.obj({ Fields: [], DR: doc.context.obj({ Font: doc.context.obj({}) }) });
    for (const [key, value] of resources.entries()) form.set(key, value);
    const formRef = doc.context.register(form);
    doc.catalog.set(PDFName.of("AcroForm"), formRef);
    if (shared) page.node.set(PDFName.of("Resources"), formRef);
    return { bytes: await doc.save({ useObjectStreams: false, updateFieldAppearances: false }), form: formRef };
  };
  const gainResources = (form) => ({ context, name }) => {
    context.lookup(form).set(name("DR"), context.obj({ Font: context.obj({ Extra: context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Courier" }) }) }));
    return { rewrite: [form] };
  };
  const own = await formDocument(false);
  assert.deepEqual(await judge(own.bytes, gainResources(own.form)), ["signatures-only", ["+SIGN_CHANGE_UNEXPLAINED_DATA"]], "a form of its own may gain a font");
  const shared = await formDocument(true);
  assert.deepEqual(await judge(shared.bytes, gainResources(shared.form)), ["other", ["-SIGN_CHANGE_OBJECT(object)"]], "the same dictionary is what page 1 draws with");

  /** A form whose /Fields list is an object of its own; shared: that array is also the /Annots of page 1. */
  const listDocument = async (shared) => {
    const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
    const fields = doc.context.register(doc.context.obj([]));
    doc.catalog.set(PDFName.of("AcroForm"), doc.context.register(doc.context.obj({ Fields: fields })));
    if (shared) doc.getPages()[0].node.set(PDFName.of("Annots"), fields);
    return { bytes: await doc.save({ useObjectStreams: false, updateFieldAppearances: false }), fields };
  };
  // a later signature that verifies adds its field (a caller that knows the signature dictionary says so)
  const addField = (fields) => ({ context, allocate }) => {
    const field = allocate();
    const value = allocate();
    context.lookup(fields).push(field);
    return { rewrite: [fields], add: [{ ref: value, body: "<< /Type /Sig >>" }, { ref: field, body: `<< /Type /Annot /Subtype /Widget /FT /Sig /T (Later) /Rect [0 0 0 0] /V ${value.objectNumber} 0 R >>` }] };
  };
  const verified = { signatureState: () => "verified", covered: true };
  const ownList = await listDocument(false);
  assert.deepEqual(await judge(ownList.bytes, addField(ownList.fields), verified), ["signatures-only", ["+SIGN_CHANGE_SIGNATURE_FIELD_ADDED"]]);
  const sharedList = await listDocument(true);
  assert.deepEqual(await judge(sharedList.bytes, addField(sharedList.fields), verified), ["other", ["-SIGN_CHANGE_OBJECT(object)"]], "the list is also what page 1 shows");
  // an /Annots array that two pages share is more than the list of one page
  const twoPages = await PDFDocument.load(made.pdf, { updateMetadata: false });
  const annots = twoPages.context.register(twoPages.context.obj([]));
  for (const page of twoPages.getPages()) page.node.set(PDFName.of("Annots"), annots);
  const both = await twoPages.save({ useObjectStreams: false, updateFieldAppearances: false });
  assert.deepEqual((await judge(both, addField(annots), verified))[1], ["-SIGN_CHANGE_OBJECT(object)"]);
});

test("shadow: two objects the parser could not read are equal only when their bytes are (M21)", async () => {
  // an object the library cannot parse, in the signed part; a later definition of the same length, and of the same bytes
  const unreadable = (inner) => `\n99 0 obj\n<< /${inner} [ >>\nendobj\n`;
  const signedPart = new Uint8Array(Buffer.concat([Buffer.from(made.pdf), Buffer.from(unreadable("A"), "latin1")]));
  const check = await PDFDocument.load(signedPart, { updateMetadata: false, throwOnInvalidObject: false });
  assert.ok(check.context.lookup(PDFRef.of(99, 0)) instanceof pdfLib.PDFInvalidObject, "the library keeps the object as bytes it could not read");
  const judge = async (tail) => {
    const result = await classifyChangesAfter(new Uint8Array(Buffer.concat([Buffer.from(signedPart), Buffer.from(tail, "latin1")])), signedPart.length);
    return [result.classification, result.items.map((item) => `${item.allowed ? "+" : "-"}${item.code}`)];
  };
  assert.equal(unreadable("A").length, unreadable("B").length);
  assert.deepEqual(await judge(unreadable("B")), ["other", ["-SIGN_CHANGE_OBJECT"]], "other bytes of the same length");
  assert.deepEqual(await judge(unreadable("A")), ["signatures-only", ["+SIGN_CHANGE_UNEXPLAINED_DATA"]], "the same bytes again change nothing");
  assert.ok(latin1(signedPart).endsWith("endobj\n"));
});

test("shadow: the encryption dictionary of the trailer is a part of the file, also when it is listed under /DSS (sibling of M15)", async () => {
  const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
  doc.encrypt({ userPassword: "", ownerPassword: "owner" });
  const encrypted = await doc.save({ useObjectStreams: false });
  const encryption = (await PDFDocument.load(encrypted, { ignoreEncryption: true, updateMetadata: false })).context.trailerInfo.Encrypt;
  assert.ok(encryption instanceof PDFRef, "the encryption dictionary is an object of its own");
  // the "signed document": the encrypted file whose /DSS names the encryption dictionary as one of its entries
  const base = await appendRevision(encrypted, ({ context, catalog, catalogRef, name }) => {
    catalog.set(name("DSS"), context.obj({ VRI: context.obj({ X: encryption }) }));
    return { rewrite: [catalogRef] };
  });
  // later the permissions it grants are rewritten
  const later = await appendRevision(base, ({ context, name }) => {
    context.lookup(encryption).set(name("P"), pdfLib.PDFNumber.of(-1));
    return { rewrite: [encryption] };
  });
  const result = await classifyChangesAfter(later, base.length);
  assert.deepEqual([result.classification, result.items.map((item) => `${item.allowed ? "+" : "-"}${item.code}`)], ["other", ["-SIGN_CHANGE_OBJECT"]]);
});

test("shadow: what hangs below a new signature field is a part of the form: a text field there is a form field that was added (sibling of M15)", async () => {
  const signed = await sign(made.pdf);
  const largest = (await PDFDocument.load(signed, { updateMetadata: false })).context.largestObjectNumber;
  // an invisible timestamp of anybody (it explains its own field) whose field is given a kid: the signature
  // dictionary and the field take the next two object numbers, the kid the third
  const kid = largest + 3;
  const withChild = (body) => stamp(signed, {
    extra: `/Kids [${kid} 0 R]`,
    alongside: ({ allocate }) => {
      const ref = allocate();
      assert.equal(ref.objectNumber, kid, "the kid is the object the field names");
      return { add: [{ ref, body: body(kid - 1) }] };
    }
  });
  let report = await inspect(await withChild((parent) => `<< /T (Amount) /FT /Tx /V (9999 USD) /Parent ${parent} 0 R >>`));
  let [one, two] = report.signatures;
  assert.deepEqual([two.kind, two.digestMatches, two.signatureValid], ["document-timestamp", true, true]);
  assert.deepEqual([one.verdict, levelOf(one), banner(report)], ["document-changed", "invalid", "error"]);
  assert.ok(changes(one).includes("-SIGN_CHANGE_FIELD_ADDED"), changes(one).join(" "));
  assert.ok(words(one).details.includes("A form field was added."));
  // a kid without a name is a widget of the timestamp's field: one that cannot show changes nothing
  report = await inspect(await withChild((parent) => `<< /Type /Annot /Subtype /Widget /Rect [0 0 0 0] /Parent ${parent} 0 R >>`));
  [one] = report.signatures;
  assert.deepEqual([one.verdict, levelOf(one), banner(report)], ["valid", "valid", "success"]);
});
