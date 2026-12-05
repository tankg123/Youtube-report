// Cancel while a reading waits for a font (review 3, code finding 4; round 4, M24). A reading of a page waits
// for the fonts pdf.js resolves late (pdfjsGlyphs.awaitFonts, up to env.verify.fontWait, 10 s in the product).
// That wait did not listen to the job's signal: a user who pressed Cancel waited the whole time and then got
// the failure dialog of REDACT_FONT_NOT_LOADED. The wait now ends at once when the signal aborts, and the job
// ends as a cancellation (CANCELLED, which the interface does not show).
import test from "node:test";
import assert from "node:assert/strict";
import { closePdf, openPdf, pdfjs } from "./helpers/pdfTestKit.mjs";
import { lateFontsDocument, lateFontsPage, makePdf, redactEnv } from "./helpers/pdfRedactKit.mjs";
import { pageGlyphs } from "../src/pages/pdfEditor/engine/redact/pdfjsGlyphs.js";
import { snapshotPage } from "../src/pages/pdfEditor/engine/redact/verifyRedaction.js";
import { redactPdf } from "../src/pages/pdfEditor/engine/redact/index.js";
import { CANCELLED, isPdfEditorError } from "../src/pages/pdfEditor/engine/errors.js";

const CONTENT = "BT /F1 12 Tf 72 700 Td (Account number: 0123456789) Tj ET";
const LONG_WAIT = 4000;
const isCode = (code) => (error) => isPdfEditorError(error) && error.code === code;

/** Runs `work` and returns how long it took to settle (ms) with what it threw. */
async function timed(work) {
  const started = Date.now();
  try {
    await work();
    return { ms: Date.now() - started, error: null };
  } catch (error) {
    return { ms: Date.now() - started, error };
  }
}

test("a reading that waits for a font that never comes ends at once with CANCELLED when its signal aborts", async () => {
  const { bytes } = await makePdf([{ content: CONTENT }]);
  const doc = await openPdf(bytes);
  try {
    for (const read of [
      (page, signal) => pageGlyphs(page, pdfjs, { annotations: false, styles: {}, fontWait: LONG_WAIT, signal }),
      (page, signal) => pageGlyphs(page, pdfjs, { annotations: false, compact: true, fontWait: LONG_WAIT, signal }),
      (page, signal) => snapshotPage(page, pdfjs, { annotations: false, fontWait: LONG_WAIT, signal })
    ]) {
      const page = lateFontsPage(await doc.getPage(1), { delay: Infinity });
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 50);
      const { ms, error } = await timed(() => read(page, controller.signal));
      assert.ok(isCode(CANCELLED)(error), `CANCELLED, not ${error?.code}`);
      assert.ok(ms < 1500, `ended after ${ms} ms, not after the wait of ${LONG_WAIT} ms`);
    }
    // a signal that was aborted before the wait began: no wait at all
    const controller = new AbortController();
    controller.abort();
    const page = lateFontsPage(await doc.getPage(1), { delay: Infinity });
    const { ms, error } = await timed(() => pageGlyphs(page, pdfjs, { annotations: false, styles: {}, fontWait: LONG_WAIT, signal: controller.signal }));
    assert.ok(isCode(CANCELLED)(error));
    assert.ok(ms < 1500, `${ms} ms`);
  } finally {
    await closePdf(doc);
  }
});

test("the signal changes nothing else: fonts that come are read, a font that does not come is REDACT_FONT_NOT_LOADED, and the listener is removed", async () => {
  const { bytes } = await makePdf([{ content: CONTENT }]);
  const doc = await openPdf(bytes);
  try {
    // a signal that counts its listeners
    let listening = 0;
    let added = 0;
    const signal = {
      aborted: false,
      addEventListener: (type) => {
        if (type === "abort") (listening++, added++);
      },
      removeEventListener: (type) => {
        if (type === "abort") listening--;
      }
    };
    const late = await pageGlyphs(lateFontsPage(await doc.getPage(1), { delay: 30 }), pdfjs, { annotations: false, styles: {}, signal });
    assert.equal(late.glyphs.map((glyph) => glyph.unicode).join(""), "Account number: 0123456789");
    assert.ok(added > 0, "the wait listened to the signal");
    assert.equal(listening, 0, "and stopped listening when the font came");
    const never = lateFontsPage(await doc.getPage(1), { delay: Infinity });
    const { error } = await timed(() => pageGlyphs(never, pdfjs, { annotations: false, styles: {}, fontWait: 60, signal }));
    assert.ok(isCode("REDACT_FONT_NOT_LOADED")(error), `REDACT_FONT_NOT_LOADED, not ${error?.code}`);
    assert.equal(listening, 0, "and when the wait ran out");
  } finally {
    await closePdf(doc);
  }
});

test("redactPdf: Cancel during the wait for a font ends the job as a cancellation, promptly (the reviewer's probe)", async () => {
  const { bytes } = await makePdf([{ content: CONTENT }]);
  const controller = new AbortController();
  const env = redactEnv({
    openPdf: async (input, options) => lateFontsDocument(await openPdf(input, options), { delay: Infinity }),
    verify: { fontWait: LONG_WAIT },
    signal: controller.signal
  });
  setTimeout(() => controller.abort(), 100);
  const { ms, error } = await timed(() => redactPdf(bytes, [{ pageIndex: 0, rect: [70, 695, 300, 715], mode: "redact" }], env));
  assert.ok(isCode(CANCELLED)(error), `CANCELLED, not ${error?.code}`);
  assert.ok(ms < 2000, `ended after ${ms} ms, not after the wait of ${LONG_WAIT} ms`);
});
