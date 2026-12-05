// engine/sign revisionDiff.js: WHAT A RULE REFUSES DOES NOT REST ON THE WALK (fix round 5b; review 5 "M29 skips the
// list and form rules as a whole", and "an unknown card drops what the comparison did find").
//
// Round 5 (NOTES M29): an exception for the ROLE of an object (the form dictionary, its /Fields, its /DR, an
// indirect /Annots array ...) holds only when nothing else in the signed document uses the object, which a walk
// through the signed document answers. Where that walk cannot be confirmed (a real file with an object the library
// cannot read), the exception is withheld and the answer is "Cannot be verified" instead of a change on a guess.
// The implementation withheld the whole RULE of the role with it. A rule has two kinds of answers:
//   - it EXPLAINS a change (a signature field of a later signer was added to the list): that rests on the walk;
//   - it REFUSES a change (a text annotation was added to the page, /XFA was set in the form): that is true in both
//     worlds. Either the object is only the list or the form, and the rule is right; or something else uses it too,
//     and then any change of it is a change of the document.
// So on the honest base of M29 anybody could append a visible annotation through an indirect /Annots array, or an
// XFA form, and the earlier signature read "Cannot be verified", also under a no-changes certification, where the
// same file read Invalid in round 4 and reads Invalid when every object can be read.
// Now: the rule of the role always runs. What it refuses is a change that is not allowed (M29.2: "found by any
// other rule ... exactly as before"); what it would only explain stays "not known", with the warnings it found.
import test from "node:test";
import assert from "node:assert/strict";
import { inspectSignatures, loadPkcs12, signPdf } from "../src/pages/pdfEditor/engine/sign/index.js";
import { describeCode } from "../src/pages/pdfEditor/messages.js";
import { bannerOf, describeIntegrity, integrityOf, levelOf, summarize } from "../src/pages/pdfEditor/signing/verdict.js";
import { closePdf, openPdf, pdfLib } from "./helpers/pdfTestKit.mjs";
import { CERTS, P12, PASSWORD } from "./helpers/pdfSignFixtures.mjs";
import { appendDocumentTimestamp, appendRevision, appendSignatureField, appendValidationData, makeSignablePdf, makeTestCertificate, refreshProperties, replaceInPlace } from "./helpers/pdfSignKit.mjs";

const { PDFDocument, PDFName, PDFNumber, PDFString } = pdfLib;
const SIGNED_AT = new Date("2026-11-16T01:00:00Z");
const NOW = new Date("2026-11-16T03:00:00Z");
const UNREADABLE = "A part of the signed document cannot be read by the editor, so it could not determine what was changed after this signature.";
const UNDETERMINED = "This signature covers an earlier version of the document. What was changed afterwards could not be determined.";
const PROPERTIES_CHANGED = "The document properties were changed after this signature, and no signature covers that change.";
const XOBJECT = { Type: "XObject", Subtype: "Form", BBox: [0, 0, 595, 842], Resources: { Font: { Helv: { Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" } } } };
const HELVETICA = { Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" };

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
const changes = (signature) => signature.changesAfterSigning.items.map((item) => `${item.allowed ? (item.warning ? "?" : "+") : "-"}${item.code}${item.params.key ? `(${item.params.key})` : ""}`);
const refused = (signature) => changes(signature).filter((item) => item.startsWith("-"));
const violated = (signature) => signature.problems.some((entry) => entry.code === "SIGN_DOCMDP_VIOLATION" && entry.severity === "error");
const words = (signature) => describeIntegrity(integrityOf(signature), t, (change) => describeCode(change.code, change.params));
const banner = (report) => bannerOf(summarize([{ sourceId: "s", name: "x.pdf", status: "done", report }])).tone;

/**
 * A document in which every list and every part of the form is an object of its own: page 1 lists its annotations
 * (one link) in an indirect array; the form, its /Fields, its /DR and the /Font category of that are objects.
 * unreadable: page 1 also draws through a map of XObjects that the library cannot read (a stray number where a key
 * belongs; pdf.js skips it). That is the honest base of M29: no walk through the signed document can be confirmed.
 */
async function prepare(unreadable) {
  const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
  const context = doc.context;
  const page = doc.getPages()[0];
  const link = context.register(context.obj({ Type: "Annot", Subtype: "Link", Rect: [72, 700, 200, 720], Border: [0, 0, 0], A: { S: "URI", URI: PDFString.of("https://example.test/") } }));
  const annots = context.register(context.obj([link]));
  page.node.set(PDFName.of("Annots"), annots);
  const font = context.register(context.obj(HELVETICA));
  const category = context.register(context.obj({ Helv: font }));
  const resources = context.register(context.obj({ Font: category }));
  const fields = context.register(context.obj([]));
  const form = context.register(context.obj({ Fields: fields, DR: resources, DA: PDFString.of("/Helv 0 Tf 0 g") }));
  doc.catalog.set(PDFName.of("AcroForm"), form);
  if (unreadable) {
    const drawn = context.register(context.stream("BT /Helv 12 Tf 60 120 Td (logo) Tj ET", XOBJECT));
    const map = context.register(context.obj({ X1: drawn, Zz: PDFNumber.of(0) }));
    context.lookup(page.node.get(PDFName.of("Resources"))).set(PDFName.of("XObject"), map);
    page.node.set(PDFName.of("Contents"), context.obj([page.node.get(PDFName.of("Contents")), context.register(context.stream("q /X1 Do Q"))]));
  }
  const bytes = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
  if (unreadable) {
    replaceInPlace(bytes, "/Zz 0", "  0");
    const parsed = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
    assert.ok([...parsed.context.enumerateIndirectObjects()].some(([, object]) => object instanceof pdfLib.PDFInvalidObject), "the library gives up on one object of the document");
  }
  return { bytes, annots, form, fields, resources, category };
}
const paid = (context) => context.stream("BT /Helv 28 Tf 10 10 Td (PAID IN FULL) Tj ET", { ...XOBJECT, BBox: [0, 0, 400, 50] });
/**
 * What anybody can append that NO signing does, each through an object with a role: [what, the edit, the finding].
 * (refs: the objects of prepare())
 */
const forgeries = (refs) => [
  ["a text annotation that paints, added to the indirect /Annots array", ({ context, allocate }) => {
    const note = allocate();
    const look = allocate();
    context.lookup(refs.annots).push(note);
    return { rewrite: [refs.annots], add: [{ ref: look, body: paid(context) }, { ref: note, body: context.obj({ Type: "Annot", Subtype: "FreeText", Rect: [72, 400, 472, 450], Contents: PDFString.of("PAID IN FULL"), DA: PDFString.of("/Helv 28 Tf 0 g"), AP: { N: look }, F: 4 }) }] };
  }, ["-SIGN_CHANGE_ANNOTATION_ADDED"]],
  ["the link taken out of the indirect /Annots array", ({ context }) => {
    context.assign(refs.annots, context.obj([]));
    return { rewrite: [refs.annots] };
  }, ["-SIGN_CHANGE_ANNOTATION_REMOVED"]],
  ["a text field with an appearance: its widget in the indirect /Annots, the field in the indirect /Fields", ({ context, allocate }) => {
    const field = allocate();
    const look = allocate();
    context.lookup(refs.annots).push(field);
    context.lookup(refs.fields).push(field);
    return { rewrite: [refs.annots, refs.fields], add: [{ ref: look, body: paid(context) }, { ref: field, body: context.obj({ Type: "Annot", Subtype: "Widget", FT: "Tx", T: PDFString.of("Status"), V: PDFString.of("PAID IN FULL"), Rect: [72, 400, 472, 450], AP: { N: look }, F: 4 }) }] };
  }, ["-SIGN_CHANGE_ANNOTATION_ADDED", "-SIGN_CHANGE_FIELD_ADDED"]],
  ["a text field on no page, added to the indirect /Fields", ({ context, allocate }) => {
    const field = allocate();
    context.lookup(refs.fields).push(field);
    return { rewrite: [refs.fields], add: [{ ref: field, body: context.obj({ FT: "Tx", T: PDFString.of("Status"), V: PDFString.of("PAID IN FULL") }) }] };
  }, ["-SIGN_CHANGE_FIELD_ADDED"]],
  ["/XFA set in the form dictionary", ({ context, allocate }) => {
    const template = allocate();
    context.lookup(refs.form).set(PDFName.of("XFA"), context.obj([PDFString.of("template"), template]));
    return { rewrite: [refs.form], add: [{ ref: template, body: context.stream("<template xmlns=\"http://www.xfa.org/schema/xfa-template/3.3/\"><subform><draw><value><text>PAID IN FULL</text></value></draw></subform></template>") }] };
  }, ["-SIGN_CHANGE_FORM_ENTRY(XFA)"]],
  ["/NeedAppearances set in the form dictionary", ({ context }) => {
    context.lookup(refs.form).set(PDFName.of("NeedAppearances"), context.obj(true));
    return { rewrite: [refs.form] };
  }, ["-SIGN_CHANGE_FORM_ENTRY(NeedAppearances)"]],
  ["the /DA of the form changed", ({ context }) => {
    context.lookup(refs.form).set(PDFName.of("DA"), PDFString.of("/Helv 96 Tf 1 0 0 rg"));
    return { rewrite: [refs.form] };
  }, ["-SIGN_CHANGE_FORM_ENTRY(DA)"]],
  ["the font a field is drawn with replaced in the /Font category of /DR (an object of its own)", ({ context, allocate }) => {
    const other = allocate();
    context.lookup(refs.category).set(PDFName.of("Helv"), other);
    return { rewrite: [refs.category], add: [{ ref: other, body: context.obj({ ...HELVETICA, BaseFont: "Symbol" }) }] };
  }, ["-SIGN_CHANGE_FORM_ENTRY(DR)"]],
  ["the /Font category taken out of /DR (an object of its own)", ({ context }) => {
    context.assign(refs.resources, context.obj({}));
    return { rewrite: [refs.resources] };
  }, ["-SIGN_CHANGE_FORM_ENTRY(DR)"]]
];

test("unreadable: what the rule of a role REFUSES is refused also where the walk cannot be confirmed: a visible annotation, a form field, /XFA, /NeedAppearances, /DA, /DR on the honest base of M29 read Invalid, as when every object can be read (review 5, C2)", async () => {
  const control = await prepare(false);
  const base = await prepare(true);
  for (const certify of [0, 1, 2]) {
    const level = certify ? `certification level ${certify}` : "a signature";
    const signedControl = await sign(control.bytes, certify ? { certify } : {});
    const signed = await sign(base.bytes, certify ? { certify } : {});
    assert.deepEqual([levelOf((await inspect(signedControl)).signatures[0]), levelOf((await inspect(signed)).signatures[0])], ["valid", "valid"], level);
    const told = forgeries(control).map(([what, edit, finding]) => [what, edit, finding, forgeries(base).find(([name]) => name === what)[1]]);
    for (const [what, onControl, finding, onBase] of told) {
      // every object readable: the rule of the role answers
      const [expected] = (await inspect(await appendRevision(signedControl, onControl))).signatures;
      assert.deepEqual([expected.changesAfterSigning.classification, levelOf(expected), refused(expected)], ["other", "invalid", finding], `${level}, control: ${what}: ${changes(expected).join(" ")}`);
      // the honest base of M29: the same answer, alone and inside the revision of a self-made timestamp
      for (const [where, bytes] of [["alone", await appendRevision(signed, onBase)], ["inside the revision of a self-made timestamp", await appendDocumentTimestamp(signed, { tsa: made.tsa, alongside: onBase })]]) {
        const report = await inspect(bytes);
        const [one] = report.signatures;
        const label = `${level}, an unreadable object on the way: ${what}, ${where}: ${changes(one).join(" ")}`;
        assert.deepEqual([one.changesAfterSigning.classification, levelOf(one), banner(report)], ["other", "invalid", "error"], label);
        assert.deepEqual(refused(one), finding, label);
        assert.equal(violated(one), certify === 1, label);
        assert.ok(words(one).details.length > 0 && !words(one).details.includes(UNREADABLE), `${label}: the card names the change`);
      }
    }
  }
});

test("unreadable: what the rule of a role would only EXPLAIN stays not known: a later signature, a timestamp, validation data and a prepared field on the honest base of M29 read Cannot be verified, never Invalid on a guess and never Valid (M29, unchanged)", async () => {
  const base = await prepare(true);
  for (const certify of [0, 2]) {
    const level = certify ? `certification level ${certify}` : "a signature";
    const signed = await sign(base.bytes, certify ? { certify } : {});
    const honest = [
      ["a second signature (its field goes into the indirect /Fields, its widget into the indirect /Annots)", (await signPdf(signed, { signer: made.signer, signingTime: new Date("2026-11-16T02:00:00Z"), fieldName: "Second" })).bytes],
      ["a document timestamp", await appendDocumentTimestamp(signed, { tsa: made.tsa })],
      ["a document timestamp whose software sets a new /ModDate", await appendDocumentTimestamp(signed, { tsa: made.tsa, alongside: refreshProperties() })],
      ["validation data with a new /ModDate", await appendValidationData(signed)]
    ];
    for (const [what, bytes] of honest) {
      const report = await inspect(bytes);
      const [one] = report.signatures;
      const label = `${level}: ${what}: ${changes(one).join(" ")}`;
      assert.deepEqual([one.changesAfterSigning.classification, one.changesAfterSigning.reason, levelOf(one), banner(report)], ["unknown", "unreadable", "unknown", "warning"], label);
      assert.ok(one.changesAfterSigning.items.every((item) => item.allowed) && !violated(one), label);
      assert.deepEqual(words(one), { tone: "unknown", text: UNDETERMINED, details: [UNREADABLE] }, label);
    }
  }
  // An empty signature field that cannot draw, added by nobody in particular: with every object readable it is a
  // warning ("Valid, with warnings"), and it breaks a certification that allows no changes. On the unreadable base
  // it is at least that in both worlds: the warning is told, the level is "Cannot be verified", and the lock breaks.
  const control = await prepare(false);
  for (const certify of [0, 1]) {
    const emptyField = (bytes) => appendSignatureField(bytes, { fieldName: "Later", rect: [0, 0, 0, 0], appearance: null });
    const [expected] = (await inspect(await emptyField(await sign(control.bytes, certify ? { certify } : {})))).signatures;
    assert.deepEqual([levelOf(expected), changes(expected).filter((item) => item.startsWith("?"))], [certify ? "invalid" : "warnings", ["?SIGN_CHANGE_SIGNATURE_FIELD_EMPTY"]], `control, level ${certify}: ${changes(expected).join(" ")}`);
    const report = await inspect(await emptyField(await sign(base.bytes, certify ? { certify } : {})));
    const [one] = report.signatures;
    const label = `an empty signature field, level ${certify}: ${changes(one).join(" ")}`;
    assert.deepEqual([one.changesAfterSigning.classification, one.changesAfterSigning.reason, levelOf(one)], ["unknown", "unreadable", certify ? "invalid" : "unknown"], label);
    assert.ok(changes(one).includes("?SIGN_CHANGE_SIGNATURE_FIELD_EMPTY") && one.changesAfterSigning.items.every((item) => item.allowed), label);
    assert.equal(violated(one), Boolean(certify), label);
  }
});

test("unreadable: a card that cannot say everything still says what the comparison found: a rewritten title on the honest base of M29 does not read like validation data (review 5, C4)", async () => {
  const base = await prepare(true);
  const signed = await sign(base.bytes);
  const retitle = ({ context, infoRef }) => {
    context.lookup(infoRef).set(PDFName.of("Title"), PDFString.of("PAID IN FULL 12000 USD"));
    return { rewrite: [infoRef] };
  };
  const [honest] = (await inspect(await appendValidationData(signed))).signatures;
  const [retitled] = (await inspect(await appendRevision(signed, retitle))).signatures;
  assert.deepEqual([levelOf(honest), levelOf(retitled)], ["unknown", "unknown"]);
  assert.deepEqual(words(honest), { tone: "unknown", text: UNDETERMINED, details: [UNREADABLE] }, changes(honest).join(" "));
  // the properties sentence is the finding; the reason why not everything is known comes first
  assert.deepEqual(words(retitled), { tone: "unknown", text: UNDETERMINED, details: [UNREADABLE, PROPERTIES_CHANGED] }, changes(retitled).join(" "));
  assert.ok(changes(retitled).includes("?SIGN_CHANGE_METADATA"), changes(retitled).join(" "));
  // (and the title a viewer shows did change)
  const doc = await openPdf(await appendRevision(signed, retitle));
  try {
    assert.equal((await doc.getMetadata()).info.Title, "PAID IN FULL 12000 USD");
  } finally {
    await closePdf(doc);
  }
});
