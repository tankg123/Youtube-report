// engine/export: a page whose /Contents names an object the writer's parser could not read.
//
// The parser of the writing library keeps an object it cannot read as raw bytes. A content STREAM written that
// way travels into the export as it is and the page looks the same. But /Contents may also name the LIST of the
// streams of a page, and a list the parser could not read (one stray word in the array is enough, a viewer
// skips it) hides from the writer what the page draws: the copy kept the unread object as if it were one
// stream, and the page came out empty while the source check accepted the file. Such a source is refused now
// (EXPORT_SOURCE_DAMAGED: it can be read in the editor, not changed, exported or signed).
import test from "node:test";
import assert from "node:assert/strict";
import { assembleDocument, inspectSource } from "../src/pages/pdfEditor/engine/export/index.js";
import { isPdfEditorError } from "../src/pages/pdfEditor/engine/errors.js";
import { extractText } from "./helpers/pdfTestKit.mjs";
import { rawPdf, streamBody } from "./helpers/pdfExportFixtures.mjs";

const OPTIONS = { now: new Date(Date.UTC(2026, 10, 20, 2, 0, 0)), idSeed: new Uint8Array(16).fill(9) };
const content = (text, y, dictEntries = "") => streamBody(dictEntries, `BT /F1 14 Tf 20 ${y} Td (${text}) Tj ET`);
const jobOf = (bytes) => ({
  sources: [{ id: "s", bytes }],
  pages: [{ source: "s", index: 0, rotate: 0 }],
  objects: [[]], marks: [], assets: {}, info: {}, fileName: "content-list"
});
/** One page whose /Contents is `contents`; objects 15 and 16 are its two content streams, `more` comes on top. */
const onePage = (contents, more = [], first = content("First line", 100)) => rawPdf([
  { num: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
  { num: 2, body: "<< /Type /Pages /Kids [4 0 R] /Count 1 >>" },
  { num: 3, body: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>" },
  { num: 4, body: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contents} >>` },
  { num: 15, body: content("Second line", 60) },
  { num: 16, body: first },
  ...more
]);
const SHOWN = ["First line\nSecond line"];

async function expectDamaged(bytes, label) {
  for (const [what, run] of [["inspectSource", () => inspectSource(bytes, { source: "s" })], ["assembleDocument", () => assembleDocument(jobOf(bytes), OPTIONS)]]) {
    await assert.rejects(run, (error) => {
      assert.ok(isPdfEditorError(error), `${label}: ${what} throws a PdfEditorError, got ${error && error.stack}`);
      assert.equal(error.code, "EXPORT_SOURCE_DAMAGED", `${label}: ${what}: ${error.message}`);
      return true;
    }, `${label}: ${what}`);
  }
}
async function expectSameAsViewer(bytes, label, shown = SHOWN) {
  assert.deepEqual(await extractText(bytes), shown, `${label}: what the viewer shows of the source`);
  await inspectSource(bytes, { source: "s" });
  const { bytes: out } = await assembleDocument(jobOf(bytes), OPTIONS);
  assert.deepEqual(await extractText(out), shown, `${label}: the export shows what the viewer showed`);
}

test("content list: a page whose /Contents names a LIST the writer's parser could not read is refused, not exported as an empty page (round 6)", async () => {
  // (each of these arrays is read by the viewer: it skips the token it does not understand)
  const unread = {
    "a stray word in the array": "[ 16 0 R 15 0 R zz ]",
    "a number with a minus inside": "[ 16 0 R 15 0 R 1-5 ]",
    "a doubled sign": "[ 16 0 R 15 0 R --5 ]",
    // a list is no stream because the word "stream" stands behind it: the viewer takes the array and ignores the rest
    "a list with stream ... endstream behind it": "[ 16 0 R 15 0 R zz ] stream\nendstream",
    "a list, a comment, then stream ... endstream": "[ 16 0 R 15 0 R zz ]\n%x\nstream\nq Q\nendstream"
  };
  for (const [label, body] of Object.entries(unread)) {
    const bytes = onePage("20 0 R", [{ num: 20, body }]);
    assert.deepEqual(await extractText(bytes), SHOWN, `${label}: the viewer reads the list`);
    await expectDamaged(bytes, label);
  }
});

test("content list, the honest side: a list the parser reads, and a content STREAM it could not read, are exported as the viewer shows them", async () => {
  await expectSameAsViewer(onePage("20 0 R", [{ num: 20, body: "[ 16 0 R 15 0 R ]" }]), "an array object");
  await expectSameAsViewer(onePage("[ 16 0 R 15 0 R ]"), "a direct array");
  await expectSameAsViewer(onePage("16 0 R"), "one stream", ["First line"]);
  // a stream whose dictionary holds a token the parser refuses: the object travels as raw bytes, the page looks the same
  const odd = content("First line", 100, "/Mark --5");
  await expectSameAsViewer(onePage("[ 16 0 R 15 0 R ]", [], odd), "an unread stream inside a list");
  await expectSameAsViewer(onePage("16 0 R", [], odd), "an unread stream named directly", ["First line"]);
  // ... also with a comment in front of its dictionary, and with the word "stream" inside its data
  const data = "BT /F1 14 Tf 20 100 Td (First line) Tj ET\n% stream of words\n";
  const commented = Buffer.concat([Buffer.from(`% a comment\n<< /Mark --5 /Length ${data.length} >>\nstream\n`, "latin1"), Buffer.from(data, "latin1"), Buffer.from("\nendstream", "latin1")]);
  await expectSameAsViewer(onePage("16 0 R", [], commented), "an unread stream with a comment in front and the word in its data", ["First line"]);
});
