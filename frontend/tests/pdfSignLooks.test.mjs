// engine/sign: WHAT ONE LOOK DOES NOT KNOW IS NOT WHAT THE WHOLE COMPARISON DOES NOT KNOW (fix round 6; attack 6c and
// the coordinator's words finding, NOTES M34.2).
//
// The comparison of revisions takes one look where every saved version after a signature ends and joins what the
// looks find: the worst wins, every finding is kept. Four ways in which one look, or one part of one, took the
// others down with it:
//   - a look that THROWS. The PDF library decodes a name by spreading its bytes over the stack; a name of 125,000
//     bytes in any dictionary a later version writes made the comparison throw, and the caller answered
//     "unknown / failed" for the whole stretch, with no finding and no certification: a rewritten page read "Cannot
//     be verified", also under a no-changes certification and with the certification marker removed;
//   - a walk that cannot be confirmed AS A WHOLE. The exception for a role (validation data, the document
//     information, the form's /DR) asks what else uses the object; with one unreadable object anywhere on that walk
//     the answer was "not known", although the part of the walk every reader reads the same already showed that a
//     page uses the object;
//   - the work budget of the looks, spent from the last stretch to the first: versions appended behind a self-made
//     timestamp took every look from the stretch of a certification before it;
//   - the card of an answer that does not know, which named no reason for four of the six reasons, left out a
//     visible signature that was added, and said "without changing the document" of data nobody signed.
import test from "node:test";
import assert from "node:assert/strict";
import { createSelfSigned, inspectSignatures, loadPkcs12, signPdf } from "../src/pages/pdfEditor/engine/sign/index.js";
import { classifyChangesAfter } from "../src/pages/pdfEditor/engine/sign/revisionDiff.js";
import { describeCode } from "../src/pages/pdfEditor/messages.js";
import { bannerOf, describeIntegrity, integrityOf, levelOf, summarize } from "../src/pages/pdfEditor/signing/verdict.js";
import { getLanguage, setLanguage, t as translate } from "../src/i18n/index.js";
import { closePdf, openPdf, pdfLib } from "./helpers/pdfTestKit.mjs";
import { CERTS, P12, PASSWORD } from "./helpers/pdfSignFixtures.mjs";
import {
  appendContentRevision, appendDocumentTimestamp, appendRaw, appendRevision, appendSignatureField, appendValidationData, latin1, makeSignablePdf, makeTestCertificate, quadrantPng,
  refreshProperties, replaceInPlace, xrefTable
} from "./helpers/pdfSignKit.mjs";

const { PDFDocument, PDFName, PDFNumber, PDFRef, PDFString } = pdfLib;
const SIGNED_AT = new Date("2026-11-16T01:00:00Z");
const LATER = new Date("2026-11-16T02:00:00Z");
const NOW = new Date("2026-11-16T03:00:00Z");
const XOBJECT = { Type: "XObject", Subtype: "Form", BBox: [0, 0, 595, 842], Resources: { Font: { Helv: { Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" } } } };

const made = {};
test.before(async () => {
  made.signer = await loadPkcs12(P12.aes256.bytes, PASSWORD);
  made.pdf = await makeSignablePdf({ objectStreams: false });
  const mallory = makeTestCertificate({ commonName: "Mallory TSA", extendedKeyUsage: ["1.3.6.1.5.5.7.3.8"] });
  made.tsa = { certificate: mallory.certificate, privateKeyPkcs8: mallory.privateKeyPkcs8 };
});

const inspect = (bytes) => inspectSignatures(bytes, { trustedCertificates: [CERTS.rootCa], now: NOW });
const sign = async (bytes, options = {}) => (await signPdf(bytes, { signer: made.signer, signingTime: SIGNED_AT, ...options })).bytes;
const changes = (signature) => signature.changesAfterSigning.items.map((item) => `${item.allowed ? (item.warning ? "?" : "+") : "-"}${item.code}${item.params.reason ? `(${item.params.reason})` : ""}`);
const violations = (signature) => signature.problems.filter((entry) => entry.code === "SIGN_DOCMDP_VIOLATION" && entry.severity === "error").map((entry) => entry.params.what);
const banner = (report) => bannerOf(summarize([{ sourceId: "s", name: "x.pdf", status: "done", report }])).tone;
async function told(bytes) {
  const report = await inspect(bytes);
  const [one] = report.signatures;
  const after = one.changesAfterSigning;
  return { report, one, answer: [after.classification, levelOf(one), banner(report)], reason: after.reason, items: changes(one), violations: violations(one), line: `${after.classification}/${after.reason} ${changes(one).join(" ")}` };
}
const INVALID = ["other", "invalid", "error"];
/** The card of a signature in a language: { text, details }. */
function card(signature, language = "en") {
  const before = getLanguage();
  setLanguage(language);
  try {
    return describeIntegrity(integrityOf(signature), translate, (change) => describeCode(change.code, { ...change.params, cardOf: signature.kind }), signature.kind);
  } finally {
    setLanguage(before);
  }
}
async function shownOnPage(bytes) {
  const doc = await openPdf(bytes);
  try {
    return (await (await doc.getPage(1)).getTextContent()).items.map((item) => item.str).join(" ");
  } finally {
    await closePdf(doc);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// a look that throws

const LONG = "A".repeat(150000);
const longKeyInInfo = ({ context, infoRef }) => {
  context.lookup(infoRef).set(PDFName.of(LONG), PDFString.of("x"));
  return { rewrite: [infoRef] };
};

test("looks: a name too long for the library's own decoding, in any dictionary a later version writes, does not turn a rewritten page into \"Cannot be verified\": Invalid with its finding, the lock and the marker (attack 6c)", async () => {
  assert.throws(() => PDFName.of(LONG).decodeText(), RangeError, "the library's decoding of such a name throws");
  for (const certify of [0, 1, 2]) {
    const label = certify ? `certification level ${certify}` : "a signature";
    const signed = await sign(made.pdf, certify ? { certify } : {});
    const content = await appendContentRevision(signed, "PAY 9000 USD");
    assert.deepEqual((await told(content)).answer, INVALID, `${label}: the page rewritten (the control)`);
    const pageAndInfo = await appendRevision(signed, ({ context, pages, name, allocate, infoRef }) => {
      const stream = allocate();
      const text = "BT /F1 12 Tf 50 700 Td (PAY 9000 USD) Tj ET";
      pages[0].dict.set(name("Contents"), stream);
      context.lookup(infoRef).set(PDFName.of(LONG), PDFString.of("x"));
      return { rewrite: [pages[0].ref, infoRef], add: [{ ref: stream, body: `<< /Length ${text.length} >>\nstream\n${text}\nendstream` }] };
    });
    assert.match(await shownOnPage(pageAndInfo), /PAY 9000 USD/, "pdf.js shows the rewritten page");
    const files = {
      "the page rewritten and a long key in the document information, one version": pageAndInfo,
      "then an appended version that writes the document information with a long key": await appendRevision(content, longKeyInInfo),
      "then the catalog with a long key": await appendRevision(content, ({ catalog, catalogRef }) => {
        catalog.set(PDFName.of(LONG), PDFString.of("x"));
        return { rewrite: [catalogRef] };
      }),
      "the page rewritten with a long key in the page itself": await appendRevision(signed, ({ pages, name, allocate }) => {
        const stream = allocate();
        const text = "BT /F1 12 Tf 50 700 Td (PAY 9000 USD) Tj ET";
        pages[0].dict.set(name("Contents"), stream);
        pages[0].dict.set(PDFName.of(LONG), PDFString.of("x"));
        return { rewrite: [pages[0].ref], add: [{ ref: stream, body: `<< /Length ${text.length} >>\nstream\n${text}\nendstream` }] };
      }),
      "then an XMP stream whose /Type is a long name": await appendRevision(content, ({ catalog, catalogRef, allocate }) => {
        const packet = "<x:xmpmeta xmlns:x=\"adobe:ns:meta/\"/>";
        const meta = allocate();
        catalog.set(PDFName.of("Metadata"), meta);
        return { rewrite: [catalogRef], add: [{ ref: meta, body: `<< /Type /${LONG} /Subtype /XML /Length ${packet.length} >>\nstream\n${packet}\nendstream` }] };
      }),
      "then a self-made timestamp whose revision carries the long key": await appendDocumentTimestamp(content, { tsa: made.tsa, alongside: longKeyInInfo })
    };
    for (const [what, file] of Object.entries(files)) {
      const answer = await told(file);
      assert.deepEqual(answer.answer, INVALID, `${label}, ${what}: ${answer.line}`);
      assert.ok(answer.items.includes("-SIGN_CHANGE_PAGE_CONTENT"), `${label}, ${what}: the finding is kept (${answer.line})`);
      if (certify === 1) assert.ok(answer.violations.length > 0, `${label}, ${what}: the lock is broken`);
    }
  }
  // the marker of a certification taken away, with the long key in the same version and in an appended one
  const certified = await sign(made.pdf, { certify: 2 });
  const withoutMarker = ({ catalog, catalogRef }) => {
    catalog.delete(PDFName.of("Perms"));
    return { rewrite: [catalogRef] };
  };
  const removed = await appendRevision(certified, withoutMarker);
  assert.deepEqual((await told(removed)).violations, ["marker"], "the control: the marker removed");
  const both = await appendRevision(certified, (kit) => ({ rewrite: [...withoutMarker(kit).rewrite, ...longKeyInInfo(kit).rewrite] }));
  for (const [what, file] of [["in one version", both], ["in an appended version", await appendRevision(removed, longKeyInInfo)]]) {
    const answer = await told(file);
    assert.deepEqual([answer.answer[1], answer.violations], ["invalid", ["marker"]], `the marker removed and a long key ${what}: ${answer.line}`);
  }
  // the honest side: such a key alone is a change of the document properties, told as one
  const alone = await told(await appendRevision(await sign(made.pdf), longKeyInInfo));
  assert.deepEqual([alone.answer, alone.items.filter((item) => item.includes("METADATA"))], [["signatures-only", "warnings", "warning"], ["?SIGN_CHANGE_METADATA"]], alone.line);
});

test("looks: a comparison that stumbles answers \"unknown / failed\" for itself alone, says so, and still carries the certification the signed document names", async () => {
  const certified = await sign(made.pdf, { certify: 2 });
  const [signature] = (await inspect(certified)).signatures;
  // a later version with a signature field whose value the caller is asked about: the caller's answer throws
  const later = await appendSignatureField(certified, { fieldName: "Later", appearance: null, rect: [0, 0, 0, 0], value: `${signature.object} R` });
  const stumbling = { signatureState: () => {
    throw new RangeError("a decoder of document content that throws");
  } };
  const answer = await classifyChangesAfter(later, signature.coverage.signedEnd, null, stumbling);
  assert.deepEqual([answer.classification, answer.reason, answer.certification, answer.markers], ["unknown", "failed", signature.object, []]);
  assert.deepEqual(answer.items, [{ code: "SIGN_CHANGE_UNDETERMINED", params: { reason: "failed" }, allowed: true }]);
  // ... and the marker that the later state no longer names, which was read before the rules started
  const unmarked = await appendRevision(later, ({ catalog, catalogRef }) => {
    catalog.delete(PDFName.of("Perms"));
    return { rewrite: [catalogRef] };
  });
  const gone = await classifyChangesAfter(unmarked, signature.coverage.signedEnd, null, stumbling);
  assert.deepEqual([gone.classification, gone.reason, gone.certification, gone.markers], ["unknown", "failed", signature.object, [signature.object]]);
  // the same comparison without the stumble finds what it finds
  const calm = await classifyChangesAfter(later, signature.coverage.signedEnd, null, { signatureState: () => "earlier" });
  assert.equal(calm.classification, "other");
});

// ---------------------------------------------------------------------------------------------------------------
// a walk that cannot be confirmed as a whole

/**
 * Page 1 draws the XObject X ("TOTAL: 1000 USD") through its /Resources, an object of its own that every reader
 * reads; the page also draws "/X9", which nobody defines yet.
 *   unreadable  an /ExtGState dictionary of page 1 with a stray number where a key belongs (pdf.js skips it, the
 *               library gives the object up): it has nothing to do with X
 *   share       "dss": X is also listed under the catalog's /DSS; "info": the page's /Resources IS the document
 *               information of the trailer; "dr": it IS the /DR of the form
 */
async function sharedObject(share, unreadable) {
  const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
  const context = doc.context;
  const page = doc.getPages()[0];
  let resourcesRef = page.node.get(PDFName.of("Resources"));
  const resources = context.lookup(resourcesRef);
  if (!(resourcesRef instanceof PDFRef)) {
    resourcesRef = context.register(resources);
    page.node.set(PDFName.of("Resources"), resourcesRef);
  }
  const drawn = context.register(context.stream("BT /Helv 24 Tf 60 120 Td (TOTAL: 1000 USD) Tj ET", XOBJECT));
  if (share !== "dr") resources.set(PDFName.of("XObject"), context.obj({ X1: drawn }));
  page.node.set(PDFName.of("Contents"), context.obj([page.node.get(PDFName.of("Contents")), context.register(context.stream(share === "dr" ? "q /X9 Do Q" : "q /X1 Do Q q /X9 Do Q"))]));
  if (unreadable) resources.set(PDFName.of("ExtGState"), context.register(context.obj({ G1: { Type: "ExtGState", CA: 1 }, Zz: PDFNumber.of(0) })));
  if (share === "dss") doc.catalog.set(PDFName.of("DSS"), context.obj({ Certs: [drawn] }));
  if (share === "info") {
    resources.set(PDFName.of("Title"), PDFString.of("Contract 1000 USD"));
    context.trailerInfo.Info = resourcesRef;
  }
  if (share === "dr") doc.catalog.set(PDFName.of("AcroForm"), context.register(context.obj({ Fields: [], DR: resourcesRef, DA: PDFString.of("/Helv 0 Tf 0 g") })));
  const bytes = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
  if (unreadable) {
    replaceInPlace(bytes, "/Zz 0", "  0");
    const parsed = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
    assert.ok([...parsed.context.enumerateIndirectObjects()].some(([, object]) => object instanceof pdfLib.PDFInvalidObject), "the library gives up on one object of the document");
  }
  const extra = (target) => ({ context: later, allocate }) => {
    const x9 = allocate();
    const holder = later.lookup(resourcesRef);
    if (target === "category") holder.set(PDFName.of("XObject"), later.obj({ X9: x9 }));
    else holder.get(PDFName.of("XObject")).set(PDFName.of("X9"), x9);
    return { rewrite: [resourcesRef], add: [{ ref: x9, body: later.stream("BT /Helv 24 Tf 60 160 Td (EXTRA: 9000 USD) Tj ET", XOBJECT) }] };
  };
  const edits = {
    dss: ({ context: later }) => {
      later.assign(drawn, later.stream("BT /Helv 24 Tf 60 120 Td (TOTAL: 9000 USD) Tj ET", XOBJECT));
      return { rewrite: [drawn] };
    },
    info: extra("entry"),
    dr: extra("category")
  };
  return { bytes, edit: edits[share] };
}

test("looks: an object with a role that a page uses through objects every reader reads the same way has no exception, also when an unrelated object of the document cannot be read: a redrawn /DSS XObject, a document information and a form /DR that are the page's resources read Invalid (attack 6c)", async () => {
  for (const [share, shows] of [["dss", /TOTAL: 9000 USD/], ["info", /EXTRA: 9000 USD/], ["dr", /EXTRA: 9000 USD/]]) {
    for (const unreadable of [false, true]) {
      const prepared = await sharedObject(share, unreadable);
      for (const certify of [0, 1, 2]) {
        const label = `${share}, ${unreadable ? "one unrelated object unreadable" : "every object readable (the control)"}, ${certify ? `certification level ${certify}` : "a signature"}`;
        const signed = await sign(prepared.bytes, certify ? { certify } : {});
        assert.equal(levelOf((await inspect(signed)).signatures[0]), "valid", label);
        for (const [where, file] of [["alone", await appendRevision(signed, prepared.edit)], ["inside the revision of a self-made timestamp", await appendDocumentTimestamp(signed, { tsa: made.tsa, alongside: prepared.edit })]]) {
          if (certify === 0) assert.match(await shownOnPage(file), shows, `${label}, ${where}: pdf.js shows the new content`);
          const answer = await told(file);
          assert.deepEqual(answer.answer, INVALID, `${label}, ${where}: ${answer.line}`);
          assert.ok(answer.items.includes("-SIGN_CHANGE_OBJECT"), `${label}, ${where}: ${answer.line}`);
        }
      }
    }
  }
});

test("looks, the honest side: on the same unreadable base what honest software appends (validation data, a timestamp with refreshed properties, a second signature) stays \"Cannot be verified\": the role objects it touches have no other use anybody knows of", async () => {
  // (X under /DSS only: not drawn by the page, so the validation data has no other use)
  const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
  const context = doc.context;
  const page = doc.getPages()[0];
  const resources = context.lookup(page.node.get(PDFName.of("Resources")));
  resources.set(PDFName.of("ExtGState"), context.register(context.obj({ G1: { Type: "ExtGState", CA: 1 }, Zz: PDFNumber.of(0) })));
  const certificate = context.register(context.stream("not a page object", {}));
  doc.catalog.set(PDFName.of("DSS"), context.obj({ Certs: [certificate] }));
  const bytes = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
  replaceInPlace(bytes, "/Zz 0", "  0");
  for (const certify of [0, 2]) {
    const signed = await sign(bytes, certify ? { certify } : {});
    const files = {
      "validation data": await appendValidationData(signed),
      "a timestamp with refreshed properties": await appendDocumentTimestamp(signed, { tsa: made.tsa, alongside: refreshProperties() }),
      "the listed certificate written again": await appendRevision(signed, ({ context: later }) => {
        later.assign(certificate, later.stream("another certificate", {}));
        return { rewrite: [certificate] };
      }),
      "a second signature": (await signPdf(signed, { signer: made.signer, signingTime: LATER, fieldName: "Second" })).bytes
    };
    for (const [what, file] of Object.entries(files)) {
      const answer = await told(file);
      assert.deepEqual([answer.answer[0], answer.answer[1], answer.reason], ["unknown", "unknown", "unreadable"], `level ${certify}, ${what}: ${answer.line}`);
      assert.ok(answer.items.every((item) => !item.startsWith("-")), `level ${certify}, ${what}: nothing is condemned on a guess (${answer.line})`);
    }
  }
});

// ---------------------------------------------------------------------------------------------------------------
// the work of the looks

/** Appends one revision that writes the catalog (the object the trailer names as /Root) with this text. */
const writeCatalog = (bytes, text) => appendRaw(bytes, (start, facts) => {
  const head = `\n${facts.root.objectNumber} 0 obj\n${text}\nendobj\n`;
  return head + xrefTable(start + head.length, facts, [[facts.root.objectNumber, start + 1, 0, "n"]]);
});
const catalogOf = (bytes) => [...latin1(bytes).matchAll(/(\d+) 0 obj\s*(<<\s*\/Type \/Catalog[\s\S]*?>>)\s*endobj/g)].pop()[2];
const emptyRevision = (bytes) => appendRaw(bytes, (start, facts) => `\n${xrefTable(start + 1, facts, [])}`);
/** One revision with n objects nobody uses (every look at the file then costs n). */
const manyObjects = (bytes, n) => appendRaw(bytes, (start, facts) => {
  let body = "\n";
  const entries = [];
  for (let i = 0; i < n; i++) {
    entries.push([facts.size + i, start + body.length, 0, "n"]);
    body += `${facts.size + i} 0 obj\nnull\nendobj\n`;
  }
  return body + xrefTable(start + body.length, facts, entries, { size: facts.size + n });
});

test("looks: the work is given out in signing order: versions appended behind a self-made timestamp do not take the looks from the stretch of a certification, whose marker was removed and put back: Invalid, as before the append (attack 6c)", async () => {
  const signed = await sign(made.pdf, { certify: 2 });
  const signedCatalog = catalogOf(signed);
  const withoutMarker = signedCatalog.replace(/\/Perms\s*<<[^>]*>>/, "");
  assert.notEqual(withoutMarker, signedCatalog);
  const removed = writeCatalog(signed, withoutMarker);
  const before = await told(removed);
  assert.deepEqual([before.answer[1], before.violations], ["invalid", ["marker"]], `the marker removed: ${before.line}`);
  // appended: the marker put back, a self-made timestamp, 8000 objects nobody uses, 48 empty versions
  let tail = await appendDocumentTimestamp(writeCatalog(removed, signedCatalog), { tsa: made.tsa });
  tail = manyObjects(tail, 8000);
  for (let i = 0; i < 48; i++) tail = emptyRevision(tail);
  const after = await told(tail);
  assert.deepEqual([after.answer[1], after.answer[2], after.violations], ["invalid", "error", ["marker"]], `after the append: ${after.line}`);
  // (the stretch behind the timestamp, which the append made too long to look at one by one, says so for itself)
  const [, stamp] = after.report.signatures;
  assert.deepEqual([stamp.changesAfterSigning.classification, stamp.changesAfterSigning.reason], ["unknown", "too-many-versions"]);
  // more versions than are looked at one by one IN FRONT of the removal stay what NOTES M30 accepts: not known
  let front = signed;
  for (let i = 0; i < 48; i++) front = emptyRevision(front);
  const constructed = await told(writeCatalog(writeCatalog(front, withoutMarker), signedCatalog));
  assert.deepEqual([constructed.answer[0], constructed.reason], ["unknown", "too-many-versions"], constructed.line);
});

// ---------------------------------------------------------------------------------------------------------------
// the card of an answer that does not know

const REASONS = {
  "load-failed": ["The file as it is now cannot be read by the editor, so it could not determine what was changed after this signature.", "Trình chỉnh sửa không đọc được tệp ở trạng thái hiện tại nên không xác định được những gì đã thay đổi sau chữ ký số này."],
  "page-tree": ["The pages of a later version of the file cannot be read by the editor, so it could not determine what was changed after this signature.", "Trình chỉnh sửa không đọc được các trang của một phiên bản về sau của tệp nên không xác định được những gì đã thay đổi sau chữ ký số này."],
  "too-many-versions": ["The file was saved more often after this signature than the editor compares one by one, so it could not determine everything that was changed.", "Sau chữ ký số này, tệp được lưu nhiều lần hơn số phiên bản mà trình chỉnh sửa so sánh từng lần một, nên trình chỉnh sửa không xác định được hết những gì đã thay đổi."],
  failed: ["The editor could not finish comparing the versions of the file, so it could not determine what was changed after this signature.", "Trình chỉnh sửa không so sánh xong các phiên bản của tệp nên không xác định được những gì đã thay đổi sau chữ ký số này."]
};
const DATA = {
  determined: ["Data was appended to the file after this signature without changing the document. No signature covers that data.", "Sau chữ ký số này, tệp được nối thêm dữ liệu mà không làm thay đổi tài liệu. Không có chữ ký số nào bảo đảm cho dữ liệu đó."],
  unknown: ["Data was appended to the file after this signature. No signature covers that data.", "Sau chữ ký số này, tệp được nối thêm dữ liệu. Không có chữ ký số nào bảo đảm cho dữ liệu đó."]
};

test("looks: the card of an answer that does not know says why, for every reason, and never says that the document did not change (NOTES M34.2, attack 6c); where the comparison determined it, the sentence stays", async () => {
  const signed = await sign(made.pdf);
  const plus = (bytes, tail) => new Uint8Array(Buffer.concat([Buffer.from(bytes), Buffer.from(tail, "latin1")]));
  let many = signed;
  for (let i = 0; i < 50; i++) many = emptyRevision(many);
  const files = {
    "load-failed": plus(await appendValidationData(signed), "\ntrailer\n("),
    "page-tree": await appendRevision(signed, ({ catalog, catalogRef, ref }) => {
      catalog.set(PDFName.of("Pages"), ref(9999));
      return { rewrite: [catalogRef] };
    }),
    "too-many-versions": await appendRevision(many, refreshProperties({ info: { Title: "Another title" } }))
  };
  for (const [reason, file] of Object.entries(files)) {
    const answer = await told(file);
    assert.deepEqual([answer.answer[0], answer.answer[1], answer.reason], ["unknown", "unknown", reason], `${reason}: ${answer.line}`);
    assert.ok(answer.items.includes(`+SIGN_CHANGE_UNDETERMINED(${reason})`), `${reason}: the answer says why (${answer.line})`);
    for (const [language, index] of [["en", 0], ["vi", 1]]) {
      const { details } = card(answer.one, language);
      assert.equal(details[0], REASONS[reason][index], `${reason}, ${language}: the card gives the reason first (${JSON.stringify(details)})`);
      assert.ok(!details.includes(DATA.determined[index]) && details.every((detail) => !/without changing the document|không làm thay đổi tài liệu/.test(detail)), `${reason}, ${language}: no sentence says that the document did not change (${JSON.stringify(details)})`);
      if (reason !== "page-tree") assert.ok(details.includes(DATA.unknown[index]), `${reason}, ${language}: the data nobody signed is told (${JSON.stringify(details)})`);
    }
  }
  // "failed" has its sentence too, also on the card of a timestamp
  for (const [reason, [english, vietnamese]] of Object.entries(REASONS)) {
    assert.equal(describeCode("SIGN_CHANGE_UNDETERMINED", { reason }), english, reason);
    assert.match(describeCode("SIGN_CHANGE_UNDETERMINED", { reason, cardOf: "document-timestamp" }), /timestamp/, reason);
    setLanguage("vi");
    try {
      assert.equal(describeCode("SIGN_CHANGE_UNDETERMINED", { reason }), vietnamese, reason);
      assert.match(describeCode("SIGN_CHANGE_UNDETERMINED", { reason, cardOf: "document-timestamp" }), /dấu thời gian/, reason);
    } finally {
      setLanguage("en");
    }
  }
  // where the comparison did determine it (an empty revision behind the signature), the sentence stays as it was
  const determined = await told(emptyRevision(signed));
  assert.deepEqual(determined.answer, ["signatures-only", "warnings", "warning"], determined.line);
  assert.deepEqual([card(determined.one).details, card(determined.one, "vi").details], [[DATA.determined[0]], [DATA.determined[1]]]);
});

test("looks: the card of an answer that does not know also says what the card of a readable file says in words of its own: a visible signature that was placed on a page, and that its signer is not verified (attack 6c)", async () => {
  const stranger = await createSelfSigned({ commonName: "Mallory", keyType: "P-256", now: new Date("2026-01-01T00:00:00Z"), years: 2 });
  const placed = "A signature whose signer is not verified was placed on page 1.";
  for (const unreadable of [false, true]) {
    const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
    const context = doc.context;
    const page = doc.getPages()[0];
    const drawn = context.register(context.stream("BT /Helv 12 Tf 60 120 Td (logo) Tj ET", XOBJECT));
    context.lookup(page.node.get(PDFName.of("Resources"))).set(PDFName.of("XObject"), context.register(context.obj(unreadable ? { X1: drawn, Zz: PDFNumber.of(0) } : { X1: drawn })));
    const bytes = await doc.save({ useObjectStreams: false });
    if (unreadable) replaceInPlace(bytes, "/Zz 0", "  0");
    const signed = await sign(bytes);
    const later = (await signPdf(signed, { signer: stranger, signingTime: LATER, fieldName: "Later", appearance: { pageIndex: 0, rect: [0, 0, 595, 842], png: quadrantPng() } })).bytes;
    const answer = await told(later);
    assert.equal(answer.answer[0], unreadable ? "unknown" : "signatures-only", answer.line);
    const english = card(answer.one).details;
    assert.ok(english.includes(placed), `${unreadable ? "unreadable" : "readable"} base: ${JSON.stringify(english)}`);
    assert.equal(card(answer.one, "vi").details.includes(describeVi("SIGN_CHANGE_SIGNATURE_WIDGET_ADDED", { page: 1, signerVerified: false })), true);
    assert.notEqual(describeVi("SIGN_CHANGE_SIGNATURE_WIDGET_ADDED", { page: 1, signerVerified: false }), placed, "the sentence has a Vietnamese entry");
  }
});
function describeVi(code, params) {
  const before = getLanguage();
  setLanguage("vi");
  try {
    return describeCode(code, params);
  } finally {
    setLanguage(before);
  }
}

test("looks: a field whose /FT is a name too long for the library's decoding does not take the walk of the form with it: the signatures keep their field names (a sibling found in fix round 6)", async () => {
  const signed = await sign(made.pdf);
  const [before] = (await inspect(signed)).signatures;
  assert.ok(before.fieldName, "the signature has a field name");
  const later = await appendRevision(signed, ({ context, catalog, name, allocate }) => {
    const field = allocate();
    const formEntry = catalog.get(name("AcroForm"));
    const form = context.lookup(formEntry);
    const fieldsEntry = form.get(name("Fields"));
    context.lookup(fieldsEntry).push(field);
    return { rewrite: [fieldsEntry instanceof PDFRef ? fieldsEntry : formEntry], add: [{ ref: field, body: `<< /FT /${LONG} /T (Odd) >>` }] };
  });
  const report = await inspect(later);
  assert.equal(report.document.parser.ok, true, "the form was walked");
  assert.equal(report.signatures[0].fieldName, before.fieldName);
  // (the field itself is a form field nobody signed, as it always was)
  assert.equal(levelOf(report.signatures[0]), "invalid");
});
