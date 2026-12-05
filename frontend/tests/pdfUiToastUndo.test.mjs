// code#6 / NOTES M7: the Undo button of a toast undoes exactly the step the toast is about. Before the fix it
// called the plain undo: after "Object deleted" and one more change, Undo took back that other change and the
// deleted object stayed gone. When the history moved on, the button refuses with the hint the page operations
// use (pages/pageOps.js). The real stores, actions and overlay runtime run against the stand-ins of pdfUiKit.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { createEditorStore } from "../src/pages/pdfEditor/model/store.js";
import { RUNTIME_MANIFEST, getRuntime } from "../src/pages/pdfEditor/overlay/runtime.js";
import { bytesOf, fakeMeasure, sample, sourceFacts } from "./helpers/pdfModelKit.mjs";
import { fileItem, flush, makeKernel } from "./helpers/pdfUiKit.mjs";

const first = (seed) => bytesOf(1, seed)[0];
const pagesOf = (kernel) => kernel.store.getState().pages;
const idsOf = (kernel) => Object.keys(kernel.store.getState().objects);
const toastsOf = (kernel) => kernel.ui.getState().toasts;
const HINT = "Other changes were made since. Use Undo (Ctrl+Z) to go back step by step.";
const overlay = { id: "overlay", ...RUNTIME_MANIFEST };

async function opened(options = {}) {
  const kernel = makeKernel({ files: { [first(1)]: { pages: [{}, {}] }, [first(2)]: { pages: [{}, {}, {}] } }, ...options, manifests: [overlay] });
  await kernel.actions.openFiles([fileItem("hop-dong.pdf", 1)]);
  await flush();
  return { kernel, runtime: getRuntime(kernel.editor), pageId: pagesOf(kernel)[0].id };
}
/** Presses the Undo button of the newest toast that has one. */
function pressUndo(kernel) {
  const toast = toastsOf(kernel).findLast((entry) => entry.undo);
  assert.ok(toast, "a toast with an Undo button is showing");
  kernel.ui.undoToast(toast.id);
  return toast;
}

test("the store names the change that was made last, and undoes exactly that one", () => {
  const store = createEditorStore({ measureText: fakeMeasure });
  store.reset((target) => {
    const id = target.addSource(sourceFacts([{}, {}]), bytesOf(64, 1), { name: "a.pdf" });
    target.insertPages(target.pagesOfSource(id));
  });
  const pageId = store.getState().pages[0].id;
  assert.equal(store.undoStep(store.historyMark()), false, "nothing was changed yet: nothing to undo");

  const [a] = store.addObjects([sample.rect(pageId)]);
  store.deleteObjects([a]);
  const deleted = store.historyMark();
  const depth = store.getHistoryState().undoDepth;
  assert.equal(store.isLastStep(deleted), true);

  // another change: the mark no longer names the last step
  const [b] = store.addObjects([sample.ellipse(pageId)]);
  assert.equal(store.isLastStep(deleted), false);
  assert.equal(store.undoStep(deleted), false);
  assert.deepEqual(Object.keys(store.getState().objects), [b], "nothing was undone");

  // that change undone again: back at the step itself; redone: behind it again
  store.undo();
  assert.equal(store.isLastStep(deleted), true);
  store.redo();
  assert.equal(store.isLastStep(deleted), false);
  store.undo();
  // a change that only touches a registry (a picture nobody placed) is no step and does not move the mark
  store.addAsset({ mime: "image/png", width: 1, height: 1 }, bytesOf(8, 3));
  assert.equal(store.isLastStep(deleted), true);
  // a new download name is a step of its own (Undo takes it back): the mark waits behind it
  store.setFileName("khac");
  assert.equal(store.undoStep(deleted), false);
  assert.equal(store.getState().fileName, "khac");
  store.undo();
  assert.equal(store.undoStep(deleted), true);
  assert.deepEqual(Object.keys(store.getState().objects), [a], "the deleted object is back");
  assert.equal(store.undoStep(deleted), false, "once");

  // the deletion undone and ANOTHER change made: the history is as deep as when the mark was taken, and
  // undo() would take back that other change (comparing depths would be fooled here)
  store.rotatePages([pageId], 90);
  assert.equal(store.getHistoryState().undoDepth, depth);
  assert.equal(store.isLastStep(deleted), false);
  assert.equal(store.undoStep(deleted), false);
  assert.equal(store.getState().pages[0].rotation, 90);
  assert.equal(store.undoStep(null), false);
  assert.equal(store.undoStep({}), false);
});

test("Undo on 'Object deleted' brings the deleted object back, and refuses when something else was done since", async () => {
  const { kernel, runtime, pageId } = await opened();
  const [a] = kernel.store.addObjects([sample.rect(pageId)]);
  kernel.ui.runInteraction({ type: "setSelection", ids: [a] });
  kernel.ui.runInteraction({ type: "shortcut", id: "delete", phase: "down" });
  assert.deepEqual(idsOf(kernel), []);
  assert.deepEqual(toastsOf(kernel).map((toast) => [toast.message, toast.undo]), [["Object deleted", true]]);

  // the user draws another rectangle and then clicks Undo on the toast (it shows for six seconds)
  const [b] = kernel.store.addObjects([sample.rect(pageId, { frame: { x: 400, y: 300, w: 80, h: 60, rot: 0 } })]);
  pressUndo(kernel);
  assert.deepEqual(idsOf(kernel), [b], "the new rectangle is NOT taken back (before the fix it was, and the deleted one stayed gone)");
  assert.deepEqual(toastsOf(kernel).map((toast) => [toast.tone, toast.message]), [["info", HINT]], "the button says why it did nothing");

  // while the deletion is the last change, Undo is the deletion's undo
  runtime.deleteObjects([b]);
  pressUndo(kernel);
  assert.deepEqual(idsOf(kernel), [b]);

  // the other ways to delete: the properties panel, Cut, several objects at once
  const [c] = kernel.store.addObjects([sample.ellipse(pageId)]);
  kernel.ui.runInteraction({ type: "setSelection", ids: [b, c] });
  assert.equal(runtime.deleteSelection(), true);
  assert.equal(toastsOf(kernel).at(-1).message, "Objects deleted: 2");
  kernel.store.rotatePages([pageId], 90);
  pressUndo(kernel);
  assert.deepEqual(idsOf(kernel), [], "refused: the rotation stays");
  assert.equal(pagesOf(kernel)[0].rotation, 90);
  kernel.actions.undo();
  kernel.actions.undo();
  assert.deepEqual(idsOf(kernel).sort(), [b, c].sort(), "step by step, as the hint says");
});

test("Undo on 'Files added' takes the added pages out again, and nothing else", async () => {
  const { kernel, pageId } = await opened();
  await kernel.actions.addFiles([fileItem("phu-luc.pdf", 2)]);
  assert.equal(pagesOf(kernel).length, 5);
  assert.equal(toastsOf(kernel).at(-1).message, "Files added: 1. Pages added: 3.");
  pressUndo(kernel);
  assert.equal(pagesOf(kernel).length, 2, "the pages that were added are gone again");

  await kernel.actions.addFiles([fileItem("phu-luc.pdf", 2)]);
  const [a] = kernel.store.addObjects([sample.rect(pageId)]);
  pressUndo(kernel);
  assert.equal(pagesOf(kernel).length, 5, "refused: the pages stay");
  assert.deepEqual(idsOf(kernel), [a], "and so does what was drawn since");
  assert.equal(toastsOf(kernel).at(-1).message, HINT);
});

test("a toast of a feature: `undoStep` gives it an Undo for the change that is the last one when the toast is made", async () => {
  const { kernel, pageId } = await opened();
  kernel.store.rotatePages([pageId], 90);
  kernel.actions.toast("Page turned", { tone: "success", undoStep: true });
  assert.equal(toastsOf(kernel).at(-1).undo, true);
  pressUndo(kernel);
  assert.equal(pagesOf(kernel)[0].rotation, 0);

  // while a job runs nothing is undone (and nothing is said: the editor is busy)
  kernel.store.rotatePages([pageId], 90);
  kernel.actions.toast("Page turned", { undoStep: true });
  let finish;
  const job = kernel.actions.runJob({ titleKey: "Working…" }, () => new Promise((resolve) => (finish = resolve)));
  await flush();
  pressUndo(kernel);
  assert.equal(pagesOf(kernel)[0].rotation, 90);
  finish();
  await job;

  // a callback of the caller's own still works as before
  let called = 0;
  kernel.actions.toast("Custom", { onUndo: () => (called += 1) });
  pressUndo(kernel);
  assert.equal(called, 1);
  // without either there is no button
  kernel.actions.toast("Plain");
  assert.equal(toastsOf(kernel).at(-1).undo, false);
});
