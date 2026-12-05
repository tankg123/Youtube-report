// Pending input and the ways out of the editor: text that is still being typed in a text box, and a field of
// the properties panel that still holds a typed value, are settled BEFORE the document is read for an output,
// replaced or left; and while they are pending the shell knows about them (its guards cannot wait).
// The real document store, UI store, actions and overlay runtime (overlay/runtime.js) run against the stand-ins
// of tests/helpers/pdfUiKit.mjs; a text box is "typed in" through the handle the editor component registers.
import test from "node:test";
import assert from "node:assert/strict";
import { PdfEditorError } from "../src/pages/pdfEditor/engine/errors.js";
import { RUNTIME_MANIFEST, getRuntime } from "../src/pages/pdfEditor/overlay/runtime.js";
import { NEW_ID } from "../src/pages/pdfEditor/tools/interaction.js";
import { createFileNameField } from "../src/pages/pdfEditor/ui/fileNameField.js";
import { bytesOf, sample } from "./helpers/pdfModelKit.mjs";
import { fileItem, flush, makeKernel } from "./helpers/pdfUiKit.mjs";

const first = (seed) => bytesOf(1, seed)[0];
const pagesOf = (kernel) => kernel.store.getState().pages;
const objectsOf = (kernel) => Object.values(kernel.store.getState().objects);
const textsOf = (kernel) => objectsOf(kernel).filter((object) => object.type === "text").map((object) => object.text);
const builds = (kernel) => kernel.pipeline.calls.filter(([name]) => name === "buildOutput").map(([, call]) => call);
const textsOfJob = (call) => call.job.objects.flat().filter((object) => object.type === "text").map((object) => object.text);
const overlay = { id: "overlay", ...RUNTIME_MANIFEST };

async function opened(options = {}, items = [fileItem("hop-dong.pdf", 1)]) {
  const kernel = makeKernel({ files: { [first(1)]: { pages: [{}, {}] }, [first(2)]: {} }, ...options, manifests: [overlay, ...(options.manifests || [])] });
  await kernel.actions.openFiles(items);
  await flush();
  return kernel;
}

/** What text/TextEditor.jsx is for the runtime: the element that holds the text, and the reports of its input. */
function typeInto(kernel, text, { composing = false } = {}) {
  const runtime = getRuntime(kernel.editor);
  runtime.setEditorHandle({ element: {}, getText: () => text, focus() {} });
  runtime.editorChanged(text, { composing });
}

/** The Text tool, a click on the first page, and (optionally) typed text: the box stays open. */
async function openTextBox(kernel, text = null) {
  assert.equal(await kernel.actions.setTool("text"), true);
  const pageId = pagesOf(kernel)[0].id;
  kernel.ui.runInteraction({ type: "pointerdown", pageId, x: 120, y: 90, button: 0, pointerType: "mouse", target: { kind: "page" } });
  kernel.ui.runInteraction({ type: "pointerup", x: 120, y: 90 });
  assert.equal(kernel.ui.getState().interaction.mode, "editingText");
  assert.equal(kernel.ui.getState().interaction.editingId, NEW_ID);
  if (text !== null) typeInto(kernel, text);
}

// --- owner#1 / robustness#1: an output while input is pending ------------------------------------------------------

test("Ctrl+S while a new text box is being typed: the file holds the text, it is not the untouched original", async () => {
  const kernel = await opened();
  await openTextBox(kernel, "Đã kiểm tra, đồng ý");
  assert.equal(kernel.store.isDirty(), false, "the store does not know the box yet");

  const result = await kernel.actions.download();
  assert.equal(result.original, false, "the document is no longer the file that was opened");
  assert.equal(result.fileName, "hop-dong-edited.pdf");
  assert.deepEqual(textsOfJob(builds(kernel)[0]), ["Đã kiểm tra, đồng ý"], "what was built holds the typed text");
  assert.deepEqual(textsOf(kernel), ["Đã kiểm tra, đồng ý"]);
  assert.equal(kernel.ui.getState().interaction.mode, "idle", "the session ended the way a press elsewhere ends it");
  assert.equal(kernel.store.isDirty(), false, "and exactly that document counts as downloaded");
});

test("the text is settled also when its fonts are not there yet: the output waits for the commit", async () => {
  let release;
  const fonts = new Promise((resolve) => {
    release = resolve;
  });
  const kernel = await opened({ fontsReady: () => false, ensureFonts: () => fonts });
  await openTextBox(kernel, "chờ phông chữ");
  const pending = kernel.actions.download();
  await flush();
  assert.equal(builds(kernel).length, 0, "nothing is built before the box is in the document");
  assert.equal(kernel.saved.length, 0);
  release([]);
  const result = await pending;
  assert.equal(result.original, false);
  assert.deepEqual(textsOfJob(builds(kernel)[0]), ["chờ phông chữ"]);
});

test("an input method that is still composing: the composed text goes along, as with a click elsewhere", async () => {
  const kernel = await opened();
  await openTextBox(kernel);
  typeInto(kernel, "hợp đồng", { composing: true });
  await kernel.actions.download();
  assert.deepEqual(textsOfJob(builds(kernel)[0]), ["hợp đồng"]);
});

test("an existing text box that is being retyped is updated before the build", async () => {
  const kernel = await opened();
  const [id] = kernel.store.addObjects([sample.text(pagesOf(kernel)[0].id)]);
  kernel.store.markSaved();
  kernel.ui.runInteraction({ type: "setSelection", ids: [id] });
  kernel.ui.runInteraction({ type: "shortcut", id: "editObject", phase: "down" });
  assert.equal(kernel.ui.getState().interaction.editingId, id);
  typeInto(kernel, "Dòng đã sửa trước khi lưu");
  await kernel.actions.download();
  assert.deepEqual(textsOfJob(builds(kernel)[0]), ["Dòng đã sửa trước khi lưu"]);
  assert.equal(kernel.store.getState().objects[id].text, "Dòng đã sửa trước khi lưu");
});

test("Edit text on a line of the document: the replacement that is being typed is in the file", async () => {
  const kernel = await opened();
  const line = { text: "Người đại diện: Nguyễn Văn An", rect: [72, 700, 300, 716], angle: 0, baseline: [72, 704], fontSize: 12, font: { family: "sans", bold: false, italic: false } };
  kernel.viewer.setTextLines([line]);
  const runtime = getRuntime(kernel.editor);
  const pageId = pagesOf(kernel)[0].id;
  assert.equal(await kernel.actions.setTool("editText"), true);
  runtime.linesNow(pageId);
  await flush();
  kernel.ui.runInteraction({ type: "pointerdown", pageId, x: 100, y: 130, button: 0, pointerType: "mouse", target: { kind: "textline", id: 0 } });
  await flush();
  assert.ok(runtime.bag().draft?.replaces, "the line is open as a draft that replaces it");
  typeInto(kernel, "Người đại diện: Trần Thị Bích");
  const result = await kernel.actions.download();
  assert.equal(result.original, false);
  assert.deepEqual(textsOfJob(builds(kernel)[0]), ["Người đại diện: Trần Thị Bích"]);
  assert.equal(builds(kernel)[0].job.marks.filter((mark) => mark.mode === "erase").length, 1, "and the old line is erased");
});

test("a field that still holds a typed value is committed first, the way blur or Enter commits it", async () => {
  const kernel = await opened();
  const [id] = kernel.store.addObjects([sample.text(pagesOf(kernel)[0].id, { size: 12 })]);
  // what a number field of the properties panel registers while it holds a draft (overlay/panelFields.jsx)
  let commits = 0;
  const unregister = kernel.actions.registerPendingInput(() => {
    commits += 1;
    kernel.store.updateObjects([{ id, patch: { size: 28 } }]);
  });
  await kernel.actions.download();
  assert.equal(builds(kernel)[0].job.objects.flat()[0].size, 28, "the file has the size that was typed");
  assert.equal(commits, 1);
  await kernel.actions.download();
  assert.equal(commits, 1, "a draft is committed once");
  unregister();

  // a field that gave up its draft (Escape, or it was committed by blur) is not committed later
  let late = 0;
  kernel.actions.registerPendingInput(() => (late += 1))();
  await kernel.actions.settleInput();
  assert.equal(late, 0);

  // a field of a box that is still being typed: first the field, then the box with that value
  const order = [];
  await openTextBox(kernel, "ghi chú");
  kernel.actions.registerPendingInput(() => order.push(["field", kernel.ui.getState().interaction.mode]));
  await kernel.actions.settleInput();
  assert.deepEqual(order, [["field", "editingText"]]);
  assert.equal(kernel.ui.getState().interaction.mode, "idle");
});

// own-2 (found by the core fixer of the first round): a name typed into the field of the app bar and Ctrl+S
// without Enter gave the file the OLD name. The field registers its draft like the fields of the properties
// panel. Its behaviour lives in ui/fileNameField.js, which ui/AppBar.jsx FileName only renders: it is tested
// here as behaviour, against the real kernel (code#9: no regular expression over the source of a component).
/** The name field as ui/AppBar.jsx builds it; `shown` is what the component would render. */
function nameField(kernel) {
  const seen = [];
  const field = createFileNameField({
    getName: () => kernel.store.getState().fileName,
    setName: (name) => kernel.store.setFileName(name),
    registerPendingInput: kernel.actions.registerPendingInput,
    onChange: (draft) => seen.push(draft)
  });
  return { field, seen, shown: () => field.value() };
}

test("a file name that is still being typed is the name of the download (Ctrl+S without Enter)", async () => {
  const kernel = await opened();
  const { field, shown } = nameField(kernel);
  field.focus();
  assert.equal(shown(), "hop-dong", "the field starts with the name of the document");
  field.type("Hop dong 2026");
  assert.equal(kernel.store.getState().fileName, "hop-dong", "typing changes nothing yet");
  const untouched = await kernel.actions.download();
  assert.equal(untouched.fileName, "Hop dong 2026.pdf", "the unchanged file, under the name that was typed");
  assert.equal(kernel.store.getState().fileName, "Hop dong 2026");

  kernel.store.rotatePages([pagesOf(kernel)[0].id], 90);
  field.type("Biên bản");
  const edited = await kernel.actions.download();
  assert.equal(edited.fileName, "Biên bản-edited.pdf");
  assert.equal(kernel.store.isDirty(), false, "the name is part of what was downloaded");
  // a new draft registers again; a name that was typed once is not applied a second time later
  kernel.store.setFileName("Tên khác");
  await kernel.actions.settleInput();
  assert.equal(kernel.store.getState().fileName, "Tên khác");
});

// open#9: after Ctrl+S had applied a typed name, the field still held it as a draft: it looked "being edited"
// although nothing was pending, and Escape seemed to give up something that was long applied.
test("after the settle step applied a typed file name, the field is no longer being edited", async () => {
  const kernel = await opened();
  const { field, seen, shown } = nameField(kernel);
  field.focus();
  field.type("Hợp đồng 2026");
  assert.equal(field.draft, "Hợp đồng 2026");
  await kernel.actions.settleInput();
  assert.equal(field.draft, null, "applied: no draft is left");
  assert.equal(seen.at(-1), null, "and the component was told");
  assert.equal(shown(), "Hợp đồng 2026", "the field shows the name of the document");
  // Escape in the still focused field gives up nothing: the name that was downloaded stays
  field.giveUp();
  assert.equal(kernel.store.getState().fileName, "Hợp đồng 2026");
  // typing goes on in the same field: a new draft, which Escape gives up
  field.type("Hợp đồng 2027");
  assert.equal(shown(), "Hợp đồng 2027");
  field.giveUp();
  assert.deepEqual([field.draft, shown(), kernel.store.getState().fileName], [null, "Hợp đồng 2026", "Hợp đồng 2026"]);
  await kernel.actions.settleInput();
  assert.equal(kernel.store.getState().fileName, "Hợp đồng 2026", "what was given up is not applied by a later way out");

  // Enter and leaving the field apply; a field that goes away takes its registration with it
  field.focus();
  field.type("Phụ lục");
  assert.equal(field.apply(), true);
  assert.deepEqual([field.draft, kernel.store.getState().fileName], [null, "Phụ lục"]);
  assert.equal(field.apply(), false, "nothing to apply twice");
  field.type("bỏ dở");
  field.dispose();
  await kernel.actions.settleInput();
  assert.equal(kernel.store.getState().fileName, "Phụ lục");
});

test("a commit that fails is said and does not block the way out", async () => {
  const kernel = await opened();
  kernel.store.rotatePages([pagesOf(kernel)[0].id], 90);
  kernel.actions.registerPendingInput(() => {
    throw new Error("the field is gone");
  });
  assert.ok(await kernel.actions.download());
  assert.deepEqual(kernel.ui.getState().toasts.map((toast) => toast.tone).slice(0, 1), ["error"]);
});

test("the document is marked as downloaded at what was BUILT: a change that arrives during the build stays unsaved", async () => {
  // (the editor commits a box that loses the focus when the job makes the chrome inert: robustness#1, variant B)
  let kernel = null;
  const plan = {
    report: () => {
      kernel.store.addObjects([sample.rect(pagesOf(kernel)[0].id)]);
      return {};
    }
  };
  kernel = await opened({ plan });
  kernel.store.rotatePages([pagesOf(kernel)[0].id], 90);
  const result = await kernel.actions.download();
  assert.equal(result.original, false);
  assert.equal(builds(kernel)[0].job.objects.flat().length, 0, "the file does not hold the late object");
  assert.equal(objectsOf(kernel).length, 1);
  assert.equal(kernel.store.isDirty(), true, "so the document is not saved");
  kernel.actions.undo();
  assert.equal(kernel.store.isDirty(), false, "back at the document that was downloaded");
});

test("Print, an extract and the document that gets signed read the document after the input was settled", async () => {
  for (const request of [{ purpose: "print" }, { purpose: "sign" }, { purpose: "extract", pages: true }]) {
    const kernel = await opened();
    await openTextBox(kernel, "in ra");
    const pageIds = request.pages ? [pagesOf(kernel)[0].id] : undefined;
    const output = await kernel.actions.buildOutput({ purpose: request.purpose, pageIds });
    assert.equal(output.original, false, request.purpose);
    assert.deepEqual(textsOfJob(builds(kernel)[0]), ["in ra"], request.purpose);
  }
  const kernel = await opened();
  await openTextBox(kernel, "Ctrl+P");
  assert.deepEqual(await kernel.actions.print(), { loaded: true, printCalled: true });
  assert.deepEqual(textsOfJob(builds(kernel)[0]), ["Ctrl+P"]);
});

test("the signing flow starts on the settled document", async () => {
  const seen = [];
  const signing = { id: "signing", toolActivators: { certSign: (editor) => seen.push([editor.store.pristineSourceId() !== null, Object.keys(editor.store.getState().objects).length]) } };
  const kernel = await opened({ manifests: [signing] });
  await openTextBox(kernel, "ký sau khi gõ");
  assert.equal(await kernel.actions.setTool("certSign"), true);
  assert.deepEqual(seen, [[false, 1]], "the flow does not take the document for the untouched original");
});

test("two outputs asked for at the same moment (a key that repeats) give one file", async () => {
  let release;
  const fonts = new Promise((resolve) => {
    release = resolve;
  });
  const kernel = await opened({ fontsReady: () => false, ensureFonts: () => fonts });
  await openTextBox(kernel, "một lần");
  const one = kernel.actions.download();
  const two = kernel.actions.download();
  const three = kernel.actions.print();
  release([]);
  assert.deepEqual([Boolean(await one), await two, await three], [true, null, null]);
  assert.equal(kernel.saved.length, 1);
});

// --- code#3: the settle step is visible and bounded, and one way out waits at a time -------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** What a promise resolved with, or "waiting" when it has not after the queued work ran. */
const stateOf = async (promise) => Promise.race([promise, flush().then(() => "waiting")]);

test("a settle step that waits shows that the editor works; other ways out pressed meanwhile are dropped, not queued", async () => {
  let release;
  const fonts = new Promise((resolve) => {
    release = resolve;
  });
  const kernel = await opened({ fontsReady: () => false, ensureFonts: () => fonts, settleNoticeDelay: 25, manifests: [{ id: "signing", toolActivators: { certSign: () => {} } }] });
  await openTextBox(kernel, "chờ phông chữ");
  const pending = kernel.actions.download();
  await flush();
  assert.equal(kernel.ui.getState().job, null, "a step that is over at once shows nothing: no flicker");
  await sleep(60);
  // (before the fix: no job, no toast, nothing for as long as the font did not come)
  const job = kernel.ui.getState().job;
  assert.deepEqual([job?.titleKey, job?.cancellable, job?.progress], ["Applying what you typed…", false, null], "the editor is busy and says what it does");

  // the user presses the other ways out while this one waits
  let left = 0;
  const heard = [];
  const others = {
    leave: kernel.actions.requestLeave(() => (left += 1)),
    close: kernel.actions.closeDocument(),
    open: kernel.actions.openFiles([fileItem("other.pdf", 2)]),
    blank: kernel.actions.newBlankDocument(),
    print: kernel.actions.print(),
    again: kernel.actions.download(),
    sign: kernel.actions.setTool("certSign"),
    build: kernel.actions.buildOutput({ purpose: "extract", pageIds: [pagesOf(kernel)[0].id], onStopped: (reason) => heard.push(reason) })
  };
  const answers = {};
  for (const [name, promise] of Object.entries(others)) answers[name] = await stateOf(promise);
  assert.deepEqual(answers, { leave: false, close: false, open: null, blank: false, print: null, again: null, sign: false, build: null }, "each one ends at once, with its 'nothing happened' answer");
  assert.deepEqual(heard, ["cancelled"]);

  release([]);
  const result = await pending;
  assert.equal(result.fileName, "hop-dong-edited.pdf", "the way out that waited goes on");
  await flush();
  // (before the fix: the queued download, 'Leave the editor?' and 'Close this document?' all arrived now)
  assert.deepEqual(kernel.asked, [], "no question of a press that was made long ago");
  assert.equal(kernel.saved.length, 1, "one file");
  assert.equal(left, 0);
  assert.equal(pagesOf(kernel).length, 2, "the document is still the one that was open");
  assert.equal(kernel.ui.getState().job, null, "and the editor is no longer busy");

  // afterwards every way out works again
  assert.equal(await kernel.actions.closeDocument(), true);
});

test("a settle step that lasted, then a question: the question gives the keyboard back to the control that was pressed", async () => {
  // the busy editor is inert, so the keyboard is nowhere when the question opens right after the settle step;
  // the dialog frame (ui/dialogs/DialogFrame.jsx) then gives it back through ui/focusMemory.js
  const { forgetFocus, recallFocus } = await import("../src/pages/pdfEditor/ui/focusMemory.js");
  forgetFocus();
  const button = { isConnected: true, closest: () => null, focus() {} };
  let focused = button;
  let release;
  const fonts = new Promise((resolve) => {
    release = resolve;
  });
  const kernel = await opened({ fontsReady: () => false, ensureFonts: () => fonts, settleNoticeDelay: 5, focusedElement: () => focused });
  await openTextBox(kernel, "chờ phông chữ");
  const pending = kernel.actions.download({ ask: true });
  await sleep(30);
  assert.equal(kernel.ui.getState().job?.titleKey, "Applying what you typed…");
  focused = null; // the inert chrome took the keyboard away
  kernel.answer({ export: null });
  release([]);
  assert.equal(await pending, null);
  assert.equal(kernel.asked.at(-1).id, "export", "the question came after the settle step");
  assert.equal(recallFocus(), button, "the control that was pressed is what the question gives the keyboard back to");
  forgetFocus();
});

test("a font that never arrives ends as a failed commit with its sentence: the way out goes on without that box", async () => {
  // (text/fonts.js gives a font file 15 seconds: tests/pdfTextFonts.test.mjs; here: what the editor makes of it)
  let fail;
  const fonts = new Promise((resolve, reject) => {
    fail = reject;
  });
  const kernel = await opened({ fontsReady: () => false, ensureFonts: () => fonts, settleNoticeDelay: 5 });
  await openTextBox(kernel, "không có phông");
  const pending = kernel.actions.download();
  await sleep(30);
  assert.equal(kernel.ui.getState().job?.titleKey, "Applying what you typed…");
  fail(new PdfEditorError("TEXT_FONT_FETCH_FAILED", { font: "tinos-regular", status: 0 }));
  const result = await pending;
  assert.deepEqual(kernel.ui.getState().toasts.map((toast) => [toast.tone, toast.message]).slice(0, 1), [["error", "<TEXT_FONT_FETCH_FAILED>"]], "the user is told which commit failed");
  assert.equal(result.original, true, "nothing else was changed: the file itself");
  assert.deepEqual(textsOf(kernel), []);
  assert.equal(kernel.ui.getState().pendingInput.length, 0);
  assert.equal(kernel.ui.getState().job, null);
});

test("the settle step itself can be asked for twice at the same time (the signing flow settles before it builds)", async () => {
  const kernel = await opened({ settleNoticeDelay: 5 });
  await openTextBox(kernel, "hai lần");
  await Promise.all([kernel.actions.settleInput(), kernel.actions.settleInput()]);
  assert.deepEqual(textsOf(kernel), ["hai lần"]);
  await sleep(20);
  assert.equal(kernel.ui.getState().job, null, "no notice is left behind by a step that ended in time");
});

// --- privacy#2 / NOTES M2: no output while a pointer gesture runs ---------------------------------------------------

/** Presses the pointer on the first page and drags: the gesture runs until release() or cancel(). */
function startDrag(kernel, { from = [60, 80], to = [300, 120] } = {}) {
  const pageId = pagesOf(kernel)[0].id;
  kernel.ui.runInteraction({ type: "pointerdown", pageId, x: from[0], y: from[1], button: 0, pointerType: "mouse", target: { kind: "page" } });
  kernel.ui.runInteraction({ type: "pointermove", x: to[0], y: to[1] });
  return {
    release: () => kernel.ui.runInteraction({ type: "pointerup", x: to[0], y: to[1] }),
    cancel: () => kernel.ui.runInteraction({ type: "pointercancel" })
  };
}
const marksOf = (kernel) => objectsOf(kernel).filter((object) => object.type === "redact");

test("Ctrl+S / Ctrl+P while a redaction mark is still being drawn hand out nothing; after the release the mark is asked about", async () => {
  const kernel = await opened();
  assert.equal(await kernel.actions.setTool("redact"), true);
  const drag = startDrag(kernel);
  assert.equal(kernel.ui.getState().interaction.mode, "drawing");
  assert.equal(marksOf(kernel).length, 0, "the document does not hold the mark yet");

  // (before the fix: the untouched original was downloaded, with a toast, and the mark appeared afterwards)
  assert.equal(await kernel.actions.download(), null);
  assert.equal(await kernel.actions.print(), null);
  const heard = [];
  assert.equal(await kernel.actions.buildOutput({ purpose: "sign", onStopped: (reason) => heard.push(reason) }), null);
  assert.deepEqual(heard, ["cancelled"], "refused, not failed");
  assert.equal(kernel.saved.length, 0, "no file");
  assert.equal(builds(kernel).length, 0, "nothing was built");
  assert.deepEqual(kernel.viewer.calls.filter(([name]) => name === "printBytes"), [], "nothing was printed");
  assert.deepEqual(kernel.asked, [], "and nothing was asked");
  assert.deepEqual(kernel.ui.getState().toasts, [], "no 'was downloaded' toast for a file that never was");
  assert.equal(kernel.ui.getState().flags.savedAs, null);
  assert.equal(kernel.ui.getState().interaction.mode, "drawing", "the gesture is not finished for the user");

  drag.release();
  assert.equal(marksOf(kernel).length, 1, "the release makes the mark");
  kernel.answer({ export: { baseName: null, removeProperties: false, removeBookmarks: false } });
  const result = await kernel.actions.download();
  assert.equal(result.original, false);
  assert.equal(kernel.asked.filter((entry) => entry.id === "export").length, 1, "the mark is part of the question");
  assert.equal(builds(kernel)[0].job.marks.length, 1, "and of the file");
});

test("every kind of pointer gesture holds an output back, and a gesture that ends lets it through again", async () => {
  // an object that is being moved (Select tool): the file would hold it at its old place
  const kernel = await opened();
  const pageId = pagesOf(kernel)[0].id;
  const [id] = kernel.store.addObjects([sample.rect(pageId)]);
  kernel.ui.runInteraction({ type: "pointerdown", pageId, x: 100, y: 100, button: 0, pointerType: "mouse", target: { kind: "object", id, type: "rect" } });
  assert.equal(kernel.ui.getState().interaction.mode, "pressing");
  assert.equal(await kernel.actions.download(), null, "pressed");
  kernel.ui.runInteraction({ type: "pointermove", x: 180, y: 160 });
  assert.equal(kernel.ui.getState().interaction.mode, "moving");
  assert.equal(await kernel.actions.download(), null, "moving");
  // Escape, pointercancel, a lost pointer capture or a window that loses the focus give the gesture up
  kernel.ui.runInteraction({ type: "pointercancel" });
  assert.equal(kernel.ui.getState().interaction.gesture, null);
  assert.equal((await kernel.actions.download()).fileName, "hop-dong-edited.pdf", "the way out is open again");

  // a shape and a pen stroke that are being drawn
  for (const tool of ["rect", "pen", "blur"]) {
    const next = await opened();
    assert.equal(await next.actions.setTool(tool), true);
    const drag = startDrag(next);
    assert.equal(await next.actions.download(), null, tool);
    drag.release();
    next.answer({ export: { baseName: null, removeProperties: false, removeBookmarks: false } });
    assert.equal((await next.actions.download())?.original, false, `${tool}: after the release`);
    assert.equal(builds(next)[0].job.objects.flat().length + builds(next)[0].job.marks.length, 1, `${tool}: what was drawn is in the file`);
  }

  // a picture that only follows the pointer is no gesture: it may stay there for as long as the user likes
  const placing = await opened();
  placing.ui.runInteraction({ type: "tool", tool: "image" });
  placing.ui.runInteraction({ type: "placeReady", payload: "asset-1" });
  assert.equal(placing.ui.getState().interaction.mode, "placing");
  assert.equal((await placing.actions.download()).original, true);
});

test("while a gesture runs the browser's paste and cut events do not change the document either", async () => {
  const kernel = await opened();
  const pageId = pagesOf(kernel)[0].id;
  const [id] = kernel.store.addObjects([sample.rect(pageId)]);
  const runtime = getRuntime(kernel.editor);
  const clipboardEventOf = (text) => {
    const data = new Map([["text/plain", text]]);
    return { target: null, prevented: false, preventDefault() { this.prevented = true; }, clipboardData: { files: [], getData: (type) => data.get(type) || "", setData: (type, value) => data.set(type, value) } };
  };
  // the rectangle is selected and being moved
  kernel.ui.runInteraction({ type: "pointerdown", pageId, x: 100, y: 100, button: 0, pointerType: "mouse", target: { kind: "object", id, type: "rect" } });
  kernel.ui.runInteraction({ type: "pointermove", x: 180, y: 160 });
  assert.equal(kernel.ui.getState().interaction.mode, "moving");
  const paste = clipboardEventOf("Pasted while dragging");
  assert.equal(runtime.pasteEvent(paste), true);
  assert.equal(paste.prevented, true, "the browser does nothing with it either");
  const cut = clipboardEventOf("");
  assert.equal(runtime.clipboardEvent(cut, true), true);
  await flush();
  assert.deepEqual(objectsOf(kernel).map((object) => object.id), [id], "nothing was pasted, the moved object was not cut away");
  kernel.ui.runInteraction({ type: "pointerup", x: 180, y: 160 });
  assert.equal(kernel.ui.getState().interaction.gesture, null);
  // after the release a paste works as always
  assert.equal(runtime.pasteEvent(clipboardEventOf("Pasted afterwards")), true);
  await flush(20);
  assert.ok(textsOf(kernel).includes("Pasted afterwards"));
});

test("a gesture that begins while the settle step waits for a font: the file is not built from the half-made state", async () => {
  let release;
  const fonts = new Promise((resolve) => {
    release = resolve;
  });
  const kernel = await opened({ fontsReady: () => false, ensureFonts: () => fonts });
  await openTextBox(kernel, "chờ phông");
  const pending = kernel.actions.download();
  await flush();
  // the text box is committed and waits for its font; the user starts to draw a mark meanwhile
  kernel.ui.runInteraction({ type: "tool", tool: "redact" });
  const drag = startDrag(kernel);
  release([]);
  assert.equal(await pending, null);
  assert.equal(builds(kernel).length, 0);
  assert.equal(kernel.saved.length, 0);
  drag.release();
  assert.equal(marksOf(kernel).length, 1);
});

// --- replacing, closing, leaving -----------------------------------------------------------------------------------

test("opening another file, a blank document or closing asks first when text was typed and not downloaded", async () => {
  const asks = async (run, title) => {
    const kernel = await opened();
    await openTextBox(kernel, "chưa lưu");
    kernel.answer({ confirm: false });
    assert.ok(!(await run(kernel)), title);
    assert.equal(kernel.asked.at(-1)?.props.title, title);
    assert.deepEqual(textsOf(kernel), ["chưa lưu"], "the typed text is in the document that stays");
    assert.equal(pagesOf(kernel).length, 2);
  };
  await asks((kernel) => kernel.actions.openFiles([fileItem("other.pdf", 2)]), "Open another document?");
  await asks((kernel) => kernel.actions.newBlankDocument(), "Open another document?");
  await asks((kernel) => kernel.actions.closeDocument(), "Close this document?");

  // an empty new box is nothing to lose: no question
  const kernel = await opened();
  await openTextBox(kernel);
  assert.equal(await kernel.actions.closeDocument(), true);
  assert.equal(kernel.asked.length, 0);
});

test("leaving while text is being typed asks; Download and leave downloads the text", async () => {
  const kernel = await opened();
  let left = 0;
  const go = () => (left += 1);
  await openTextBox(kernel, "Ghi chú quan trọng chưa lưu");
  kernel.answer({ leave: "stay" });
  assert.equal(await kernel.actions.requestLeave(go), false);
  assert.equal(left, 0);
  assert.equal(kernel.asked.at(-1).id, "leave");
  assert.deepEqual(textsOf(kernel), ["Ghi chú quan trọng chưa lưu"], "the question is asked about the settled document");

  kernel.answer({ leave: "download" });
  assert.equal(await kernel.actions.requestLeave(go), true);
  assert.equal(left, 1);
  assert.deepEqual(textsOfJob(builds(kernel)[0]), ["Ghi chú quan trọng chưa lưu"]);

  // two presses of Back share one question
  const again = await opened();
  await openTextBox(again, "hai lần");
  again.answer({ leave: "leave" });
  const [a, b] = await Promise.all([again.actions.requestLeave(go), again.actions.requestLeave(go)]);
  assert.deepEqual([a, b, again.asked.filter((entry) => entry.id === "leave").length, left], [true, true, 1, 2]);
});

// --- owner#2 / robustness#2: the guards know about text that is being typed --------------------------------------

test("typed text that the document does not hold yet is reported to the shell as unsaved input", async () => {
  const kernel = await opened();
  const pending = () => kernel.ui.getState().pendingInput.length > 0;
  await openTextBox(kernel);
  assert.equal(pending(), false, "an empty new box is nothing to lose");
  typeInto(kernel, "   ");
  assert.equal(pending(), false, "neither is white space (the box is discarded)");
  typeInto(kernel, "Ghi chú");
  assert.equal(pending(), true);
  assert.equal(kernel.store.isDirty(), false, "the guards of the shell cannot go by the store alone");
  typeInto(kernel, "");
  assert.equal(pending(), false, "typed and taken back");
  typeInto(kernel, "Ghi", { composing: true });
  assert.equal(pending(), true, "text an input method is composing counts");

  await kernel.actions.settleInput();
  assert.equal(pending(), false, "committed: the store has it now");
  assert.equal(kernel.store.isDirty(), true);

  // an existing box: only a text that differs from the one it started with
  const [id] = Object.keys(kernel.store.getState().objects);
  kernel.ui.runInteraction({ type: "tool", tool: "select" });
  kernel.ui.runInteraction({ type: "setSelection", ids: [id] });
  kernel.ui.runInteraction({ type: "shortcut", id: "editObject", phase: "down" });
  typeInto(kernel, "Ghi");
  assert.equal(pending(), false);
  typeInto(kernel, "Ghi chú");
  assert.equal(pending(), true);
  typeInto(kernel, "");
  assert.equal(pending(), true, "emptying a box removes it: that is a change");
  getRuntime(kernel.editor).endEditing("escape");
  assert.equal(pending(), false);

  // a document that is closed takes its pending input with it
  await openTextBox(kernel, "bỏ");
  assert.equal(pending(), true);
  kernel.answer({ confirm: true });
  await kernel.actions.closeDocument();
  assert.equal(pending(), false);
});
