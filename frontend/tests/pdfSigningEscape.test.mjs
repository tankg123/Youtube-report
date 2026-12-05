// Escape and the certificate drawer (language#11 of the product review): the drawer closes with Escape when no
// signing job runs, one level at a time: whatever else uses the key comes first (a dialog, a full-screen view,
// the search field, a text box on a page, the selected signature rectangle, a tool other than Select).
// The key goes through the real router of the shell (ui/keyCommands.js runCommand) and the real UI store.
import test from "node:test";
import assert from "node:assert/strict";
import { cancelSigning, closeFlow, escapeFlow, holdInput, runSigningEffects } from "../src/pages/pdfEditor/signing/certSignFlow.js";
import { DRAWER_ID, patchBag, readBag } from "../src/pages/pdfEditor/signing/state.js";
import { SIGNATURE_FIELD_ID, SIGNATURE_FIELD_TYPE } from "../src/pages/pdfEditor/tools/interaction.js";
import { runCommand } from "../src/pages/pdfEditor/ui/keyCommands.js";
import { flush, makeKernel } from "./helpers/pdfUiKit.mjs";

const signingManifest = { id: "signing", commands: { escape: escapeFlow }, effectExecutor: runSigningEffects };

function withDrawer(patch = {}) {
  const kernel = makeKernel({ manifests: [signingManifest] });
  const focused = [];
  kernel.elements.set("toolbar", { focus: () => focused.push("toolbar") });
  patchBag(kernel.ui, { flow: { step: 1, visible: true, positioning: false, field: null, layout: "imageAndDetails", show: {}, reason: "", location: "", run: null, ...patch } });
  kernel.ui.openDrawer(DRAWER_ID, {});
  const escape = (scope = "viewer") => runCommand(kernel.editor, "escape", { scope, keyEvent: { key: "Escape" }, phase: "down" });
  const open = () => kernel.ui.getState().drawer?.id === DRAWER_ID && Boolean(readBag(kernel.ui).flow);
  return { ...kernel, escape, open, focused };
}

test("escape: closes the drawer from a button, the heading or the pages; the keyboard goes to the tool bar", () => {
  for (const scope of ["viewer", "selection"]) {
    const { escape, open, focused } = withDrawer();
    assert.equal(open(), true);
    assert.equal(escape(scope), true);
    assert.equal(open(), false, scope);
    assert.deepEqual(focused, ["toolbar"]);
  }
});

test("escape: one level at a time: the signature rectangle is deselected first, a tool goes back to Select first", () => {
  const kernel = withDrawer({ step: 3, positioning: true, field: { pageId: "p1", rect: [0, 0, 180, 60] } });
  kernel.ui.registerPseudoObject(SIGNATURE_FIELD_ID, SIGNATURE_FIELD_TYPE);
  kernel.ui.runInteraction({ type: "setSelection", ids: [SIGNATURE_FIELD_ID] });
  assert.deepEqual(kernel.ui.getState().interaction.selection, [SIGNATURE_FIELD_ID]);
  kernel.escape("selection");
  assert.equal(kernel.open(), true, "the first Escape only deselects the rectangle");
  assert.deepEqual(kernel.ui.getState().interaction.selection, []);
  assert.ok(readBag(kernel.ui).flow.field, "the rectangle stays");
  kernel.escape("viewer");
  assert.equal(kernel.open(), false);

  const drawing = withDrawer({ step: 3, positioning: true });
  drawing.ui.runInteraction({ type: "tool", tool: "certSign" });
  drawing.escape("viewer");
  assert.equal(drawing.open(), true, "the certSign tool goes back to Select first");
  assert.equal(drawing.ui.getState().interaction.tool, "select");
  drawing.escape("viewer");
  assert.equal(drawing.open(), false);
});

test("escape: nothing closes while a job runs, under a dialog, in a full-screen view, the search field or a text box", async () => {
  const running = withDrawer();
  let release;
  const job = running.actions.runJob({ titleKey: "Signing the document…", cancellable: true }, () => new Promise((resolve) => (release = resolve)));
  await flush();
  assert.ok(running.ui.getState().job);
  assert.equal(escapeFlow(running.editor, { scope: "viewer" }), false);
  assert.equal(running.open(), true);
  release();
  await job;

  const dialog = withDrawer();
  dialog.ui.openDialog("confirm", { title: "x" });
  assert.equal(escapeFlow(dialog.editor, { scope: "viewer" }), false);
  assert.equal(dialog.open(), true);

  const view = withDrawer();
  view.ui.openView("organiser");
  assert.equal(view.escape("organiser"), true, "Escape leaves the organiser");
  assert.equal(view.open(), true, "and only that");

  for (const scope of ["search", "text"]) {
    const kernel = withDrawer();
    assert.equal(escapeFlow(kernel.editor, { scope }), false, scope);
    assert.equal(kernel.open(), true);
  }

  // without the drawer the command is not the drawer's business
  const none = makeKernel({ manifests: [signingManifest] });
  assert.equal(escapeFlow(none.editor, { scope: "viewer" }), false);
});

// signing#8 of the second review: Escape that would close the drawer while step 1 holds typed input asks first
test("escape: with a chosen file, a typed password or a filled form in step 1 the drawer asks before it discards them", async () => {
  for (const form of ["open", "create"]) {
    const kernel = withDrawer();
    holdInput(kernel.editor, form, true);
    kernel.answer({ confirm: false });
    assert.equal(kernel.escape("viewer"), true, "the key is used");
    await flush();
    const [question] = kernel.asked.filter((entry) => entry.id === "confirm");
    assert.ok(question, `${form}: the user is asked`);
    assert.equal(question.props.title, "Cancel signing?");
    assert.equal(question.props.message, "What you typed will be discarded.");
    assert.equal(kernel.open(), true, "'Go back' keeps the drawer and what was typed");
    assert.deepEqual(kernel.focused, []);

    kernel.answer({ confirm: true });
    kernel.escape("viewer");
    await flush();
    assert.equal(kernel.open(), false, "'Cancel signing' closes it");
    assert.deepEqual(kernel.focused, ["toolbar"]);
  }
  // nothing typed (or the form was emptied again): closed at once, as before
  const empty = withDrawer();
  holdInput(empty.editor, "open", true);
  holdInput(empty.editor, "open", false);
  assert.equal(empty.escape("viewer"), true);
  assert.equal(empty.open(), false);
  assert.equal(empty.asked.length, 0);
  // only step 1 holds such input: the certificate forms are not there in the other steps
  const later = withDrawer({ step: 2 });
  holdInput(later.editor, "open", true);
  later.escape("viewer");
  assert.equal(later.open(), false);
  // the Cancel button closes as today: closeFlow does not ask
  const cancel = withDrawer();
  holdInput(cancel.editor, "create", true);
  closeFlow(cancel.editor);
  assert.equal(cancel.open(), false);
  assert.equal(cancel.asked.length, 0);
});

// regression pass 2: the Cancel button and the X of the drawer went away with the drawer and left the keyboard
// on <body> (a2-escape.mjs: cancel / close -> BODY at 360, 600 and 1440 px); they now end like Escape
test("the Cancel button and the X close without a question and give the keyboard to the tool bar, as Escape does", () => {
  const kernel = withDrawer();
  holdInput(kernel.editor, "open", true);
  cancelSigning(kernel.editor);
  assert.equal(kernel.open(), false);
  assert.equal(kernel.asked.length, 0, "the button is the user's decision: nothing is asked");
  assert.deepEqual(kernel.focused, ["toolbar"]);
});
