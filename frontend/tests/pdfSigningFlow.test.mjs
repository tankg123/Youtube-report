// The signing job of "Sign with certificate" (signing/certSignFlow.js signNow, code#9 of the second review) on
// the real kernel: what is signed is what step 4 said (signing#4: pending input is settled FIRST, and a file
// that was to be signed "as it is" is never silently replaced by an edited copy), nothing is downloaded after a
// failed check, a cancelled question is not a failure (code#4, NOTES M8), the reopen of the signed file (round 3, E5:
// a reopen the user cancelled is not called a failure).
import test from "node:test";
import assert from "node:assert/strict";
import { hasTranslation, translate } from "../src/i18n/index.js";
import { documentFacts, noteSignPress, signNow, signedKind, startCertSign } from "../src/pages/pdfEditor/signing/certSignFlow.js";
import { forgetIdentity, setIdentity } from "../src/pages/pdfEditor/signing/identity.js";
import { SIGN_CHOICE_DIALOG } from "../src/pages/pdfEditor/signing/state.js";
import { sample } from "./helpers/pdfModelKit.mjs";
import { dialogsAsked, fakeIdentity, flush, pendingInput, signingKernel, toStepFour } from "./helpers/pdfSignFlowKit.mjs";

const signedBytes = (kernel) => kernel.signer.calls.filter(([name]) => name === "signOutput").map(([, call]) => call.bytes);
const builds = (kernel) => kernel.pipeline.calls.filter(([name]) => name === "buildOutput");
const objectCount = (kernel) => Object.keys(kernel.store.getState().objects).length;

test.afterEach(() => forgetIdentity());

test("signNow: an untouched signed file is signed as it is, downloaded and reopened as the working document", async () => {
  const kernel = await signingKernel({ signatures: 1 });
  assert.equal(await toStepFour(kernel), true);
  assert.equal(signedKind(documentFacts(kernel.editor), kernel.flow()), "original");
  const source = kernel.store.getSourceBytes(Object.keys(kernel.store.getState().sources)[0]).slice();

  assert.equal(await signNow(kernel.editor), true);
  assert.deepEqual([...signedBytes(kernel)[0]], [...source], "the original bytes were signed");
  assert.equal(builds(kernel).length, 0, "nothing was rebuilt");
  assert.equal(kernel.saved.length, 1);
  assert.equal(kernel.saved[0].fileName, "hop-dong-signed.pdf");
  assert.equal(kernel.drawerOpen(), false, "the flow is closed");
  const [opened] = Object.values(kernel.store.getState().sources);
  assert.equal(opened.signatureCount, 2, "the signed file is the working document now");
  assert.equal(kernel.ui.getState().flags.savedAs, "signed");
});

test("signNow: a signature that does not pass the check is not downloaded and the document stays as it was", async () => {
  const kernel = await signingKernel({ signatures: 0, check: { ok: false, report: null } });
  assert.equal(await toStepFour(kernel), true);
  const before = kernel.store.getState();
  assert.equal(await signNow(kernel.editor), false);
  assert.equal(kernel.saved.length, 0, "nothing was downloaded");
  assert.equal(kernel.store.getState(), before, "the document is untouched");
  assert.equal(kernel.drawerOpen(), true, "the drawer stays with the failure");
  assert.equal(kernel.flow().run.failed, true);
  assert.equal(kernel.flow().run.stage, 3, "it failed in the check");
  assert.match(kernel.flow().run.message, /did not pass the check/);
});

test("signNow: a signed file that cannot be reopened was still downloaded, and a warning says so", async () => {
  const kernel = await signingKernel({ signatures: 0, signedFails: "VIEW_DAMAGED" });
  assert.equal(await toStepFour(kernel), true);
  assert.equal(await signNow(kernel.editor), true);
  assert.equal(kernel.saved.length, 1, "downloaded");
  assert.equal(kernel.drawerOpen(), false);
  const toast = kernel.ui.getState().toasts.at(-1);
  assert.equal(toast.tone, "warning");
  assert.match(toast.message, /could not be reopened/);
});

test("signNow: the signed file is reopened without the large-file question (the editor's own output; review of E-sign round 2)", async () => {
  // the same hand-over as E-sign's (review-product/e2e/d7b.mjs): a signed file over the limit (here 601 pages) was
  // asked about again ("Large file ... Open anyway"), and Cancel there gave "could not be reopened here"
  const kernel = await signingKernel({ signatures: 0, signedPages: 601 });
  kernel.answer({ confirm: false });
  assert.equal(await toStepFour(kernel), true);
  const asked = kernel.asked.length;
  assert.equal(await signNow(kernel.editor), true);
  assert.deepEqual(kernel.asked.slice(asked).map((dialog) => dialog.id), [], "no question");
  assert.equal(kernel.store.getState().pages.length, 601);
  const [opened] = Object.values(kernel.store.getState().sources);
  assert.equal(opened.signatureCount, 1, "the signed file is the working document");
  assert.equal(kernel.ui.getState().flags.savedAs, "signed");
});

// --- round 3 (BRIEF-ROUND3 E5): the user cancels the opening of the signed file -----------------------------------

const CANCELLED_OPENING = "Signed. The signed file was downloaded. You chose not to open it here: the editor still shows the document as it was.";

/** Presses the Cancel of the job "Opening…" the moment it appears (as round 2's certsign-cancel.mjs did); returns stop(). */
function cancelOpening(kernel) {
  const seen = { cancelled: false };
  const stop = kernel.ui.subscribe(() => {
    const job = kernel.ui.getState().job;
    if (!seen.cancelled && job && job.titleKey === "Opening…" && job.cancellable) seen.cancelled = kernel.actions.cancelJob();
  });
  return { seen, stop };
}

test("round 3 (E5): the opening of the signed file is cancelled by the user: the toast says so in the tone of a success, not as a failure", async () => {
  const kernel = await signingKernel({ signatures: 0 });
  assert.equal(await toStepFour(kernel), true);
  const before = kernel.store.getState();
  const { seen, stop } = cancelOpening(kernel);
  assert.equal(await signNow(kernel.editor), true, "the signing succeeded");
  stop();
  assert.equal(seen.cancelled, true, "the job 'Opening…' was cancelled");
  assert.equal(kernel.saved.length, 1, "the signed file was downloaded");
  assert.equal(kernel.saved[0].fileName, "hop-dong-signed.pdf");
  assert.equal(kernel.store.getState().pages, before.pages, "the editor still shows the document as it was");
  const [source] = Object.values(kernel.store.getState().sources);
  assert.deepEqual([source.name, source.signatureCount], ["hop-dong.pdf", 0], "the unsigned file");
  assert.equal(kernel.store.isDirty(), false);
  assert.notEqual(kernel.ui.getState().flags.savedAs, "signed", "nothing says the signed file is shown");
  assert.equal(kernel.drawerOpen(), false);
  const toasts = kernel.ui.getState().toasts;
  const toast = toasts.at(-1);
  assert.deepEqual([toast.tone, toast.message], ["success", CANCELLED_OPENING]);
  assert.ok(!toasts.some((entry) => /could not be reopened/.test(entry.message) || entry.tone === "warning"), JSON.stringify(toasts));
  assert.equal(
    translate(CANCELLED_OPENING, null, "vi"),
    "Đã ký. Tệp đã ký đã được tải xuống. Bạn đã chọn không mở tệp đó tại đây: trình chỉnh sửa vẫn hiển thị tài liệu như trước."
  );
  // a real failure keeps the warning (the test "a signed file that cannot be reopened ..." above), with its entry
  assert.ok(hasTranslation("Signed. The signed file was downloaded, but it could not be reopened here.", "vi"));
});

test("round 3 (E5), the other reopening: 'Add my signature only' whose opening is cancelled says nothing untrue (nothing at all) and keeps the edited document", async () => {
  // (looked at, not changed: replaceWithOriginal reopens the file the document was opened from; a cancel there leaves
  // the edited document as it is, signs nothing, downloads nothing and shows no toast)
  // at the start of the tool
  const start = await signingKernel({ signatures: 1 });
  start.store.addObjects([sample.rect(start.store.getState().pages[0].id)]);
  setIdentity(fakeIdentity(), { origin: "file", fileName: "signer1.pfx" });
  start.answer({ [SIGN_CHOICE_DIALOG]: "keep" });
  const atStart = cancelOpening(start);
  assert.equal(await startCertSign(start.editor), false, "the drawer does not open");
  atStart.stop();
  assert.equal(atStart.seen.cancelled, true);
  assert.deepEqual([objectCount(start), start.store.isDirty(), start.saved.length, start.ui.getState().toasts.length], [1, true, 0, 0], "the edit stays; nothing signed, downloaded or said");
  assert.equal(start.drawerOpen(), false);
  // at Sign and download, after the question of the start was asked again
  const press = await signedFileWithPendingInput();
  press.answer({ [SIGN_CHOICE_DIALOG]: "keep" });
  const atPress = cancelOpening(press);
  assert.equal(await signNow(press.editor), false);
  atPress.stop();
  assert.equal(atPress.seen.cancelled, true);
  assert.deepEqual([objectCount(press), press.saved.length, signedBytes(press).length, press.ui.getState().toasts.length], [1, 0, 0, 0]);
  assert.equal(press.drawerOpen(), true, "the drawer stays at step 4");
  assert.equal(signedKind(documentFacts(press.editor), press.flow()), "edits", "and says what would be signed now");
  assert.equal(press.flow().run?.failed ?? false, false, "no failure is shown");
});

test("signNow refuses a certificate that may not sign (blocked in step 1): nothing is built or signed", async () => {
  const kernel = await signingKernel({ signatures: 0 });
  assert.equal(await toStepFour(kernel, { identity: fakeIdentity({ certificate: { publicKey: { type: "RSA", bits: 1024, description: "RSA 1024" } } }) }), true);
  assert.equal(await signNow(kernel.editor), false);
  assert.equal(signedBytes(kernel).length, 0);
  assert.equal(kernel.saved.length, 0);
});

// --- signing#4: what is signed is what step 4 said ------------------------------------------------------------------

async function signedFileWithPendingInput() {
  const input = pendingInput();
  const kernel = await signingKernel({ signatures: 1, manifests: [input.manifest] });
  assert.equal(await toStepFour(kernel), true);
  // a text box typed while the drawer stands at step 4: the store does not hold it yet
  input.hold();
  assert.equal(signedKind(documentFacts(kernel.editor), kernel.flow()), "original", "step 4 says: the file as it is");
  return kernel;
}

test("signing#4: input still pending on a signed file is settled first and the question of the start is asked again; Cancel signs nothing", async () => {
  const kernel = await signedFileWithPendingInput();
  kernel.answer({ [SIGN_CHOICE_DIALOG]: undefined });
  assert.equal(await signNow(kernel.editor), false);
  const [question] = dialogsAsked(kernel, SIGN_CHOICE_DIALOG);
  assert.ok(question, "the question 'Add my signature only / Apply my edits and sign' is asked");
  assert.equal(question.props.kind, "signedWithEdits");
  assert.equal(question.props.signatureCount, 1);
  assert.equal(question.props.canKeep, true);
  assert.equal(builds(kernel).length, 0, "nothing was built");
  assert.equal(signedBytes(kernel).length, 0, "nothing was signed");
  assert.equal(kernel.saved.length, 0, "nothing was downloaded");
  assert.equal(objectCount(kernel), 1, "the typed input is in the document now");
  assert.equal(kernel.drawerOpen(), true, "the drawer stays");
  assert.equal(signedKind(documentFacts(kernel.editor), kernel.flow()), "edits", "and step 4 now tells the truth");
  assert.equal(kernel.flow().run?.failed ?? false, false, "no failure is shown");
});

test("signing#4: 'Apply my edits and sign' signs the edited copy, as the question says", async () => {
  const kernel = await signedFileWithPendingInput();
  kernel.answer({ [SIGN_CHOICE_DIALOG]: "apply" });
  assert.equal(await signNow(kernel.editor), true);
  assert.equal(builds(kernel).length, 1, "the edited document was built");
  const [built] = signedBytes(kernel);
  assert.deepEqual([...built.slice(0, 3)], [80, 68, 70], "the built copy was signed");
  assert.equal(kernel.saved.length, 1);
});

test("signing#4: 'Add my signature only' discards the edit and signs the file as it is", async () => {
  const kernel = await signedFileWithPendingInput();
  const source = kernel.store.getSourceBytes(Object.keys(kernel.store.getState().sources)[0]).slice();
  kernel.answer({ [SIGN_CHOICE_DIALOG]: "keep" });
  assert.equal(await signNow(kernel.editor), true);
  assert.equal(builds(kernel).length, 0, "nothing was rebuilt");
  assert.deepEqual([...signedBytes(kernel)[0]], [...source], "the original bytes were signed");
  assert.equal(kernel.saved.length, 1);
  const [opened] = Object.values(kernel.store.getState().sources);
  assert.equal(opened.signatureCount, 2, "the signed file (both signatures) is the working document");
});

test("signing#4 with the pointer: the press on the button takes the focus and the text box commits on that blur BEFORE the click; the question is asked all the same", async () => {
  const kernel = await signingKernel({ signatures: 1 });
  assert.equal(await toStepFour(kernel), true);
  kernel.answer({ [SIGN_CHOICE_DIALOG]: undefined });
  // pointerdown on "Sign and download": step 4 says "the file as it is"
  noteSignPress(kernel.editor);
  // the blur of the text box commits it (overlay/runtime.js endEditing), then the click arrives
  kernel.store.addObjects([sample.text(kernel.store.getState().pages[0].id, { text: "GHI-CHU-SAU 777" })]);
  assert.equal(signedKind(documentFacts(kernel.editor)), "edits", "at the click the store already holds the text");
  assert.equal(await signNow(kernel.editor), false);
  assert.equal(dialogsAsked(kernel, SIGN_CHOICE_DIALOG).length, 1, "the question of the start is asked");
  assert.equal(signedBytes(kernel).length, 0);
  assert.equal(kernel.saved.length, 0);
  // the next press: step 4 now says "edits" (the summary and the warning that the signature is not kept)
  noteSignPress(kernel.editor);
  kernel.answer({ [SIGN_CHOICE_DIALOG]: "apply" });
  assert.equal(await signNow(kernel.editor), true, "step 4 said 'edits' at this press: signed without a question");
  assert.equal(dialogsAsked(kernel, SIGN_CHOICE_DIALOG).length, 1);
});

test("signing#4: input pending on an unsigned file: nothing is signed, step 4 shows what would be signed now", async () => {
  const input = pendingInput();
  const kernel = await signingKernel({ signatures: 0, manifests: [input.manifest] });
  assert.equal(await toStepFour(kernel), true);
  input.hold();
  assert.equal(await signNow(kernel.editor), false);
  assert.equal(dialogsAsked(kernel, SIGN_CHOICE_DIALOG).length, 0, "no signature is at stake: nothing to ask");
  assert.equal(signedBytes(kernel).length, 0);
  assert.equal(kernel.saved.length, 0);
  assert.equal(signedKind(documentFacts(kernel.editor), kernel.flow()), "edits");
  assert.equal(kernel.flow().run.failed, false);
  assert.ok(kernel.flow().run.message, "a line says that the document changed");
  // the second press signs what step 4 now says
  assert.equal(await signNow(kernel.editor), true);
  assert.equal(builds(kernel).length, 1);
  assert.equal(kernel.saved.length, 1);
});

test("signing#4, the other way round: a flow started for an edited document that is unchanged again signs a new copy, as step 4 says", async () => {
  const kernel = await signingKernel({ signatures: 0 });
  kernel.store.addObjects([sample.rect(kernel.store.getState().pages[0].id)]);
  assert.equal(await toStepFour(kernel), true);
  assert.equal(kernel.flow().mode, "rebuild");
  kernel.actions.undo();
  assert.ok(kernel.store.pristineSourceId(), "the document is the untouched file again");
  assert.equal(signedKind(documentFacts(kernel.editor), kernel.flow()), "rewrite", "step 4 says a new copy is signed");
  assert.equal(await signNow(kernel.editor), true);
  assert.equal(builds(kernel).length, 1, "a new copy was built (the checks of the original never ran)");
});

// --- code#4 (NOTES M8): a question of the build that was cancelled is not a failure ------------------------------

async function markedFile() {
  const kernel = await signingKernel({ signatures: 0 });
  kernel.store.addObjects([sample.redact(kernel.store.getState().pages[0].id)]);
  assert.equal(await toStepFour(kernel), true);
  return kernel;
}

test("code#4: Cancel in 'Apply redactions and sign' leaves step 4 idle: no failure, nothing signed", async () => {
  const kernel = await markedFile();
  // the kernel of NOTES M8: buildOutput says why it stopped
  const build = kernel.actions.buildOutput;
  kernel.actions.buildOutput = async (request) => {
    const output = await build(request);
    if (!output) request.onStopped?.("cancelled");
    return output;
  };
  kernel.answer({ export: null });
  assert.equal(await signNow(kernel.editor), false);
  assert.equal(dialogsAsked(kernel, "export").length, 1);
  assert.equal(signedBytes(kernel).length, 0);
  assert.equal(kernel.flow().run, null, "step 4 is idle again");
  assert.equal(kernel.drawerOpen(), true);
});

test("code#4: a build that failed without saying so (onStopped 'failed', or a kernel without onStopped) is shown as a failure", async () => {
  for (const stopped of ["failed", null]) {
    const kernel = await markedFile();
    kernel.actions.buildOutput = async (request) => {
      if (stopped) request.onStopped?.(stopped);
      return null;
    };
    assert.equal(await signNow(kernel.editor), false);
    assert.equal(kernel.flow().run.failed, true, String(stopped));
    assert.equal(kernel.flow().run.stage, 1);
    assert.match(kernel.flow().run.message, /could not be prepared/);
  }
});

test("signNow: a second press while the first is being prepared does nothing", async () => {
  const kernel = await signingKernel({ signatures: 0 });
  assert.equal(await toStepFour(kernel), true);
  const [one, two] = await Promise.all([signNow(kernel.editor), signNow(kernel.editor)]);
  assert.deepEqual([one, two], [true, false]);
  await flush();
  assert.equal(kernel.saved.length, 1);
  assert.equal(signedBytes(kernel).length, 1);
});
