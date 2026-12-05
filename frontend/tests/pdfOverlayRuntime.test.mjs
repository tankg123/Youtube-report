// The overlay runtime (src/pages/pdfEditor/overlay/runtime.js) and the text lines of the viewer: what it keeps
// for a page, and what it does not keep when the viewer could not answer yet (browsers#1, viewer part).
// The real stores, actions and runtime run against the stand-ins of tests/helpers/pdfUiKit.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { PdfEditorError } from "../src/pages/pdfEditor/engine/errors.js";
import { RUNTIME_MANIFEST, getRuntime } from "../src/pages/pdfEditor/overlay/runtime.js";
import { SIGNATURE_FIELD_ID } from "../src/pages/pdfEditor/tools/interaction.js";
import { bytesOf, sample } from "./helpers/pdfModelKit.mjs";
import { fileItem, flush, makeKernel } from "./helpers/pdfUiKit.mjs";

const first = (seed) => bytesOf(1, seed)[0];
const overlay = { id: "overlay", ...RUNTIME_MANIFEST };
const LINE = { text: "Người đại diện: Nguyễn Văn An", rect: [72, 700, 300, 716], angle: 0, baseline: [72, 704], fontSize: 12, font: { name: "Arimo-Regular", bold: false, italic: false } };

async function opened() {
  const kernel = makeKernel({ files: { [first(1)]: { pages: [{}, {}] } }, manifests: [overlay] });
  await kernel.actions.openFiles([fileItem("hop-dong.pdf", 1)]);
  await flush();
  return { kernel, runtime: getRuntime(kernel.editor), pageId: kernel.store.getState().pages[0].id };
}

test("text lines whose fonts were late are asked for again; the user is told why a line cannot be picked yet", async () => {
  const { kernel, runtime, pageId } = await opened();
  const answers = [() => Promise.reject(new PdfEditorError("VIEW_FONT_TIMEOUT", { font: "g_d0_f1" })), () => Promise.reject(new PdfEditorError("VIEW_FONT_TIMEOUT", { font: "g_d0_f1" })), () => Promise.resolve([LINE])];
  let asked = 0;
  kernel.viewer.getTextLines = () => {
    asked += 1;
    return answers.shift()();
  };
  assert.equal(runtime.linesNow(pageId), null, "being fetched");
  await flush();
  // (before the fix: the page counted as having no text at all, for as long as the document was open)
  assert.equal(runtime.linesNow(pageId), null, "not 'no lines': asked again");
  assert.equal(asked, 2);
  assert.deepEqual(kernel.ui.getState().toasts.map((toast) => [toast.tone, toast.message]), [["warning", "<VIEW_FONT_TIMEOUT>"]], "said once, in words");
  await flush();
  assert.equal(kernel.ui.getState().toasts.length, 1, "the same hint is not stacked while it shows");
  assert.equal(runtime.linesNow(pageId), null);
  await flush();
  assert.deepEqual(runtime.linesNow(pageId), [LINE], "the fonts came: the lines are there, and kept");
  assert.deepEqual(runtime.linesNow(pageId), [LINE]);
  assert.equal(asked, 3);
});

test("a selection on one page (or of no page) leaves the slices of the other pages as they were: they do not re-render (review of E-sign round 2)", async () => {
  // E-sign step 3 selects its box (the pseudo object of the signature rectangle, on no page of the document) and
  // step 4 lets it go: `single` (one object selected in all) was part of every page's slice, so every page overlay
  // of a 3000-page document re-rendered at each of these steps (1.1 to 1.7 s, 10000 pages: 11 to 16 s).
  const kernel = makeKernel({ files: { [first(2)]: { pages: [{}, {}, {}] } }, manifests: [overlay] });
  await kernel.actions.openFiles([fileItem("ba-trang.pdf", 2)]);
  await flush();
  const runtime = getRuntime(kernel.editor);
  const [p1, p2, p3] = kernel.store.getState().pages.map((page) => page.id);
  const slicesNow = () => [p1, p2, p3].map((pageId) => runtime.pageSlice(pageId));
  const before = slicesNow();
  kernel.ui.runInteraction({ type: "setSelection", ids: [SIGNATURE_FIELD_ID] });
  assert.equal(kernel.ui.getState().interaction.selection.length, 1);
  slicesNow().forEach((slice, index) => assert.equal(slice, before[index], `page ${index + 1}: the pseudo object is on no page`));
  kernel.ui.runInteraction({ type: "setSelection", ids: [] });
  slicesNow().forEach((slice, index) => assert.equal(slice, before[index], `page ${index + 1}, deselected`));
  // an object on page 1: only page 1 changes, and it shows the handles of the one selected object
  const [rect] = kernel.store.addObjects([sample.rect(p1)]);
  const plain = slicesNow();
  kernel.ui.runInteraction({ type: "setSelection", ids: [rect] });
  const selected = slicesNow();
  assert.notEqual(selected[0], plain[0]);
  assert.deepEqual([selected[0].selection, selected[0].single], [[rect], true]);
  assert.equal(selected[1], plain[1]);
  assert.equal(selected[2], plain[2]);
  // two objects selected on two pages: neither page shows handles (one object selected in all, as before)
  const [other] = kernel.store.addObjects([sample.rect(p2)]);
  kernel.ui.runInteraction({ type: "setSelection", ids: [rect, other] });
  const both = slicesNow();
  assert.deepEqual([both[0].single, both[1].single], [false, false]);
  assert.equal(both[2].selection.length, 0);
  assert.equal(both[2].single, false);
});

test("a page the viewer cannot read at all has no lines, and that is kept (no request per pointer move)", async () => {
  const { kernel, runtime, pageId } = await opened();
  let asked = 0;
  kernel.viewer.getTextLines = () => {
    asked += 1;
    return Promise.reject(new PdfEditorError("VIEW_SOURCE_MISSING", { sourceId: "x" }));
  };
  assert.equal(runtime.linesNow(pageId), null);
  await flush();
  assert.deepEqual(runtime.linesNow(pageId), []);
  assert.deepEqual(runtime.linesNow(pageId), []);
  assert.equal(asked, 1);
  assert.deepEqual(kernel.ui.getState().toasts, []);
});
