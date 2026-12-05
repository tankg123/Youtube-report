// Fonts that pdf.js resolves AFTER getOperatorList() (review 2, browsers#1). In Firefox the FontFace of a
// standard font that is not embedded (Courier) often finishes loading after the operator list of its page has
// arrived; pdf.js puts the font into page.commonObjs only then. The glyph reading of the engine
// (pdfjsGlyphs.pageGlyphs) used to ask for the font at once, got nothing and left every glyph of that font out:
// the verification then saw text that was "lost" or "added", and a redaction turned its page into a picture, a
// replaced line ended "only covered". A reading must wait for the fonts of its page, and a font that does not
// come is an error with a code, never a reading with a silent gap.
import test from "node:test";
import assert from "node:assert/strict";
import { canRender, closePdf, openPdf, pdfjs } from "./helpers/pdfTestKit.mjs";
import { lateFontsDocument, lateFontsPage, makePdf, redactEnv, snap } from "./helpers/pdfRedactKit.mjs";
import { FONT_WAIT_MS, pageGlyphs } from "../src/pages/pdfEditor/engine/redact/pdfjsGlyphs.js";
import { VERIFY_DEFAULTS, snapshotPage } from "../src/pages/pdfEditor/engine/redact/verifyRedaction.js";
import { CODES, redactPdf } from "../src/pages/pdfEditor/engine/redact/index.js";
import { isPdfEditorError } from "../src/pages/pdfEditor/engine/errors.js";

const needCanvas = { skip: !canRender && "no canvas binary on this platform" };
// a line in Helvetica, the line of the probe in Courier (not embedded), a line in Times
const CONTENT = [
  "BT /F1 12 Tf 72 700 Td (Account number: 0123456789) Tj ET",
  "BT /F3 10 Tf 72 680 Td (fixed-width line 1: 0123456789 ABCDEF) Tj ET",
  "BT /F2 12 Tf 72 660 Td (Representative: Nguyen Van An) Tj ET"
].join("\n");
const ALL_TEXT = "Account number: 0123456789" + "fixed-width line 1: 0123456789 ABCDEF" + "Representative: Nguyen Van An";

async function readPage(bytes, { late = null, compact = false, fontWait } = {}) {
  const doc = await openPdf(bytes);
  try {
    const real = await doc.getPage(1);
    const page = late ? lateFontsPage(real, late) : real;
    return await pageGlyphs(page, pdfjs, { annotations: false, compact, ...(compact ? {} : { styles: {} }), ...(fontWait ? { fontWait } : {}) });
  } finally {
    await closePdf(doc);
  }
}

const textOf = (reading) => (reading.packed ? reading.packed.unicode.join("") : reading.glyphs.map((glyph) => glyph.unicode).join(""));

for (const compact of [false, true]) {
  test(`a reading waits for the fonts pdf.js resolves after the operator list (${compact ? "packed" : "glyph objects"})`, async () => {
    const { bytes } = await makePdf([{ content: CONTENT }]);
    const now = await readPage(bytes, { compact });
    assert.equal(textOf(now), ALL_TEXT, "fixture: every glyph is read when the fonts are there");
    for (const delay of [0, 25, 120]) {
      const late = await readPage(bytes, { compact, late: { delay } });
      assert.equal(textOf(late), textOf(now), `delay ${delay} ms: the same glyphs`);
      if (compact) assert.deepEqual([...late.packed.numbers], [...now.packed.numbers], `delay ${delay} ms: the same places`);
      else assert.deepEqual(late.glyphs.map((glyph) => glyph.origin), now.glyphs.map((glyph) => glyph.origin), `delay ${delay} ms: the same places`);
      assert.equal(late.signature, now.signature);
    }
  });
}

test("the snapshot of the verifier waits as well (text items and glyphs agree)", async () => {
  const { bytes } = await makePdf([{ content: CONTENT }]);
  const now = await snap(bytes);
  const doc = await openPdf(bytes);
  try {
    const late = await snapshotPage(lateFontsPage(await doc.getPage(1), { delay: 40 }), pdfjs);
    assert.equal(late.glyphs.length, now.glyphs.length);
    assert.equal(late.glyphs.map((glyph) => glyph.unicode).join(""), now.glyphs.map((glyph) => glyph.unicode).join(""));
  } finally {
    await closePdf(doc);
  }
});

test("a font that does not arrive ends the reading with REDACT_FONT_NOT_LOADED, not with a gap", async () => {
  assert.equal(FONT_WAIT_MS, 10000);
  assert.equal(VERIFY_DEFAULTS.fontWait, FONT_WAIT_MS);
  assert.deepEqual([...CODES.REDACT_FONT_NOT_LOADED], ["page"]);
  const { bytes } = await makePdf([{ content: "BT /F1 12 Tf 72 500 Td (a page in front) Tj ET" }, { content: CONTENT }]);
  const doc = await openPdf(bytes);
  try {
    for (const compact of [false, true]) {
      const started = Date.now();
      const page = lateFontsPage(await doc.getPage(2), { delay: Infinity });
      await assert.rejects(pageGlyphs(page, pdfjs, { annotations: false, compact, styles: {}, fontWait: 60 }), (error) => {
        assert.ok(isPdfEditorError(error), String(error?.stack || error));
        assert.equal(error.code, "REDACT_FONT_NOT_LOADED");
        assert.deepEqual(error.params, { page: 2 });
        return true;
      });
      assert.ok(Date.now() - started < 2000, "the wait is bounded by fontWait");
    }
    await assert.rejects(snapshotPage(lateFontsPage(await doc.getPage(2), { delay: Infinity }), pdfjs, { fontWait: 60 }), (error) => error.code === "REDACT_FONT_NOT_LOADED");
  } finally {
    await closePdf(doc);
  }
});

/** The env of the suites, with the fonts of the documents the engine opens resolving late (`which`: the opens concerned). */
function lateEnv(which, late = { delay: 30 }, extra = {}) {
  let opened = 0;
  return redactEnv({
    openPdf: async (bytes, options) => {
      const doc = await openPdf(bytes, options);
      return which(opened++) ? lateFontsDocument(doc, late) : doc;
    },
    ...extra
  });
}

test("late fonts in the input: a redaction stays precise (no picture of the page)", needCanvas, async () => {
  const { bytes } = await makePdf([{ content: CONTENT }]);
  const before = await snap(bytes);
  const at = before.glyphs.map((glyph) => glyph.unicode).join("").indexOf("0123456789");
  const glyphs = before.glyphs.slice(at, at + 10);
  const rect = [glyphs[0].quad[0] - 1, glyphs[0].quad[1] - 1, glyphs[9].quad[2] + 1, glyphs[0].quad[7] + 1];
  const reference = await redactPdf(bytes, [{ pageIndex: 0, rect, mode: "redact" }], redactEnv());
  assert.equal(reference.report.pages[0].path, "precise", "fixture: the line is removed precisely");
  for (const which of [(n) => n === 0, () => true]) {
    const { bytes: out, report } = await redactPdf(bytes, [{ pageIndex: 0, rect, mode: "redact" }], lateEnv(which));
    assert.equal(report.pages[0].path, "precise", JSON.stringify(report.pages[0].reasons));
    assert.deepEqual(report.pages[0].reasons, []);
    assert.deepEqual(report.targets.map((row) => row.outcome), ["precise"]);
    assert.equal(out.length, reference.bytes.length, "the same file as with fonts that are there at once");
  }
});

test("late fonts in the input: a replaced line is erased, not only covered", needCanvas, async () => {
  const { bytes } = await makePdf([{ content: CONTENT }]);
  const before = await snap(bytes);
  const text = before.glyphs.map((glyph) => glyph.unicode).join("");
  const at = text.indexOf("Representative");
  const end = at + "Representative: Nguyen Van An".length - 1;
  const rect = [before.glyphs[at].quad[0] - 1, before.glyphs[at].quad[1] - 1, before.glyphs[end].quad[2] + 1, before.glyphs[at].quad[7] + 1];
  for (const which of [(n) => n === 0, () => true]) {
    const { report } = await redactPdf(bytes, [{ pageIndex: 0, rect, mode: "erase" }], lateEnv(which));
    assert.deepEqual(report.targets.map((row) => row.outcome), ["precise"], JSON.stringify(report.targets));
  }
});

test("a font of the input that never arrives: the job ends with REDACT_FONT_NOT_LOADED, nothing is returned", async () => {
  const { bytes } = await makePdf([{ content: CONTENT }]);
  await assert.rejects(redactPdf(bytes, [{ pageIndex: 0, rect: [70, 695, 300, 715], mode: "redact" }], lateEnv((n) => n === 0, { delay: Infinity }, { verify: { fontWait: 60 } })), (error) => {
    assert.equal(error.code, "REDACT_FONT_NOT_LOADED");
    assert.deepEqual(error.params, { page: 1 });
    return true;
  });
});
