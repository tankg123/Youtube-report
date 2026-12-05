// code#2 / NOTES M3: a value typed into a field of the properties panel belongs to what the panel was showing
// when it was typed. The fields commit late (Enter, blur, the settle step of the kernel) and the selection can
// change before that: a click on another object selects it BEFORE the field loses the focus. The panel therefore
// hands the target it was rendered for to the commit (runtime.applyStyle(patch, target)).
// The real document store, UI store, actions and overlay runtime run against the stand-ins of pdfUiKit.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { RUNTIME_MANIFEST, getRuntime } from "../src/pages/pdfEditor/overlay/runtime.js";
import { NEW_ID } from "../src/pages/pdfEditor/tools/interaction.js";
import { bytesOf, sample } from "./helpers/pdfModelKit.mjs";
import { fileItem, flush, makeKernel } from "./helpers/pdfUiKit.mjs";

const first = (seed) => bytesOf(1, seed)[0];
const pagesOf = (kernel) => kernel.store.getState().pages;
const objectOf = (kernel, id) => kernel.store.getState().objects[id];
const overlay = { id: "overlay", ...RUNTIME_MANIFEST };

async function opened(options = {}) {
  const kernel = makeKernel({ files: { [first(1)]: { pages: [{}, {}] } }, ...options, manifests: [overlay] });
  await kernel.actions.openFiles([fileItem("hop-dong.pdf", 1)]);
  await flush();
  return { kernel, runtime: getRuntime(kernel.editor), pageId: pagesOf(kernel)[0].id };
}
const select = (kernel, ids) => kernel.ui.runInteraction({ type: "setSelection", ids });

/** What text/TextEditor.jsx is for the runtime: the element that holds the text, and the reports of its input. */
function typeInto(runtime, text) {
  runtime.setEditorHandle({ element: {}, getText: () => text, focus() {} });
  runtime.editorChanged(text, {});
}

async function openTextBox(kernel, runtime, text, { lock = false } = {}) {
  assert.equal(await kernel.actions.setTool("text", { lock }), true);
  const pageId = pagesOf(kernel)[0].id;
  kernel.ui.runInteraction({ type: "pointerdown", pageId, x: 120, y: 90, button: 0, pointerType: "mouse", target: { kind: "page" } });
  kernel.ui.runInteraction({ type: "pointerup", x: 120, y: 90 });
  assert.equal(kernel.ui.getState().interaction.editingId, NEW_ID);
  typeInto(runtime, text);
}

test("a value typed for object A reaches A when B is selected by the time it is committed", async () => {
  const { kernel, runtime, pageId } = await opened();
  const [a, b] = kernel.store.addObjects([sample.rect(pageId, { strokeWidth: 2, stroke: "#dc2626" }), sample.rect(pageId, { strokeWidth: 2, stroke: "#dc2626", frame: { x: 400, y: 500, w: 120, h: 80, rot: 0 } })]);

  // the panel shows A; the user types 9 into "Stroke width" and, without Enter, clicks B on the page:
  // the press selects B first, then the field loses the focus and commits
  select(kernel, [a]);
  const shown = runtime.styleTarget();
  assert.deepEqual([shown.source, shown.objects.map((object) => object.id)], ["selection", [a]]);
  select(kernel, [b]);
  await runtime.applyStyle({ strokeWidth: 9 }, shown);
  assert.equal(objectOf(kernel, a).strokeWidth, 9, "A, the object the field was showing");
  assert.equal(objectOf(kernel, b).strokeWidth, 2, "not B, the object that was clicked");

  // the same for a colour code, and for a selection of several objects
  select(kernel, [a]);
  const forColour = runtime.styleTarget();
  select(kernel, [b]);
  await runtime.applyStyle({ stroke: "#ff0000" }, forColour);
  assert.deepEqual([objectOf(kernel, a).stroke, objectOf(kernel, b).stroke], ["#ff0000", "#dc2626"]);
  const [c] = kernel.store.addObjects([sample.rect(pageId, { opacity: 1 })]);
  select(kernel, [a, b]);
  const both = runtime.styleTarget();
  select(kernel, [c]);
  await runtime.applyStyle({ opacity: 0.5 }, both);
  assert.deepEqual([objectOf(kernel, a).opacity, objectOf(kernel, b).opacity, objectOf(kernel, c).opacity], [0.5, 0.5, 1]);

  // nothing selected by then (a click on the empty page): still A
  select(kernel, [a]);
  const beforeDeselect = runtime.styleTarget();
  select(kernel, []);
  await runtime.applyStyle({ strokeWidth: 4 }, beforeDeselect);
  assert.equal(objectOf(kernel, a).strokeWidth, 4);

  // without a target the call means "what the panel shows now", as before (buttons, swatches, shortcuts)
  select(kernel, [b]);
  await runtime.applyStyle({ strokeWidth: 6 });
  assert.deepEqual([objectOf(kernel, a).strokeWidth, objectOf(kernel, b).strokeWidth], [4, 6]);
});

test("an object of the target that no longer exists takes its draft with it; the others still get the value", async () => {
  const { kernel, runtime, pageId } = await opened();
  const [a, b, c] = kernel.store.addObjects([sample.rect(pageId), sample.rect(pageId), sample.rect(pageId)]);
  select(kernel, [a, b]);
  const shown = runtime.styleTarget();
  kernel.store.deleteObjects([a]);
  select(kernel, [c]);
  assert.equal(await runtime.applyStyle({ strokeWidth: 7 }, shown), true);
  assert.deepEqual([objectOf(kernel, a), objectOf(kernel, b).strokeWidth, objectOf(kernel, c).strokeWidth], [undefined, 7, 2]);
  assert.deepEqual(kernel.ui.getState().toasts.filter((toast) => toast.tone === "error"), [], "nothing fails: the draft is dropped for what is gone");

  kernel.store.deleteObjects([b]);
  assert.equal(await runtime.applyStyle({ strokeWidth: 11 }, shown), false, "nothing of the target is left");
  assert.equal(objectOf(kernel, c).strokeWidth, 2, "and the value does not wander to the selection");
  assert.deepEqual(kernel.ui.getState().toasts.filter((toast) => toast.tone === "error"), []);
});

test("the settings of a tool: a value typed for the Rectangle tool does not become the default of the tool chosen next", async () => {
  const { kernel, runtime } = await opened();
  assert.equal(await kernel.actions.setTool("rect"), true);
  const shown = runtime.styleTarget();
  assert.deepEqual([shown.source, shown.kind], ["tool", "rect"]);
  assert.equal(await kernel.actions.setTool("ellipse"), true);
  await runtime.applyStyle({ strokeWidth: 5 }, shown);
  assert.equal(kernel.ui.getToolStyle("rect").strokeWidth, 5);
  assert.notEqual(kernel.ui.getToolStyle("ellipse").strokeWidth, 5);
});

test("the text box that is being typed: a value typed for it follows it into the document", async () => {
  // the box is still open when the field commits (Enter in the field, the settle step): the draft gets the value
  let { kernel, runtime } = await opened();
  await openTextBox(kernel, runtime, "Ghi chú");
  let shown = runtime.styleTarget();
  assert.equal(shown.source, "draft");
  await runtime.applyStyle({ size: 28 }, shown);
  assert.equal(runtime.bag().draft.size, 28);
  await kernel.actions.settleInput();
  const [box] = Object.values(kernel.store.getState().objects);
  assert.deepEqual([box.text, box.size], ["Ghi chú", 28]);

  // a press on the page ended the typing before the field lost the focus: the value goes to the box it became,
  // also with a locked Text tool (nothing is selected then, and the next box is not the one the field showed)
  ({ kernel, runtime } = await opened());
  await openTextBox(kernel, runtime, "Dòng một", { lock: true });
  shown = runtime.styleTarget();
  const pageId = pagesOf(kernel)[0].id;
  kernel.ui.runInteraction({ type: "pointerdown", pageId, x: 300, y: 300, button: 0, pointerType: "mouse", target: { kind: "page" }, empty: runtime.editingEmpty() });
  const [made] = Object.values(kernel.store.getState().objects);
  assert.equal(made.text, "Dòng một", "the press committed the box");
  await runtime.applyStyle({ size: 30 }, shown);
  assert.equal(objectOf(kernel, made.id).size, 30, "the box the field was showing");
  assert.notEqual(kernel.ui.getToolStyle("text").size, 30, "not the settings of the tool");

  // the same when the box still waits for its font: the value waits with it
  let release;
  const fonts = new Promise((resolve) => {
    release = resolve;
  });
  ({ kernel, runtime } = await opened({ fontsReady: () => false, ensureFonts: () => fonts }));
  await openTextBox(kernel, runtime, "chờ phông");
  shown = runtime.styleTarget();
  runtime.commitText();
  assert.equal(Object.keys(kernel.store.getState().objects).length, 0, "committed, not in the document yet");
  const applied = runtime.applyStyle({ color: "#2563eb" }, shown);
  release([]);
  await applied;
  await kernel.actions.settleInput();
  const [late] = Object.values(kernel.store.getState().objects);
  assert.deepEqual([late.text, late.color], ["chờ phông", "#2563eb"]);

  // a box that was given up takes the value with it
  ({ kernel, runtime } = await opened());
  await openTextBox(kernel, runtime, "");
  shown = runtime.styleTarget();
  runtime.commitText();
  assert.equal(await runtime.applyStyle({ size: 40 }, shown), false);
  assert.equal(Object.keys(kernel.store.getState().objects).length, 0);
});

test("an existing text box that is being retyped: the value typed for it stays with it after the typing ended", async () => {
  const { kernel, runtime, pageId } = await opened();
  const [id, other] = kernel.store.addObjects([sample.text(pageId, { size: 12 }), sample.text(pageId, { size: 12, frame: { x: 300, y: 300, w: 60, h: 14.4, rot: 0 } })]);
  select(kernel, [id]);
  kernel.ui.runInteraction({ type: "shortcut", id: "editObject", phase: "down" });
  typeInto(runtime, "Đã sửa");
  const shown = runtime.styleTarget();
  assert.deepEqual([shown.source, shown.objects[0].id], ["editing", id]);
  runtime.commitText();
  select(kernel, [other]);
  await runtime.applyStyle({ size: 18 }, shown);
  assert.deepEqual([objectOf(kernel, id).size, objectOf(kernel, other).size], [18, 12]);
});
