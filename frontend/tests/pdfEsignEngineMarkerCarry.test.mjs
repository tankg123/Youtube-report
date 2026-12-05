// The marker of an e-signed file through the editor's export (engine/export/export.js, docSettings.js writeInfo):
// a copy made from an e-signed file (an edit after the signing, BRIEF-ROUND2 D7; an extract, a combination) keeps
// the box, the foot line and the certificate page, which are page content; it keeps the marker as well, so that the
// check of the copy says "this file is not the file that was e-signed with this ID" instead of nothing.
// Review of round 2 ("The edited copy of the shown signed file ... loses the marker"): the export wrote a fresh
// document information dictionary and dropped /ESignDocumentId, and the editor showed no section and no banner for a
// file that looks e-signed.
import test from "node:test";
import assert from "node:assert/strict";
import { assembleDocument } from "../src/pages/pdfEditor/engine/export/index.js";
import { applyEsign } from "../src/pages/pdfEditor/engine/esign/index.js";
import { readEsignMarker } from "../src/pages/pdfEditor/engine/esign/marker.js";
import { pdfLib } from "../src/pages/pdfEditor/engine/lib.js";
import { findEsignMarkers } from "../src/pages/pdfEditor/signing/esign/verify/docId.js";
import { loadFont, withPdf } from "./helpers/pdfTestKit.mjs";
import { DOC_ID, EXPORT_NOW, exportedPdf, makeSpec } from "./helpers/pdfEsignKit.mjs";

/** The editor's export of `sources` (every page of each, in order), with the document information `info`. */
async function exported(sources, info = {}, options = {}) {
  const job = { sources: [], pages: [], objects: [], marks: [], assets: {}, info, fileName: "copy" };
  for (const [index, bytes] of sources.entries()) {
    const id = `s${index}`;
    const count = await withPdf(bytes, (doc) => doc.numPages);
    job.sources.push({ id, bytes, expectedPages: count });
    for (let page = 0; page < count; page += 1) {
      job.pages.push({ source: id, index: page, rotate: 0 });
      job.objects.push([]);
    }
  }
  return (await assembleDocument(job, { draw: false, now: EXPORT_NOW, idSeed: new Uint8Array(16).fill(7), ...options })).bytes;
}

test("round-2 review: a copy exported from an e-signed file keeps its marker; removing the document properties drops it", async () => {
  const b0 = await exportedPdf([{ lines: ["Hợp đồng"] }]);
  const signed = await applyEsign(b0, makeSpec(b0), { fonts: loadFont });
  assert.equal(await readEsignMarker(signed.bytes), DOC_ID);

  // Download after an edit (D7: the signed file became the working document): the marker stays
  const copy = await exported([signed.bytes]);
  assert.equal(await readEsignMarker(copy), DOC_ID, "the copy says which certificate it claims");
  assert.deepEqual((await findEsignMarkers(copy)).ids, [DOC_ID], "the look without the PDF library finds it too");
  assert.equal(await withPdf(copy, (doc) => doc.numPages), await withPdf(signed.bytes, (doc) => doc.numPages));
  // with properties the user set (an override of the five text keys): the marker is no such property and stays
  const titled = await exported([signed.bytes], { title: "Bản sửa", author: "", subject: "", keywords: "", creator: "" });
  assert.equal(await readEsignMarker(titled), DOC_ID);
  // "Remove document properties" (every key ""): nothing of the document information stays, the marker neither
  const stripped = await exported([signed.bytes], { title: "", author: "", subject: "", keywords: "", creator: "" });
  assert.equal(await readEsignMarker(stripped), null);

  // combined with a file that has none, in either order: the marker of the e-signed part
  const plain = await exportedPdf([{ lines: ["Phụ lục"] }]);
  assert.equal(await readEsignMarker(await exported([plain, signed.bytes])), DOC_ID);
  assert.equal(await readEsignMarker(await exported([signed.bytes, plain])), DOC_ID);
  // a file without a marker gets none
  assert.equal(await readEsignMarker(await exported([plain])), null);

  // E-sign's own build of the document it signs (B0) is told not to keep it: the engine counts a marker of B0 as
  // the certificate the new signing follows, and only the flow decides that (it tells the server; with two e-signed
  // files combined it names none, and a copy that carried the first one would print "Follows" what the server's
  // record does not hold)
  assert.equal(await readEsignMarker(await exported([signed.bytes], {}, { keepEsignMarker: false })), null);
  assert.equal(await readEsignMarker(await exported([signed.bytes], {}, { keepEsignMarker: true })), DOC_ID);
});

test("round-2 review: only a well-formed document ID is carried, as a literal string", async () => {
  const doc = await pdfLib.PDFDocument.create();
  doc.addPage([200, 200]);
  doc.setTitle("x");
  doc.getInfoDict().set(pdfLib.PDFName.of("ESignDocumentId"), pdfLib.PDFString.of("DOC-11111-22222-33333-4444I"));
  const malformed = await doc.save({ useObjectStreams: false });
  assert.equal(await readEsignMarker(await exported([malformed])), null, "a malformed value is not copied");
  doc.getInfoDict().set(pdfLib.PDFName.of("ESignDocumentId"), pdfLib.PDFHexString.fromText(DOC_ID));
  const hex = await doc.save({ useObjectStreams: false });
  const copy = await exported([hex]);
  assert.equal(await readEsignMarker(copy), DOC_ID, "a text string of another form is read and written as a literal");
});
