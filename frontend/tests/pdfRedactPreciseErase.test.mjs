// "Edit text" with pages that may not become pictures (review 2, code#8). The pipeline runs the redaction
// engine with path "precise" when the pdf.js folder check failed (allowRaster false). A replaced line whose
// precise removal passes the dry run but not the pdf.js verification of the candidate must end "cover-needed"
// (covered and reported, as always): it never needs a picture of its page, so it must not fail the export with
// PIPELINE_RASTER_UNAVAILABLE. Only a redaction that would really need a picture is refused.
// The verify-time failure is reached with a stand-in: the engine's own candidate is read by pdf.js as if it
// were the input (the erased glyphs are still "there"), which is what a remover that missed glyphs would give.
import test from "node:test";
import assert from "node:assert/strict";
import { canRender, closePdf, openPdf } from "./helpers/pdfTestKit.mjs";
import { boxOf, makePdf, redactEnv } from "./helpers/pdfRedactKit.mjs";
import { fixedOptions, makeJob, pipelineEnv, rejectsWith, sourceOf } from "./helpers/pdfPipelineKit.mjs";
import { redactPdf } from "../src/pages/pdfEditor/engine/redact/index.js";
import { buildOutput } from "../src/pages/pdfEditor/engine/pipeline/index.js";
import { isPdfEditorError } from "../src/pages/pdfEditor/engine/errors.js";

const needCanvas = { skip: !canRender && "no canvas binary on this platform" };
const CONTENT = "BT /F1 12 Tf 72 700 Td (Representative: Nguyen Van An) Tj ET BT /F1 12 Tf 72 650 Td (Account 0123456789 is closed) Tj ET";

/**
 * openPdf of the env: every byte array after the first one it is given (the engine's candidates, and what is
 * built from them) reads as the first: the removal never shows for pdf.js, round after round.
 */
function blindCandidate() {
  let first = null;
  return async (bytes, options) => {
    first ??= new Uint8Array(bytes);
    return openPdf(first, options);
  };
}

async function fixture() {
  const { bytes } = await makePdf([{ content: CONTENT }]);
  return { bytes, line: await boxOf(bytes, "Representative: Nguyen Van An", { pad: 1 }), account: await boxOf(bytes, "0123456789", { pad: 0.5 }) };
}

test("path precise: a replaced line that fails the verification of the candidate is covered, not refused", needCanvas, async () => {
  const { bytes, line } = await fixture();
  // control: the hybrid path drops the erase target ("cover-needed") and returns the input as it was
  const hybrid = await redactPdf(bytes, [{ pageIndex: 0, rect: line, mode: "erase" }], redactEnv({ openPdf: blindCandidate() }));
  assert.deepEqual(hybrid.report.targets.map((row) => [row.outcome, row.reason?.code]), [["cover-needed", "REDACT_GLYPHS_REMAIN"]]);
  // precise: the same, because a cover never needs a picture of the page
  const precise = await redactPdf(bytes, [{ pageIndex: 0, rect: line, mode: "erase" }], redactEnv({ openPdf: blindCandidate(), path: "precise" }));
  assert.deepEqual(precise.report.targets.map((row) => [row.outcome, row.reason?.code]), [["cover-needed", "REDACT_GLYPHS_REMAIN"]]);
  assert.deepEqual(precise.report.pages.map((page) => [page.path, page.ok]), [["untouched", true]]);
  assert.equal(precise.report.rasterPages, 0);
});

test("path precise: a redaction that fails the verification is still refused, also beside a replaced line", needCanvas, async () => {
  const { bytes, line, account } = await fixture();
  for (const targets of [[{ pageIndex: 0, rect: account, mode: "redact" }], [{ pageIndex: 0, rect: line, mode: "erase" }, { pageIndex: 0, rect: account, mode: "redact" }]]) {
    await assert.rejects(redactPdf(bytes, targets, redactEnv({ openPdf: blindCandidate(), path: "precise" })), (error) => {
      assert.ok(isPdfEditorError(error));
      assert.deepEqual([error.code, error.params.check], ["REDACT_VERIFICATION_FAILED", "precise-only"]);
      return true;
    });
  }
});

test("the pipeline with allowRaster false: the line is covered and reported, the file is delivered", needCanvas, async () => {
  const { bytes, line, account } = await fixture();
  const job = makeJob({ sources: [sourceOf("s", bytes, 1)], pages: [{ source: "s", index: 0, rotate: 0 }], marks: [{ pageIndex: 0, rect: line, mode: "erase", cover: "#ffffff", objectId: "t1" }] });
  const { report } = await buildOutput(job, pipelineEnv({ openPdf: blindCandidate() }), fixedOptions({ allowRaster: false }));
  assert.deepEqual(report.redaction.targets.map((row) => [row.outcome, row.objectId]), [["cover-needed", "t1"]]);
  assert.deepEqual(report.redaction.coveredObjectIds, ["t1"]);
  assert.ok(report.warnings.some((warning) => warning.code === "PIPELINE_ERASE_COVERED"));
  // removing it for real would need a picture: that is what is refused
  await rejectsWith(buildOutput(job, pipelineEnv({ openPdf: blindCandidate() }), fixedOptions({ allowRaster: false, eraseFallback: "redact" })), "PIPELINE_RASTER_UNAVAILABLE", { page: 1 });
  // and a redaction that fails its verification as well
  const strict = makeJob({ ...job, marks: [{ pageIndex: 0, rect: account, mode: "redact", color: "#000000", objectId: "m1" }] });
  await rejectsWith(buildOutput(strict, pipelineEnv({ openPdf: blindCandidate() }), fixedOptions({ allowRaster: false })), "PIPELINE_RASTER_UNAVAILABLE", { page: 1 });
});

test("(the stand-in: whatever comes after the input reads as the input)", async () => {
  const open = blindCandidate();
  const { bytes } = await makePdf([{ content: CONTENT }]);
  const { bytes: other } = await makePdf([{ content: "BT /F1 12 Tf 72 700 Td (another file) Tj ET" }]);
  await closePdf(await open(bytes));
  const doc = await open(other);
  try {
    const text = (await (await doc.getPage(1)).getTextContent()).items.map((item) => item.str).join("");
    assert.ok(text.includes("Representative"));
  } finally {
    await closePdf(doc);
  }
});
