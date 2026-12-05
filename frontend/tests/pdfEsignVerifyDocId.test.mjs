// The document ID as the verification reads it (signing/esign/verify/docId.js): the pattern of the brief, a
// typed or pasted ID, the ID in the address; and, once the engine exists, the same pattern as the engine.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { DOC_ID_PATTERN, documentIdFromPath, isDocumentId, readDocumentId } from "../src/pages/pdfEditor/signing/esign/verify/docId.js";

const ID = "DOC-7K2QX-M9D4R-T3B8N-W5H6P";

test("the pattern of the brief", () => {
  assert.equal(String(DOC_ID_PATTERN), String(/^[A-Z]{2,6}(-[0-9A-HJKMNP-TV-Z]{5}){4}$/));
  assert.equal(isDocumentId(ID), true);
  assert.equal(isDocumentId("AB-00000-00000-00000-00000"), true);
  assert.equal(isDocumentId("ABCDEF-ZZZZZ-00000-00000-00000"), true);
  for (const bad of ["", "A-00000-00000-00000-00000", "ABCDEFG-00000-00000-00000-00000", "DOC-0000I-00000-00000-00000", "DOC-0000L-00000-00000-00000", "DOC-0000O-00000-00000-00000", "DOC-0000U-00000-00000-00000", "doc-00000-00000-00000-00000", "DOC-00000-00000-00000", "DOC-00000-00000-00000-00000-00000", " DOC-00000-00000-00000-00000", "DOC-00000-00000-00000-0000a", null, 7]) {
    assert.equal(isDocumentId(bad), false, String(bad));
  }
});

test("a typed or pasted ID is read the way a person means it", () => {
  assert.equal(readDocumentId(ID), ID);
  assert.equal(readDocumentId("  doc-7k2qx-m9d4r-t3b8n-w5h6p \n"), ID);
  // Crockford look-alikes inside the groups, never in the prefix
  assert.equal(readDocumentId("DOC-OOOOO-IIIII-LLLLL-00000"), "DOC-00000-11111-11111-00000");
  const enDash = String.fromCharCode(0x2013);
  const zeroWidth = String.fromCharCode(0x200b);
  assert.equal(readDocumentId(`DOC${enDash}7K2QX${enDash}M9D4R-T3B8N-W5H6P${zeroWidth}`), ID);
  assert.equal(readDocumentId("DOC 7K2QX"), null);
  assert.equal(readDocumentId("DOC-7K2QX-M9D4R-T3B8N-W5H6U"), null);
  assert.equal(readDocumentId("<script>-AAAAA-AAAAA-AAAAA-AAAAA"), null);
  assert.equal(readDocumentId("x".repeat(500)), null);
  assert.equal(readDocumentId(undefined), null);
});

test("the ID in the address", () => {
  assert.equal(documentIdFromPath(ID), ID);
  assert.equal(documentIdFromPath(encodeURIComponent(ID.toLowerCase())), ID);
  assert.equal(documentIdFromPath("%E0%A4%A"), null);
  assert.equal(documentIdFromPath("%3Cimg%20src%3Dx%3E"), null);
  assert.equal(documentIdFromPath(""), null);
  assert.equal(documentIdFromPath(undefined), null);
});

test("the same pattern as the engine (when engine/esign exists)", async (context) => {
  const url = new URL("../src/pages/pdfEditor/engine/esign/index.js", import.meta.url);
  if (!fs.existsSync(url)) {
    context.skip("engine/esign/index.js is not there yet");
    return;
  }
  const engine = await import(url.href);
  assert.equal(String(engine.DOC_ID_PATTERN), String(DOC_ID_PATTERN));
  for (const sample of [ID, "doc-7k2qx-m9d4r-t3b8n-w5h6p", "DOC-0000I-00000-00000-00000", ""]) assert.equal(engine.isDocumentId(sample), isDocumentId(sample), sample);
});
