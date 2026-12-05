// "E-sign" (Ký điện tử), BRIEF-ESIGN 2.2 / 2.3: everything the four-step drawer does that is not drawing a
// control. No React and no engine here: the server (esignApi.js), the engine (engine/esign, loaded on first use)
// and the painter of the box come in as parameters (`deps`), so that the order of the steps and what every
// failure leads to are tested with fakes (tests/pdfEsignFlow.test.mjs).
//
//   startEsign(editor)               the tool activator: a view-only document gets the dialog of the certificate
//                                    tool ("This file cannot be signed here"); otherwise the drawer opens (an open
//                                    "Sign with certificate" drawer gives way: one signing flow at a time)
//   esignAccountChanged(editor, f)   the signed-in account as the drawer sees it (useAuth): the first call binds
//                                    the flow to it; another account, or nobody (the session ended), closes the
//                                    flow and forgets what it held (the picture, a signed file waiting for "Try
//                                    again"), with a notice when the session ended
//   setEsignStep / closeEsign / cancelEsign / escapeEsign   the steps; step 3 is the box on a page
//   runEsignEffects                  the effect executor for the box: the box is the rectangle of the certificate
//                                    flow (the reducer's pseudo object SIGNATURE_FIELD_ID, drawn with the reducer's
//                                    certSign tool, fieldGeometry.js for every move and resize)
//   esignNow(editor, deps)           "Sign and download" (2.3):
//                                      0. the consent must be ticked: otherwise nothing is built or sent
//                                      1. pending input is settled; nothing starts while a pointer gesture runs
//                                      2. a view-only document is not e-signed (the dialog of the certificate tool)
//                                      3. B0 = the document as the export writes it now (actions.buildOutput),
//                                         originalSha256 = SHA-256 of B0
//                                      4. POST the certificate with `consent: true` (the consent is part of the
//                                         record, BRIEF-ROUND2 D3): the server answers with its facts (ID, time, IP,
//                                         email). Unreachable or refused: a sentence, nothing downloaded
//                                      5. B1 = applyEsign(B0): the box, the foot lines, the certificate page, the marker
//                                      6. signedSha256 = SHA-256 of B1, POST complete; only when the server confirmed
//                                         it is B1 handed out as <name>-signed.pdf. When this call fails B1 stays in
//                                         memory: "Try again" (retryEsign) or Cancel
//                                      7. B1 becomes the working document, as after "Sign with certificate"
//                                         (BRIEF-ROUND2 D7): the page shows the box and the certificate page, the
//                                         panel "Signatures" opens and checks the file, nothing is unsaved. The result
//                                         stays in the drawer until "Done" although the document the flow belonged
//                                         to was replaced (a hand-over: forgetEsign keeps the result, forgets the
//                                         picture and the waiting bytes). Two exceptions keep the working document:
//                                         it was changed while B1 waited for "Try again" (those changes are in no
//                                         file), or B1 cannot be opened here; the result says which
//   retryEsign(editor, deps)         "Try again" after step 6 failed: only the confirmation is sent again
//   leaveEsignFor(editor)            another signing flow is chosen: asks first when the flow holds something the
//                                    user made (signing/index.js wraps the activator of "Sign with certificate");
//                                    startEsign asks the same of an open certificate drawer that holds typed input
//   esignDrawerGone(editor)          the drawer was unmounted: the flow goes with it (not during the hand-over of 7.)
//   esignMarkersInUse(editor, load)  the document IDs the files in use carry (step 4); a look at the bytes without
//                                    the PDF library first (verify/docId.js findEsignMarkers, BRIEF-ROUND2 D8): no
//                                    candidate, no engine; the same look before "Sign and download" reads a marker
//   esignFootHint / esignBoxSummary  what the foot of the drawer and the summary of step 4 say (D9.2, D9.3)
//
// B0 is what "Download" writes now (brief 2.3.3): for an untouched file its own bytes, so that the fingerprint
// printed "before signing" is the fingerprint of the file the signer and the other party hold, the same at every
// signing. A copy the export rebuilds when the document was changed, and also for an untouched file that is
// protected with a password (an encrypted original cannot be written on: the e-signed copy opens without the
// password, step 4 says so) or carries digital signatures (they are not kept in an e-signed copy, which is a
// rewritten document; step 4 says so). The certificate page then calls the fingerprint that of "the copy
// prepared for signing".
//
// The certificate this signing follows (a file that was e-signed before): its ID is sent whenever one file in use
// carries a marker; previousSha256 (the hash of that file) only while the document is still EXACTLY that file,
// so that the server's chain check says what it can say: this signing started from exactly the e-signed file.
//
// The flow is plain data in the feature bag "esign" of the UI store; the signature picture and a signed file
// waiting for "Try again" live in module memory, per editor, and are forgotten with the flow (and with the document
// they belong to: after the signing only the result outlives it, see 7.).
import { getLanguage, t, tk } from "../../../../i18n/index.js";
import { isPdfEditorError, throwIfAborted } from "../../engine/errors.js";
import { pristineSourceId, sourcesInUse } from "../../model/selectors.js";
import { normalizeFileName } from "../../model/store.js";
// (library-free: the scope of the IP address the server recorded, as the certificate page prints it)
import { ipScope } from "../../engine/esign/facts.js";
import { SIGNATURE_FIELD_ID, SIGNATURE_FIELD_TYPE } from "../../tools/interaction.js";
import { outputBaseName, pdfFileName } from "../../ui/fileNames.js";
import { closeFlow as closeCertificateFlow, holdsInput as certificateHoldsInput } from "../certSignFlow.js";
import { fieldAfterMove, fieldAfterResize, fieldFrame, fieldFromBox, fieldFromCreateEffect, fieldScreenBox, fieldWithMillimetres, presetField } from "../fieldGeometry.js";
import { PANEL_ID, SIGN_CHOICE_DIALOG } from "../state.js";
import { isEsignApiError } from "./esignApi.js";
import { ESIGN_BOX_DEFAULT_SIZE, boxLines } from "./esignBoxLayout.js";
import { buildEsignLabels, checkLabelKeys } from "./esignLabels.js";
// (library-free: the document IDs a file may carry, read from its bytes without the PDF library; the look behind
// scanEsignMarkers, which also says whether the name was seen with a value it cannot read)
import { findEsignMarkers } from "./verify/docId.js";

export const ESIGN_FEATURE = "esign";
export const ESIGN_DRAWER_ID = "esign";
export const ESIGN_TOOL = "esign";
/** The notice when the session ended while the drawer was open. */
export const ESIGN_SESSION_NOTICE = "esign-session-ended";
export const SIGNER_NAME_MAX = 120;
export const METHODS = Object.freeze(["draw", "type", "upload", "saved"]);

export const ESIGN_STEPS = Object.freeze([
  Object.freeze({ id: 1, label: tk("Signer") }),
  Object.freeze({ id: 2, label: tk("Signature") }),
  Object.freeze({ id: 3, label: tk("Signature box") }),
  Object.freeze({ id: 4, label: tk("Sign") })
]);
/** The four named stages of "Sign and download". */
export const ESIGN_STAGES = Object.freeze([tk("Preparing the document…"), tk("Recording the signing on the server…"), tk("Writing the certificate of signing…"), tk("Confirming with the server…")]);

export const TEXTS = Object.freeze({
  sessionEnded: tk("Your session has ended, so the e-signing was stopped and nothing was downloaded. Sign in again to e-sign the document."),
  noAccount: tk("You are not signed in, so the document cannot be e-signed here. Sign in again first: your document stays open."),
  noEmail: tk("Your account has no email address, so the document cannot be e-signed: the certificate of signing names the signing email. Add an email address to your profile first."),
  noName: tk("Type the signer's name."),
  noPicture: tk("Make the signature first: draw it, type it or choose an image."),
  noBox: tk("Place the signature box on a page."),
  noConsent: tk("Tick the box to agree to sign electronically. Nothing is sent before that."),
  positionLost: tk("The page of the signature box is no longer in the document. Place the box again."),
  positionReplaced: tk("The page of the signature box is no longer in the document. A new box was placed on page {number}: check its position."),
  failedBuild: tk("The document could not be prepared, so nothing was signed or downloaded. Your document is unchanged."),
  labelsMissing: tk("The certificate of signing cannot be written in this version of the editor, so nothing was sent or downloaded. Reload the page and try again."),
  oddAnswer: tk("The server's answer does not belong to this document, so nothing was signed or downloaded."),
  writeFailed: tk("The signed file could not be written, so nothing was downloaded. Your document is unchanged."),
  createOffline: tk("The server could not be reached, so nothing was signed or downloaded. Check the connection and try again."),
  createSignedOut: tk("Your session has ended, so nothing was signed or downloaded. Sign in again, then e-sign the document."),
  createRefused: tk("The server refused to record this signing, so nothing was signed or downloaded."),
  createRateLimited: tk("This account has e-signed too many documents in the last hour. Nothing was signed or downloaded: try again later."),
  createServer: tk("The server could not record this signing, so nothing was signed or downloaded. Try again later."),
  completeOffline: tk("The signed file is ready, but the server could not be reached to confirm it, so it was not downloaded. Check the connection, then choose Try again."),
  completeServer: tk("The signed file is ready, but the server did not confirm it, so it was not downloaded. Choose Try again."),
  completeRateLimited: tk("The signed file is ready, but the server is busy and did not confirm it, so it was not downloaded. Wait a moment, then choose Try again."),
  completeRefused: tk("The server did not accept the signed file, so it was not downloaded. Sign again to make a new certificate of signing."),
  completeSignedOut: tk("Your session has ended before the server confirmed the signed file, so it was not downloaded. Sign in again, then e-sign the document again.")
});

const CREATE_MESSAGES = Object.freeze({
  ESIGN_API_OFFLINE: TEXTS.createOffline,
  ESIGN_API_SIGNED_OUT: TEXTS.createSignedOut,
  ESIGN_API_REFUSED: TEXTS.createRefused,
  ESIGN_API_RATE_LIMITED: TEXTS.createRateLimited,
  ESIGN_API_SERVER: TEXTS.createServer
});
const COMPLETE_MESSAGES = Object.freeze({
  ESIGN_API_OFFLINE: TEXTS.completeOffline,
  ESIGN_API_SIGNED_OUT: TEXTS.completeSignedOut,
  ESIGN_API_REFUSED: TEXTS.completeRefused,
  ESIGN_API_RATE_LIMITED: TEXTS.completeRateLimited,
  ESIGN_API_SERVER: TEXTS.completeServer
});
/** After these failures of the confirmation "Try again" can help; after the others the signed file is dropped. */
const RETRY_CODES = new Set(["ESIGN_API_OFFLINE", "ESIGN_API_SERVER", "ESIGN_API_RATE_LIMITED"]);

let flowSeed = 0;
const memory = new WeakMap(); // editor -> { picture, pending, held }
const markerCache = new WeakMap(); // editor -> Map(sourceId -> Promise<document ID | null>): the bytes of a source never change
const pseudoObjects = new WeakMap(); // editor -> unregister function of the box
const running = new WeakSet(); // editors whose "Sign and download" or "Try again" runs
const handovers = new WeakMap(); // editor -> id of the flow whose signed file is replacing the document (deliver)

const memoryOf = (editor) => {
  if (!memory.has(editor)) memory.set(editor, { picture: null, pending: null, held: false });
  return memory.get(editor);
};

/** The e-sign flow of the drawer, or null. */
export const readEsign = (ui) => ui.getFeatureState(ESIGN_FEATURE) || null;
const flowOf = (editor) => readEsign(editor.ui);
const patchFlow = (editor, patch) => {
  const flow = flowOf(editor);
  if (flow) editor.ui.setFeatureState(ESIGN_FEATURE, { ...flow, ...patch });
};
const scaleOf = (editor) => (pageId) => editor.viewer.getPageView?.(pageId)?.scale || editor.viewer.getScale?.() || 1;

/** The picture of the signature of the open flow ({ png, width, height, dataUrl }), or null. Not part of any store. */
export const getEsignPicture = (editor) => (flowOf(editor) ? memoryOf(editor).picture : null);
/** True while a signed file waits for the server's confirmation ("Try again"). */
export const hasPendingEsign = (editor) => Boolean(flowOf(editor) && memoryOf(editor).pending);

// bidirectional controls (embeddings, overrides, isolates, LRM / RLM / ALM): they reverse what follows when the
// name is shown; and the invisible zero-width space, word joiner and byte order mark. The server removes them as
// well, and it refuses a name without one visible character (as esignBlock does: noName)
const BIDI_CONTROLS = new RegExp(
  "[" + String.fromCharCode(0x202a) + "-" + String.fromCharCode(0x202e) + String.fromCharCode(0x2066) + "-" + String.fromCharCode(0x2069) + String.fromCharCode(0x200e) + String.fromCharCode(0x200f) + String.fromCharCode(0x061c) + String.fromCharCode(0x200b) + String.fromCharCode(0x2060) + String.fromCharCode(0xfeff) + "]",
  "g"
);
const VISIBLE = /[^\s\p{Cf}]/u;

/** The name that is signed with: what the user typed, else the full name of the account; at most 120 characters. */
export function signerNameOf(flow) {
  if (!flow) return "";
  const typed = typeof flow.name === "string" ? flow.name : flow.fullName || "";
  // (by code points: a name is never cut inside a character)
  const name = Array.from(typed.replace(BIDI_CONTROLS, "").replace(/\s+/g, " ").trim()).slice(0, SIGNER_NAME_MAX).join("").trim();
  return VISIBLE.test(name) ? name : "";
}

/**
 * The signer as the application knows the signed-in account (useAuth().user): { fullName, email, emailVerified }.
 * The email counts as verified only when the account PROVED it (email_verified_at: the email link was followed;
 * the server prints "(verified)" by the same rule).
 */
export function signerFactsOf(user) {
  const full = typeof user?.full_name === "string" && user.full_name.trim() ? user.full_name : [user?.first_name, user?.last_name].filter((part) => typeof part === "string" && part.trim()).join(" ");
  return {
    fullName: String(full || "").replace(/\s+/g, " ").trim(),
    email: typeof user?.email === "string" ? user.email.trim() : "",
    emailVerified: (user?.email_verified === true || Number(user?.email_verified) === 1) && Boolean(user?.email_verified_at)
  };
}

/**
 * Why the drawer cannot go on from its step: a tk() text, or null.
 * @param {object} flow
 * @param {{ hasPicture?: boolean, pageIds?: string[] }} [facts]  pageIds: the pages of the document (the box must
 *        be on one of them; without the list that is not checked)
 */
export function esignBlock(flow, { hasPicture = false, pageIds = null } = {}) {
  if (!flow) return null;
  const box = () => {
    if (!flow.field) return TEXTS.noBox;
    if (Array.isArray(pageIds) && !pageIds.includes(flow.field.pageId)) return TEXTS.positionLost;
    return null;
  };
  const signer = () => {
    if (!flow.account) return TEXTS.noAccount;
    if (!flow.email) return TEXTS.noEmail;
    if (!signerNameOf(flow)) return TEXTS.noName;
    return null;
  };
  if (flow.step === 1) return signer();
  if (flow.step === 2) return signer();
  if (flow.step === 3) return signer() || (hasPicture ? null : TEXTS.noPicture) || box();
  return signer() || (hasPicture ? null : TEXTS.noPicture) || box() || (flow.consent ? null : TEXTS.noConsent);
}

/**
 * The sentence at the foot of the drawer, next to its buttons: why the drawer cannot go on (esignBlock), except
 * what the step already says in its own body: step 1 without an account or without an email shows its sentence
 * there (BRIEF-ROUND2 D9.2: once, not again next to the disabled button). A tk() text, or null.
 * @param {object} flow
 * @param {{ hasPicture?: boolean, pageIds?: string[] }} [facts]  as esignBlock
 */
export function esignFootHint(flow, facts) {
  const block = esignBlock(flow, facts);
  return flow?.step === 1 && (block === TEXTS.noAccount || block === TEXTS.noEmail) ? null : block;
}

/**
 * The line "Signature box" of the summary of step 4: { key (a tk() text), params }. A box whose page went away says
 * what the hint of the step says (BRIEF-ROUND2 D9.3), not "Not placed yet".
 * @param {object} flow
 * @param {Array<{ id: string }>} pages  the pages of the document
 */
export function esignBoxSummary(flow, pages) {
  if (!flow?.field) return { key: tk("Not placed yet"), params: {} };
  const index = (pages || []).findIndex((page) => page.id === flow.field.pageId);
  if (index < 0) return { key: tk("Its page is no longer in the document"), params: {} };
  return { key: tk("Page {number}"), params: { number: index + 1 } };
}

/** What the summary of step 4 says about the document right now. */
export function esignDocumentFacts(editor) {
  const state = editor.store.getState();
  return {
    // the name the certificate prints: the file's own name, or as the app bar shows it ("<name>.pdf")
    fileName: printedFileName(state, ""),
    pageCount: state.pages.length,
    signatures: sourcesInUse(state).reduce((sum, source) => sum + (source.signatureCount || 0), 0),
    // a file protected with a password: the e-signed copy opens without it
    encrypted: sourcesInUse(state).some((source) => source.encrypted),
    viewOnly: Boolean(editor.ui.getState().flags.viewOnly)
  };
}

// --- opening and closing ----------------------------------------------------------------------------------------

/**
 * The tool activator of "E-sign": the checks before the drawer, then the drawer.
 * @returns {Promise<boolean>} true when the drawer is open
 */
export async function startEsign(editor) {
  const { store, ui } = editor;
  if (!store.getState().pages.length) return false;
  if (ui.getState().drawer?.id === ESIGN_DRAWER_ID && flowOf(editor)) return true;
  // a file the editor can only show is not e-signed: its rewritten copy cannot be made (the certificate tool's dialog)
  const { viewOnly } = ui.getState().flags;
  if (viewOnly) {
    await ui.showDialog(SIGN_CHOICE_DIALOG, { kind: "cannotSign", code: viewOnly.code, params: viewOnly.params || {} });
    return false;
  }
  // one signing flow at a time; what the user typed in the certificate drawer is not discarded without a question
  if (certificateHoldsInput(editor)) {
    const discard = await editor.actions.confirm({ title: t("Cancel signing?"), message: t("What you typed will be discarded."), confirmLabel: t("Cancel signing"), cancelLabel: t("Go back"), tone: "warning" });
    if (!discard) return false;
  }
  closeCertificateFlow(editor);
  forgetMemory(editor);
  flowSeed += 1;
  ui.dismissNotice(ESIGN_SESSION_NOTICE);
  ui.setFeatureState(ESIGN_FEATURE, {
    id: flowSeed,
    step: 1,
    account: undefined, // bound by esignAccountChanged when the drawer first sees the account
    fullName: "",
    email: "",
    emailVerified: false,
    name: null, // what the user typed; null = the full name of the account
    method: null, // how the picture was made: "draw" | "type" | "upload" | "saved"
    pictureVersion: 0,
    field: null, // the box: { pageId, rect } in user space
    positioning: false,
    details: true, // "Show frame and details"
    footer: true, // "Print the document ID at the foot of every page"
    consent: false,
    fileName: outputBaseName({ fileName: store.getState().fileName, purpose: "sign" }),
    run: null, // { stage: 0..4, failed, message, retry }: the last attempt
    result: null // { docId, fileName, verifyUrl, signedAt }: after a successful signing
  });
  ui.openDrawer(ESIGN_DRAWER_ID, {});
  return true;
}

function forgetMemory(editor) {
  memory.delete(editor);
}

/**
 * The signed-in account as the drawer sees it.
 * @param {{ account: string | null, fullName?: string, email?: string, emailVerified?: boolean } | null} facts
 * @returns {boolean} true when the flow was closed because the account changed
 */
export function esignAccountChanged(editor, facts) {
  const flow = flowOf(editor);
  if (!flow) return false;
  const account = typeof facts?.account === "string" && facts.account ? facts.account : null;
  const details = { fullName: String(facts?.fullName || "").trim(), email: String(facts?.email || "").trim(), emailVerified: Boolean(facts?.emailVerified) };
  if (flow.account === undefined) {
    patchFlow(editor, { account, ...details });
    return false;
  }
  if (flow.account !== account) {
    // another person, or nobody: nothing of this signing stays (the picture, a signed file waiting for "Try again").
    // After a result nothing was stopped: the file was downloaded and confirmed, so the sentence "the e-signing was
    // stopped and nothing was downloaded" would be false (review of round 2); the kernel's own notice of the ended
    // session is enough then.
    const completed = Boolean(flow.result);
    closeEsign(editor);
    if (!account && !completed) editor.ui.addNotice({ id: ESIGN_SESSION_NOTICE, tone: "info", text: TEXTS.sessionEnded, scope: "session" });
    return true;
  }
  if (flow.fullName !== details.fullName || flow.email !== details.email || flow.emailVerified !== details.emailVerified) patchFlow(editor, details);
  return false;
}

/** Cancel, Done, the document went away, the editor is left: nothing of the flow stays. */
export function closeEsign(editor) {
  const flow = flowOf(editor);
  if (flow?.positioning || pseudoObjects.has(editor)) leavePositioning(editor);
  forgetMemory(editor);
  if (flow) editor.ui.setFeatureState(ESIGN_FEATURE, null);
  if (editor.ui.getState().drawer?.id === ESIGN_DRAWER_ID) editor.ui.closeDrawer();
}

/** True while the signed file of this flow replaces the document (deliver): its result outlives the old document. */
const handingOver = (editor, flow) => Boolean(flow?.result) && handovers.get(editor) === flow.id;

/**
 * The drawer was unmounted (EsignDrawer.jsx): another drawer took its place, or the document was reset. The flow
 * goes with it, except while its signed file replaces the document: deliver opens the drawer again with the result.
 */
export function esignDrawerGone(editor) {
  if (editor.ui.getState().drawer?.id === ESIGN_DRAWER_ID) return;
  const flow = flowOf(editor);
  if (handingOver(editor, flow)) return;
  closeEsign(editor);
}

/** The user ends the flow (Escape, Cancel, the X, Done): closed, and the keyboard goes to the tool bar. */
export function cancelEsign(editor) {
  closeEsign(editor);
  editor.actions.focusElement?.("toolbar");
}

/**
 * True when closing would discard something the user made: a drawn or uploaded signature (also one that step 2
 * holds and Next has not taken yet: holdEsignInput), a signed file waiting for "Try again".
 */
export function holdsEsignInput(editor) {
  const flow = flowOf(editor);
  if (!flow || flow.result) return false;
  const kept = memoryOf(editor);
  return Boolean(kept.pending) || Boolean(kept.held) || Boolean(kept.picture && (flow.method === "draw" || flow.method === "upload"));
}

/** Step 2 tells whether its drawing pad or image tab holds something (only whether, never what). */
export function holdEsignInput(editor, held) {
  if (!editor) return;
  if (!held && !memory.has(editor)) return;
  memoryOf(editor).held = Boolean(held);
}

/** The question before what the flow holds is discarded (Escape, another signing flow). */
const confirmDiscard = (editor) =>
  editor.actions.confirm({
    title: t("Cancel e-signing?"),
    message: memoryOf(editor).pending ? t("The signed file has not been downloaded yet and will be discarded.") : t("The signature you made will be discarded."),
    confirmLabel: t("Cancel e-signing"),
    cancelLabel: t("Go back"),
    tone: "warning"
  });

/**
 * Another signing flow ("Sign with certificate") is chosen while the E-sign flow is open: when the flow holds
 * something the user made, the same question as Escape; "Go back" keeps the flow and the other tool is not
 * started. Nothing held: nothing is asked (the drawer gives way when the other one opens).
 * @returns {Promise<boolean>} true when the other flow may start
 */
export async function leaveEsignFor(editor) {
  const flow = flowOf(editor);
  if (!flow) return true;
  if (running.has(editor)) return false;
  if (!holdsEsignInput(editor)) return true;
  const discard = await confirmDiscard(editor);
  const now = flowOf(editor);
  if (!now) return true;
  if (!discard || now.id !== flow.id) return false;
  closeEsign(editor);
  return true;
}

/**
 * Escape while the drawer is open (the feature command "escape"): one level at a time, as in the certificate
 * drawer: whatever else uses the key comes first (a job, a dialog, a view, the search, a text box, a gesture, a
 * selection such as the box, a tool other than Select); otherwise the flow is cancelled, after a question when
 * it holds something the user made.
 * @returns {boolean} true when the key was used
 */
export function escapeEsign(editor, event = {}) {
  const { ui } = editor;
  const state = ui.getState();
  if (state.drawer?.id !== ESIGN_DRAWER_ID || !flowOf(editor)) return false;
  if (state.job || state.dialogs.length || state.view) return false;
  if (event.scope === "search" || event.scope === "text" || event.scope === "organiser") return false;
  const { mode, selection, tool } = state.interaction;
  if (mode !== "idle" || selection.length || tool !== "select") return false;
  if (running.has(editor)) return true;
  if (!holdsEsignInput(editor)) {
    cancelEsign(editor);
    return true;
  }
  const flow = flowOf(editor);
  confirmDiscard(editor).then((discard) => {
    if (discard && flowOf(editor)?.id === flow.id) cancelEsign(editor);
  });
  return true;
}

// --- steps and settings ------------------------------------------------------------------------------------------

function enterPositioning(editor) {
  const { ui } = editor;
  if (!pseudoObjects.has(editor)) pseudoObjects.set(editor, ui.registerPseudoObject(SIGNATURE_FIELD_ID, SIGNATURE_FIELD_TYPE));
  if (flowOf(editor)?.field) {
    ui.runInteraction({ type: "tool", tool: "select" });
    ui.runInteraction({ type: "setSelection", ids: [SIGNATURE_FIELD_ID] });
  } else {
    ui.runInteraction({ type: "tool", tool: "certSign" });
  }
}

function leavePositioning(editor) {
  const { ui } = editor;
  const { tool, selection } = ui.getState().interaction;
  if (tool === "certSign") ui.runInteraction({ type: "tool", tool: "select" });
  else if (selection.includes(SIGNATURE_FIELD_ID)) ui.runInteraction({ type: "setSelection", ids: selection.filter((id) => id !== SIGNATURE_FIELD_ID) });
  pseudoObjects.get(editor)?.();
  pseudoObjects.delete(editor);
}

/** The page the user is looking at (for the default place of the box). */
function pageInView(editor) {
  const { pages } = editor.store.getState();
  const number = editor.viewer.getSnapshot?.().currentPageNumber || 1;
  return pages[Math.max(0, Math.min(pages.length, number) - 1)] || pages[0] || null;
}

/** Goes to a step. Step 3 places the box at the lower right of the page in view when there is none yet. */
export function setEsignStep(editor, wanted) {
  const flow = flowOf(editor);
  if (!flow || flow.result || memoryOf(editor).pending) return;
  const step = Math.min(4, Math.max(1, Math.round(wanted) || 1));
  // a box whose page went away is placed anew
  const pages = editor.store.getState().pages;
  let field = flow.field;
  if (step === 3 && field && !pages.some((page) => page.id === field.pageId)) {
    patchFlow(editor, { field: null });
    field = null;
  }
  if (step === 3 && !field) {
    const page = pageInView(editor);
    if (page) {
      patchFlow(editor, { field: presetField(page, "bottomRight", ESIGN_BOX_DEFAULT_SIZE) });
      editor.viewer.scrollToPage?.(page.id, { rect: flowOf(editor).field.rect, align: "center" });
    }
  }
  if (step === 3) enterPositioning(editor);
  else if (flow.positioning || pseudoObjects.has(editor)) leavePositioning(editor);
  patchFlow(editor, { step, positioning: step === 3, run: null });
}

/** Changes settings of the flow: name, details, footer, consent, fileName. Ignored while a signed file waits or after the result. */
export function updateEsign(editor, patch) {
  const flow = flowOf(editor);
  if (!flow || flow.result || memoryOf(editor).pending) return;
  const next = {};
  // (room for spaces the name loses when it is tidied; never cut inside a character)
  if (typeof patch.name === "string") next.name = Array.from(patch.name).slice(0, SIGNER_NAME_MAX * 2).join("");
  for (const key of ["details", "footer", "consent"]) if (typeof patch[key] === "boolean") next[key] = patch[key];
  if (typeof patch.fileName === "string") next.fileName = patch.fileName;
  patchFlow(editor, { ...next, run: null });
}

/** The signature picture of the flow and how it was made. */
export function setEsignPicture(editor, picture, method) {
  const flow = flowOf(editor);
  if (!flow || flow.result || memoryOf(editor).pending) return false;
  if (!picture?.png || !(picture.width > 0) || !(picture.height > 0) || !METHODS.includes(method)) return false;
  memoryOf(editor).picture = picture;
  patchFlow(editor, { method, pictureVersion: flow.pictureVersion + 1, run: null });
  return true;
}

// --- the box ---------------------------------------------------------------------------------------------------------

function setField(editor, field) {
  patchFlow(editor, { field, run: null });
  if (!field) return;
  const { ui } = editor;
  if (ui.getState().interaction.tool === "certSign") ui.runInteraction({ type: "tool", tool: "select" });
  if (!ui.getState().interaction.selection.includes(SIGNATURE_FIELD_ID)) ui.runInteraction({ type: "setSelection", ids: [SIGNATURE_FIELD_ID] });
}

/** The effect executor: the reducer's create / move / resize / delete of the box while step 3 is open. */
export function runEsignEffects(editor, effects) {
  const flow = flowOf(editor);
  if (!flow?.positioning) return;
  const pages = editor.store.getState().pages;
  const scale = scaleOf(editor);
  for (const effect of effects || []) {
    const current = flowOf(editor);
    if (!current) return;
    if (effect.type === "create" && effect.tool === "certSign") {
      const page = pages.find((candidate) => candidate.id === effect.pageId);
      const field = page ? fieldFromCreateEffect(effect, page, scale(page.id)) : null;
      if (field) patchFlow(editor, { field, run: null });
    } else if (effect.type === "move" && effect.ids?.includes(SIGNATURE_FIELD_ID) && current.field) {
      patchFlow(editor, { field: fieldAfterMove(current.field, effect, { pages, scaleOf: scale }), run: null });
    } else if (effect.type === "resize" && effect.id === SIGNATURE_FIELD_ID && current.field) {
      const page = pages.find((candidate) => candidate.id === current.field.pageId);
      patchFlow(editor, { field: fieldAfterResize(current.field, effect, page, page ? scale(page.id) : 1), run: null });
    } else if (effect.type === "delete" && effect.ids?.includes(SIGNATURE_FIELD_ID)) {
      patchFlow(editor, { field: null, run: null });
      editor.ui.runInteraction({ type: "tool", tool: "certSign" });
    }
  }
}

/** Removes the box: in step 3 the next drag draws a new one. */
export function clearEsignBox(editor) {
  const flow = flowOf(editor);
  if (!flow) return;
  patchFlow(editor, { field: null, run: null });
  if (flow.positioning) editor.ui.runInteraction({ type: "tool", tool: "certSign" });
}

/** A preset place on a page: "bottomRight" | "bottomLeft" | "topRight"; the size of the box is kept. */
export function placeEsignBox(editor, pageId, preset) {
  const flow = flowOf(editor);
  const pages = editor.store.getState().pages;
  const page = pages.find((candidate) => candidate.id === pageId);
  if (!flow || !page) return false;
  const old = flow.field ? pages.find((candidate) => candidate.id === flow.field.pageId) : null;
  const box = old ? fieldScreenBox(flow.field, old) : null;
  setField(editor, presetField(page, preset, box ? [box.width, box.height] : ESIGN_BOX_DEFAULT_SIZE));
  editor.viewer.scrollToPage?.(page.id, { rect: flowOf(editor).field.rect, align: "center" });
  return true;
}

/** The numbers of the box form (millimetres from the top-left corner of the visible page). */
export function setEsignBoxMillimetres(editor, patch) {
  const flow = flowOf(editor);
  const page = flow?.field ? editor.store.getState().pages.find((candidate) => candidate.id === flow.field.pageId) : null;
  if (!page) return false;
  setField(editor, fieldWithMillimetres(flow.field, page, patch));
  return true;
}

/** Arrow keys on the selected box: moves it by `distance` points as seen on screen. */
export function nudgeEsignBox(editor, key, distance) {
  const flow = flowOf(editor);
  const page = flow?.field ? editor.store.getState().pages.find((candidate) => candidate.id === flow.field.pageId) : null;
  const unit = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[key];
  if (!page || !unit || !flow.positioning) return false;
  const box = fieldScreenBox(flow.field, page);
  patchFlow(editor, { field: fieldFromBox(page, { ...box, left: box.left + unit[0] * distance, top: box.top + unit[1] * distance }), run: null });
  return true;
}

// --- signing -------------------------------------------------------------------------------------------------------

class FlowStop extends Error {
  /** text: the sentence for step 4 ("" = none: a cancellation); retry: the signed file is kept for "Try again" */
  constructor(text, { retry = false } = {}) {
    super("the e-sign flow stopped");
    this.text = text;
    this.retry = retry;
  }
}

const apiCode = (error) => (isEsignApiError(error) ? error.code : "ESIGN_API_SERVER");
/** The name of the application for the certificate page: what the interface shows, at most 80 characters. */
const APP_NAME_MAX = 80;
const appNameOf = (deps) => Array.from(String(deps?.appName || "").trim()).slice(0, APP_NAME_MAX).join("") || "PDF";

/**
 * The marker of one source (read once per source: its bytes never change), or null. The bytes are looked at
 * WITHOUT the PDF library first (verify/docId.js findEsignMarkers, the look behind scanEsignMarkers, BRIEF-ROUND2
 * D8): without a candidate the file has no marker, and neither the engine nor the PDF library is loaded (on a large
 * file the engine's reading takes seconds of the main thread); with one, the engine's readEsignMarker decides, as the
 * writer reads the file. A candidate is what the editor's check (verify/verifyState.js) counts as one: an ID the look
 * read, or the name with a value the look cannot read (an indirect object, a UTF-16 string), which the engine reads;
 * so that step 4 and the panel agree about the same file. What the look cannot see (a marker in an object stream
 * with another filter than Flate, a name written with #-escapes) counts as no marker: a file can always leave its
 * marker out, and a match never depends on it.
 * @param {() => Promise<object> | object} loadEngine   the module engine/esign/index.js
 */
function markerOfSource(editor, loadEngine, sourceId, bytes) {
  if (!markerCache.has(editor)) markerCache.set(editor, new Map());
  const cache = markerCache.get(editor);
  if (!cache.has(sourceId)) {
    const reading = Promise.resolve()
      .then(() => findEsignMarkers(bytes))
      .then(async (look) => {
        if (!(look?.ids?.length > 0 || look?.named === true)) return null;
        const engine = await loadEngine();
        // (a copy: whoever reads it may hand it to a worker)
        return engine.readEsignMarker(bytes.slice());
      })
      .then(
        (docId) => (typeof docId === "string" && docId ? docId : null),
        () => {
          // the engine could not be loaded or read the file: no marker now, and the next look tries again
          if (cache.get(sourceId) === reading) cache.delete(sourceId);
          return null;
        }
      );
    cache.set(sourceId, reading);
  }
  return cache.get(sourceId);
}

/** The ESIGN markers of the files the pages come from: [{ sourceId, docId, bytes }] (a file that was e-signed before). */
async function markersOf(editor, loadEngine, state) {
  const found = [];
  for (const source of sourcesInUse(state)) {
    const bytes = editor.store.getSourceBytes(source.id);
    if (!bytes) continue;
    const docId = await markerOfSource(editor, loadEngine, source.id, bytes);
    if (docId) found.push({ sourceId: source.id, docId, bytes });
  }
  return found;
}

/**
 * The document IDs the files in use already carry (step 4: such a file has its foot line, no second one is
 * printed). The engine is loaded only for a file whose bytes hold a candidate (markerOfSource).
 * @param {() => Promise<object>} loadEngine
 * @returns {Promise<string[]>}
 */
export async function esignMarkersInUse(editor, loadEngine) {
  const found = await markersOf(editor, loadEngine, editor.store.getState());
  return [...new Set(found.map((marker) => marker.docId))];
}

/** The document content of two states differs (pages, objects, sources, assets): what a signed file holds. */
const contentChanged = (now, then) => now.pages !== then.pages || now.objects !== then.objects || now.sources !== then.sources || now.assets !== then.assets;

/**
 * True while a signed file waits for "Try again" and the document was changed since "Sign and download" was
 * pressed: the waiting file holds the document as it was then (step 4 and the result say so).
 */
export function esignPendingChanged(editor) {
  const pending = flowOf(editor) ? memoryOf(editor).pending : null;
  return Boolean(pending?.snapshot) && contentChanged(editor.store.getState(), pending.snapshot);
}

/** "<name>" of at most `limit` characters (code points); a longer one ends with "…" (the engine's limit). */
const fitName = (name, limit) => {
  const chars = Array.from(name);
  return chars.length <= limit ? name : `${chars.slice(0, limit - 1).join("").trimEnd()}…`;
};

/**
 * The file name the certificate prints (brief 2.4: nothing cut off): the name of the file as it was opened when
 * the document comes from that one file and its name was not changed in the app bar (the document name is cut
 * at 150 characters, the file's own is not); otherwise "<the name in the app bar>.pdf".
 */
function printedFileName(state, fallback) {
  const used = sourcesInUse(state);
  const own = used.length === 1 && typeof used[0].name === "string" ? used[0].name.normalize("NFC").replace(/\s+/g, " ").trim() : "";
  if (own && state.fileName && normalizeFileName(own) === state.fileName) return /\.pdf$/i.test(own) ? own : `${own}.pdf`;
  return state.fileName ? pdfFileName(state.fileName) : fallback;
}

/**
 * "Sign and download". A second press while one runs does nothing.
 * @param {object} editor
 * @param {object} deps
 * @param {object | Promise<object>} deps.api        createEsignApi(...) (or a promise of it: getEsignApi())
 * @param {() => Promise<object>} deps.loadEngine    the module engine/esign/index.js
 * @param {(options) => Promise<{ png: Uint8Array }>} deps.renderBox   esignBoxRender.js renderEsignBox (with the fonts bound)
 * @param {(fontKey) => Promise<Uint8Array>} [deps.fonts]               the bundled faces, for applyEsign
 * @param {string} [deps.appName]                    the name of the application as the interface shows it
 * @returns {Promise<boolean>} true when the signed file was downloaded
 */
export async function esignNow(editor, deps) {
  if (running.has(editor)) return false;
  const flow = flowOf(editor);
  if (flow && memoryOf(editor).pending) return retryEsign(editor, deps);
  running.add(editor);
  try {
    return await signAsShown(editor, deps);
  } finally {
    running.delete(editor);
  }
}

/** Tells step 4 why nothing happened (stage 0: nothing was built or sent). */
const refuse = (editor, text) => {
  patchFlow(editor, { run: { stage: 0, failed: true, message: t(text), retry: false } });
  return false;
};

async function signAsShown(editor, deps) {
  const { actions, store, ui, messages } = editor;
  const flow = flowOf(editor);
  if (!flow || flow.result || ui.getState().job) return false;
  // nothing is built or sent before every fact of the signing is there, the consent last (a box whose page went
  // away is placed anew below, and the drawer says where)
  const picture = memoryOf(editor).picture;
  const blocked = esignBlock({ ...flow, step: 4 }, { hasPicture: Boolean(picture), pageIds: store.getState().pages.map((page) => page.id) });
  if (blocked && blocked !== TEXTS.positionLost) return refuse(editor, blocked);
  const flowId = flow.id;
  const gone = () => flowOf(editor)?.id !== flowId;

  // ---- 1. pending input, then the document as it is now
  await actions.settleInput?.();
  if (gone()) return false;
  // ---- 2. a view-only document is not e-signed
  const { viewOnly } = ui.getState().flags;
  if (viewOnly) {
    await ui.showDialog(SIGN_CHOICE_DIALOG, { kind: "cannotSign", code: viewOnly.code, params: viewOnly.params || {} });
    return false;
  }
  if (!fieldFrame(flowOf(editor).field, store.getState().pages)) {
    patchFlow(editor, { field: null });
    setEsignStep(editor, 3);
    const placed = flowOf(editor)?.field;
    const number = placed ? store.getState().pages.findIndex((page) => page.id === placed.pageId) + 1 : 0;
    patchFlow(editor, { run: { stage: 0, failed: true, message: number > 0 ? t(TEXTS.positionReplaced, { number }) : t(TEXTS.positionLost), retry: false } });
    return false;
  }

  const name = signerNameOf(flowOf(editor));
  const language = getLanguage();
  const method = flowOf(editor).method;
  let stage = 1;
  let aborted = () => false;
  const enter = (number, describe) => {
    stage = number;
    patchFlow(editor, { run: { stage: number, failed: false, message: "", retry: false } });
    describe(t(ESIGN_STAGES[number - 1]));
  };

  let delivery;
  try {
    delivery = await actions.runJob({ titleKey: tk("E-signing the document…"), cancellable: true }, async ({ signal, progress, describe }) => {
      aborted = () => signal.aborted;
      // ---- 3. B0: the document as the export writes it now
      enter(1, describe);
      let stopped = null;
      const request = {
        purpose: "sign",
        report: "defer",
        onStopped: (reason) => {
          stopped = reason;
        },
        // keepEsignMarker false: a copy keeps the marker of an e-signed source (export docSettings.js writeInfo), but
        // the engine reads a marker of B0 as the certificate this signing follows, which only this flow decides (and
        // tells the server, below): two e-signed files combined name none, a marker the look cannot see names none
        options: { signal, onProgress: (fraction, code) => progress(fraction * 0.5, code), keepEsignMarker: false }
      };
      // an untouched file is its own bytes, as Download writes it; a protected or digitally signed one is
      // rebuilt (see the head of this file)
      const untouched = store.pristineSourceId();
      const source = untouched ? store.getState().sources[untouched] : null;
      if (source && (source.encrypted || source.signatureCount > 0)) request.pageIds = store.getState().pages.map((page) => page.id);
      const output = await actions.buildOutput(request);
      if (!output) throw new FlowStop(signal.aborted || stopped === "cancelled" ? "" : t(TEXTS.failedBuild));
      throwIfAborted(signal);
      if (gone()) throw new FlowStop("");
      const built = output.snapshot || store.getState();
      const place = fieldFrame(flowOf(editor).field, built.pages);
      if (!place) throw new FlowStop(t(TEXTS.positionLost));
      const engine = await deps.loadEngine();
      throwIfAborted(signal);
      // every sentence the engine prints must exist before the server is asked
      if (checkLabelKeys(engine.ESIGN_LABEL_KEYS).length) throw new FlowStop(t(TEXTS.labelsMissing));
      const original = output.bytes;
      const originalSha256 = await engine.sha256Hex(original);
      // (the look without the PDF library first: the engine reads a marker only where the bytes hold a candidate)
      const markers = await markersOf(editor, () => engine, built);
      // the hash of the e-signed file only while the document is still exactly that file: the server's chain
      // check then says that this signing started from it; after a change only the ID it follows is sent
      let previous = null;
      if (markers.length === 1) {
        previous = { previousDocId: markers[0].docId };
        if (pristineSourceId(built) === markers[0].sourceId) previous.previousSha256 = await engine.sha256Hex(markers[0].bytes.slice());
      }
      throwIfAborted(signal);
      if (gone()) throw new FlowStop("");

      // ---- 4. the server records the signing and answers with its facts
      enter(2, describe);
      progress(0.55, null);
      const api = await deps.api;
      let certificate;
      try {
        // (the consent the signer ticked is part of the record: the server refuses a body without exactly `true`;
        // nothing reaches this point while the box is not ticked)
        certificate = await api.createCertificate(
          { signerName: name, originalSha256, pageCount: built.pages.length, method, page: place.pageIndex + 1, locale: language, consent: true, ...(previous || {}) },
          { signal }
        );
      } catch (error) {
        if (signal.aborted) throw new FlowStop("");
        throw new FlowStop(t(CREATE_MESSAGES[apiCode(error)] || TEXTS.createServer));
      }
      throwIfAborted(signal);
      if (gone()) throw new FlowStop("");
      const idValid = typeof engine.isDocumentId === "function" ? engine.isDocumentId(certificate.docId) : Boolean(certificate.docId);
      if (!idValid || (certificate.originalSha256 && certificate.originalSha256 !== originalSha256)) throw new FlowStop(t(TEXTS.oddAnswer));

      // ---- 5. B1: the box, the foot lines, the certificate page, the marker
      enter(3, describe);
      progress(0.65, null);
      const current = flowOf(editor);
      const box = await deps.renderBox({
        width: place.box.width,
        height: place.box.height,
        picture,
        details: current.details,
        lines: boxLines({ name, signedAt: certificate.createdAt, docId: certificate.docId, language })
      });
      throwIfAborted(signal);
      // (the fingerprint of a rebuilt copy is not the fingerprint of the file as it was opened: the label says so)
      const labels = buildEsignLabels({ keys: engine.ESIGN_LABEL_KEYS, language, rebuilt: !output.original });
      const signedName = pdfFileName(current.fileName || outputBaseName({ fileName: built.fileName, purpose: "sign" }));
      const spec = {
        certificate,
        signerName: name,
        // the name of the file as it was opened, or "<name>.pdf" as the app bar shows it (a new document without a
        // name: the signed file's); within the engine's limit, never cut without a sign
        fileName: fitName(printedFileName(built, signedName), 255),
        box: { pageIndex: place.pageIndex, frame: place.frame, png: box.png },
        picture: { png: picture.png, width: picture.width, height: picture.height },
        // a file that already carries a document ID has its foot line: a second one would print over it
        footer: Boolean(current.footer) && markers.length === 0,
        labels,
        appName: appNameOf(deps)
      };
      let written;
      try {
        written = await engine.applyEsign(original, spec, { signal, fonts: deps.fonts });
      } catch (error) {
        if (signal.aborted || messages.isSilent(error)) throw error;
        throw new FlowStop(isPdfEditorError(error) ? messages.describeError(error) : t(TEXTS.writeFailed));
      }
      throwIfAborted(signal);
      if (gone()) throw new FlowStop("");
      const signedSha256 = await engine.sha256Hex(written.bytes);
      const pending = {
        flowId,
        bytes: written.bytes,
        certificate,
        signedSha256,
        signedPages: written.report?.pagesAfter ?? null,
        fileName: signedName,
        snapshot: output.snapshot || null,
        showReport: output.showReport || null,
        warnings: Array.isArray(written.report?.warnings) ? written.report.warnings : []
      };
      memoryOf(editor).pending = pending;

      // ---- 6. the server confirms the signed file
      enter(4, describe);
      progress(0.9, null);
      const completed = await confirmSigned(api, pending, signal);
      progress(1, null);
      return { pending, completed };
    });
  } catch (error) {
    if (gone()) {
      // the flow was closed meanwhile (Cancel, another account, the document went away): nothing of it stays
      const left = memory.get(editor);
      if (left?.pending?.flowId === flowId) left.pending = null;
      return false;
    }
    const kept = memoryOf(editor).pending;
    if (aborted() || messages.isSilent(error)) {
      // cancelled: nothing was downloaded, and a signed file that was not confirmed is not kept
      memoryOf(editor).pending = null;
      patchFlow(editor, { run: null });
      return false;
    }
    const retry = error instanceof FlowStop && error.retry && Boolean(kept);
    if (!retry) memoryOf(editor).pending = null;
    const message = error instanceof FlowStop ? error.text : isPdfEditorError(error) ? messages.describeError(error) : t(TEXTS.writeFailed);
    patchFlow(editor, { run: message ? { stage, failed: true, message, retry } : null });
    return false;
  }
  if (gone()) return false;
  return await deliver(editor, delivery.pending, delivery.completed);
}

/** POST complete; a failure is a FlowStop that says whether "Try again" can help. */
async function confirmSigned(api, pending, signal) {
  let completed;
  try {
    completed = await api.completeCertificate(pending.certificate.docId, { signedSha256: pending.signedSha256, signedPages: pending.signedPages, signedBytes: pending.bytes.byteLength }, { signal });
  } catch (error) {
    if (signal?.aborted) throw new FlowStop("");
    const code = apiCode(error);
    throw new FlowStop(t(COMPLETE_MESSAGES[code] || TEXTS.completeServer), { retry: RETRY_CODES.has(code) });
  }
  // the server must confirm THIS file
  if (completed?.docId !== pending.certificate.docId || (completed.status && completed.status !== "completed") || (completed.signedSha256 && completed.signedSha256 !== pending.signedSha256)) {
    throw new FlowStop(t(TEXTS.completeServer), { retry: true });
  }
  return completed;
}

/**
 * The server confirmed: B1 is handed out (the download), then it becomes the working document, as after "Sign with
 * certificate" (certSignFlow.js, the part after "delivered"; BRIEF-ROUND2 D7): the page shows the box and the
 * certificate page, the history is empty, nothing is unsaved, the app bar says "Signed" and the panel "Signatures"
 * opens (its section checks the file by itself, as for any opened file). Replacing the document closes the document
 * this flow belonged to: during that hand-over forgetEsign keeps the flow with its result and forgets the picture and
 * the waiting bytes as before, and the drawer is opened again with the result, which stays until "Done".
 * Two exceptions keep the working document as it is: it was changed while B1 waited for "Try again" (those changes
 * are in no file and stay unsaved), or B1 cannot be opened here (should not happen: the engine reopens its own
 * output); the result says which (resultDocumentSentence of esignLabels.js).
 * @returns {Promise<boolean>} true (the signed file was downloaded)
 */
async function deliver(editor, pending, completed) {
  const { actions, store, ui } = editor;
  const flowId = flowOf(editor)?.id;
  const changedAfterPress = Boolean(pending.snapshot) && contentChanged(store.getState(), pending.snapshot);
  actions.saveBytes(pending.bytes, pending.fileName);
  memoryOf(editor).pending = null;
  if (flowOf(editor)?.positioning || pseudoObjects.has(editor)) leavePositioning(editor);
  const certificate = { ...pending.certificate, ...completed };
  const ip = typeof certificate.ip === "string" && certificate.ip ? certificate.ip : null;
  const result = {
    docId: certificate.docId,
    fileName: pending.fileName,
    verifyUrl: typeof certificate.verifyUrl === "string" && certificate.verifyUrl ? certificate.verifyUrl : null,
    signedAt: certificate.createdAt || null,
    // a loopback or local-network address: the result says what it means (the certificate prints it too)
    ip,
    ipScope: ip ? ipScope(ip) : null,
    // "Try again" after edits: the file holds the document as it was at the press, and the editor keeps the document
    changedAfterPress,
    // the signed file is the working document now; openFailed: it could not be opened here (the document stays);
    // openCancelled: the user cancelled its opening (the document stays)
    shown: false,
    openFailed: false,
    openCancelled: false
  };
  patchFlow(editor, { positioning: false, run: null, result });

  let shown = false;
  let openCancelled = false;
  if (!changedAfterPress && flowId !== undefined) {
    handovers.set(editor, flowId);
    try {
      // the signed file is the editor's own output of the open document, whose size the user accepted when it was
      // opened: no large-file question (review of round 2: it was asked again, and its Cancel read as a failure)
      const opened = await actions.replaceDocument([{ name: pending.fileName, bytes: pending.bytes.slice() }], {
        resetHistory: true,
        sizeAccepted: true,
        onCancelled: () => (openCancelled = true)
      });
      shown = Boolean(opened?.opened?.[0]?.sourceId);
      // resetting the interface for the new document closed the drawer: it comes back with the result (before the
      // hand-over ends, so that the drawer's own cleanup does not close the flow meanwhile)
      if (flowOf(editor)?.id === flowId && ui.getState().drawer?.id !== ESIGN_DRAWER_ID) ui.openDrawer(ESIGN_DRAWER_ID, {});
    } finally {
      handovers.delete(editor);
    }
  }
  if (shown) {
    ui.setFlags({ savedAs: "signed" });
    actions.openLeftPanel(PANEL_ID);
  } else if (pending.snapshot) {
    // the working document stays: what was built went into a file, so the edits of that state are not lost work
    // any more (changes made after the press are not in it: they stay unsaved)
    try {
      store.markSaved(pending.snapshot);
    } catch {
      // a snapshot the store no longer accepts: the guard keeps asking, which is the safe side
    }
  }
  // openCancelled: the user cancelled the opening of the signed file (the job's Cancel): their choice, not a failure
  if (flowOf(editor)?.id === flowId) patchFlow(editor, { result: { ...result, shown, openFailed: !changedAfterPress && !shown && !openCancelled, openCancelled: !shown && openCancelled } });

  // what the build reported (marks applied, text turned into pictures ...) and what the engine noted (characters
  // no font can write, digital signatures that are not kept) are never dropped (after the replacement: notices of
  // the old document go with it)
  const shownReport = pending.showReport?.({ fileName: pending.fileName, purpose: "sign" });
  const warnings = pending.warnings || [];
  if (warnings.length && !shownReport) editor.actions.reportWarnings(warnings, { purpose: "sign" });
  else for (const warning of warnings) editor.ui.addNotice({ tone: "warning", code: warning.code, params: warning.params || {} });
  return true;
}

/**
 * "Try again" after the confirmation failed: the same signed file, the same certificate, only the confirmation.
 * @returns {Promise<boolean>} true when the signed file was downloaded
 */
export async function retryEsign(editor, deps) {
  const { actions, messages } = editor;
  const pending = memoryOf(editor).pending;
  const flow = flowOf(editor);
  if (!flow || !pending || pending.flowId !== flow.id || running.has(editor) || editor.ui.getState().job) return false;
  running.add(editor);
  let aborted = () => false;
  try {
    patchFlow(editor, { run: { stage: 4, failed: false, message: "", retry: false } });
    const completed = await actions.runJob({ titleKey: tk("Confirming the signing with the server…"), cancellable: true }, async ({ signal, describe }) => {
      aborted = () => signal.aborted;
      describe(t(ESIGN_STAGES[3]));
      const api = await deps.api;
      return confirmSigned(api, pending, signal);
    });
    if (flowOf(editor)?.id !== flow.id) return false;
    // (awaited here: "Try again" counts as running until the signed file is the working document)
    return await deliver(editor, pending, completed);
  } catch (error) {
    if (flowOf(editor)?.id !== flow.id) return false;
    if (aborted() || messages.isSilent(error)) {
      // cancelling the confirmation keeps the signed file: "Try again" or Cancel, as before
      patchFlow(editor, { run: { stage: 4, failed: true, message: t(TEXTS.completeServer), retry: true } });
      return false;
    }
    const retry = error instanceof FlowStop ? error.retry : true;
    if (!retry) memoryOf(editor).pending = null;
    patchFlow(editor, { run: { stage: 4, failed: true, message: error instanceof FlowStop ? error.text : t(TEXTS.completeServer), retry } });
    return false;
  } finally {
    running.delete(editor);
  }
}

/**
 * The editor is left (onEditorClosed) or the document closed (onDocumentClosed): the flow and its memory go.
 * Except while the signed file of the flow replaces the document (deliver, BRIEF-ROUND2 D7): then the flow keeps its
 * result for the drawer, and only what was made for the signing goes (the picture, a waiting signed file, the box
 * on a page, the markers read of the old files).
 */
export function forgetEsign(editor) {
  let flow = null;
  try {
    flow = flowOf(editor);
  } catch {
    // an editor that is being taken apart
  }
  if (handingOver(editor, flow)) {
    try {
      if (pseudoObjects.has(editor)) leavePositioning(editor);
    } catch {
      // the interaction is reset with the document anyway
    }
  } else {
    try {
      closeEsign(editor);
    } catch {
      // an editor that is being taken apart: its flow goes with its UI store
    }
  }
  memory.delete(editor);
  markerCache.delete(editor);
}
