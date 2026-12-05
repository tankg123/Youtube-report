// "E-sign" (signing/esign/esignFlow.js, BRIEF-ESIGN 2.2 / 2.3) on the kernel stand-ins of pdfUiKit.mjs: the real
// document store, UI store and actions, with a fake server (the api object of esignApi.js), a fake engine
// (sha256Hex, readEsignMarker, isDocumentId, applyEsign, ESIGN_LABEL_KEYS) and a fake painter of the box. What
// "Sign and download" does in which order, and what every failure leads to: the consent not ticked (nothing is
// sent), a view-only document, the server cannot be reached, refuses, the session ended, the second call fails
// and "Try again" succeeds, the user cancels then, another account, a file that was e-signed before.
// Round 2 (BRIEF-ROUND2, the section at the end): the signed file becomes the working document (D7), the create
// body carries the consent (D3: the fake server refuses a body without it, as the real one does), the markers of
// the files in use are read by the library-free look first (D8: a file is "marked" for the fake engine only when
// its bytes carry the marker text), the sentences of step 1, step 4 and the result (D1, D9.2, D9.3), the tool bar
// (D6) and the Signature dialog (D5).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { hasTranslation, translate } from "../src/i18n/index.js";
import { ESIGN_LABEL_KEYS } from "../src/pages/pdfEditor/engine/esign/labels.js";
import { sourcesInUse } from "../src/pages/pdfEditor/model/selectors.js";
import { SIGNATURE_FIELD_ID } from "../src/pages/pdfEditor/tools/interaction.js";
import { EsignApiError } from "../src/pages/pdfEditor/signing/esign/esignApi.js";
import { ESIGN_BOX_DEFAULT_SIZE } from "../src/pages/pdfEditor/signing/esign/esignBoxLayout.js";
import * as labelsModule from "../src/pages/pdfEditor/signing/esign/esignLabels.js";
import {
  ESIGN_DRAWER_ID,
  ESIGN_SESSION_NOTICE,
  TEXTS,
  cancelEsign,
  clearEsignBox,
  closeEsign,
  esignAccountChanged,
  esignBlock,
  esignNow,
  escapeEsign,
  forgetEsign,
  getEsignPicture,
  hasPendingEsign,
  holdsEsignInput,
  nudgeEsignBox,
  placeEsignBox,
  readEsign,
  retryEsign,
  runEsignEffects,
  setEsignPicture,
  setEsignStep,
  signerNameOf,
  startEsign,
  updateEsign
} from "../src/pages/pdfEditor/signing/esign/esignFlow.js";
import * as flowModule from "../src/pages/pdfEditor/signing/esign/esignFlow.js";
import { DRAWER_ID as CERT_DRAWER_ID, PANEL_ID, SIGN_CHOICE_DIALOG, patchBag, readBag } from "../src/pages/pdfEditor/signing/state.js";
import { holdInput } from "../src/pages/pdfEditor/signing/certSignFlow.js";
import { fieldScreenBox } from "../src/pages/pdfEditor/signing/fieldGeometry.js";
import { bytesOf, sample } from "./helpers/pdfModelKit.mjs";
import { fakeMessages, fileItem, flush, makeKernel } from "./helpers/pdfUiKit.mjs";

const DOC_ID = "DOC-7K2QF-9XW3M-H4T8B-2NZ6D";
const PREVIOUS_ID = "DOC-AAAAA-BBBBB-CCCCC-DDDDD";
const ACCOUNT = { account: "7", fullName: "Nguyễn Văn An", email: "an.nguyen@example.com", emailVerified: true };
const PNG = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
const picture = () => ({ png: PNG, width: 300, height: 100, dataUrl: "data:image/png;base64,iVBORw0KGgo=" });
const hex = (bytes) => createHash("sha256").update(bytes).digest("hex");
const read = (relative) => fs.readFileSync(new URL(relative, import.meta.url), "utf8");

/** The marker an e-signed file carries, as the writer puts it in clear (engine/esign marker.js). */
const markerText = (docId) => new TextEncoder().encode(`\n/ESignDocumentId (${docId})\n`);
/**
 * A file that was e-signed before: its first byte names it for the stand-in viewer, and its bytes carry the marker
 * (round 2, D8: the flow looks at the bytes without the PDF library first; without a candidate there the engine is
 * not asked, so a stand-in of a marked file must hold the text, as a real one does).
 */
const markedBytes = (seed, docId) => Uint8Array.from([...bytesOf(64, seed), ...markerText(docId)]);
/** The last document ID written as a marker in clear in `bytes`, or null (the fake engine's reading). */
const markerIn = (bytes) => [...Buffer.from(bytes).toString("latin1").matchAll(/\/ESignDocumentId \(([A-Z0-9-]+)\)/g)].at(-1)?.[1] || null;

/**
 * The engine of engine/esign as the flow sees it, recording what it was asked.
 *   markers           { [first byte]: document ID | null }: what readEsignMarker answers for such a file (null: the
 *                     engine does not confirm a candidate); without an entry it reads the marker text of the bytes
 *   writeMarker       the signed file carries the marker of its certificate (as the real writer's does)
 *   signedFirstByte   the first byte of the signed file (a file the stand-in viewer cannot open: round 2, D7)
 */
function fakeEngine({ keys = ESIGN_LABEL_KEYS, markers = {}, applyError = null, writeMarker = false, signedFirstByte = null } = {}) {
  const calls = [];
  return {
    calls,
    ESIGN_LABEL_KEYS: keys,
    isDocumentId: (text) => /^[A-Z]{2,6}(-[0-9A-HJKMNP-TV-Z]{5}){4}$/.test(String(text)),
    async sha256Hex(bytes) {
      calls.push(["sha256", bytes.slice()]);
      return hex(bytes);
    },
    async readEsignMarker(bytes) {
      calls.push(["readMarker", bytes[0]]);
      return Object.hasOwn(markers, bytes[0]) ? markers[bytes[0]] : markerIn(bytes);
    },
    async applyEsign(bytes, spec, options) {
      calls.push(["applyEsign", { bytes: bytes.slice(), spec, options }]);
      if (applyError) throw applyError;
      // the stand-in's signed file: the input plus two bytes (and the marker, when asked)
      const out = Uint8Array.from([...bytes, 69, 83, ...(writeMarker ? markerText(spec.certificate.docId) : [])]);
      if (signedFirstByte !== null) out[0] = signedFirstByte;
      return { bytes: out, report: { docId: spec.certificate.docId, pagesBefore: 2, pagesAfter: 3, certificatePage: 2, warnings: [] } };
    }
  };
}

/** The server: answers from a plan, one entry per call ("ok" or an error code). */
function fakeServer({ create = ["ok"], complete = ["ok"] } = {}) {
  const calls = [];
  let record = null;
  const next = (list) => (list.length > 1 ? list.shift() : list[0]);
  return {
    calls,
    api: {
      async createCertificate(payload, options) {
        calls.push(["create", payload, Boolean(options?.signal)]);
        // round 2, D3: the consent is part of the record; the server refuses a body without exactly `true`
        if (payload?.consent !== true) throw new EsignApiError("ESIGN_API_REFUSED", { status: 400, serverCode: "PDF_SIGN_INVALID", field: "consent" });
        const answer = next(create);
        if (answer !== "ok") throw new EsignApiError(answer, { status: answer === "ESIGN_API_OFFLINE" ? 0 : 400 });
        record = {
          docId: DOC_ID,
          status: "pending",
          signerName: payload.signerName,
          signerEmail: ACCOUNT.email,
          emailVerified: true,
          ip: "203.0.113.9",
          userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
          method: payload.method,
          page: payload.page,
          pageCount: payload.pageCount,
          locale: payload.locale,
          originalSha256: payload.originalSha256,
          signedSha256: null,
          previousDocId: payload.previousDocId ?? null,
          previousSha256: payload.previousSha256 ?? null,
          createdAt: "2026-12-02T07:03:05.000Z",
          completedAt: null,
          // (round 2, D3: the server's time of the consent, the instant of the creation)
          consentAt: "2026-12-02T07:03:05.000Z",
          verifyUrl: null
        };
        return record;
      },
      async completeCertificate(docId, body, options) {
        calls.push(["complete", docId, body, Boolean(options?.signal)]);
        const answer = next(complete);
        if (answer !== "ok") throw new EsignApiError(answer, { status: answer === "ESIGN_API_OFFLINE" ? 0 : 500 });
        return { ...record, status: "completed", signedSha256: body.signedSha256, signedPages: body.signedPages, signedBytes: body.signedBytes, completedAt: "2026-12-02T07:03:07.000Z" };
      }
    }
  };
}

/** The kernel with one open two-page file, the e-sign parts of the signing manifest, a server and an engine. */
async function esignKernel({ signatures = 0, server = fakeServer(), engine = fakeEngine(), files = {}, open = [fileItem("hop-dong.pdf", 1)], answers = {}, onDocumentOpened } = {}) {
  const kernel = makeKernel({
    files: { [bytesOf(1, 1)[0]]: { pages: [{}, {}], facts: { signatureCount: signatures } }, ...files },
    manifests: [
      {
        id: "signing",
        dialogs: { [SIGN_CHOICE_DIALOG]: () => null },
        // (round 2, D7: the flow opens the panel "Signatures" after the signing, as "Sign with certificate" does)
        panels: { [PANEL_ID]: { labelKey: "Signatures", icon: "ShieldCheck", component: () => null, order: 30 } },
        commands: { escape: escapeEsign },
        effectExecutor: runEsignEffects,
        onDocumentClosed: forgetEsign,
        ...(onDocumentOpened ? { onDocumentOpened } : {})
      }
    ]
  });
  kernel.elements.set("toolbar", { focus: () => {} });
  Object.assign(kernel.editor, { messages: fakeMessages });
  // (a protected file: the password dialog is answered while it opens)
  kernel.answer(answers);
  await kernel.actions.openFiles(open);
  await flush();
  const renders = [];
  const deps = {
    api: server.api,
    loadEngine: async () => engine,
    renderBox: async (options) => {
      renders.push(options);
      return { png: PNG, width: options.width, height: options.height };
    },
    fonts: async () => new Uint8Array([0, 1, 0, 0]),
    appName: "ANS Network"
  };
  return { ...kernel, server, engine, deps, renders, flow: () => readEsign(kernel.ui), drawerOpen: () => kernel.ui.getState().drawer?.id === ESIGN_DRAWER_ID && Boolean(readEsign(kernel.ui)) };
}

/** Through the four steps: the account, a typed signature, the default box, the consent. */
async function toStepFour(kernel, { consent = true, method = "type" } = {}) {
  assert.equal(await startEsign(kernel.editor), true);
  esignAccountChanged(kernel.editor, ACCOUNT);
  setEsignStep(kernel.editor, 2);
  assert.equal(setEsignPicture(kernel.editor, picture(), method), true);
  setEsignStep(kernel.editor, 3);
  setEsignStep(kernel.editor, 4);
  if (consent) updateEsign(kernel.editor, { consent: true });
}

const builds = (kernel) => kernel.pipeline.calls.filter(([name]) => name === "buildOutput");
const serverCalls = (kernel, name) => kernel.server.calls.filter(([kind]) => kind === name);
const engineCalls = (kernel, name) => kernel.engine.calls.filter(([kind]) => kind === name);
const savedBytes = async (kernel, index = 0) => new Uint8Array(await kernel.saved[index].blob.arrayBuffer());

test("the tool opens the drawer at step 1; the signer is the account: name prefilled, email read from the account", async () => {
  const kernel = await esignKernel();
  assert.equal(await startEsign(kernel.editor), true);
  assert.equal(kernel.drawerOpen(), true);
  assert.equal(kernel.flow().step, 1);
  assert.equal(kernel.flow().account, undefined, "bound when the drawer first sees the account");
  assert.equal(esignAccountChanged(kernel.editor, ACCOUNT), false);
  assert.equal(signerNameOf(kernel.flow()), "Nguyễn Văn An", "the full name of the account");
  assert.equal(kernel.flow().email, ACCOUNT.email);
  updateEsign(kernel.editor, { name: "  Trần   Thị Bình " });
  assert.equal(signerNameOf(kernel.flow()), "Trần Thị Bình", "what the user typed, spaces tidied");
  updateEsign(kernel.editor, { name: "x".repeat(300) });
  assert.equal(signerNameOf(kernel.flow()).length, 120, "at most 120 characters");
  const face = String.fromCodePoint(0x1f600);
  updateEsign(kernel.editor, { name: `${"a".repeat(119)}${face}b` });
  assert.equal(Array.from(signerNameOf(kernel.flow())).length, 120, "120 characters, not 120 UTF-16 units");
  assert.ok(signerNameOf(kernel.flow()).endsWith(face), "never cut inside a character");
  updateEsign(kernel.editor, { name: "   " });
  assert.equal(esignBlock(kernel.flow()), TEXTS.noName, "a name is required");
  assert.equal(await startEsign(kernel.editor), true, "choosing the tool again keeps the open drawer");
  assert.equal(kernel.flow().step, 1);
});

test("without an account, or an account without an email, the drawer says why and nothing can go on", async () => {
  const kernel = await esignKernel();
  await startEsign(kernel.editor);
  esignAccountChanged(kernel.editor, { account: null });
  assert.equal(esignBlock(kernel.flow()), TEXTS.noAccount);
  setEsignPicture(kernel.editor, picture(), "draw");
  assert.equal(esignBlock({ ...kernel.flow(), step: 4, consent: true }, { hasPicture: true }), TEXTS.noAccount);
  closeEsign(kernel.editor);
  await startEsign(kernel.editor);
  esignAccountChanged(kernel.editor, { ...ACCOUNT, email: "" });
  assert.equal(esignBlock(kernel.flow()), TEXTS.noEmail);
  // and "Sign and download" sends nothing
  updateEsign(kernel.editor, { consent: true });
  assert.equal(await esignNow(kernel.editor, kernel.deps), false);
  assert.equal(kernel.server.calls.length, 0);
  assert.equal(builds(kernel).length, 0);
});

test("Sign and download: B0 is built, hashed, recorded, written, hashed again, confirmed, and only then downloaded", async () => {
  const kernel = await esignKernel();
  await toStepFour(kernel);
  const before = kernel.store.getState();
  // (the file as it was opened, read before the signing: round 2 (D7) replaces the working document afterwards)
  const b0 = kernel.store.getSourceBytes(kernel.store.pristineSourceId()).slice();

  assert.equal(await esignNow(kernel.editor, kernel.deps), true);

  // 3. B0: the document as Download writes it now: an untouched file is its own bytes, nothing is rebuilt (brief
  // 2.3.3; review of 2026-12-02: the fingerprint "before signing" is the one of the file the signer holds)
  assert.equal(builds(kernel).length, 0);
  // 4. the server gets the hash and the counts, nothing of the document; and the consent (round 2, D3: the create
  // body carries `consent: true`, changed on purpose; nothing else is new in it)
  const [[, payload, withSignal]] = serverCalls(kernel, "create");
  assert.deepEqual(payload, { signerName: "Nguyễn Văn An", originalSha256: hex(b0), pageCount: 2, method: "type", page: 1, locale: "en", consent: true });
  assert.equal(withSignal, true, "the request can be cancelled");
  assert.ok(!JSON.stringify(payload).includes("80,68,70"), "no bytes of the document are sent");
  // 5. B1 = applyEsign(B0, spec)
  const [[, apply]] = engineCalls(kernel, "applyEsign");
  assert.deepEqual([...apply.bytes], [...b0]);
  const { spec } = apply;
  assert.equal(spec.certificate.docId, DOC_ID);
  assert.equal(spec.signerName, "Nguyễn Văn An");
  assert.equal(spec.fileName, "hop-dong.pdf");
  assert.equal(spec.footer, true, "the option is on by default");
  assert.equal(spec.appName, "ANS Network");
  assert.equal(spec.box.pageIndex, 0, "the box is on the page in view");
  assert.deepEqual(spec.box.png, PNG);
  assert.equal(spec.box.frame.w, ESIGN_BOX_DEFAULT_SIZE[0]);
  assert.equal(spec.box.frame.h, ESIGN_BOX_DEFAULT_SIZE[1]);
  assert.equal(spec.box.frame.rot, 0);
  assert.deepEqual(spec.picture, { png: PNG, width: 300, height: 100 });
  assert.deepEqual(Object.keys(spec.labels).sort(), [...ESIGN_LABEL_KEYS].sort(), "every label the engine prints");
  assert.equal(spec.labels.footer, "E-signed · Document ID: {docId}", "placeholders are left to the engine");
  assert.equal(typeof apply.options.fonts, "function");
  assert.ok(apply.options.signal);
  // the box is painted again with the real document ID and the server's time
  const box = kernel.renders.at(-1);
  assert.deepEqual(box.lines.map((line) => line.key), ["name", "date", "id"]);
  assert.equal(box.lines[2].text, `Document ID: ${DOC_ID}`);
  assert.equal(box.lines[0].text, "E-signed by Nguyễn Văn An");
  assert.equal(box.details, true);
  // 6. the hash of B1, then the confirmation, then the download
  const b1 = Uint8Array.from([...b0, 69, 83]);
  const [[, docId, body]] = serverCalls(kernel, "complete");
  assert.equal(docId, DOC_ID);
  assert.deepEqual(body, { signedSha256: hex(b1), signedPages: 3, signedBytes: b1.byteLength });
  assert.equal(kernel.saved.length, 1);
  assert.equal(kernel.saved[0].fileName, "hop-dong-signed.pdf");
  assert.deepEqual([...(await savedBytes(kernel))], [...b1]);
  // the order of the hashes: B0 first, B1 last
  const hashes = engineCalls(kernel, "sha256").map(([, bytes]) => hex(bytes));
  assert.equal(hashes[0], hex(b0));
  assert.equal(hashes.at(-1), hex(b1));
  // the result, and 7. the working document: round 2 (D7) changes this on purpose: it is no longer the document as
  // it was but the signed file, as after "Sign with certificate" (the round-2 tests at the end say more); the
  // result says which of the three cases happened (shown: the signed file is the working document)
  // (the IP address the server recorded and its scope: the result explains a local one; changedAfterPress: see "Try again after the document was edited")
  // (round-2 fix pass: openCancelled added, the user cancelled the opening of the signed file: "the hand-over does not ask")
  assert.deepEqual(kernel.flow().result, { docId: DOC_ID, fileName: "hop-dong-signed.pdf", verifyUrl: null, signedAt: "2026-12-02T07:03:05.000Z", ip: "203.0.113.9", ipScope: "public", changedAfterPress: false, shown: true, openFailed: false, openCancelled: false });
  assert.notEqual(kernel.store.getState().sources, before.sources, "round 2 (D7): the signed file replaced the document");
  assert.deepEqual([...kernel.store.getSourceBytes(kernel.store.pristineSourceId())], [...b1]);
  assert.equal(kernel.drawerOpen(), true, "the drawer shows the result");
  assert.equal(hasPendingEsign(kernel.editor), false, "the signed file is not kept after the download");
  assert.equal(kernel.ui.getState().interaction.selection.includes(SIGNATURE_FIELD_ID), false);
});

test("the consent is not ticked: nothing is built, hashed or sent", async () => {
  const kernel = await esignKernel();
  await toStepFour(kernel, { consent: false });
  assert.equal(esignBlock(kernel.flow(), { hasPicture: true }), TEXTS.noConsent);
  assert.equal(await esignNow(kernel.editor, kernel.deps), false);
  assert.equal(builds(kernel).length, 0);
  assert.equal(kernel.server.calls.length, 0);
  assert.equal(kernel.engine.calls.length, 0);
  assert.equal(kernel.saved.length, 0);
  assert.equal(kernel.flow().run.failed, true);
  assert.match(kernel.flow().run.message, /agree to sign electronically/);
});

test("a view-only document is not e-signed: the dialog of the certificate tool, at the start and at Sign and download", async () => {
  const kernel = await esignKernel();
  kernel.answer({ [SIGN_CHOICE_DIALOG]: undefined });
  kernel.ui.setFlags({ viewOnly: { code: "EXPORT_SOURCE_DAMAGED", params: { source: "x" } } });
  assert.equal(await startEsign(kernel.editor), false);
  assert.equal(kernel.drawerOpen(), false);
  const asked = kernel.asked.filter((entry) => entry.id === SIGN_CHOICE_DIALOG);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].props.kind, "cannotSign");
  assert.equal(asked[0].props.code, "EXPORT_SOURCE_DAMAGED");

  // a document that becomes view-only while the drawer is open
  kernel.ui.setFlags({ viewOnly: null });
  await toStepFour(kernel);
  kernel.ui.setFlags({ viewOnly: { code: "EXPORT_SOURCE_INCONSISTENT", params: {} } });
  assert.equal(await esignNow(kernel.editor, kernel.deps), false);
  assert.equal(kernel.asked.filter((entry) => entry.id === SIGN_CHOICE_DIALOG).length, 2);
  assert.equal(kernel.server.calls.length, 0);
  assert.equal(kernel.saved.length, 0);
});

for (const [code, pattern] of [
  ["ESIGN_API_OFFLINE", /could not be reached/],
  ["ESIGN_API_REFUSED", /refused to record/],
  ["ESIGN_API_RATE_LIMITED", /too many documents/],
  ["ESIGN_API_SERVER", /could not record/],
  ["ESIGN_API_SIGNED_OUT", /session has ended/]
]) {
  test(`the first call fails (${code}): a sentence says so, nothing is written or downloaded`, async () => {
    const kernel = await esignKernel({ server: fakeServer({ create: [code] }) });
    await toStepFour(kernel);
    assert.equal(await esignNow(kernel.editor, kernel.deps), false);
    assert.equal(serverCalls(kernel, "create").length, 1);
    assert.equal(engineCalls(kernel, "applyEsign").length, 0, "no certificate of signing without the server's facts");
    assert.equal(serverCalls(kernel, "complete").length, 0);
    assert.equal(kernel.saved.length, 0);
    const { run } = kernel.flow();
    assert.equal(run.failed, true);
    assert.equal(run.stage, 2, "it failed while recording");
    assert.equal(run.retry, false);
    assert.match(run.message, pattern);
    assert.equal(kernel.drawerOpen(), true, "the drawer stays with the failure");
  });
}

test("the session ended: the call fails, then the account change closes the flow, forgets it and a notice says so", async () => {
  const kernel = await esignKernel({ server: fakeServer({ create: ["ESIGN_API_SIGNED_OUT"] }) });
  await toStepFour(kernel);
  assert.equal(await esignNow(kernel.editor, kernel.deps), false);
  assert.match(kernel.flow().run.message, /session has ended/);
  assert.equal(esignAccountChanged(kernel.editor, { account: null }), true);
  assert.equal(kernel.drawerOpen(), false);
  assert.equal(kernel.flow(), null);
  assert.equal(getEsignPicture(kernel.editor), null, "the picture is forgotten");
  assert.ok(kernel.ui.getState().notices.some((notice) => notice.id === ESIGN_SESSION_NOTICE));
  // the next flow starts clean and takes the notice away
  assert.equal(await startEsign(kernel.editor), true);
  assert.equal(getEsignPicture(kernel.editor), null);
  assert.ok(!kernel.ui.getState().notices.some((notice) => notice.id === ESIGN_SESSION_NOTICE));
});

test("another account while the drawer is open: the flow is closed and what it held is forgotten; the same account changes nothing", async () => {
  const kernel = await esignKernel();
  await toStepFour(kernel);
  assert.equal(esignAccountChanged(kernel.editor, { ...ACCOUNT, fullName: "Nguyễn Văn An (HN)" }), false, "a profile change of the same account");
  assert.equal(kernel.drawerOpen(), true);
  assert.equal(kernel.flow().fullName, "Nguyễn Văn An (HN)");
  assert.equal(esignAccountChanged(kernel.editor, { ...ACCOUNT, account: "8" }), true);
  assert.equal(kernel.drawerOpen(), false);
  assert.equal(getEsignPicture(kernel.editor), null);
  assert.ok(!kernel.ui.getState().notices.some((notice) => notice.id === ESIGN_SESSION_NOTICE), "no notice: somebody is signed in");
});

test("the second call fails: nothing is downloaded, B1 is kept; Try again sends only the confirmation and downloads the same file", async () => {
  const kernel = await esignKernel({ server: fakeServer({ complete: ["ESIGN_API_OFFLINE", "ok"] }) });
  await toStepFour(kernel);
  assert.equal(await esignNow(kernel.editor, kernel.deps), false);
  assert.equal(kernel.saved.length, 0, "not downloaded before the server confirmed it");
  const { run } = kernel.flow();
  assert.deepEqual([run.stage, run.failed, run.retry], [4, true, true]);
  assert.match(run.message, /ready, but the server could not be reached/);
  assert.equal(hasPendingEsign(kernel.editor), true);
  assert.equal(holdsEsignInput(kernel.editor), true, "Escape asks before it discards the signed file");
  // the settings of the signed file cannot change any more
  updateEsign(kernel.editor, { footer: false });
  assert.equal(kernel.flow().footer, true);
  setEsignStep(kernel.editor, 3);
  assert.equal(kernel.flow().step, 4, "Back is not possible while the signed file waits");

  assert.equal(await retryEsign(kernel.editor, kernel.deps), true);
  assert.equal(serverCalls(kernel, "create").length, 1, "one certificate");
  assert.equal(engineCalls(kernel, "applyEsign").length, 1, "one signed file");
  const completes = serverCalls(kernel, "complete");
  assert.equal(completes.length, 2);
  assert.deepEqual(completes[0][2], completes[1][2], "the same hash both times");
  assert.equal(kernel.saved.length, 1);
  assert.equal(hex(await savedBytes(kernel)), completes[1][2].signedSha256, "the file downloaded is the file confirmed");
  assert.equal(kernel.flow().result.docId, DOC_ID);
});

test("Sign and download while a signed file waits for the confirmation is Try again", async () => {
  const kernel = await esignKernel({ server: fakeServer({ complete: ["ESIGN_API_SERVER", "ok"] }) });
  await toStepFour(kernel);
  assert.equal(await esignNow(kernel.editor, kernel.deps), false);
  assert.equal(await esignNow(kernel.editor, kernel.deps), true);
  assert.equal(serverCalls(kernel, "create").length, 1);
  assert.equal(kernel.saved.length, 1);
});

test("the second call fails and the user cancels then: nothing is downloaded and the signed file is forgotten", async () => {
  const kernel = await esignKernel({ server: fakeServer({ complete: ["ESIGN_API_OFFLINE"] }) });
  await toStepFour(kernel);
  assert.equal(await esignNow(kernel.editor, kernel.deps), false);
  assert.equal(hasPendingEsign(kernel.editor), true);
  closeEsign(kernel.editor);
  assert.equal(kernel.drawerOpen(), false);
  assert.equal(hasPendingEsign(kernel.editor), false);
  assert.equal(kernel.saved.length, 0);
  // a later flow does not get it back
  await startEsign(kernel.editor);
  assert.equal(hasPendingEsign(kernel.editor), false);
  assert.equal(await retryEsign(kernel.editor, kernel.deps), false);
  assert.equal(kernel.saved.length, 0);
});

test("the server refuses the confirmation (another hash): no Try again, the signed file is dropped", async () => {
  const kernel = await esignKernel({ server: fakeServer({ complete: ["ESIGN_API_REFUSED"] }) });
  await toStepFour(kernel);
  assert.equal(await esignNow(kernel.editor, kernel.deps), false);
  assert.equal(kernel.flow().run.retry, false);
  assert.match(kernel.flow().run.message, /did not accept the signed file/);
  assert.equal(hasPendingEsign(kernel.editor), false);
  assert.equal(kernel.saved.length, 0);
});

test("an edited document: the edits are in the signed file, which becomes the working document, and nothing counts as unsaved", async () => {
  const kernel = await esignKernel();
  const [first] = kernel.store.getState().pages;
  kernel.store.addObjects([sample.rect(first.id)]);
  assert.equal(kernel.store.isDirty(), true);
  await toStepFour(kernel);
  assert.equal(await esignNow(kernel.editor, kernel.deps), true);
  const [, build] = builds(kernel)[0];
  assert.equal(build.job.objects.flat().length, 1, "the build holds the edit (objects per page)");
  // round 2 (D7), changed on purpose: round 1 kept the edits as objects of the working document; now the working
  // document is the signed file, whose pages hold them (no object is left to edit, nothing is unsaved)
  assert.deepEqual([...kernel.store.getSourceBytes(kernel.store.pristineSourceId())], [...(await savedBytes(kernel))], "the working document is the signed file");
  assert.equal(Object.keys(kernel.store.getState().objects).length, 0);
  assert.equal(kernel.store.isDirty(), false, "what was built went into a file");
  // (round-2 fix pass: the export keeps the marker of an e-signed source in a copy, but B0 is built without it: the
  // engine counts a marker of B0 as the certificate the signing follows, which only the flow decides and tells the
  // server; tests/pdfEsignEngineMarkerCarry.test.mjs)
  assert.equal(build.options.keepEsignMarker, false);
});

test("Try again that fails again keeps the file for one more try", async () => {
  const kernel = await esignKernel({ server: fakeServer({ complete: ["ESIGN_API_OFFLINE", "ESIGN_API_RATE_LIMITED", "ok"] }) });
  await toStepFour(kernel);
  assert.equal(await esignNow(kernel.editor, kernel.deps), false);
  assert.equal(await retryEsign(kernel.editor, kernel.deps), false);
  assert.equal(kernel.flow().run.retry, true);
  assert.match(kernel.flow().run.message, /server is busy/);
  assert.equal(await retryEsign(kernel.editor, kernel.deps), true);
  assert.equal(kernel.saved.length, 1);
});

test("the job is cancelled while the server records: nothing is written or downloaded, and no failure is shown", async () => {
  const kernel = await esignKernel();
  let release;
  const slow = new Promise((resolve) => {
    release = resolve;
  });
  kernel.deps.api = {
    ...kernel.server.api,
    async createCertificate(payload, options) {
      kernel.server.calls.push(["create", payload, true]);
      await slow;
      if (options?.signal?.aborted) throw new EsignApiError("ESIGN_API_OFFLINE", { aborted: true });
      return kernel.server.api.createCertificate(payload, options);
    }
  };
  await toStepFour(kernel);
  const running = esignNow(kernel.editor, kernel.deps);
  await flush();
  assert.ok(kernel.ui.getState().job, "the signing runs as a job");
  kernel.actions.abortJobs();
  release();
  assert.equal(await running, false);
  assert.equal(engineCalls(kernel, "applyEsign").length, 0);
  assert.equal(kernel.saved.length, 0);
  assert.equal(kernel.flow().run, null, "a cancellation is not a failure");
});

test("the engine cannot write the file: its sentence, nothing downloaded, the confirmation never sent", async () => {
  const { PdfEditorError } = await import("../src/pages/pdfEditor/engine/errors.js");
  const kernel = await esignKernel({ engine: fakeEngine({ applyError: new PdfEditorError("ESIGN_DOCUMENT_UNREADABLE") }) });
  await toStepFour(kernel);
  assert.equal(await esignNow(kernel.editor, kernel.deps), false);
  assert.equal(kernel.flow().run.stage, 3);
  assert.equal(kernel.flow().run.message, "<ESIGN_DOCUMENT_UNREADABLE>", "the engine's code through messages.js");
  assert.equal(serverCalls(kernel, "complete").length, 0);
  assert.equal(kernel.saved.length, 0);
});

test("a label the engine prints that the flow has no sentence for stops BEFORE the server is asked", async () => {
  const kernel = await esignKernel({ engine: fakeEngine({ keys: [...ESIGN_LABEL_KEYS, "newLabel"] }) });
  await toStepFour(kernel);
  assert.equal(await esignNow(kernel.editor, kernel.deps), false);
  assert.equal(kernel.server.calls.length, 0);
  assert.equal(kernel.flow().run.stage, 1);
  assert.match(kernel.flow().run.message, /cannot be written in this version/);
});

test("a server answer for another document is not printed", async () => {
  const server = fakeServer();
  const create = server.api.createCertificate;
  server.api.createCertificate = async (payload, options) => ({ ...(await create(payload, options)), originalSha256: "0".repeat(64) });
  const kernel = await esignKernel({ server });
  await toStepFour(kernel);
  assert.equal(await esignNow(kernel.editor, kernel.deps), false);
  assert.match(kernel.flow().run.message, /does not belong to this document/);
  assert.equal(engineCalls(kernel, "applyEsign").length, 0);
});

test("a file that was e-signed before: the new certificate follows its ID and no second foot line is printed", async () => {
  // (round 2, D8: the bytes carry the marker text, as an e-signed file does; the look without the PDF library finds it)
  const marked = markedBytes(3, PREVIOUS_ID);
  const kernel = await esignKernel({
    engine: fakeEngine({ markers: { [marked[0]]: PREVIOUS_ID } }),
    files: { [marked[0]]: { pages: [{}, {}], facts: { signatureCount: 0 } } },
    open: [{ name: "hop-dong-signed.pdf", bytes: marked }]
  });
  await toStepFour(kernel);
  assert.equal(await esignNow(kernel.editor, kernel.deps), true);
  const [[, payload]] = serverCalls(kernel, "create");
  assert.equal(payload.previousDocId, PREVIOUS_ID);
  assert.equal(payload.previousSha256, hex(marked), "the hash of the file as it was opened");
  const [[, apply]] = engineCalls(kernel, "applyEsign");
  assert.equal(apply.spec.footer, false, "the file already carries a document ID at the foot of its pages");
});

test("the box: lower right of the page in view, moved by presets, numbers, keys and the reducer's effects, removed and drawn again", async () => {
  const kernel = await esignKernel();
  await startEsign(kernel.editor);
  esignAccountChanged(kernel.editor, ACCOUNT);
  setEsignPicture(kernel.editor, picture(), "draw");
  kernel.viewer.setCurrentPage(1);
  setEsignStep(kernel.editor, 3);
  const pages = kernel.store.getState().pages;
  let { field } = kernel.flow();
  assert.equal(field.pageId, pages[0].id, "the page in view");
  let box = fieldScreenBox(field, pages[0]);
  assert.equal(Math.round(box.width), ESIGN_BOX_DEFAULT_SIZE[0]);
  assert.ok(box.left > 300 && box.top > 700, "lower right");
  assert.equal(kernel.flow().positioning, true);
  assert.deepEqual(kernel.ui.getState().interaction.selection, [SIGNATURE_FIELD_ID], "selected, so that it can be moved at once");

  assert.equal(nudgeEsignBox(kernel.editor, "ArrowLeft", 10), true);
  assert.equal(Math.round(fieldScreenBox(kernel.flow().field, pages[0]).left), Math.round(box.left - 10));
  assert.equal(placeEsignBox(kernel.editor, pages[1].id, "topRight"), true);
  ({ field } = kernel.flow());
  box = fieldScreenBox(field, pages[1]);
  assert.equal(field.pageId, pages[1].id);
  assert.ok(box.top < 100);
  // the reducer moves it
  runEsignEffects(kernel.editor, [{ type: "move", ids: [SIGNATURE_FIELD_ID], pageId: pages[1].id, from: { x: 0, y: 0 }, dx: -20, dy: 30 }]);
  const moved = fieldScreenBox(kernel.flow().field, pages[1]);
  assert.equal(Math.round(moved.top - box.top), 30);
  // removed: the next drag draws a new one
  clearEsignBox(kernel.editor);
  assert.equal(kernel.flow().field, null);
  assert.equal(kernel.ui.getState().interaction.tool, "certSign", "the rectangle tool draws the box");
  assert.match(esignBlock({ ...kernel.flow() }, { hasPicture: true }), /Place the signature box/);
  runEsignEffects(kernel.editor, [{ type: "create", tool: "certSign", objectType: "signatureField", pageId: pages[0].id, from: { x: 100, y: 100 }, to: { x: 300, y: 200 } }]);
  assert.equal(kernel.flow().field.pageId, pages[0].id);
  // leaving the step gives the reducer back
  setEsignStep(kernel.editor, 4);
  assert.equal(kernel.flow().positioning, false);
  assert.equal(kernel.ui.getState().interaction.selection.includes(SIGNATURE_FIELD_ID), false);
});

test("the page of the box went away: Sign and download goes back to step 3 and says so", async () => {
  const kernel = await esignKernel();
  await toStepFour(kernel);
  const { pageId } = kernel.flow().field;
  kernel.store.deletePages([pageId]);
  assert.equal(kernel.store.getState().pages.some((page) => page.id === pageId), false);
  assert.equal(await esignNow(kernel.editor, kernel.deps), false);
  assert.equal(kernel.flow().step, 3);
  assert.match(kernel.flow().run.message, /no longer in the document/);
  assert.equal(kernel.server.calls.length, 0);
});

test("Escape: closes an empty flow at once, asks first when a drawn signature would be lost", async () => {
  const kernel = await esignKernel();
  await startEsign(kernel.editor);
  esignAccountChanged(kernel.editor, ACCOUNT);
  assert.equal(escapeEsign(kernel.editor, { scope: "viewer" }), true);
  assert.equal(kernel.drawerOpen(), false);
  assert.equal(escapeEsign(kernel.editor, { scope: "viewer" }), false, "no drawer: the key is not used");

  await startEsign(kernel.editor);
  esignAccountChanged(kernel.editor, ACCOUNT);
  setEsignPicture(kernel.editor, picture(), "draw");
  assert.equal(holdsEsignInput(kernel.editor), true);
  kernel.answer({ confirm: false });
  assert.equal(escapeEsign(kernel.editor, { scope: "viewer" }), true);
  await flush();
  assert.equal(kernel.drawerOpen(), true, "Go back keeps the drawer");
  kernel.answer({ confirm: true });
  escapeEsign(kernel.editor, { scope: "viewer" });
  await flush();
  assert.equal(kernel.drawerOpen(), false);
  // a typed signature can be made again from the name: no question
  await startEsign(kernel.editor);
  esignAccountChanged(kernel.editor, ACCOUNT);
  setEsignPicture(kernel.editor, picture(), "type");
  assert.equal(holdsEsignInput(kernel.editor), false);
  // the text box of a search field or a selection keeps the key
  assert.equal(escapeEsign(kernel.editor, { scope: "search" }), false);
});

test("the document is closed or the editor left: the flow and its memory go", async () => {
  const kernel = await esignKernel({ server: fakeServer({ complete: ["ESIGN_API_OFFLINE"] }) });
  await toStepFour(kernel);
  await esignNow(kernel.editor, kernel.deps);
  assert.equal(hasPendingEsign(kernel.editor), true);
  await kernel.actions.closeDocument();
  await flush();
  assert.equal(kernel.flow(), null);
  assert.equal(hasPendingEsign(kernel.editor), false);
  forgetEsign(kernel.editor); // twice, with nothing open (StrictMode)
  assert.equal(kernel.flow(), null);
});

test("a document with digital signatures can be e-signed: the copy is rewritten", async () => {
  const kernel = await esignKernel({ signatures: 2 });
  await toStepFour(kernel);
  assert.equal(await esignNow(kernel.editor, kernel.deps), true);
  assert.equal(builds(kernel).length, 1, "a rewritten copy is built, the original bytes are not taken");
  const [[, apply]] = engineCalls(kernel, "applyEsign");
  assert.deepEqual([...apply.bytes], [80, 68, 70, 2], "the engine writes on the export's output");
  assert.equal(kernel.saved.length, 1);
});

// -----------------------------------------------------------------------------------------------------------
// the findings of the reviews of 2026-12-02 (product, security, code), each reproduced here first
// -----------------------------------------------------------------------------------------------------------

// (round 2, D8: with the marker text in its bytes, see markedBytes)
const MARKED = markedBytes(3, PREVIOUS_ID);
const markedKernel = (extra = {}) =>
  esignKernel({
    engine: fakeEngine({ markers: { [MARKED[0]]: PREVIOUS_ID } }),
    files: { [MARKED[0]]: { pages: [{}, {}, {}], facts: { signatureCount: 0 } } },
    open: [{ name: "hop-dong-signed.pdf", bytes: MARKED }],
    ...extra
  });

test("review: an e-signed file changed before it is signed again: previousSha256 is NOT sent (only the ID it follows)", async () => {
  const kernel = await markedKernel();
  // page 2 (a clause of the contract) is deleted, with the store call the page commands use
  const [, second] = kernel.store.getState().pages;
  kernel.store.deletePages([second.id]);
  await toStepFour(kernel);
  assert.equal(await esignNow(kernel.editor, kernel.deps), true);
  const [[, payload]] = serverCalls(kernel, "create");
  assert.equal(payload.previousDocId, PREVIOUS_ID, "the certificate still follows the first one");
  assert.equal("previousSha256" in payload, false, "the signing did not start from exactly the e-signed file: no hash claims it did");
});

test("review: an e-signed file signed again unchanged: previousSha256 is the hash of that file, which is also B0", async () => {
  const kernel = await markedKernel();
  await toStepFour(kernel);
  assert.equal(await esignNow(kernel.editor, kernel.deps), true);
  const [[, payload]] = serverCalls(kernel, "create");
  assert.equal(payload.previousSha256, hex(MARKED));
  assert.equal(payload.originalSha256, hex(MARKED), "B0 is the e-signed file itself (Download writes its bytes)");
});

test("review: an untouched file: B0 is what Download writes (the file's own bytes), the same fingerprint at every signing", async () => {
  const kernel = await esignKernel();
  const opened = kernel.store.getSourceBytes(kernel.store.pristineSourceId()).slice();
  await toStepFour(kernel);
  assert.equal(await esignNow(kernel.editor, kernel.deps), true);
  assert.equal(builds(kernel).length, 0, "nothing is rebuilt");
  const [[, payload]] = serverCalls(kernel, "create");
  assert.equal(payload.originalSha256, hex(opened), "the fingerprint of the file the signer and the other party hold");
  const [[, apply]] = engineCalls(kernel, "applyEsign");
  assert.deepEqual([...apply.bytes], [...opened]);
  // signed again in the same session: the same fingerprint before signing. Round 2 (D7), changed on purpose: after
  // the signing the editor shows the signed file, so the file as it was opened is opened again first (signing the
  // shown file is a second signing: see the round-2 test of it)
  flowModule.closeEsign(kernel.editor);
  await kernel.actions.openFiles([fileItem("hop-dong.pdf", 1)]);
  await flush();
  await toStepFour(kernel);
  assert.equal(await esignNow(kernel.editor, kernel.deps), true);
  assert.equal(serverCalls(kernel, "create")[1][1].originalSha256, hex(opened));
});

test("review: a password-protected file is rebuilt (its copy opens without the password) and step 4 knows it is protected", async () => {
  const locked = bytesOf(64, 5);
  const kernel = await esignKernel({ files: { [locked[0]]: { pages: [{}, {}], password: "pw" } }, open: [{ name: "khoa.pdf", bytes: locked }], answers: { password: "pw" } });
  assert.equal(kernel.store.getState().pages.length, 2);
  assert.equal(flowModule.esignDocumentFacts(kernel.editor).encrypted, true, "step 4 can say that the copy opens without a password");
  await toStepFour(kernel);
  assert.equal(await esignNow(kernel.editor, kernel.deps), true);
  assert.equal(builds(kernel).length, 1, "a protected original is not written on: the export's copy is");
});

test("review: a name of 150+ characters: the certificate prints the whole name, the download keeps -signed", async () => {
  const longName = `Hợp đồng cung cấp dịch vụ ${"phụ lục điều khoản bảo mật ".repeat(6)}theo quý.pdf`;
  assert.ok(longName.length > 160);
  const kernel = await esignKernel({ open: [{ name: longName, bytes: bytesOf(64, 1) }] });
  await toStepFour(kernel);
  assert.ok(kernel.flow().fileName.endsWith("-signed"), "the suggested name keeps its suffix");
  assert.equal(await esignNow(kernel.editor, kernel.deps), true);
  const [[, apply]] = engineCalls(kernel, "applyEsign");
  assert.equal(apply.spec.fileName, longName.normalize("NFC"), "nothing is cut off on the certificate");
  assert.ok(kernel.saved[0].fileName.endsWith("-signed.pdf"), kernel.saved[0].fileName);
  assert.ok(kernel.saved[0].fileName.length <= 150 + ".pdf".length);
});

test("review: the page of the box went away: step 4 says so and blocks; the press places a new box and says where", async () => {
  const kernel = await esignKernel();
  await toStepFour(kernel);
  const { pageId } = kernel.flow().field;
  kernel.store.deletePages([pageId]);
  const pageIds = kernel.store.getState().pages.map((page) => page.id);
  assert.equal(esignBlock(kernel.flow(), { hasPicture: true, pageIds }), TEXTS.positionLost, "step 4 blocks the press");
  assert.equal(await esignNow(kernel.editor, kernel.deps), false);
  assert.equal(kernel.flow().step, 3);
  assert.ok(kernel.flow().field, "a new box is there");
  assert.match(kernel.flow().run.message, /A new box was placed on page 1/, "the message matches what the drawer shows");
});

test("review: step 4 learns whether a file in use already carries a document ID (no second foot line)", async () => {
  const marked = await markedKernel();
  assert.equal(typeof flowModule.esignMarkersInUse, "function");
  assert.deepEqual(await flowModule.esignMarkersInUse(marked.editor, marked.deps.loadEngine), [PREVIOUS_ID]);
  const plain = await esignKernel();
  assert.deepEqual(await flowModule.esignMarkersInUse(plain.editor, plain.deps.loadEngine), []);
});

test("review: a drawing or an image in step 2 that Next has not taken yet: Escape asks before it is discarded", async () => {
  const kernel = await esignKernel();
  await startEsign(kernel.editor);
  esignAccountChanged(kernel.editor, ACCOUNT);
  setEsignStep(kernel.editor, 2);
  assert.equal(holdsEsignInput(kernel.editor), false);
  assert.equal(typeof flowModule.holdEsignInput, "function");
  flowModule.holdEsignInput(kernel.editor, true); // what the pad reports after one stroke
  assert.equal(holdsEsignInput(kernel.editor), true);
  kernel.answer({ confirm: false });
  assert.equal(escapeEsign(kernel.editor, { scope: "viewer" }), true);
  await flush();
  assert.equal(kernel.drawerOpen(), true, "asked first; Go back keeps the drawing");
  flowModule.holdEsignInput(kernel.editor, false);
  assert.equal(holdsEsignInput(kernel.editor), false);
});

test("review: choosing Sign with certificate while E-sign holds a drawing or a signed file asks first", async () => {
  const kernel = await esignKernel({ server: fakeServer({ complete: ["ESIGN_API_SERVER"] }) });
  await toStepFour(kernel, { method: "draw" });
  assert.equal(typeof flowModule.leaveEsignFor, "function");
  kernel.answer({ confirm: false });
  assert.equal(await flowModule.leaveEsignFor(kernel.editor), false, "Go back: the other tool is not started");
  assert.equal(kernel.drawerOpen(), true);
  // a signed file waiting for Try again
  assert.equal(await esignNow(kernel.editor, kernel.deps), false);
  assert.equal(hasPendingEsign(kernel.editor), true);
  const asked = kernel.asked.filter((entry) => entry.id === "confirm").length;
  assert.equal(await flowModule.leaveEsignFor(kernel.editor), false);
  assert.equal(kernel.asked.filter((entry) => entry.id === "confirm").length, asked + 1);
  assert.match(kernel.asked.at(-1).props.message, /not been downloaded yet/);
  kernel.answer({ confirm: true });
  assert.equal(await flowModule.leaveEsignFor(kernel.editor), true);
  assert.equal(kernel.flow(), null, "the flow and its signed file are gone after the yes");
  // nothing held: no question
  const empty = await esignKernel();
  await startEsign(empty.editor);
  assert.equal(await flowModule.leaveEsignFor(empty.editor), true);
  assert.equal(empty.asked.filter((entry) => entry.id === "confirm").length, 0);
});

test("review: E-sign chosen while the certificate drawer holds typed input asks before it is discarded", async () => {
  const kernel = await esignKernel();
  patchBag(kernel.ui, { flow: { step: 1, visible: true, positioning: false, field: null, layout: "imageAndDetails", show: {}, reason: "", location: "", run: null } });
  kernel.ui.openDrawer(CERT_DRAWER_ID, {});
  holdInput(kernel.editor, "open", true);
  kernel.answer({ confirm: false });
  assert.equal(await startEsign(kernel.editor), false);
  assert.ok(readBag(kernel.ui).flow, "the certificate flow stays");
  assert.equal(kernel.ui.getState().drawer?.id, CERT_DRAWER_ID);
  kernel.answer({ confirm: true });
  assert.equal(await startEsign(kernel.editor), true);
  assert.equal(kernel.drawerOpen(), true);
});

test("review: Try again after the document was edited: the result says the file holds the document as it was at the press", async () => {
  const kernel = await esignKernel({ server: fakeServer({ complete: ["ESIGN_API_OFFLINE", "ok"] }) });
  await toStepFour(kernel);
  assert.equal(await esignNow(kernel.editor, kernel.deps), false);
  assert.equal(flowModule.esignPendingChanged?.(kernel.editor), false);
  const [first] = kernel.store.getState().pages;
  kernel.store.addObjects([sample.rect(first.id)]);
  assert.equal(flowModule.esignPendingChanged?.(kernel.editor), true, "step 4 can say it before Try again");
  assert.equal(await retryEsign(kernel.editor, kernel.deps), true);
  assert.equal(kernel.flow().result.changedAfterPress, true);
  assert.equal(kernel.store.isDirty(), true, "the later edit is not in the file: it stays unsaved");
});

test("review: the signer's email counts as verified only when the account proved it (email_verified_at)", () => {
  assert.equal(typeof flowModule.signerFactsOf, "function");
  assert.equal(flowModule.signerFactsOf({ full_name: "An", email: "a@x.vn", email_verified: 1, email_verified_at: "2026-11-01 10:00:00" }).emailVerified, true);
  assert.equal(flowModule.signerFactsOf({ full_name: "An", email: "a@x.vn", email_verified: 1, email_verified_at: null }).emailVerified, false);
  assert.equal(flowModule.signerFactsOf({ first_name: "Văn", last_name: "An", email: " a@x.vn " }).fullName, "Văn An");
});

test("review: the name signed with carries no bidirectional controls", () => {
  const controls = [0x202e, 0x2066, 0x200f].map((code) => String.fromCharCode(code)).join("");
  assert.equal(signerNameOf({ name: `Tổng ${controls}Giám đốc` }), "Tổng Giám đốc");
});

test("review: a name of invisible characters only is no name (zero-width spaces, joiners)", () => {
  const invisible = [0x200b, 0x200d, 0xfeff].map((code) => String.fromCharCode(code)).join("");
  assert.equal(signerNameOf({ name: invisible }), "");
  assert.equal(esignBlock({ step: 1, account: "7", email: "a@x.vn", name: invisible }), TEXTS.noName);
});

// -----------------------------------------------------------------------------------------------------------
// round 2 (BRIEF-ROUND2, the coordinator's decisions): each test below failed on the tree as round 1 left it
// -----------------------------------------------------------------------------------------------------------

const SHOWN_SENTENCE = "The editor now shows the signed file: its last page is the certificate of signing. If you edit it further, the copy you download is no longer the e-signed file.";
const OPEN_FAILED_SENTENCE = "The signed file was downloaded, but it could not be opened here: the editor still shows the document as it was.";
const CHANGED_SENTENCE = "The downloaded file holds the document as it was when you pressed Sign and download. The changes you made since are not in it and stay unsaved in the editor.";
// (round-2 fix pass: the user cancelled the opening of the signed file; no failure, so not OPEN_FAILED_SENTENCE)
const OPEN_CANCELLED_SENTENCE = "You chose not to open the signed file here: the editor still shows the document as it was. The signed file was downloaded.";
const ESIGN_SOURCE = (file) => read(`../src/pages/pdfEditor/signing/esign/${file}`);

test("round 2 (D7): after Sign and download the working document is the signed file: the downloaded bytes, an empty history, nothing unsaved; the result stays until Done", async () => {
  const kernel = await esignKernel();
  await toStepFour(kernel);
  const before = kernel.store.getState();
  assert.equal(await esignNow(kernel.editor, kernel.deps), true);
  const downloaded = await savedBytes(kernel);
  const shown = kernel.store.pristineSourceId();
  assert.ok(shown, "the document is exactly one file, untouched");
  assert.notEqual(shown, sourcesInUse(before)[0].id, "a new source: the signed file");
  assert.deepEqual([...kernel.store.getSourceBytes(shown)], [...downloaded], "its bytes are the downloaded bytes");
  assert.equal(sourcesInUse(kernel.store.getState())[0].name, "hop-dong-signed.pdf");
  assert.equal(kernel.store.getHistoryState().undoDepth, 0, "the history is empty");
  assert.equal(kernel.store.getHistoryState().redoDepth, 0);
  assert.equal(kernel.store.isDirty(), false, "nothing counts as unsaved: leaving the editor asks nothing");
  assert.equal(kernel.ui.hasPendingInput(), false);
  assert.equal(kernel.ui.getState().flags.savedAs, "signed", "the app bar says Signed, as after Sign with certificate");
  assert.equal(kernel.ui.getState().leftPanel, PANEL_ID, "the panel Signatures is open: its section checks the shown file");
  // the result stays in the drawer although the document it belonged to was replaced
  assert.equal(kernel.drawerOpen(), true);
  assert.equal(kernel.flow().result.docId, DOC_ID);
  assert.equal(kernel.flow().result.fileName, "hop-dong-signed.pdf");
  assert.equal(labelsModule.resultDocumentSentence?.(kernel.flow().result), SHOWN_SENTENCE);
  // what was made for the signing is forgotten with the document it belonged to
  assert.equal(getEsignPicture(kernel.editor), null, "the signature picture is forgotten");
  assert.equal(hasPendingEsign(kernel.editor), false, "no signed file waits");
  // "Done" closes it (the drawer's Done is cancelEsign)
  cancelEsign(kernel.editor);
  assert.equal(kernel.drawerOpen(), false);
  assert.equal(kernel.flow(), null);
});

test("round 2 (D7, integration): while the signed file is being opened the result claims nothing about the document; the sentence comes when it is true", async () => {
  const kernel = await esignKernel();
  await toStepFour(kernel);
  // the moment the flow hands the signed file to the kernel ("Opening…" runs; it can take seconds, or be cancelled)
  const during = [];
  const replace = kernel.editor.actions.replaceDocument;
  kernel.editor.actions.replaceDocument = async (...args) => {
    const result = kernel.flow()?.result;
    during.push({ shown: result?.shown, sentence: labelsModule.resultDocumentSentence(result) });
    return replace(...args);
  };
  assert.equal(await esignNow(kernel.editor, kernel.deps), true);
  assert.equal(during.length, 1, "the signed file was handed over once");
  assert.deepEqual(during[0], { shown: false, sentence: null }, "not yet shown: no sentence that says it is");
  assert.equal(labelsModule.resultDocumentSentence(kernel.flow().result), SHOWN_SENTENCE, "shown: the sentence");
  assert.equal(labelsModule.resultDocumentSentence({ shown: false, openFailed: false, changedAfterPress: false }), null);
  // the step renders the line of the shown file only when the file is shown
  assert.match(ESIGN_SOURCE("EsignSignStep.jsx"), /result\.shown \?/);
});

test("round 2 (D7): the drawer's cleanup while the signed file replaces the document keeps the result; another drawer still closes the flow", async () => {
  assert.equal(typeof flowModule.esignDrawerGone, "function");
  // EsignDrawer's cleanup runs when React unmounts the drawer: the reset for the new document closes it for a
  // moment; here it is called while the new document opens, between that reset and the drawer coming back
  const seen = [];
  const kernel = await esignKernel({
    onDocumentOpened: (editor) => {
      seen.push(editor.ui.getState().drawer?.id ?? null);
      flowModule.esignDrawerGone(editor);
    }
  });
  await toStepFour(kernel);
  assert.equal(await esignNow(kernel.editor, kernel.deps), true);
  assert.equal(seen.at(-1), null, "the reset closed the drawer meanwhile");
  assert.equal(kernel.drawerOpen(), true, "the drawer is back with the result");
  assert.equal(kernel.flow().result.docId, DOC_ID);
  assert.equal(kernel.flow().result.shown, true);
  // no signing going on: the drawer gave way to another one ("Sign with certificate"): the flow goes, as in round 1
  cancelEsign(kernel.editor);
  await startEsign(kernel.editor);
  kernel.ui.openDrawer(CERT_DRAWER_ID, {});
  flowModule.esignDrawerGone(kernel.editor);
  assert.equal(kernel.flow(), null);
});

test("round 2 (D7): Done closes the result; Try again that succeeds shows the signed file as well", async () => {
  const kernel = await esignKernel({ server: fakeServer({ complete: ["ESIGN_API_OFFLINE", "ok"] }) });
  await toStepFour(kernel);
  assert.equal(await esignNow(kernel.editor, kernel.deps), false);
  assert.equal(await retryEsign(kernel.editor, kernel.deps), true);
  assert.deepEqual([...kernel.store.getSourceBytes(kernel.store.pristineSourceId())], [...(await savedBytes(kernel))]);
  assert.equal(kernel.flow().result.shown, true);
  assert.equal(kernel.drawerOpen(), true);
  cancelEsign(kernel.editor);
  assert.equal(kernel.drawerOpen(), false);
  assert.equal(kernel.flow(), null);
});

test("round 2 (D7): the two exceptions keep the working document: changes made while the signed file waited; a signed file that cannot be opened here", async () => {
  // 1. the document was changed while the signed file waited for Try again
  const waited = await esignKernel({ server: fakeServer({ complete: ["ESIGN_API_OFFLINE", "ok"] }) });
  await toStepFour(waited);
  assert.equal(await esignNow(waited.editor, waited.deps), false);
  const [first] = waited.store.getState().pages;
  waited.store.addObjects([sample.rect(first.id)]);
  const sources = waited.store.getState().sources;
  assert.equal(await retryEsign(waited.editor, waited.deps), true);
  assert.equal(waited.saved.length, 1);
  assert.equal(waited.store.getState().sources, sources, "the working document stays");
  assert.equal(Object.keys(waited.store.getState().objects).length, 1, "with the change");
  assert.equal(waited.store.isDirty(), true, "the change is in no file: it stays unsaved");
  assert.equal(waited.flow().result.changedAfterPress, true);
  assert.equal(labelsModule.resultDocumentSentence?.(waited.flow().result), CHANGED_SENTENCE);
  assert.equal(waited.drawerOpen(), true);
  // 2. the signed file cannot be opened here (the stand-in viewer refuses it)
  const broken = await esignKernel({ engine: fakeEngine({ signedFirstByte: 250 }), files: { 250: { fail: "VIEW_INVALID_PDF" } } });
  await toStepFour(broken);
  const before = broken.store.getState();
  assert.equal(await esignNow(broken.editor, broken.deps), true, "confirmed and downloaded");
  assert.equal(broken.saved.length, 1);
  assert.equal(broken.store.getState().sources, before.sources, "the editor still shows the document as it was");
  assert.equal(broken.store.getState().pages, before.pages);
  assert.equal(broken.flow().result.openFailed, true);
  assert.equal(broken.flow().result.shown, false);
  assert.equal(broken.flow().result.docId, DOC_ID);
  assert.equal(labelsModule.resultDocumentSentence?.(broken.flow().result), OPEN_FAILED_SENTENCE);
  assert.equal(broken.drawerOpen(), true, "the result is shown");
});

test("round-2 review: the hand-over does not ask the large-file question again; a cancelled opening is not called a failure", async () => {
  // review-product/e2e/d7b.mjs: a document over the large-file limit (601 pages after signing) was asked about again
  // when the signed file replaced it ("Large file ... Open anyway"), and Cancel there gave the warning "could not be
  // opened here". The size was accepted when the document was opened; the signed file is the editor's own output.
  const LARGE = Array.from({ length: 601 }, () => ({}));
  const large = await esignKernel({ engine: fakeEngine({ signedFirstByte: 251 }), files: { 251: { pages: LARGE } }, answers: { confirm: false } });
  await toStepFour(large);
  const askedBefore = large.asked.length;
  assert.equal(await esignNow(large.editor, large.deps), true);
  assert.deepEqual(large.asked.slice(askedBefore).map((dialog) => dialog.id), [], "no question while the signed file replaces the document");
  assert.equal(large.flow().result.shown, true);
  assert.equal(large.store.getState().pages.length, 601);
  // the opening of the signed file is cancelled (the Cancel of the job "Opening…"): the user's own choice
  const cancelling = await esignKernel({ engine: fakeEngine({ signedFirstByte: 252 }), files: { 252: { pages: [{}, {}, {}] } } });
  const openSource = cancelling.viewer.openSource.bind(cancelling.viewer);
  cancelling.viewer.openSource = async (sourceId, bytes, options) => {
    if (bytes[0] === 252) cancelling.actions.cancelJob();
    return openSource(sourceId, bytes, options);
  };
  await toStepFour(cancelling);
  const before = cancelling.store.getState();
  assert.equal(await esignNow(cancelling.editor, cancelling.deps), true, "confirmed and downloaded");
  assert.equal(cancelling.saved.length, 1);
  assert.equal(cancelling.store.getState().pages, before.pages, "the editor still shows the document as it was");
  const result = cancelling.flow().result;
  assert.deepEqual([result.shown, result.openFailed, result.openCancelled], [false, false, true]);
  assert.equal(labelsModule.resultDocumentSentence(result), OPEN_CANCELLED_SENTENCE);
  assert.notEqual(labelsModule.resultDocumentSentence(result), OPEN_FAILED_SENTENCE);
  assert.equal(cancelling.store.isDirty(), false, "what was signed is in the downloaded file: nothing is lost work");
  assert.equal(cancelling.drawerOpen(), true);
  assert.equal(translate(OPEN_CANCELLED_SENTENCE, null, "vi"), "Bạn đã chọn không mở tệp đã ký tại đây: trình chỉnh sửa vẫn hiển thị tài liệu như trước. Tệp đã ký đã được tải xuống.");
  // the step shows it in the ordinary tone with its own test hook, not as the warning of a failure
  const step = ESIGN_SOURCE("EsignSignStep.jsx");
  assert.match(step, /pdfx-esign-result-open-cancelled/);
});

test("round 2 (D7): an account change, the end of the session or another document after the result closes the drawer as before", async () => {
  const ended = await esignKernel();
  await toStepFour(ended);
  assert.equal(await esignNow(ended.editor, ended.deps), true);
  assert.equal(ended.drawerOpen(), true);
  assert.equal(esignAccountChanged(ended.editor, ACCOUNT), false, "the same account keeps the result");
  assert.equal(ended.drawerOpen(), true);
  assert.equal(esignAccountChanged(ended.editor, { account: null }), true);
  assert.equal(ended.drawerOpen(), false);
  assert.equal(ended.flow(), null);
  // CHANGED in the round-2 fix pass ON PURPOSE (review of round 2, "Session ends while the result shows"): this line
  // expected the notice "...the e-signing was stopped and nothing was downloaded", which is false here: the file was
  // downloaded and confirmed and the editor shows it. The kernel's own notice of the ended session says enough.
  assert.ok(!ended.ui.getState().notices.some((notice) => notice.id === ESIGN_SESSION_NOTICE), "nothing was stopped: no e-sign notice after a result");

  const other = await esignKernel();
  await toStepFour(other);
  assert.equal(await esignNow(other.editor, other.deps), true);
  assert.equal(esignAccountChanged(other.editor, { ...ACCOUNT, account: "8" }), true);
  assert.equal(other.drawerOpen(), false);
  assert.ok(!other.ui.getState().notices.some((notice) => notice.id === ESIGN_SESSION_NOTICE));

  const opened = await esignKernel();
  await toStepFour(opened);
  assert.equal(await esignNow(opened.editor, opened.deps), true);
  await opened.actions.openFiles([fileItem("khac.pdf", 5)]);
  await flush();
  assert.equal(opened.flow(), null, "another document: the result goes with the signed file");
  assert.equal(opened.drawerOpen(), false);
});

test("round-2 review: the session ends while the result shows: no notice that the e-signing was stopped; before the result it still says so", async () => {
  // review-product/e2e/d7.mjs step I: after a completed signing, app:session-ended gave "Your session has ended, so
  // the e-signing was stopped and nothing was downloaded", beside the signed file the editor showed
  for (const shape of ["shown", "changedAfterPress"]) {
    const kernel = await esignKernel(shape === "changedAfterPress" ? { server: fakeServer({ complete: ["ESIGN_API_OFFLINE", "ok"] }) } : {});
    await toStepFour(kernel);
    if (shape === "changedAfterPress") {
      assert.equal(await esignNow(kernel.editor, kernel.deps), false, "the confirmation failed: the signed file waits for Try again");
      kernel.store.addObjects([sample.rect(kernel.store.getState().pages[0].id)]);
      assert.equal(await retryEsign(kernel.editor, kernel.deps), true);
      assert.equal(kernel.flow().result.changedAfterPress, true);
    } else {
      assert.equal(await esignNow(kernel.editor, kernel.deps), true);
      assert.equal(kernel.flow().result.shown, true);
    }
    assert.equal(kernel.saved.length, 1, "the file was downloaded");
    assert.equal(esignAccountChanged(kernel.editor, { account: null }), true);
    assert.equal(kernel.flow(), null);
    assert.ok(!kernel.ui.getState().notices.some((notice) => notice.id === ESIGN_SESSION_NOTICE), `${shape}: no notice that contradicts the download`);
  }
  // before the result (the signed file waits for Try again, nothing downloaded): the notice is true and stays
  const waiting = await esignKernel({ server: fakeServer({ complete: ["ESIGN_API_OFFLINE"] }) });
  await toStepFour(waiting);
  assert.equal(await esignNow(waiting.editor, waiting.deps), false);
  assert.equal(waiting.saved.length, 0);
  assert.equal(esignAccountChanged(waiting.editor, { account: null }), true);
  assert.ok(waiting.ui.getState().notices.some((notice) => notice.id === ESIGN_SESSION_NOTICE));
});

test("round 2 (D7): signing the shown file again is a second signing that follows the first certificate", async () => {
  const kernel = await esignKernel({ engine: fakeEngine({ writeMarker: true }) });
  await toStepFour(kernel);
  assert.equal(await esignNow(kernel.editor, kernel.deps), true);
  const first = await savedBytes(kernel, 0);
  cancelEsign(kernel.editor); // Done
  assert.deepEqual(await flowModule.esignMarkersInUse(kernel.editor, kernel.deps.loadEngine), [DOC_ID], "step 4 knows that the shown file carries a document ID");
  await toStepFour(kernel);
  assert.equal(await esignNow(kernel.editor, kernel.deps), true);
  const second = serverCalls(kernel, "create")[1][1];
  assert.equal(second.previousDocId, DOC_ID, "it follows the first certificate");
  assert.equal(second.previousSha256, hex(first), "the shown file is exactly the e-signed file");
  assert.equal(second.originalSha256, hex(first), "B0 is the shown file, as it was downloaded");
  assert.equal(engineCalls(kernel, "applyEsign")[1][1].spec.footer, false, "no second foot line");
  assert.equal(kernel.saved.length, 2);
});

test("round 2 (D7): the sentences of the result in both languages; the old sentence and its entry are gone", () => {
  assert.equal(translate(SHOWN_SENTENCE, null, "vi"), "Trình chỉnh sửa đang hiển thị tệp đã ký: trang cuối là chứng chỉ ký. Nếu bạn chỉnh sửa tiếp, bản tải xuống sẽ không còn là tệp đã ký điện tử.");
  assert.equal(translate(OPEN_FAILED_SENTENCE, null, "vi"), "Tệp đã ký đã được tải xuống nhưng không mở được tại đây: trình chỉnh sửa vẫn hiển thị tài liệu như trước.");
  const old = "Your document in the editor is unchanged: the signature and the certificate of signing are only in the downloaded file.";
  assert.equal(hasTranslation(old, "vi"), false, "no dead entry");
  assert.ok(!ESIGN_SOURCE("EsignSignStep.jsx").includes(old));
  assert.match(ESIGN_SOURCE("EsignSignStep.jsx"), /resultDocumentSentence\(/, "the step shows the sentence of the case");
});

test("round 2 (D3): the create body carries consent: true and nothing else new; nothing is sent while the box is not ticked", async () => {
  const kernel = await esignKernel();
  await toStepFour(kernel);
  assert.equal(await esignNow(kernel.editor, kernel.deps), true, "the fake server refuses a body without the consent, as the server does");
  const [[, payload]] = serverCalls(kernel, "create");
  assert.equal(payload.consent, true);
  assert.deepEqual(Object.keys(payload).sort(), ["consent", "locale", "method", "originalSha256", "page", "pageCount", "signerName"]);
  const unticked = await esignKernel();
  await toStepFour(unticked, { consent: false });
  assert.equal(await esignNow(unticked.editor, unticked.deps), false);
  assert.equal(unticked.server.calls.length, 0);
});

test("round 2 (D8): the markers of the files in use: the look without the PDF library first; no candidate, no engine (a counting fake)", async () => {
  const counted = (engine) => {
    const count = { loads: 0 };
    return {
      count,
      loadEngine: async () => {
        count.loads += 1;
        return engine;
      }
    };
  };
  // a file without a candidate: no marker; the engine (and with it the PDF library) is neither loaded nor asked
  const plain = await esignKernel();
  const one = counted(plain.engine);
  assert.deepEqual(await flowModule.esignMarkersInUse(plain.editor, one.loadEngine), []);
  assert.equal(one.count.loads, 0, "the engine is not loaded");
  assert.equal(engineCalls(plain, "readMarker").length, 0);
  // Sign and download of such a file: the engine writes it, but never reads a marker of it
  await toStepFour(plain);
  assert.equal(await esignNow(plain.editor, plain.deps), true);
  assert.equal(engineCalls(plain, "readMarker").length, 0, "readEsignMarker (the whole file through the PDF library) never ran");
  assert.equal("previousDocId" in serverCalls(plain, "create")[0][1], false);
  // a file with a candidate: the engine decides, once per file
  const marked = await markedKernel();
  const two = counted(marked.engine);
  assert.deepEqual(await flowModule.esignMarkersInUse(marked.editor, two.loadEngine), [PREVIOUS_ID]);
  assert.deepEqual(await flowModule.esignMarkersInUse(marked.editor, two.loadEngine), [PREVIOUS_ID]);
  assert.equal(two.count.loads, 1);
  assert.equal(engineCalls(marked, "readMarker").length, 1, "read once per file");
  // a candidate the engine does not confirm (the text is not the marker of the document information): no marker
  const unconfirmed = await esignKernel({ engine: fakeEngine({ markers: { [MARKED[0]]: null } }), files: { [MARKED[0]]: { pages: [{}, {}, {}] } }, open: [{ name: "x.pdf", bytes: MARKED }] });
  assert.deepEqual(await flowModule.esignMarkersInUse(unconfirmed.editor, unconfirmed.deps.loadEngine), []);
  assert.equal(engineCalls(unconfirmed, "readMarker").length, 1);
  // the hook of step 4 asks the flow only (no look of its own that would load the engine)
  const hooks = ESIGN_SOURCE("esignHooks.js");
  assert.doesNotMatch(hooks, /mayCarryMarker/);
  // (integration of round 2: the flow uses the look of verify/docId.js through findEsignMarkers, the function behind
  // scanEsignMarkers, so that it has the same idea of a candidate as the editor's check: see the next test)
  assert.match(ESIGN_SOURCE("esignFlow.js"), /import \{ findEsignMarkers \} from "\.\/verify\/docId\.js";/);
});

test("round 2 (D8, integration): a marker the look sees by its name only (a value it cannot read) is a candidate in the flow as in the editor's check: the engine decides", async () => {
  const { findEsignMarkers } = await import("../src/pages/pdfEditor/signing/esign/verify/docId.js");
  const { createEsignVerifier } = await import("../src/pages/pdfEditor/signing/esign/verify/verifyState.js");
  // the marker of the document information written as an indirect object (the engine resolves it, the look cannot)
  const named = Uint8Array.from([...bytesOf(64, 23), ...new TextEncoder().encode("\n/ESignDocumentId 12 0 R\n")]);
  const look = await findEsignMarkers(named);
  assert.deepEqual([look.ids, look.named], [[], true], "the look sees the name, not the value");
  // the editor's check (verifyState.js) asks the engine for such a file
  const asked = [];
  const verifier = createEsignVerifier({
    load: async () => ({
      api: { lookupCertificate: async () => ({ found: false, matches: false, certificate: null, previous: null }) },
      sha256: async (bytes) => hex(bytes),
      readMarker: async (bytes) => (asked.push(bytes.length), PREVIOUS_ID)
    }),
    idle: (callback) => (setTimeout(callback, 0), () => {})
  });
  verifier.documentOpened({ sourceId: "n", pristine: true, getBytes: () => named });
  for (let index = 0; index < 200 && !asked.length; index += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(asked.length, 1, "the panel's check reads the marker with the engine");
  // the flow does the same: step 4 knows that the file carries a document ID (no second foot line, the chain)
  const kernel = await esignKernel({ engine: fakeEngine({ markers: { [named[0]]: PREVIOUS_ID } }), files: { [named[0]]: { pages: [{}, {}, {}] } }, open: [{ name: "x.pdf", bytes: named }] });
  assert.deepEqual(await flowModule.esignMarkersInUse(kernel.editor, kernel.deps.loadEngine), [PREVIOUS_ID]);
  assert.equal(engineCalls(kernel, "readMarker").length, 1);
  await toStepFour(kernel);
  assert.equal(await esignNow(kernel.editor, kernel.deps), true);
  assert.equal(serverCalls(kernel, "create")[0][1].previousDocId, PREVIOUS_ID, "the signing follows the certificate the file names");
  assert.equal(engineCalls(kernel, "applyEsign")[0][1].spec.footer, false, "no second foot line");
});

test("round 2 (D9.2): step 1 without an account or an email says it once (in the step); the foot of the drawer adds nothing", () => {
  assert.equal(typeof flowModule.esignFootHint, "function");
  const base = { step: 1, account: "7", email: "a@x.vn", fullName: "An", name: null, consent: false, field: null };
  assert.equal(esignBlock({ ...base, email: "" }), TEXTS.noEmail, "Next stays blocked");
  assert.equal(flowModule.esignFootHint({ ...base, email: "" }), null);
  assert.equal(flowModule.esignFootHint({ ...base, account: null }), null);
  assert.equal(flowModule.esignFootHint({ ...base, name: " " }), TEXTS.noName, "what the step itself does not say is said at the foot");
  assert.equal(flowModule.esignFootHint({ ...base, step: 4, field: { pageId: "p1", rect: [0, 0, 10, 10] } }, { hasPicture: true, pageIds: ["p1"] }), TEXTS.noConsent);
  assert.match(ESIGN_SOURCE("EsignDrawer.jsx"), /esignFootHint\(/, "the drawer's foot shows the foot hint");
});

test("round 2 (D9.3): step 4, the page of the box is gone: the summary line says what the hint says", async () => {
  assert.equal(typeof flowModule.esignBoxSummary, "function");
  const kernel = await esignKernel();
  await toStepFour(kernel);
  assert.deepEqual(flowModule.esignBoxSummary(kernel.flow(), kernel.store.getState().pages), { key: "Page {number}", params: { number: 1 } });
  kernel.store.deletePages([kernel.flow().field.pageId]);
  const gone = flowModule.esignBoxSummary(kernel.flow(), kernel.store.getState().pages);
  assert.equal(gone.key, "Its page is no longer in the document");
  assert.equal(translate(gone.key, null, "vi"), "Trang của khung ký không còn trong tài liệu");
  assert.equal(flowModule.esignBoxSummary({ ...kernel.flow(), field: null }, kernel.store.getState().pages).key, "Not placed yet");
  assert.match(ESIGN_SOURCE("EsignSignStep.jsx"), /esignBoxSummary\(/);
});

// (BRIEF-ROUND3 E1 changes the private label and the private sentence on purpose: a private address may be the
// address of a proxy on the server's local network. The two round-2 tests below pinned them "unchanged"; they now
// pin round 3's texts, and the round-3 test after them says what went away.)
const PRIVATE_LABEL_R3 = "(address on the server's local network)";
const PRIVATE_SENTENCE_R3 =
  "The server recorded the IP address {ip}, an address on its local network: you signed from a device on the same network as the server, or the server sits behind a proxy on that network that does not pass on the address of the device. The certificate of signing says that it is an address on the server's local network.";

test("round 2 (D1): the result sentence for a loopback address and the label keys of the certificate page are the brief's", () => {
  assert.equal(labelsModule.ESIGN_LABELS.ipLoopback, "(the server's own local address)");
  assert.equal(labelsModule.ESIGN_LABELS.ipPrivate, PRIVATE_LABEL_R3, "round 3, E1");
  const loopback = labelsModule.resultIpSentence("loopback");
  assert.equal(
    loopback,
    "The server recorded the IP address {ip}, its own local address: you signed on the computer that runs the server, or the server sits behind a proxy that does not pass on the address of the device. The certificate of signing says that it is a local address."
  );
  assert.equal(
    translate(loopback, null, "vi"),
    "Máy chủ ghi nhận địa chỉ IP {ip}, là địa chỉ nội bộ của chính máy chủ: bạn đã ký ngay trên máy đang chạy máy chủ, hoặc máy chủ nằm sau một proxy chưa chuyển tiếp địa chỉ của máy ký. Chứng chỉ ký có ghi rõ đây là địa chỉ nội bộ."
  );
  assert.equal(labelsModule.resultIpSentence("private"), PRIVATE_SENTENCE_R3, "round 3, E1 (round 2 kept it unchanged)");
  assert.equal(labelsModule.resultIpSentence("public"), null);
  // the old texts are gone, with their entries
  assert.doesNotMatch(read("../src/i18n/vi/pdfEditorEsign.js"), /same computer as the server|signed on the server's own computer/);
  for (const file of ["esignLabels.js", "EsignSignStep.jsx"]) assert.doesNotMatch(ESIGN_SOURCE(file), /same computer as the server|server's own computer/, file);
  assert.doesNotMatch(read("../src/pages/pdfEditor/engine/esign/labels.js"), /same computer as the server/, "the engine's list names the brief's text");
});

test("round 2 (D1): the two label keys have their Vietnamese entries (in the verify slice) and print on the Vietnamese certificate", () => {
  assert.equal(translate("(the server's own local address)", null, "vi"), "(địa chỉ nội bộ của chính máy chủ)");
  assert.equal(translate(PRIVATE_LABEL_R3, null, "vi"), "(địa chỉ trong mạng nội bộ của máy chủ)", "round 3, E1");
  const vi = labelsModule.buildEsignLabels({ keys: ESIGN_LABEL_KEYS, language: "vi" });
  assert.equal(vi.ipLoopback, "(địa chỉ nội bộ của chính máy chủ)");
  assert.equal(vi.ipPrivate, "(địa chỉ trong mạng nội bộ của máy chủ)", "round 3, E1");
});

test("round 3 (E1): a private address may be a proxy's on the server's local network: the label and the result sentence say so; the old texts are gone", () => {
  // the label: one key, spelled the same by the certificate page (esignLabels.js) and by the panel and the public page
  // (verify/verifyText.js), with ONE Vietnamese entry (the verify slice)
  assert.equal(labelsModule.ESIGN_LABELS.ipPrivate, PRIVATE_LABEL_R3);
  assert.match(ESIGN_SOURCE("verify/verifyText.js"), /private: tk\("\(address on the server's local network\)"\)/);
  assert.equal(translate(PRIVATE_LABEL_R3, null, "vi"), "(địa chỉ trong mạng nội bộ của máy chủ)");
  const verifySlice = read("../src/i18n/vi/pdfEditorEsignVerify.js");
  const esignSlice = read("../src/i18n/vi/pdfEditorEsign.js");
  assert.ok(verifySlice.includes(`"${PRIVATE_LABEL_R3}"`), "its entry is in the verify slice");
  assert.ok(!esignSlice.includes(`"${PRIVATE_LABEL_R3}"`), "and only there");
  // the sentence of the result after a signing whose recorded address is private, with its Vietnamese entry
  assert.equal(labelsModule.resultIpSentence("private"), PRIVATE_SENTENCE_R3);
  assert.equal(
    translate(PRIVATE_SENTENCE_R3, null, "vi"),
    "Máy chủ ghi nhận địa chỉ IP {ip}, là địa chỉ trong mạng nội bộ của máy chủ: bạn đã ký từ một thiết bị cùng mạng với máy chủ, hoặc máy chủ nằm sau một proxy trong mạng đó chưa chuyển tiếp địa chỉ của máy ký. Chứng chỉ ký có ghi rõ đây là địa chỉ trong mạng nội bộ của máy chủ."
  );
  assert.equal(translate(PRIVATE_SENTENCE_R3, { ip: "10.0.0.5" }, "en").startsWith("The server recorded the IP address 10.0.0.5, an address on its local network:"), true);
  // the loopback label and sentence of round 2 stay as they are (pinned by the round-2 tests above)
  assert.equal(labelsModule.ESIGN_LABELS.ipLoopback, "(the server's own local address)");
  // the old key of the label and the old sentence go away with their entries
  const OLD_LABEL = "(local network address)";
  const OLD_SENTENCE = "The server recorded the IP address {ip}, an address of the local network, not of this device on the internet. The certificate of signing says so.";
  for (const old of [OLD_LABEL, OLD_SENTENCE]) {
    assert.equal(hasTranslation(old, "vi"), false, `no entry is left for ${old}`);
    for (const file of ["esignLabels.js", "verify/verifyText.js", "EsignSignStep.jsx"]) assert.ok(!ESIGN_SOURCE(file).includes(old), `${file} no longer says ${old}`);
  }
  // the comments of the engine say whose address a private one may be (and no longer that it is the device's)
  const facts = read("../src/pages/pdfEditor/engine/esign/facts.js");
  const labels = read("../src/pages/pdfEditor/engine/esign/labels.js");
  assert.doesNotMatch(facts, /not of the device on the internet/);
  assert.match(facts, /proxy/);
  assert.ok(labels.includes(PRIVATE_LABEL_R3) && !labels.includes(OLD_LABEL), "the engine's list names the brief's label");
  assert.match(labels, /proxy/);
});

test("round 2 (D5): the Signature dialog names E-sign as a way to a signature that can be verified", () => {
  const sentence = "This places an image of your signature. An image does not prove who signed. For a signature that can be verified, use E-sign or Sign with certificate.";
  const old = "This places an image of your signature. An image does not prove who signed. For a signature that can be verified, use Sign with certificate.";
  const dialog = read("../src/pages/pdfEditor/signing/SignatureDialog.jsx");
  assert.ok(dialog.includes(`t("${sentence}")`));
  assert.ok(!dialog.includes(old));
  assert.equal(translate(sentence, null, "vi"), "Thao tác này chèn hình ảnh chữ ký. Hình ảnh không chứng minh được ai đã ký. Để có chữ ký xác minh được, hãy dùng Ký điện tử hoặc Ký số.");
  assert.equal(hasTranslation(old, "vi"), false, "the old key goes away with its entry");
});

test("round 2 (D6): while the E-sign drawer is open the tool bar shows E-sign pressed, never Sign with certificate, before and after a box is drawn", async () => {
  let pressedTool = null;
  try {
    ({ pressedTool } = await import("../src/pages/pdfEditor/ui/pressedTool.js"));
  } catch {
    // (round 1 has no such rule: the tool bar shows the reducer's tool)
  }
  assert.equal(typeof pressedTool, "function", "the tool bar's rule of what is pressed");
  const kernel = await esignKernel();
  const shown = () => pressedTool(kernel.ui.getState());
  assert.equal(shown(), "select", "no drawer: the reducer's tool");
  await startEsign(kernel.editor);
  esignAccountChanged(kernel.editor, ACCOUNT);
  assert.equal(shown(), "esign", "the drawer at step 1");
  setEsignStep(kernel.editor, 2);
  setEsignPicture(kernel.editor, picture(), "type");
  setEsignStep(kernel.editor, 3);
  assert.equal(kernel.ui.getState().interaction.tool, "select");
  assert.equal(shown(), "esign", "step 3 with a box (selected with the Select tool)");
  clearEsignBox(kernel.editor);
  assert.equal(kernel.ui.getState().interaction.tool, "certSign", "the reducer draws the box with the area tool of the certificate flow");
  assert.equal(shown(), "esign", "after Remove the box: E-sign, not Sign with certificate");
  const [page] = kernel.store.getState().pages;
  runEsignEffects(kernel.editor, [{ type: "create", tool: "certSign", objectType: "signatureField", pageId: page.id, from: { x: 100, y: 100 }, to: { x: 300, y: 200 } }]);
  assert.ok(kernel.flow().field, "a box was drawn");
  assert.equal(shown(), "esign");
  // a tool the user chooses while the drawer is open is shown as itself; without the drawer, the reducer's tool
  kernel.ui.runInteraction({ type: "tool", tool: "rect" });
  assert.equal(shown(), "rect");
  cancelEsign(kernel.editor);
  kernel.ui.runInteraction({ type: "tool", tool: "select" });
  assert.equal(shown(), "select");
  // the drawer of "Sign with certificate" keeps showing its own rectangle tool
  kernel.ui.openDrawer(CERT_DRAWER_ID, {});
  kernel.ui.runInteraction({ type: "tool", tool: "certSign" });
  assert.equal(shown(), "certSign");
  assert.match(read("../src/pages/pdfEditor/ui/ToolBar.jsx"), /pressedTool\(/, "the tool bar uses the rule");
});
