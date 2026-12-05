// What an e-signed file prints (signing/esign/esignLabels.js) and the signature box as ONE picture
// (esignBoxLayout.js), BRIEF-ESIGN 2.2 / 2.4 / 3.1: every label the engine prints has a sentence in both
// languages, the engine's own check of the labels accepts them, the lines of the box and where they go, and the
// box as a frame of engine/geometry.js (fieldGeometry.js fieldFrame).
import test from "node:test";
import assert from "node:assert/strict";
import { translate } from "../src/i18n/index.js";
import { ESIGN_LABEL_KEYS, checkLabels, fillLabel } from "../src/pages/pdfEditor/engine/esign/labels.js";
import { frameBounds, normalizeRect } from "../src/pages/pdfEditor/engine/geometry.js";
import { BOX_FONT_LIMITS, BOX_READABLE_SIZE, ESIGN_BOX_DEFAULT_SIZE, boxFit, boxLines, layoutEsignBox } from "../src/pages/pdfEditor/signing/esign/esignBoxLayout.js";
import { BOX_LABELS, ESIGN_LABELS, KNOWN_LABEL_KEYS, buildEsignLabels, checkLabelKeys } from "../src/pages/pdfEditor/signing/esign/esignLabels.js";
import { fieldFrame, fieldScreenBox, presetField } from "../src/pages/pdfEditor/signing/fieldGeometry.js";
import { pageScreen } from "../src/pages/pdfEditor/model/shapes.js";

const DOC_ID = "DOC-7K2QF-9XW3M-H4T8B-2NZ6D";
/** Text measured as half an em per character. */
const measure = (text, size) => [...String(text)].length * size * 0.5;

test("the flow has a sentence for every label the engine prints, and no sentence the engine does not print", () => {
  assert.deepEqual(checkLabelKeys(ESIGN_LABEL_KEYS), []);
  assert.deepEqual([...KNOWN_LABEL_KEYS].sort(), [...ESIGN_LABEL_KEYS].sort());
  assert.deepEqual(checkLabelKeys(["title", "nope"]), ["nope"]);
  assert.throws(() => buildEsignLabels({ keys: [...ESIGN_LABEL_KEYS, "nope"] }), (error) => error.missing?.[0] === "nope");
});

for (const language of ["en", "vi"]) {
  test(`the labels in ${language} pass the engine's own check: every key, no empty line, the placeholders it fills`, () => {
    const labels = buildEsignLabels({ keys: ESIGN_LABEL_KEYS, language });
    const checked = checkLabels(labels);
    for (const key of ESIGN_LABEL_KEYS) assert.ok(checked[key].trim(), key);
    // the engine fills the placeholders; nothing is left unfilled in what it prints
    const filled = fillLabel(checked, "footer", { appName: "ANS Network", docId: DOC_ID });
    assert.ok(filled.includes(DOC_ID));
    assert.ok(!/[{}]/.test(fillLabel(checked, "boxPageValue", { appName: "x", docId: DOC_ID, page: 2, pages: 5 })));
    assert.ok(!/[{}]/.test(fillLabel(checked, "verifyOnline", { appName: "x", docId: DOC_ID, url: "https://example.com/v/1" })));
    assert.ok(!/[{}]/.test(fillLabel(checked, "browserOn", { appName: "x", docId: DOC_ID, browser: "Chrome 142", system: "Windows" })));
    // NFC, as the engine wants it
    for (const value of Object.values(labels)) assert.equal(value, value.normalize("NFC"));
  });
}

test("the Vietnamese words are the owner's and the glossary's: Chứng chỉ ký, Mã tài liệu, Khung ký, never chứng thư số", () => {
  const vi = buildEsignLabels({ keys: ESIGN_LABEL_KEYS, language: "vi" });
  assert.equal(vi.title, "Chứng chỉ ký");
  assert.equal(vi.documentId, "Mã tài liệu");
  assert.equal(vi.signerEmail, "Email ký");
  assert.equal(vi.ipAddress, "IP máy ký");
  assert.equal(vi.sectionSigner, "Người ký");
  assert.equal(vi.signedAt, "Thời điểm ký");
  assert.equal(vi.boxPage, "Khung ký");
  assert.equal(vi.methodType, "Tạo tự động theo tên");
  assert.match(vi.disclaimer, /chữ ký số/i, "the honest line says what it is not");
  for (const [key, value] of Object.entries(vi)) {
    if (key === "disclaimer") continue;
    assert.ok(!/chứng thư số/i.test(value), `${key}: "chứng thư số" is the X.509 certificate`);
  }
  // in English the word "certificate" never stands alone for the certificate of signing
  const en = buildEsignLabels({ keys: ESIGN_LABEL_KEYS, language: "en" });
  assert.equal(en.title, "Certificate of signing");
  assert.equal(translate(BOX_LABELS.signedBy, { name: "An" }, "vi"), "Ký điện tử bởi An");
  assert.equal(translate(BOX_LABELS.documentIdPending, null, "vi"), "Mã tài liệu: được cấp khi ký");
  assert.equal(Object.keys(ESIGN_LABELS).length, ESIGN_LABEL_KEYS.length);
});

test("the lines of the box: who, when, which document; a placeholder before the signing", () => {
  const before = boxLines({ name: "  Nguyễn   Văn An ", language: "en" });
  assert.deepEqual(before.map((line) => line.key), ["name", "date", "id"]);
  assert.equal(before[0].text, "E-signed by Nguyễn Văn An");
  assert.equal(before[2].text, "Document ID: assigned at signing");
  const after = boxLines({ name: "Nguyễn Văn An", signedAt: "2026-12-02T07:03:05.000Z", docId: DOC_ID, language: "vi" });
  assert.equal(after[0].text, "Ký điện tử bởi Nguyễn Văn An");
  assert.equal(after[2].text, `Mã tài liệu: ${DOC_ID}`);
  // (review of 2026-12-02: the form of the certificate page in both languages; "12/02/2026" was read as 12 February)
  assert.match(after[1].text, /^2026-12-0[23] \d{2}:03:05 \(UTC[+-]\d{2}:\d{2}\)$/, "the server's time, as the certificate page writes it");
  // without a name the line is left out, never "E-signed by "
  assert.deepEqual(boxLines({ name: " ", docId: DOC_ID }).map((line) => line.key), ["date", "id"]);
});

test("the box with frame and details: the frame inside the box, the picture above the lines, every line on one row", () => {
  const [width, height] = ESIGN_BOX_DEFAULT_SIZE;
  const lines = boxLines({ name: "Nguyễn Văn An", docId: DOC_ID, signedAt: "2026-12-02T07:03:05.000Z", language: "en" });
  const plan = layoutEsignBox({ width, height, image: { width: 300, height: 100 }, details: true, lines, measure });
  assert.ok(plan.frame);
  assert.ok(plan.frame.x > 0 && plan.frame.x + plan.frame.w < width && plan.frame.y + plan.frame.h < height, "the stroke stays inside the box");
  assert.equal(plan.text.rows.length, 3);
  assert.equal(plan.text.clipped, false);
  assert.ok(plan.text.size >= BOX_READABLE_SIZE && plan.text.size <= BOX_FONT_LIMITS.max);
  const firstBaseline = plan.text.rows[0].y;
  assert.ok(plan.image.y + plan.image.h <= firstBaseline - plan.text.size * 0.8 + 1e-6, "the signature sits above the lines");
  for (const row of plan.text.rows) assert.ok(row.x >= 0 && row.x + row.width <= width + 1e-6, row.text);
  assert.ok(plan.image.x >= 0 && plan.image.x + plan.image.w <= width && plan.image.y >= 0);
  assert.equal(boxFit(plan), null);
});

test("the box without details: only the picture, no frame and no lines", () => {
  const plan = layoutEsignBox({ width: 200, height: 90, image: { width: 300, height: 100 }, details: false, lines: boxLines({ name: "An" }), measure });
  assert.equal(plan.frame, null);
  assert.equal(plan.text, null);
  assert.ok(plan.image.w > 150, "the picture takes the box");
});

test("a box too small for its lines: smaller text, then rows left out and named, never drawn outside", () => {
  const lines = boxLines({ name: "Nguyễn Thị Phương Thảo Hoàng Long", docId: DOC_ID, language: "vi" });
  const plan = layoutEsignBox({ width: 72, height: 36, image: { width: 300, height: 100 }, details: true, lines, measure });
  const fit = boxFit(plan);
  assert.ok(fit, "the step says so");
  assert.ok(fit.small || fit.dropped.length);
  const bottom = Math.max(...plan.text.rows.map((row) => row.y));
  assert.ok(bottom <= 36, "no row below the box");
  for (const row of plan.text.rows) assert.ok(row.x + row.width <= 72 + 1e-6);
});

test("the box as a frame of engine/geometry.js: upright for the reader, also on a turned page", () => {
  const page = (rotate, rotation = 0) => ({ id: "p1", kind: "pdf", sourceId: "s", sourceIndex: 0, view: [0, 0, 595.28, 841.89], baseRotation: rotate, userUnit: 1, rotation });
  for (const [rotate, rotation] of [[0, 0], [90, 0], [0, 90], [180, 0], [270, 90]]) {
    const one = page(rotate, rotation);
    const field = presetField(one, "bottomRight", ESIGN_BOX_DEFAULT_SIZE);
    const place = fieldFrame(field, [one]);
    assert.equal(place.pageIndex, 0);
    const box = fieldScreenBox(field, one);
    assert.equal(Math.round(place.frame.w), Math.round(box.width), `${rotate}/${rotation}: the width as the reader sees it`);
    assert.equal(Math.round(place.frame.h), Math.round(box.height));
    assert.equal(place.frame.rot, pageScreen(one).uprightRot, "a box that looks upright on screen");
    // the frame covers the rectangle of the field
    const bounds = frameBounds(place.frame);
    const rect = normalizeRect(field.rect);
    for (let index = 0; index < 4; index += 1) assert.ok(Math.abs(bounds[index] - rect[index]) < 1e-6, `${rotate}/${rotation} bound ${index}`);
  }
  assert.equal(fieldFrame({ pageId: "gone", rect: [0, 0, 10, 10] }, [page(0)]), null);
  assert.equal(fieldFrame(null, [page(0)]), null);
});
