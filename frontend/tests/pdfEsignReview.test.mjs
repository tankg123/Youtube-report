// E-sign: the findings of the three reviews of 2026-12-02 that a test without the kernel can show (the texts of
// the drawer, the certificate page and the verification views, the address scope of the IP, the date of the box,
// the names of output files, the document ID a file carries on the public page). Each test reproduced its
// finding on the tree as the reviews found it; tests/pdfEsignFlow.test.mjs has the ones that need the kernel.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { hasTranslation, translate } from "../src/i18n/index.js";
import * as facts from "../src/pages/pdfEditor/engine/esign/facts.js";
import { ESIGN_LABEL_KEYS } from "../src/pages/pdfEditor/engine/esign/labels.js";
import { applyEsign } from "../src/pages/pdfEditor/engine/esign/index.js";
import { boxLines } from "../src/pages/pdfEditor/signing/esign/esignBoxLayout.js";
import * as labelsModule from "../src/pages/pdfEditor/signing/esign/esignLabels.js";
import { STATUS } from "../src/pages/pdfEditor/signing/esign/verify/verifyState.js";
import * as verifyText from "../src/pages/pdfEditor/signing/esign/verify/verifyText.js";
import * as docIdModule from "../src/pages/pdfEditor/signing/esign/verify/docId.js";
import { outputBaseName, pdfFileName } from "../src/pages/pdfEditor/ui/fileNames.js";
import { loadFont } from "./helpers/pdfTestKit.mjs";
import { DOC_ID, DOC_ID_2, LABELS_EN, exportedPdf, makeSpec } from "./helpers/pdfEsignKit.mjs";

const read = (relative) => fs.readFileSync(new URL(relative, import.meta.url), "utf8");
const vi = (key, params) => translate(key, params, "vi");
const DICTIONARIES = ["../src/i18n/vi/pdfEditorEsign.js", "../src/i18n/vi/pdfEditorEsignVerify.js", "../src/i18n/vi/verifySignature.js"];
const certificate = {
  docId: "DOC-7K2QX-M9D4R-T3B8N-W5H6P",
  status: "completed",
  signerName: "Trần Thị Bích Ngọc",
  signerEmail: "ngoc@example.com",
  emailVerified: true,
  ip: "203.113.152.7",
  method: "type",
  signedPages: 3,
  previousDocId: null,
  createdAt: "2026-12-02T07:03:05.000Z",
  completedAt: "2026-12-02T07:03:07.000Z"
};

// ---- the chain of two signings (critical: verification claimed what only the signer's browser said) ----------

test("the certificate followed: worded as what the signer's browser reported, never as a fact proven about the file", () => {
  const following = { ...certificate, previousDocId: "DOC-11111-22222-33333-44444" };
  const yes = verifyText.previousSentence(following, { previousMatches: true });
  const no = verifyText.previousSentence(following, { previousMatches: false });
  assert.doesNotMatch(yes, /The file that was signed here is exactly/);
  assert.match(yes, /according to the signer/i);
  assert.match(yes, /started from exactly the file e-signed with that ID/);
  assert.match(no, /did not start from exactly/);
  for (const key of [yes, no]) {
    assert.ok(hasTranslation(key, "vi"), key);
    assert.doesNotMatch(vi(key), /Tệp được ký lần này đúng là/);
  }
});

// ---- how to verify: no address printed by default, and the editor needs an account ------------------------------

test("the result: one wording with the address the server gave, another without it; neither promises 'anyone'", () => {
  assert.equal(typeof labelsModule.resultVerifySentence, "function");
  const withUrl = labelsModule.resultVerifySentence({ verifyUrl: "https://sign.example.com/verify-signature/" + DOC_ID });
  const without = labelsModule.resultVerifySentence({ verifyUrl: null });
  assert.notEqual(withUrl, without);
  assert.doesNotMatch(without, /address printed|anyone/i, "no address is printed on the certificate");
  assert.match(without, /account/);
  for (const key of [withUrl, without]) assert.ok(hasTranslation(key, "vi"), key);
  assert.doesNotMatch(vi(without), /Bất kỳ ai|địa chỉ in trên/);
});

test("the certificate page says that the editor needs an account, and does not send a Vietnamese reader to 'Chữ ký số'", () => {
  const inEditor = labelsModule.ESIGN_LABELS.verifyInEditor;
  assert.match(inEditor, /account/);
  assert.doesNotMatch(vi(inEditor), /mục Chữ ký số/);
  assert.doesNotMatch(vi(labelsModule.resultVerifySentence({ verifyUrl: null })), /mục Chữ ký số/);
  assert.doesNotMatch(vi(labelsModule.resultVerifySentence({ verifyUrl: "https://x.example/v/" + DOC_ID })), /mục Chữ ký số/);
});

test("step 1 does not promise that anyone can check the file, and names everything that is recorded (also the browser)", () => {
  const source = read("../src/pages/pdfEditor/signing/esign/EsignSignerStep.jsx");
  assert.doesNotMatch(source, /so that anyone can check the file later/);
  const recorded = source.match(/t\("(Recorded on the server:[^"]+)"\)/)?.[1];
  assert.ok(recorded, "the sentence of what is recorded");
  assert.match(recorded, /browser/);
  assert.match(vi(recorded), /trình duyệt/);
});

// ---- the IP address the server saw: a local address says so -------------------------------------------------------

test("ipScope: loopback, private (LAN, link-local, unique-local, CGNAT) and public addresses", () => {
  assert.equal(typeof facts.ipScope, "function");
  for (const ip of ["::1", "127.0.0.1", "127.8.9.1"]) assert.equal(facts.ipScope(ip), "loopback", ip);
  for (const ip of ["10.0.0.5", "172.16.3.4", "172.31.0.1", "192.168.1.179", "169.254.0.9", "100.64.1.1", "fe80::1", "fd12::5", "fc00::1"]) assert.equal(facts.ipScope(ip), "private", ip);
  for (const ip of ["203.113.152.7", "8.8.8.8", "172.32.0.1", "2001:db8::1", "100.128.0.1"]) assert.equal(facts.ipScope(ip), "public", ip);
  for (const ip of [null, "", "unknown", 7]) assert.equal(facts.ipScope(ip), null, String(ip));
});

test("the panel and the public page say that a loopback or LAN address is local", () => {
  const rowOf = (ip) => verifyText.certificateFacts({ ...certificate, ip }).find((row) => row.key === "ip");
  assert.ok(rowOf("::1").note, "::1 is explained");
  // (round 2, D1, changed on purpose: "(same computer as the server)" is false behind a proxy on the same machine
  // whose header was not declared; the brief's label is true in both cases)
  assert.equal(rowOf("::1").note.key, "(the server's own local address)");
  assert.match(rowOf("192.168.1.20").note.key, /local network/);
  assert.equal(rowOf("203.113.152.7").note, undefined);
  for (const ip of ["::1", "192.168.1.20"]) assert.ok(hasTranslation(rowOf(ip).note.key, "vi"));
});

test("the certificate page prints the scope of a local address after it", async () => {
  assert.ok(ESIGN_LABEL_KEYS.includes("ipLoopback") && ESIGN_LABEL_KEYS.includes("ipPrivate"), "two labels for the scope");
  const b0 = await exportedPdf([{ lines: ["One page"] }]);
  const { extractText } = await import("./helpers/pdfTestKit.mjs");
  const spec = makeSpec(b0, { certificate: { ip: "::1" } });
  const { bytes } = await applyEsign(b0, spec, { fonts: loadFont });
  const text = (await extractText(bytes))[1].replace(/\s+/g, " ");
  assert.ok(text.includes(`::1 ${LABELS_EN.ipLoopback}`), text);
});

// ---- the public page: the ID of the last certificate -------------------------------------------------------------

test("the public page does not send the reader to the foot line for the ID (a file signed twice carries the first ID there)", () => {
  const source = read("../src/pages/VerifySignaturePage.jsx");
  assert.doesNotMatch(source, /The document ID is printed at the foot of the pages and on the certificate of signing\./);
  const hint = "Use the document ID on the last certificate of signing (the last page). A file e-signed more than once carries the first ID at the foot of its pages.";
  assert.ok(source.includes(hint));
  assert.ok(hasTranslation(hint, "vi"));
});

// ---- the panel and the public page: provenance, times, completedAt -------------------------------------------------

test("the facts: the name is the one the signer gave; no page count the signer's browser sent; the confirmation time is shown", () => {
  const rows = verifyText.certificateFacts(certificate, { offsetMinutes: 420 });
  const byKey = Object.fromEntries(rows.map((row) => [row.key, row]));
  assert.equal(byKey.signer.label, "Name given by the signer");
  assert.equal(byKey.pages, undefined, "signedPages is whatever the signer's browser sent");
  assert.ok(byKey.confirmedAt, "completedAt is shown: when the server confirmed the signed file");
  assert.equal(byKey.confirmedAt.value, "2026-12-02 07:03:07 UTC");
  for (const row of rows) assert.ok(hasTranslation(row.label, "vi"), row.label);
});

test("the times: UTC first (as the certificate prints it), the viewer's own time zone said to be the viewer's", () => {
  const row = verifyText.certificateFacts(certificate, { offsetMinutes: 420 }).find((entry) => entry.key === "signedAt");
  assert.equal(row.value, "2026-12-02 07:03:05 UTC");
  assert.equal(row.note.key, "{time} in your time zone");
  assert.equal(row.note.params.time, "2026-12-02 14:03:05 (UTC+07:00)");
  assert.ok(hasTranslation(row.note.key, "vi"));
});

test("a mismatch on the public page advises the ID of the last certificate", () => {
  assert.equal(typeof verifyText.mismatchAdvice, "string");
  assert.match(verifyText.mismatchAdvice, /last certificate of signing/);
  assert.ok(hasTranslation(verifyText.mismatchAdvice, "vi"));
  assert.ok(read("../src/pages/VerifySignaturePage.jsx").includes("mismatchAdvice"));
});

// ---- the public page: the document ID the file itself carries -------------------------------------------------------

test("scanEsignMarkers reads the document ID of an e-signed file without the PDF library (also inside object streams)", async () => {
  assert.equal(typeof docIdModule.scanEsignMarkers, "function");
  const b0 = await exportedPdf([{ lines: ["One page"] }]);
  const { bytes } = await applyEsign(b0, makeSpec(b0), { fonts: loadFont });
  assert.deepEqual(await docIdModule.scanEsignMarkers(bytes), [DOC_ID]);
  const again = await applyEsign(bytes, makeSpec(bytes, { certificate: { docId: DOC_ID_2, previousDocId: DOC_ID } }), { fonts: loadFont });
  assert.deepEqual(await docIdModule.scanEsignMarkers(again.bytes), [DOC_ID_2], "the marker names the last signing");
  assert.deepEqual(await docIdModule.scanEsignMarkers(b0), []);
  const plain = new TextEncoder().encode("%PDF-1.4\n1 0 obj << /ESignDocumentId (DOC-11111-22222-33333-44444) >> endobj\n%%EOF");
  assert.deepEqual(await docIdModule.scanEsignMarkers(plain), ["DOC-11111-22222-33333-44444"]);
  // the page compares the typed ID with it
  const page = read("../src/pages/VerifySignaturePage.jsx");
  assert.ok(page.includes("scanEsignMarkers"));
  const warning = "This file carries the document ID {fileId}, not the ID that was checked.";
  assert.ok(page.includes(warning));
  assert.ok(hasTranslation(warning, "vi"));
});

// ---- the box, the stages, the step texts ---------------------------------------------------------------------------

test("the date in the box is the unambiguous form of the certificate page, in both languages", () => {
  for (const language of ["en", "vi"]) {
    const lines = boxLines({ name: "An", signedAt: "2026-12-02T13:09:17.000Z", docId: DOC_ID, language });
    const date = lines.find((line) => line.key === "date").text;
    assert.match(date, /^2026-12-02 \d{2}:09:17 \(UTC[+-]\d{2}:\d{2}\)$/, `${language}: ${date}`);
  }
});

test("the stages of e-signing have a screen-reader label of their own ('ký điện tử', not 'ký số')", () => {
  const source = read("../src/pages/pdfEditor/signing/esign/EsignSignStep.jsx");
  assert.ok(source.includes('aria-label={t("Steps of e-signing")}'));
  assert.equal(vi("Steps of e-signing"), "Các bước ký điện tử");
});

test("step 4: the notes of an encrypted file and of a file that already carries a document ID exist in both languages", () => {
  // (round 2, D7: the sentences of the result about the document in the editor moved to esignLabels.js
  // resultDocumentSentence, which the step shows; the step's own notes stay in the step)
  const source = read("../src/pages/pdfEditor/signing/esign/EsignSignStep.jsx") + read("../src/pages/pdfEditor/signing/esign/esignLabels.js");
  for (const key of [
    "This file is protected with a password. The e-signed copy opens without one.",
    "The file already carries the document ID of its first signing at the foot of every page.",
    "The signed file that waits holds the document as it was when you pressed Sign and download. The changes you made since are not in it.",
    "The downloaded file holds the document as it was when you pressed Sign and download. The changes you made since are not in it and stay unsaved in the editor."
  ]) {
    assert.ok(source.includes(key), key);
    assert.ok(hasTranslation(key, "vi"), key);
  }
  assert.equal(labelsModule.resultDocumentSentence({ changedAfterPress: true }), "The downloaded file holds the document as it was when you pressed Sign and download. The changes you made since are not in it and stay unsaved in the editor.");
});

test("Vietnamese: natural wording, and ONE word for the fingerprint in the drawer, the certificate and the public page", () => {
  assert.doesNotMatch(vi("Tick the box to agree to sign electronically. Nothing is sent before that."), /Trước khi đó/);
  for (const file of DICTIONARIES) {
    const dictionary = read(file);
    for (const [, english, vietnamese] of dictionary.matchAll(/^\s*"([^"]*)":\s*\n?\s*"([^"]*)"/gm)) {
      if (!/fingerprint/i.test(english)) continue;
      assert.match(vietnamese, /mã băm/i, `${file}: ${english}`);
      assert.doesNotMatch(vietnamese, /dấu vân tay/i, `${file}: ${english}`);
    }
  }
});

test("the names of output files keep their suffix when the document name has 150 characters", () => {
  const long = "x".repeat(150);
  assert.ok(pdfFileName(outputBaseName({ fileName: long, purpose: "sign" })).endsWith("-signed.pdf"));
  assert.ok(pdfFileName(outputBaseName({ fileName: long, purpose: "download" })).endsWith("-edited.pdf"));
  assert.ok(pdfFileName(outputBaseName({ fileName: long, purpose: "extract", pageNumbers: [2, 3] })).endsWith("-pages-2-3.pdf"));
  assert.equal(pdfFileName(outputBaseName({ fileName: "contract", purpose: "sign" })), "contract-signed.pdf");
});

// ---- the engine: an email never ends a line with a hyphen; a box on no page ----------------------------------------

test("a long email wraps before a hyphen, never after it: no line ends with '-' (extractors drop such a hyphen)", async () => {
  const { createTextKit, faceChain } = await import("../src/pages/pdfEditor/engine/esign/textLayout.js");
  const { fontkit } = await import("./helpers/pdfTestKit.mjs");
  const fonts = new Map();
  for (const key of faceChain("arimo-regular")) fonts.set(key, fontkit.create(await loadFont(key)));
  const kit = createTextKit(fonts);
  const email = "phong-ban-giam-doc-khu-vuc-mien-nam.nguyen-van-a@cong-ty-co-phan-dich-vu.example.vn";
  for (const width of [80, 120, 160, 200, 240]) {
    const { layout } = kit.layoutText(email, { font: "arimo-regular", size: 10, lineHeight: 1.3 }, width);
    assert.equal(layout.lines.map((line) => line.text).join(""), email, `${width}: the address comes back whole`);
    for (const line of layout.lines.slice(0, -1)) assert.ok(!line.text.endsWith("-"), `${width}: "${line.text}" ends with a hyphen`);
  }
});

test("applyEsign refuses a signature box that lies entirely outside its page", async () => {
  const b0 = await exportedPdf([{ lines: ["One page"] }]);
  const far = makeSpec(b0, { box: { ...makeSpec(b0).box, frame: { x: -5000, y: -5000, w: 100, h: 40, rot: 0 } } });
  await assert.rejects(applyEsign(b0, far, { fonts: loadFont }), (error) => {
    assert.equal(error?.code, "ESIGN_SPEC_INVALID");
    assert.equal(error.params.field, "box.frame");
    return true;
  });
});

test("the screen texts of a match name the provenance of the facts", () => {
  assert.equal(typeof verifyText.PROVENANCE, "string");
  assert.match(verifyText.PROVENANCE, /given by the signer/);
  assert.ok(hasTranslation(verifyText.PROVENANCE, "vi"));
  for (const file of ["../src/pages/VerifySignaturePage.jsx", "../src/pages/pdfEditor/signing/esign/verify/EsignVerifySection.jsx"]) {
    assert.ok(read(file).includes("PROVENANCE"), file);
  }
  assert.equal(describeMatch().tone, "success");
});

const describeMatch = () => verifyText.describeAnswer({ status: STATUS.MATCH });
