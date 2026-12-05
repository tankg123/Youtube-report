// The signing flow of the PDF editor (signing/certSignFlow.js) on the kernel stand-ins of pdfUiKit.mjs: the
// real document store, UI store and actions, a signing feature made of the real flow functions (the manifest
// itself, signing/index.js, imports JSX and cannot be loaded under node --test), a signing identity with a
// stand-in key, and engines that sign and check by naming what they were asked.
import { closeFlow, escapeFlow, runSigningEffects, setStep, startCertSign, updateFlow } from "../../src/pages/pdfEditor/signing/certSignFlow.js";
import { setIdentity } from "../../src/pages/pdfEditor/signing/identity.js";
import { DRAWER_ID, SIGN_CHOICE_DIALOG, dropReports, readBag } from "../../src/pages/pdfEditor/signing/state.js";
import { bytesOf, sample } from "./pdfModelKit.mjs";
import { fakeMessages, fileItem, flush, makeKernel } from "./pdfUiKit.mjs";

export const first = (seed) => bytesOf(1, seed)[0];
/** The first byte of every file the stand-in signer hands back: the viewer recognises a signed file by it. */
export const SIGNED_SEED = 9;

/** What the signing feature plugs into the kernel, from the real functions (signing/index.js without its components). */
export function signingManifest(extra = {}) {
  return {
    id: "signing",
    dialogs: { [SIGN_CHOICE_DIALOG]: () => null },
    commands: { escape: escapeFlow },
    effectExecutor: runSigningEffects,
    onDocumentClosed(editor) {
      closeFlow(editor);
      dropReports(editor);
    },
    ...extra
  };
}

/** Facts of a certificate as engine/sign certificateFacts() reports them (only what the flow reads). */
export function certificateInfo(extra = {}) {
  return {
    subject: { commonName: "Nguyễn Văn An", organization: "ANS Network Test" },
    issuer: { commonName: "ANS Test Root CA" },
    displayName: "Nguyễn Văn An",
    validity: "valid",
    selfSigned: false,
    publicKey: { type: "RSA", bits: 2048, description: "RSA 2048" },
    fingerprintSha256: "AA:BB",
    warnings: [],
    ...extra
  };
}

/** An identity as loadPkcs12() returns it, with a stand-in private key. */
export function fakeIdentity({ certificate = {}, warnings = [] } = {}) {
  return {
    privateKey: { type: "private", extractable: false, stand: "in" },
    certificate: Uint8Array.from([48, 3, 2, 1, 1]),
    chain: [],
    keyAlgorithm: { description: certificate.publicKey?.description || "RSA 2048" },
    info: { certificate: certificateInfo(certificate), warnings, chainComplete: true }
  };
}

/**
 * The kernel with one open file and the signing engines.
 * @param {{ signatures?: number, pages?: number, plan?: object, manifests?: object[], inspect?: object,
 *           check?: object, signedFails?: string }} [options]
 *   signatures: signatures of the file; inspect: what inspectPdf() answers; check: what verifySigned() answers;
 *   signedFails: the code the viewer refuses the signed file with (the reopen fails)
 */
export async function signingKernel({ signatures = 1, pages = 2, signedPages = pages, plan = {}, manifests = [], inspect = null, check = { ok: true, report: { signatures: [] } }, signedFails = null } = {}) {
  // (signedPages: how many pages the stand-in viewer finds in the signed file; the round-2 fix pass of E-sign makes
  // it larger than the large-file limit to show that the reopen does not ask the large-file question again)
  const files = {
    [first(1)]: { pages: Array.from({ length: pages }, () => ({})), facts: { signatureCount: signatures } },
    [first(SIGNED_SEED)]: signedFails ? { fail: signedFails } : { pages: Array.from({ length: signedPages }, () => ({})), facts: { signatureCount: signatures + 1 } }
  };
  const kernel = makeKernel({ files, plan, manifests: [...manifests, signingManifest()] });
  const signer = { calls: [] };
  const engines = {
    async signOutput(bytes, options) {
      signer.calls.push(["signOutput", { bytes: bytes.slice(), options }]);
      // the stand-in's signed file starts with the byte of SIGNED_SEED
      const signed = Uint8Array.from([first(SIGNED_SEED), ...bytes, 37, 37]);
      return { bytes: signed, report: { fieldName: `Signature${signatures + 1}`, warnings: [] } };
    },
    async verifySigned(bytes, options) {
      signer.calls.push(["verifySigned", { bytes: bytes.slice(), options }]);
      return check;
    }
  };
  Object.assign(kernel.editor, {
    messages: fakeMessages,
    fonts: null,
    loadPipeline: async () => ({ ...kernel.pipeline, ...engines }),
    loadSigning: async () => ({
      inspectPdf: async () => inspect || { blockers: [], findings: [], canCertify: signatures === 0, signatureCount: signatures }
    })
  });
  kernel.elements.set("toolbar", { focus: () => {} });
  await kernel.actions.openFiles([fileItem("hop-dong.pdf", 1)]);
  await flush();
  return { ...kernel, signer, flow: () => readBag(kernel.ui).flow, drawerOpen: () => kernel.ui.getState().drawer?.id === DRAWER_ID && Boolean(readBag(kernel.ui).flow) };
}

/** Opens the drawer with a certificate and goes to step 4 with an invisible signature. */
export async function toStepFour(kernel, { identity = fakeIdentity() } = {}) {
  setIdentity(identity, { origin: "file", fileName: "signer1.pfx" });
  const opened = await startCertSign(kernel.editor);
  if (!opened) return false;
  updateFlow(kernel.editor, { visible: false });
  setStep(kernel.editor, 4);
  return true;
}

/** A stand-in of the overlay's part of the settle step: what is "being typed" lands in the store when settled. */
export function pendingInput() {
  let pending = null;
  return {
    manifest: {
      id: "overlay",
      settleInput(editor) {
        if (!pending) return;
        const { pageIndex, object } = pending;
        pending = null;
        editor.store.addObjects([object(editor.store.getState().pages[pageIndex].id)]);
      }
    },
    /** A rectangle (or `object(pageId)`) is being drawn or typed on page `pageIndex`; the store does not hold it yet. */
    hold({ pageIndex = 0, object = (pageId) => sample.rect(pageId) } = {}) {
      pending = { pageIndex, object };
    }
  };
}

export const dialogsAsked = (kernel, id) => kernel.asked.filter((entry) => entry.id === id);
export { flush };
