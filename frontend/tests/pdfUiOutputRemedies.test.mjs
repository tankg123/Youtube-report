// The remedies of review 2 through actions.buildOutput() (src/pages/pdfEditor/ui/actions.js) with the stand-ins of
// tests/helpers/pdfUiKit.mjs: text repeated in form fields, comments and link addresses (privacy#3, #4) and data of
// removed pages that kept pages still reach (privacy#5). The choice of the review dialog becomes an option of the
// next build; what the review shows of a place never travels in the props of a dialog as an enumerable property.
import test from "node:test";
import assert from "node:assert/strict";
import { sample } from "./helpers/pdfModelKit.mjs";
import { bytesOf } from "./helpers/pdfModelKit.mjs";
import { fileItem, flush, makeKernel } from "./helpers/pdfUiKit.mjs";

const first = (seed) => bytesOf(1, seed)[0];
const builds = (kernel) => kernel.pipeline.calls.filter(([name]) => name === "buildOutput").map(([, call]) => call);
const pagesOf = (kernel) => kernel.store.getState().pages;
const hidden = (target, samples) => Object.defineProperty(target, "samples", { value: samples, enumerable: false });

async function opened(plan) {
  const kernel = makeKernel({ files: { [first(1)]: { pages: [{}, {}, {}] } }, plan });
  await kernel.actions.openFiles([fileItem("hop-dong.pdf", 1)]);
  await flush();
  return kernel;
}

test("text repeated in a form field, a comment and a link address: the chosen remedies are the options of the next build", async () => {
  const kernel = await opened({
    report: (job, options) => {
      const targets = job.marks.map((mark, index) => ({ index, pageIndex: mark.pageIndex, mode: mark.mode, outcome: "precise", objectId: mark.objectId }));
      const elsewhere = [];
      // each place stays until its remedy is in force: the form until it is left out, the others until their pages are pictures
      if (options.keepForms !== false) elsewhere.push(hidden({ where: "form", count: 1 }, ["ZEBRA-7731-QUOKKA"]));
      if (!(options.rasterPages || []).includes(0)) elsewhere.push(hidden({ where: "annotation", count: 1, pageIndexes: [0] }, ["ZEBRA-7731-QUOKKA"]));
      if (!(options.rasterPages || []).includes(2)) elsewhere.push(hidden({ where: "link", count: 2, pageIndexes: [2] }, ["ZEBRA-7731-QUOKKA"]));
      return { usedRedaction: true, redaction: { pages: [{ pageIndex: 0, path: "precise", reasons: [], areas: 1, replacedLines: 0 }], targets, coveredObjectIds: [], elsewhere, fontsNotCleaned: [], rasterPagesNotApplied: [] } };
    }
  });
  kernel.store.addObjects([sample.redact(pagesOf(kernel)[0].id)]);
  const reviews = [];
  kernel.answer({
    export: { baseName: null, removeProperties: false, removeBookmarks: false },
    exportReview: (props) => {
      reviews.push(props.findings.items.map((item) => [item.id, item.remedy, item.pageIndexes ?? null]));
      // what the dialog may show is there for it, and only as a property that no copy or JSON of the props has
      assert.ok(props.findings.items.every((item) => item.samples?.[0] === "ZEBRA-7731-QUOKKA"));
      assert.equal(JSON.stringify(props).includes("ZEBRA"), false);
      return { remedies: props.findings.items.map((item) => item.remedy).filter(Boolean) };
    }
  });
  const result = await kernel.actions.download();
  assert.deepEqual(reviews, [[["elsewhere-form", "removeForms", null], ["elsewhere-annotation", "convertAnnotationPages", [0]], ["elsewhere-link", "convertLinkPages", [2]]]]);
  const [firstBuild, secondBuild] = builds(kernel);
  assert.deepEqual([firstBuild.options.keepForms, firstBuild.options.rasterPages], [undefined, undefined]);
  assert.deepEqual([secondBuild.options.keepForms, secondBuild.options.rasterPages], [false, [0, 2]]);
  assert.equal(result.fileName, "hop-dong-redacted.pdf");
  assert.equal(kernel.saved.length, 1, "one file, the second one");
});

test("data of removed pages that a kept page reaches: the kept page is converted in a build without marks", async () => {
  const kernel = await opened({
    report: (job, options) => {
      const converted = (options.rasterPages || []).includes(0);
      return {
        warnings: converted ? [] : [{ code: "EXPORT_RESOURCES_NOT_PRUNED", params: { source: "s", pages: 1, pageIndexes: [0], certain: true } }],
        redaction: converted ? { pages: [{ pageIndex: 0, path: "raster", reasons: [{ code: "REDACT_RASTER_FORCED", params: { page: 1 } }], areas: 0, replacedLines: 0 }], targets: [], coveredObjectIds: [], elsewhere: [], fontsNotCleaned: [], rasterPagesNotApplied: [] } : null
      };
    }
  });
  kernel.store.deletePages([pagesOf(kernel)[1].id]);
  const reviews = [];
  kernel.answer({
    exportReview: (props) => {
      reviews.push(props.findings.items.map((item) => [item.kind, item.remedy, item.convertNumbers]));
      return { remedies: ["convertKeptPages"] };
    }
  });
  const result = await kernel.actions.download();
  assert.deepEqual(reviews, [[["removedPages", "convertKeptPages", [1]]]]);
  assert.deepEqual(builds(kernel).map((call) => [call.job.marks.length, call.options.rasterPages]), [[0, undefined], [0, [0]]]);
  assert.equal(result.fileName, "hop-dong-edited.pdf", "no marks: the file is not called redacted");
  const report = kernel.ui.getState().dialogs.find((dialog) => dialog.id === "report");
  assert.deepEqual(report.props.summary.rows.map((row) => [row.pageNumber, row.path, row.onRequest]), [[1, "raster", true]]);
});

test("pages cannot become pictures in this visit: comments, links and the data of removed pages are told without a remedy", async () => {
  const kernel = makeKernel({
    files: { [first(1)]: { pages: [{}, {}] } },
    checkAssets: async () => ({ ok: false }),
    plan: {
      report: (job) => ({
        warnings: [{ code: "EXPORT_RESOURCES_NOT_PRUNED", params: { source: "s", pages: 1, pageIndexes: [0], certain: true } }],
        usedRedaction: true,
        redaction: {
          pages: [{ pageIndex: 0, path: "precise", reasons: [], areas: 1, replacedLines: 0 }],
          targets: job.marks.map((mark, index) => ({ index, pageIndex: mark.pageIndex, mode: mark.mode, outcome: "precise", objectId: mark.objectId })),
          coveredObjectIds: [],
          elsewhere: [hidden({ where: "annotation", count: 1, pageIndexes: [0] }, [])],
          fontsNotCleaned: [],
          rasterPagesNotApplied: []
        }
      })
    }
  });
  await kernel.actions.openFiles([fileItem("hop-dong.pdf", 1)]);
  await flush();
  kernel.store.addObjects([sample.redact(pagesOf(kernel)[0].id)]);
  let items = null;
  kernel.answer({
    export: { baseName: null, removeProperties: false, removeBookmarks: false },
    exportReview: (props) => {
      items = props.findings.items.map((item) => [item.kind, item.remedy]);
      return { deliver: true };
    }
  });
  await kernel.actions.download();
  assert.deepEqual(items, [["elsewhere", null], ["removedPages", null]]);
  assert.equal(builds(kernel)[0].options.allowRaster, false);
});
