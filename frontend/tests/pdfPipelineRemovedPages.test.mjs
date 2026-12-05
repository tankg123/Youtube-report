// Data of a removed page that a kept page still reaches (review 2, privacy#5). Two pages share ONE resource
// dictionary that lists the pictures of both (as FPDF-style producers write it), and the content of page 1
// ends with a stray "}" that viewers ignore but no tokenizer reads to the end: the export engine cannot prove
// which names page 1 uses, keeps the dictionary whole, and the picture of the deleted page 2 travels with it.
// The engine says so for certain (certain: true, the pages in pageIndexes), the review offers "Convert these
// pages to images", and the build that follows turns page 1 into a picture without any mark: the picture of
// page 2 leaves the file and the warning is gone.
import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { buildOutput } from "../src/pages/pdfEditor/engine/pipeline/index.js";
import { applyRemedies, appliedFromOptions, describeReview, reviewFindings, summarizeReport } from "../src/pages/pdfEditor/ui/outputReport.js";
import { canRender, squash } from "./helpers/pdfTestKit.mjs";
import { findOrphans, found } from "./helpers/pdfRedactKit.mjs";
import { fixedOptions, makeJob, pipelineEnv, sourceOf } from "./helpers/pdfPipelineKit.mjs";
import { extractText } from "./helpers/pdfTestKit.mjs";

const needCanvas = { skip: !canRender && "no canvas binary on this platform" };
const describeWarning = (warning) => `<${warning.code}${warning.params?.certain ? " certain" : ""}>`;

/** The file of the review, written byte for byte; `secretPixels` = the stored (compressed) picture of page 2. */
function sharedResourcesPdf({ strayBrace = true } = {}) {
  const objects = [];
  const add = (body) => objects.push(body) && objects.length;
  const pixels = (fn) => {
    const out = Buffer.alloc(8 * 8 * 3);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) out.set(fn(x, y), (y * 8 + x) * 3);
    return out;
  };
  const green = zlib.deflateSync(pixels(() => [20, 160, 60]));
  const secretPixels = zlib.deflateSync(pixels((x, y) => ((x + y) % 2 ? [200, 10, 10] : [10, 10, 200])));
  const stream = (dict, data) => Buffer.concat([Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`), data, Buffer.from("\nendstream")]);
  const catalog = add(null);
  const pages = add(null);
  const font = add(Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"));
  const image = "/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode";
  const im1 = add(stream(image, green));
  const im2 = add(stream(image, secretPixels));
  const resources = add(Buffer.from(`<< /Font << /F1 ${font} 0 R >> /XObject << /Im1 ${im1} 0 R /Im2 ${im2} 0 R >> >>`));
  const c1 = add(stream("", Buffer.from(`BT /F1 18 Tf 72 760 Td (PAGE-ONE-KEEP-4411) Tj ET\nq 120 0 0 120 72 560 cm /Im1 Do Q\n${strayBrace ? "}\n" : ""}`)));
  const c2 = add(stream("", Buffer.from("BT /F1 18 Tf 72 760 Td (PAGE-TWO-SECRET-8812) Tj ET\nq 120 0 0 120 72 560 cm /Im2 Do Q\n")));
  const p1 = add(Buffer.from(`<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 595 842] /Resources ${resources} 0 R /Contents ${c1} 0 R >>`));
  const p2 = add(Buffer.from(`<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 595 842] /Resources ${resources} 0 R /Contents ${c2} 0 R >>`));
  objects[catalog - 1] = Buffer.from(`<< /Type /Catalog /Pages ${pages} 0 R >>`);
  objects[pages - 1] = Buffer.from(`<< /Type /Pages /Kids [${p1} 0 R ${p2} 0 R] /Count 2 >>`);
  const parts = [Buffer.from("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n", "latin1")];
  const offsets = [];
  let length = parts[0].length;
  objects.forEach((body, index) => {
    const chunk = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), body, Buffer.from("\nendobj\n")]);
    offsets.push(length);
    parts.push(chunk);
    length += chunk.length;
  });
  const xref = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`, ...offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)].join("");
  parts.push(Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${length}\n%%EOF\n`));
  return { bytes: new Uint8Array(Buffer.concat(parts)), secretPixels };
}

const holds = (bytes, needle) => Buffer.from(bytes).includes(needle);
const pruned = (report) => report.warnings.filter((warning) => warning.code === "EXPORT_RESOURCES_NOT_PRUNED");

test("a deleted page whose picture a kept page still reaches: told for certain, and converting the kept page removes it", needCanvas, async () => {
  const { bytes: source, secretPixels } = sharedResourcesPdf();
  const job = makeJob({ sources: [sourceOf("s", source, 2)], pages: [{ source: "s", index: 0, rotate: 0 }] });
  const first = await buildOutput(job, pipelineEnv(), fixedOptions());
  assert.deepEqual(pruned(first.report).map((warning) => warning.params), [{ source: "s", pages: 1, pageIndexes: [0], certain: true }]);
  assert.ok(holds(first.bytes, secretPixels), "the fixture: the picture of the deleted page came along");
  assert.equal(first.report.redaction, null, "no marks: nothing was redacted");

  // the review: certain, with the remedy of converting the kept page (the pdf.js folder is there)
  const summary = summarizeReport(first.report);
  const findings = reviewFindings(summary, { applied: appliedFromOptions({}), rasterAvailable: true });
  assert.deepEqual(findings.items.map((item) => [item.kind, item.remedy, item.pageIndexes, item.convertNumbers]), [["removedPages", "convertKeptPages", [0], [1]]]);
  const texts = describeReview(findings, "download", describeWarning);
  assert.deepEqual([texts.items[0].text, texts.items[0].choice], ["<EXPORT_RESOURCES_NOT_PRUNED certain>", "Convert these pages to images: 1"]);
  // not offered where pages cannot become pictures in this visit
  assert.equal(reviewFindings(summary, { rasterAvailable: false }).items[0].remedy, null);

  // the next build: page 1 becomes a picture, without any mark
  const next = applyRemedies(["convertKeptPages"], findings, { info: undefined, pipeline: {}, applied: appliedFromOptions({}) });
  assert.deepEqual([next.pipeline.rasterPages, next.applied.convertPages], [[0], [0]]);
  const second = await buildOutput(job, pipelineEnv(), fixedOptions(next.pipeline));
  assert.deepEqual(pruned(second.report), [], "nothing of the deleted page is reached any more");
  assert.equal(holds(second.bytes, secretPixels), false, "the picture of the deleted page left the file");
  assert.equal(found(second.bytes, "PAGE-TWO-SECRET-8812"), false);
  assert.deepEqual(await findOrphans(second.bytes), []);
  assert.equal(second.report.usedRedaction, false);
  assert.deepEqual(second.report.redaction.pages.map((page) => [page.pageIndex, page.path, page.reasons.map((reason) => reason.code), page.areas]), [[0, "raster", ["REDACT_RASTER_FORCED"], 0]]);
  assert.ok(second.report.warnings.some((warning) => warning.code === "PIPELINE_PAGES_RASTERIZED_ON_REQUEST"));
  // the kept page keeps its text as the invisible layer of the picture
  assert.ok(squash((await extractText(second.bytes))[0]).includes("PAGE-ONE-KEEP-4411"));
  const after = reviewFindings(summarizeReport(second.report), { applied: next.applied });
  assert.equal(after.needed, false, "nothing is left to ask about");
});

test("the same file with a readable page 1: the dictionary is pruned, nothing is told, nothing is converted", async () => {
  const { bytes: source, secretPixels } = sharedResourcesPdf({ strayBrace: false });
  const job = makeJob({ sources: [sourceOf("s", source, 2)], pages: [{ source: "s", index: 0, rotate: 0 }] });
  const { bytes, report } = await buildOutput(job, pipelineEnv(), fixedOptions());
  assert.deepEqual(pruned(report), []);
  assert.equal(holds(bytes, secretPixels), false);
  assert.equal(reviewFindings(summarizeReport(report)).needed, false);
});
