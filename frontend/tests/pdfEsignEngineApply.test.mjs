// engine/esign applyEsign(): the e-signed file read back as a reader reads it (pdf.js text and pixels, the
// editor's own source check): the certificate page with every value, the foot line, the marker, a second
// e-signing, long values, characters no font has, signed inputs, and the errors.
import test from "node:test";
import assert from "node:assert/strict";
import { applyEsign, readEsignMarker, markerFromInfo, ESIGN_LIMITS, CERTIFICATE_MARGINS } from "../src/pages/pdfEditor/engine/esign/index.js";
import { detectSignatures, inspectSource } from "../src/pages/pdfEditor/engine/export/index.js";
import { createSelfSigned, signPdf } from "../src/pages/pdfEditor/engine/sign/index.js";
import { canRender, extractText, loadFont, makeTextPdf, pageItems, squash, VIETNAMESE_SAMPLE, withPdf } from "./helpers/pdfTestKit.mjs";
import { fileFacts, loadPlain } from "./helpers/pdfExportScan.mjs";
import { rawPdf, streamBody } from "./helpers/pdfExportFixtures.mjs";
import { renderAll } from "./helpers/pdfExportRender.mjs";
import {
  APP_NAME, CREATED_AT, DOC_ID, DOC_ID_2, LABELS_EN, LABELS_VI, USER_AGENT, exportedPdf, makeSignaturePng, makeSpec, sha256Node
} from "./helpers/pdfEsignKit.mjs";
import { pdfLib } from "./helpers/pdfTestKit.mjs";

const noCanvas = !canRender && "no canvas binary on this platform";
const OPTIONS = { fonts: loadFont };
const A4 = [595.28, 841.89];
const NFC = (text) => text.normalize("NFC");
const footerOf = (labels, docId = DOC_ID) => labels.footer.replace("{appName}", APP_NAME).replace("{docId}", docId);
const count = (haystack, needle) => haystack.split(needle).length - 1;

const rejectsWithCode = (promise, code, params) => assert.rejects(promise, (error) => {
  assert.equal(error?.code, code, `expected ${code}, got ${error?.code}: ${error?.message}`);
  if (params) for (const [key, value] of Object.entries(params)) assert.equal(error.params[key], value, key);
  return true;
});

const b0 = await exportedPdf([
  { lines: [VIETNAMESE_SAMPLE, "Trang một"] },
  { lines: ["Trang hai, xoay một phần tư"], rotate: 90 },
  { lines: ["Page three"], size: [420, 300] }
]);
const b0Copy = b0.slice();
const spec = makeSpec(b0);
const first = await applyEsign(b0, spec, OPTIONS);
const firstText = await extractText(first.bytes);

// -----------------------------------------------------------------------------------------------------------
// the file
// -----------------------------------------------------------------------------------------------------------

test("one page more, the certificate page last, A4 and upright; the input is untouched; the report says what happened", async () => {
  assert.deepEqual(b0, b0Copy, "the input bytes were changed");
  const { report } = first;
  assert.equal(report.docId, DOC_ID);
  assert.equal(report.pagesBefore, 3);
  assert.equal(report.pagesAfter, 4);
  assert.equal(report.certificatePage, 3);
  assert.equal(report.footer, true);
  assert.equal(report.previousDocId, null);
  assert.equal(report.signaturesRemoved, 0);
  assert.deepEqual(report.warnings, []);
  assert.equal(report.bytes, first.bytes.length);
  await withPdf(first.bytes, async (doc) => {
    assert.equal(doc.numPages, 4);
    const last = await doc.getPage(4);
    assert.deepEqual(last.view.map((value) => Math.round(value * 100) / 100), [0, 0, ...A4]);
    assert.equal(last.rotate, 0);
    const original = await doc.getPage(2);
    assert.equal(original.rotate, 90, "the pages of the document keep their rotation");
  });
  const facts = await fileFacts(first.bytes, { allowStructTree: true });
  assert.deepEqual([facts.orphans, facts.audit, facts.revisions, facts.encrypted, facts.hasByteRange], [[], [], 1, false, false]);
});

test("bytes given as a view into a larger buffer give the same file", async () => {
  const backing = new Uint8Array(b0.length + 64).fill(0x25);
  backing.set(b0, 32);
  const view = backing.subarray(32, 32 + b0.length);
  const { bytes } = await applyEsign(view, spec, OPTIONS);
  assert.equal(sha256Node(bytes), sha256Node(first.bytes), "the same spec gives the same bytes");
  assert.ok(backing.subarray(0, 32).every((value) => value === 0x25), "nothing around the view was touched");
});

test("the marker: /ESignDocumentId of the document information, read back by readEsignMarker and through pdf.js", async () => {
  assert.equal(await readEsignMarker(first.bytes), DOC_ID);
  assert.equal(await readEsignMarker(b0), null);
  assert.equal(await readEsignMarker(new Uint8Array([1, 2, 3])), null);
  assert.equal(await readEsignMarker(null), null);
  const metadata = await withPdf(first.bytes, (doc) => doc.getMetadata());
  assert.equal(markerFromInfo(metadata), DOC_ID);
  assert.equal(metadata.info.Custom.get("ESignDocumentId"), DOC_ID, "pdf.js 6.5 reads the entry (info.Custom is a Map)");
  // the other entries of the document information are kept
  const plain = await loadPlain(first.bytes);
  const info = plain.context.lookup(plain.context.trailerInfo.Info);
  assert.ok(info.get(pdfLib.PDFName.of("Producer")), "Producer stays");
  // a marker that is not an ID is no marker
  const forged = await loadPlain(first.bytes);
  forged.context.lookup(forged.context.trailerInfo.Info).set(pdfLib.PDFName.of("ESignDocumentId"), pdfLib.PDFString.of("doc-not-an-id"));
  assert.equal(await readEsignMarker(await forged.save()), null);
});

test("the editor opens the e-signed file for editing again (engine/export inspectSource)", async () => {
  const facts = await inspectSource(first.bytes, { expectedPages: 4 });
  assert.equal(facts.pages, 4);
  assert.equal(facts.encrypted, false);
  assert.equal(facts.signatures, 0);
  assert.deepEqual(facts.warnings, []);
});

/** BaseFont names of the composite fonts of a file. */
async function type0Fonts(bytes) {
  const doc = await loadPlain(bytes);
  const names = [];
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    if (object instanceof pdfLib.PDFDict && object.get(pdfLib.PDFName.of("Subtype")) === pdfLib.PDFName.of("Type0")) names.push(object.get(pdfLib.PDFName.of("BaseFont")).decodeText());
  }
  return names;
}

test("the fonts are embedded as subsets, each face once", async () => {
  const before = new Set(await type0Fonts(b0));
  const names = (await type0Fonts(first.bytes)).filter((name) => !before.has(name));
  assert.equal(names.length, 6, names.join());
  for (const name of names) assert.match(name, /^[A-Z]{6}\+/, `${name} is a subset`);
  assert.equal(new Set(names.map((name) => name.slice(7))).size, names.length, "one font object per face");
  assert.deepEqual([...first.report.fontsEmbedded].sort(), ["arimo-bold", "arimo-italic", "arimo-regular", "be-vietnam-pro-bold", "cousine-bold", "cousine-regular"]);
});

test("a page tree that hands /Rotate, a CropBox and resources down to its pages does not turn or crop the certificate page", async () => {
  // the input is a hand-written file (not an export), as the original bytes of an untouched document would be
  const raw = rawPdf([
    { num: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
    { num: 2, body: "<< /Type /Pages /Kids [4 0 R] /Count 1 /Rotate 90 /MediaBox [0 0 300 200] /CropBox [20 10 280 190] /Resources << /Font << /F1 3 0 R >> >> >>" },
    { num: 3, body: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>" },
    { num: 4, body: "<< /Type /Page /Parent 2 0 R /Contents 5 0 R >>" },
    { num: 5, body: streamBody("", "BT /F1 12 Tf 40 100 Td (Inherited page) Tj ET") }
  ]);
  const { bytes, report } = await applyEsign(raw, makeSpec(raw, { box: { pageIndex: 0, frame: { x: 150, y: 60, w: 60, h: 30, rot: 90 }, png: makeSignaturePng(120, 60) } }), OPTIONS);
  assert.equal(report.pagesAfter, 2);
  await withPdf(bytes, async (doc) => {
    const first = await doc.getPage(1);
    assert.equal(first.rotate, 90, "the page of the document keeps what it inherits");
    const last = await doc.getPage(2);
    assert.equal(last.rotate, 0);
    assert.deepEqual(last.view.map((value) => Math.round(value * 100) / 100), [0, 0, ...A4]);
  });
  const pages = await extractText(bytes);
  assert.ok(pages[0].includes("Inherited page") && pages[0].includes(NFC(footerOf(LABELS_EN))));
  assert.ok(squash(pages[1]).includes(DOC_ID));
  assert.equal((await inspectSource(bytes)).pages, 2);
});

// -----------------------------------------------------------------------------------------------------------
// what is printed
// -----------------------------------------------------------------------------------------------------------

/** Everything the certificate page must show for a spec, as the reader extracts it. */
function expectedValues(given, labels, pages, { boxPage = 1 } = {}) {
  const certificate = given.certificate;
  return [
    APP_NAME, labels.title, labels.sectionDocument, labels.documentId, DOC_ID, labels.fileName, given.fileName, labels.pageCount, String(pages),
    labels.fingerprint, certificate.originalSha256, labels.sectionSigner, labels.signerName, given.signerName, labels.signerEmail, certificate.signerEmail,
    labels.ipAddress, certificate.ip, labels.signedAt, "2026-12-02 18:46:05 (UTC+07:00)", "2026-12-02 11:46:05 UTC", labels.browser,
    labels.browserOn.replace("{browser}", "Chrome 142").replace("{system}", "Windows"), labels.method, labels.methodType, labels.boxPage,
    labels.boxPageValue.replace("{page}", String(boxPage)).replace("{pages}", String(pages)), labels.signature, labels.consent, labels.verifyHeading,
    labels.verifyInEditor.replace("{appName}", APP_NAME).replace("{docId}", DOC_ID), labels.disclaimer
  ];
}

test("the certificate page holds every value as real text (English labels)", () => {
  const page = squash(firstText[3]);
  for (const value of expectedValues(spec, LABELS_EN, 3)) assert.ok(page.includes(squash(NFC(value))), `missing on the certificate page: ${value}`);
  assert.ok(page.includes(squash(`${spec.certificate.signerEmail} ${LABELS_EN.emailVerified}`)), "the email is marked as verified");
  assert.ok(page.includes(squash(LABELS_EN.verifyOnline.replace("{url}", spec.certificate.verifyUrl))), "the address of the server is printed");
  assert.ok(!page.includes("Mozilla"), "the raw user agent is not printed");
  assert.ok(!page.includes(squash(LABELS_EN.follows)), "no previous certificate");
});

test("in Vietnamese: every value, Vietnamese labels with all their marks, and not one English word of the engine", async () => {
  const given = makeSpec(b0, { labels: LABELS_VI, signerName: "Trần Thị Bích Ngọc", certificate: { emailVerified: false, method: "draw" } });
  const { bytes } = await applyEsign(b0, given, OPTIONS);
  const pages = await extractText(bytes);
  const page = squash(pages[3]);
  const values = expectedValues(given, LABELS_VI, 3).filter((value) => value !== LABELS_VI.methodType);
  for (const value of [...values, LABELS_VI.methodDraw]) assert.ok(page.includes(squash(NFC(value))), `missing: ${value}`);
  assert.ok(!page.includes(squash(LABELS_VI.emailVerified)), "an email that is not verified is not called verified");
  for (const english of ["Certificate", "Signer", "Signed at", "Document ID", "Browser", "verified", "Page 1"]) assert.ok(!pages[3].includes(english), `English on the Vietnamese page: ${english}`);
  assert.ok(pages[0].includes(NFC(footerOf(LABELS_VI))), "the foot line in Vietnamese");
});

test("the foot line is on every page of the document and not on the certificate page; with footer: false there is none", async () => {
  const line = NFC(footerOf(LABELS_EN));
  for (let index = 0; index < 3; index += 1) assert.equal(count(firstText[index], line), 1, `page ${index + 1}: ${firstText[index]}`);
  assert.equal(count(firstText[3], line), 0, "not on the certificate page");
  const { bytes, report } = await applyEsign(b0, makeSpec(b0, { footer: false }), OPTIONS);
  assert.equal(report.footer, false);
  const pages = await extractText(bytes);
  for (const text of pages) assert.ok(!text.includes(line));
  assert.ok(squash(pages[3]).includes(DOC_ID), "the ID is still on the certificate page");
});

test("the foot line on a small page is smaller, and wraps, but stays on the page", async () => {
  const small = await exportedPdf([{ lines: ["x"], size: [110, 70], fontSize: 6 }]);
  const given = makeSpec(small, { box: { pageIndex: 0, frame: { x: 80, y: 40, w: 40, h: 15, rot: 0 }, png: makeSignaturePng(80, 30) } });
  const { bytes } = await applyEsign(small, given, OPTIONS);
  const [text] = await extractText(bytes);
  assert.ok(squash(text).includes(squash(footerOf(LABELS_EN))), text);
  await withPdf(bytes, async (doc) => {
    const items = (await pageItems(await doc.getPage(1))).filter((item) => !item.str.startsWith("x"));
    assert.ok(items.length >= 2, "wrapped onto two lines at least");
    for (const item of items) {
      assert.ok(item.box[0] >= 0 && item.box[2] <= 110 + 0.01, `${item.str}: ${item.box}`);
      assert.ok(item.box[1] >= 0 && item.box[3] <= 70, `${item.str}: ${item.box}`);
      assert.ok(Math.abs(item.transform[0]) >= 4 - 0.01, "at least 4 pt");
    }
  });
});

// -----------------------------------------------------------------------------------------------------------
// a second e-signing
// -----------------------------------------------------------------------------------------------------------

test("a second e-signing adds a second certificate page, prints no second foot line, names the first ID; the marker names the new one", async () => {
  const b1 = first.bytes;
  for (const previous of [DOC_ID, null]) {
    const given = makeSpec(b1, { certificate: { docId: DOC_ID_2, previousDocId: previous, previousSha256: previous ? sha256Node(b1) : null, verifyUrl: null }, signerName: "Lê Văn Bình" });
    const { bytes, report } = await applyEsign(b1, given, OPTIONS);
    assert.equal(report.previousDocId, DOC_ID, "the file's own marker counts when the flow did not name it");
    assert.equal(report.footer, false);
    assert.equal(report.pagesBefore, 4);
    assert.equal(report.pagesAfter, 5);
    const pages = await extractText(bytes);
    assert.equal(pages.length, 5);
    for (let index = 0; index < 3; index += 1) {
      assert.equal(count(pages[index], NFC(footerOf(LABELS_EN))), 1, `page ${index + 1}: the first foot line, once`);
      assert.ok(!pages[index].includes(DOC_ID_2), `page ${index + 1}: no second foot line`);
    }
    assert.ok(squash(pages[3]).includes(DOC_ID) && !pages[3].includes(DOC_ID_2), "the first certificate page is unchanged");
    const second = squash(pages[4]);
    for (const value of [DOC_ID_2, LABELS_EN.follows, DOC_ID, "Lê Văn Bình", "4"]) assert.ok(second.includes(squash(value)), `second certificate: ${value}`);
    assert.ok(!second.includes(squash(LABELS_EN.verifyOnline.split("{url}")[0])), "no verifyUrl: the line is not printed");
    assert.equal(await readEsignMarker(bytes), DOC_ID_2);
  }
  // a certificate that follows another ID than the file carries is refused
  const wrong = makeSpec(b1, { certificate: { docId: DOC_ID_2, previousDocId: "DOC-22222-33333-44444-55555" } });
  await rejectsWithCode(applyEsign(b1, wrong, OPTIONS), "ESIGN_SPEC_INVALID", { field: "certificate.previousDocId" });
});

test("a file edited after e-signing (with the marker the export keeps, and without one): the certificate names what the flow says it follows", async () => {
  // CHANGED in the round-2 fix pass ON PURPOSE (review of round 2, "The edited copy of the shown signed file ... loses
  // the marker"): this test asserted that the export drops the marker ("the export writes the document information
  // anew"), which left a copy that looks e-signed without a word from the editor's check. The export now keeps it
  // (tests/pdfEsignEngineMarkerCarry.test.mjs); a copy without it (document properties removed) is tested as before.
  const reexported = await exportedPdf(null, { source: first.bytes });
  assert.equal(await readEsignMarker(reexported), DOC_ID, "the export keeps the marker of an e-signed source");
  const stripped = await exportedPdf(null, { source: first.bytes, info: { title: "", author: "", subject: "", keywords: "", creator: "" } });
  assert.equal(await readEsignMarker(stripped), null, "removing the document properties drops it");
  for (const edited of [reexported, stripped]) {
    const given = makeSpec(edited, { certificate: { docId: DOC_ID_2, previousDocId: DOC_ID } });
    const { bytes, report } = await applyEsign(edited, given, OPTIONS);
    assert.equal(report.previousDocId, DOC_ID);
    assert.equal(report.footer, false);
    const pages = await extractText(bytes);
    assert.ok(squash(pages[4]).includes(squash(`${LABELS_EN.follows}${DOC_ID}`)));
    assert.equal(await readEsignMarker(bytes), DOC_ID_2, "the new signing's marker replaces the old one");
  }
});

// -----------------------------------------------------------------------------------------------------------
// long values: nothing cut off, nothing in the margins
// -----------------------------------------------------------------------------------------------------------

const LONG_NAME = "Nguyễn Thị Ngọc Huyền Trần Lê Phạm Hoàng Võ Đặng Bùi Đỗ Hồ Ngô Dương Lý Ẫ Ễ Ỗ Ữ Ỹ Ậ Ệ Ộ Ợ Ự Ỵ Ắ Ằ Ẳ Ẵ Ặ Ấ Ầ Ẩ Ẫ Ế Ề Ể Ễ Ệ Ố".slice(0, 120);
const LONG_EMAIL = `very.long.address.${"m".repeat(120)}`.slice(0, 98) + "@sub.example-domain.vn";
const LONG_FILE = `Hợp_đồng-dịch.vụ_${"x".repeat(60)} ${"Bản cuối cùng đã ký duyệt ".repeat(5)}${"y".repeat(60)}`.slice(0, 196) + ".pdf";
const IPV6 = "2001:0db8:85a3:0000:0000:8a2e:0370:7334";

/** Non-white pixels in the band of `margin` points along each edge of a rendered page. */
function marginInk(image, scale, margin) {
  const band = Math.floor(margin * scale);
  let ink = 0;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      if (x >= band && x < image.width - band && y >= band && y < image.height - band) continue;
      const offset = (y * image.width + x) * 4;
      if (image.data[offset] < 245 || image.data[offset + 1] < 245 || image.data[offset + 2] < 245) ink += 1;
    }
  }
  return ink;
}

/** Every text item of the certificate page lies at least `margin` points inside the page. */
async function textInside(bytes, pageNumber, margin) {
  await withPdf(bytes, async (doc) => {
    const page = await doc.getPage(pageNumber);
    for (const item of await pageItems(page)) {
      const [x0, y0, x1, y1] = item.box;
      assert.ok(x0 >= margin - 0.5 && y0 >= margin - 0.5 && x1 <= A4[0] - margin + 0.5 && y1 <= A4[1] - margin + 0.5, `${item.str} at ${item.box.map((v) => v.toFixed(1))}`);
    }
  });
}

test("long values wrap: a name and an email of 120 characters, a file name of 200, stacked marks, IPv6, no verifyUrl; nothing is cut off", async () => {
  assert.equal([...LONG_NAME].length, 120);
  assert.equal(LONG_EMAIL.length, 120);
  assert.equal([...LONG_FILE].length, 200);
  const given = makeSpec(b0, { labels: LABELS_VI, signerName: LONG_NAME, fileName: LONG_FILE, certificate: { signerEmail: LONG_EMAIL, ip: IPV6, verifyUrl: null } });
  const { bytes } = await applyEsign(b0, given, OPTIONS);
  const pages = await extractText(bytes);
  const page = squash(pages[3]);
  for (const value of [LONG_NAME, LONG_EMAIL, LONG_FILE, IPV6, DOC_ID, given.certificate.originalSha256]) assert.ok(page.includes(squash(NFC(value))), `cut off: ${value}`);
  assert.ok(!page.includes(squash(LABELS_VI.verifyOnline.split("{url}")[0])), "no verifyUrl, no line");
  await textInside(bytes, 4, CERTIFICATE_MARGINS.left - 8);
});

test("long values: no ink in the 48 pt margins of the certificate page", { skip: noCanvas }, async () => {
  const given = makeSpec(b0, { labels: LABELS_VI, signerName: LONG_NAME, fileName: LONG_FILE, certificate: { signerEmail: LONG_EMAIL, ip: IPV6, verifyUrl: null } });
  const { bytes } = await applyEsign(b0, given, OPTIONS);
  const pages = await renderAll(bytes, { scale: 1 });
  const certificate = pages[3];
  assert.equal(marginInk(certificate, 1, 48), 0, "ink within 48 pt of an edge");
  assert.ok(marginInk(certificate, 1, 300) > 1000, "the page is not empty");
});

test("every limit of applyEsign at once still fits on one page, with no ink in the margins", async () => {
  const wide = (length) => "W".repeat(length);
  const given = makeSpec(b0, {
    labels: LABELS_VI,
    signerName: "Ẫ".repeat(ESIGN_LIMITS.signerName),
    fileName: `${wide(ESIGN_LIMITS.fileName - 4)}.pdf`,
    appName: wide(ESIGN_LIMITS.appName),
    certificate: {
      signerEmail: `${"w".repeat(ESIGN_LIMITS.signerEmail - 12)}@example.com`,
      ip: "f".repeat(ESIGN_LIMITS.ip),
      verifyUrl: `https://example.com/${"W".repeat(ESIGN_LIMITS.verifyUrl - 20)}`,
      previousDocId: DOC_ID_2,
      userAgent: USER_AGENT
    }
  });
  const { bytes } = await applyEsign(b0, given, OPTIONS);
  const pages = await extractText(bytes);
  assert.equal(pages.length, 4);
  const page = squash(pages[3]);
  for (const value of [given.signerName, given.fileName, given.certificate.signerEmail, given.certificate.ip, given.certificate.verifyUrl, DOC_ID_2]) {
    assert.ok(page.includes(squash(NFC(value))), `cut off: ${value.slice(0, 40)}`);
  }
  await textInside(bytes, 4, 48);
  if (canRender) assert.equal(marginInk((await renderAll(bytes, { scale: 1 }))[3], 1, 48), 0);
});

test("characters no bundled font has are printed as U+FFFD and reported, the signing goes on", async () => {
  const given = makeSpec(b0, { signerName: `Lý 李小龍 ${String.fromCodePoint(0x1f600)}`, fileName: "báo cáo 报告.pdf" });
  const { bytes, report } = await applyEsign(b0, given, OPTIONS);
  const warnings = Object.fromEntries(report.warnings.filter((entry) => entry.code === "ESIGN_TEXT_SUBSTITUTED").map((entry) => [entry.params.field, entry.params.characters]));
  assert.deepEqual([...warnings.signerName].sort(), ["李", "小", "龍", String.fromCodePoint(0x1f600)].sort());
  assert.deepEqual([...warnings.fileName].sort(), ["报", "告"].sort());
  const pages = await extractText(bytes);
  assert.ok(pages[3].includes(`Lý ${String.fromCharCode(0xfffd).repeat(3)}`), pages[3]);
});

// -----------------------------------------------------------------------------------------------------------
// digital signatures of the input
// -----------------------------------------------------------------------------------------------------------

test("an input with a digital signature: the signature is not kept, and the report says so", async () => {
  const signer = await createSelfSigned({ commonName: "Nguyễn Văn An", keyType: "P-256", years: 2, now: new Date("2026-11-20T00:00:00Z") });
  const plain = await makeTextPdf([{ lines: ["Hợp đồng đã ký số"] }]);
  const { bytes: signed } = await signPdf(plain, { signer, signingTime: new Date("2026-11-20T03:00:00Z") });
  assert.equal(detectSignatures(signed).count, 1);
  const { bytes, report } = await applyEsign(signed, makeSpec(signed), OPTIONS);
  assert.equal(report.signaturesRemoved, 1);
  assert.deepEqual(report.warnings.find((entry) => entry.code === "EXPORT_SOURCE_SIGNED"), { code: "EXPORT_SOURCE_SIGNED", params: { source: null, signatures: 1 } });
  assert.equal(detectSignatures(bytes).count, 0);
  const facts = await fileFacts(bytes, { allowStructTree: true });
  assert.equal(facts.hasByteRange, false);
  assert.equal(facts.revisions, 1);
  assert.equal((await inspectSource(bytes)).signatures, 0);
});

// -----------------------------------------------------------------------------------------------------------
// errors
// -----------------------------------------------------------------------------------------------------------

test("the server's record must be about these bytes: another fingerprint stops everything", async () => {
  const other = makeSpec(b0, { certificate: { originalSha256: sha256Node(new Uint8Array([1])) } });
  await rejectsWithCode(applyEsign(b0, other, OPTIONS), "ESIGN_FINGERPRINT_MISMATCH");
  const upper = makeSpec(b0, { certificate: { originalSha256: sha256Node(b0).toUpperCase() } });
  assert.equal((await applyEsign(b0, upper, OPTIONS)).report.pagesAfter, 4, "upper-case hex is the same fingerprint");
});

test("a spec that is not usable is refused before any work, naming the field", async () => {
  const cases = [
    [{ certificate: { docId: "DOC-1" } }, "certificate.docId"],
    [{ certificate: { createdAt: "yesterday" } }, "certificate.createdAt"],
    [{ certificate: { ip: 7 } }, "certificate.ip"],
    [{ certificate: { ip: "f".repeat(65) } }, "certificate.ip"],
    [{ certificate: { signerEmail: 5 } }, "certificate.signerEmail"],
    [{ certificate: { signerEmail: "" } }, "certificate.signerEmail"],
    [{ certificate: { method: "pen" } }, "certificate.method"],
    [{ certificate: { originalSha256: "abc" } }, "certificate.originalSha256"],
    [{ certificate: { previousDocId: "nope" } }, "certificate.previousDocId"],
    [{ signerName: " " }, "signerName"],
    [{ signerName: "A".repeat(121) }, "signerName"],
    [{ fileName: "" }, "fileName"],
    [{ appName: null }, "appName"],
    [{ footer: "yes" }, "footer"],
    [{ box: { pageIndex: 0, frame: { x: 1, y: 1, w: 0, h: 10, rot: 0 }, png: makeSignaturePng(10, 10) } }, "box.frame"],
    [{ box: { pageIndex: -1, frame: { x: 1, y: 1, w: 10, h: 10, rot: 0 }, png: makeSignaturePng(10, 10) } }, "box.pageIndex"],
    [{ box: { pageIndex: 0, frame: { x: 1, y: 1, w: 10, h: 10, rot: 0 }, png: new Uint8Array([1, 2, 3]) } }, "box.png"],
    [{ picture: { png: makeSignaturePng(10, 10), width: 0, height: 10 } }, "picture.width"],
    [{ picture: { png: "png", width: 10, height: 10 } }, "picture.png"],
    [{ utcOffsetMinutes: 2000 }, "utcOffsetMinutes"],
    [{ utcOffsetMinutes: 7.5 }, "utcOffsetMinutes"]
  ];
  for (const [overrides, field] of cases) await rejectsWithCode(applyEsign(b0, makeSpec(b0, overrides), OPTIONS), "ESIGN_SPEC_INVALID", { field });
  await rejectsWithCode(applyEsign(b0, null, OPTIONS), "ESIGN_SPEC_INVALID", { field: "spec" });
  await rejectsWithCode(applyEsign(new Uint8Array(0), spec, OPTIONS), "ESIGN_SPEC_INVALID", { field: "bytes" });
  await rejectsWithCode(applyEsign(b0, makeSpec(b0, { labels: { ...LABELS_EN, consent: "" } }), OPTIONS), "ESIGN_LABEL_MISSING", { key: "consent" });
  // a page the document does not have is known only after loading
  const far = makeSpec(b0, { box: { pageIndex: 3, frame: { x: 10, y: 10, w: 10, h: 10, rot: 0 }, png: makeSignaturePng(10, 10) } });
  await rejectsWithCode(applyEsign(b0, far, OPTIONS), "ESIGN_SPEC_INVALID", { field: "box.pageIndex" });
});

test("a document the writer cannot open, no fonts, a cancel", async () => {
  const garbage = new TextEncoder().encode("%PDF-1.7\nthis is not a PDF at all\n%%EOF\n");
  await rejectsWithCode(applyEsign(garbage, makeSpec(garbage), OPTIONS), "ESIGN_DOCUMENT_UNREADABLE");
  await rejectsWithCode(applyEsign(b0, spec, {}), "EXPORT_FONT_UNAVAILABLE");
  await rejectsWithCode(applyEsign(b0, spec, { fonts: async () => new Uint8Array([1, 2, 3]) }), "EXPORT_FONT_UNAVAILABLE");
  const controller = new AbortController();
  controller.abort();
  await rejectsWithCode(applyEsign(b0, spec, { ...OPTIONS, signal: controller.signal }), "CANCELLED");
});

test("what the server does not know is printed as unknown: no IP address (null), no user agent; a missing or odd email flag is not verified", async () => {
  const given = makeSpec(b0, { certificate: { ip: null, userAgent: null, emailVerified: 1 } });
  const { bytes } = await applyEsign(b0, given, OPTIONS);
  const page = squash((await extractText(bytes))[3]);
  assert.ok(page.includes(squash(`${LABELS_EN.ipAddress}${LABELS_EN.unknown}`)), "an unknown IP address says so");
  assert.ok(page.includes(squash(`${LABELS_EN.browser}${LABELS_EN.unknown}`)), "an unknown browser says so");
  assert.ok(!page.includes(squash(LABELS_EN.emailVerified)), "only true means verified");
  const absent = makeSpec(b0, { certificate: { emailVerified: undefined, ip: "" } });
  const second = squash((await extractText((await applyEsign(b0, absent, OPTIONS)).bytes))[3]);
  assert.ok(!second.includes(squash(LABELS_EN.emailVerified)));
  assert.ok(second.includes(squash(`${LABELS_EN.ipAddress}${LABELS_EN.unknown}`)));
});

test("the local form of the time follows utcOffsetMinutes; without it, the platform's time zone at that instant", async () => {
  const { bytes } = await applyEsign(b0, makeSpec(b0, { utcOffsetMinutes: -300, certificate: { userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0" } }), OPTIONS);
  const page = (await extractText(bytes))[3];
  assert.ok(page.includes("2026-12-02 06:46:05 (UTC-05:00)"), page);
  assert.ok(squash(page).includes(squash("Firefox 145 on Linux")), "the browser in short");
  const platform = makeSpec(b0);
  delete platform.utcOffsetMinutes;
  const local = (await extractText((await applyEsign(b0, platform, OPTIONS)).bytes))[3];
  const offset = -new Date(CREATED_AT).getTimezoneOffset();
  const sign = offset < 0 ? "-" : "+";
  const label = `UTC${sign}${String(Math.floor(Math.abs(offset) / 60)).padStart(2, "0")}:${String(Math.abs(offset) % 60).padStart(2, "0")}`;
  assert.ok(local.includes(label), `${label} in ${local}`);
});
