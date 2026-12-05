// The signing feature of the PDF editor: how it plugs into the kernel (the manual is the header of
// ui/EditorContext.jsx). Three separate ways to sign that the interface never mixes up:
//
//   "Signature" (Chữ ký)               a PICTURE of a handwritten signature placed on a page. It proves nothing.
//                                      SignatureDialog.jsx (Draw / Type it / Upload, saved signatures),
//                                      signaturePlacement.js (the picture goes to the overlay's placing flow
//                                      through the reducer's "placeReady"; "Add date").
//   "Sign with certificate" (Ký số)    a cryptographic digital signature. CertificateDrawer.jsx with its four
//                                      steps, certSignFlow.js (checks before the drawer, the signing job),
//                                      SignFieldLayer.jsx (the rectangle of a visible signature on a page).
//   "E-sign" (Ký điện tử)              the third way, for a signer without a certificate: a SIGNATURE BOX on a
//                                      page (the signature drawn, typed from the name or uploaded) and a
//                                      CERTIFICATE OF SIGNING (Chứng chỉ ký) that the system itself makes as the
//                                      last page of the signed file: document ID, signer, signing email, IP
//                                      address of the signing device, time, with a record on the server (no
//                                      certificate needed). esign/: EsignDrawer.jsx with its four steps,
//                                      esignFlow.js, esignApi.js (the only module that talks to the server),
//                                      engine/esign (loaded on first use) writes the file; esign/verify/ checks an
//                                      e-signed file against the server's record (EsignVerifySection.jsx in the
//                                      panel "Signatures", EsignVerifyBanner.jsx under the tool bar; the public
//                                      page /verify-signature is src/pages/VerifySignaturePage.jsx).
//                                      It proves less than "Sign with certificate": the server's record, not a
//                                      cryptographic signature, says who signed what.
// and what a signed document shows: SignaturesPanel.jsx (every signature with its honest level, the trusted
// certificates of this device; on top, the section of an e-signed file) and SignatureBanner.jsx (the overall
// result under the tool bar; the e-signed file has a banner of its own).
//
// Where things live:
//   identity.js            the signing identity of the tab: module variables only, never a store
//   session.js             what belongs to the signed-in account and to one visit of the editor, and forgets it
//   state.js               the feature bag (reports, flow, flash), inspection of signed sources in idle time,
//                          the two lists of this device (saved signatures, trusted certificates: storage.js)
//   verdict.js             level, integrity and banner text from an inspectSignatures() report (pure)
//   appearanceLayout.js    the lines and the layout of the stamp (pure); appearanceRender.js paints ONE PNG
//   fieldGeometry.js       the signature rectangle from the reducer's effects and gestures (pure)
//   imageOps.js            white-background removal, trimming, stroke paths on pixel arrays (pure)
// The engines (engine/sign, engine/pipeline) are never imported statically: editor.loadSigning() and
// editor.loadPipeline() load them on first use.
import { tk } from "../../../i18n/index.js";
import { SIGNATURE_FIELD_ID } from "../tools/interaction.js";
import CertificateDrawer from "./CertificateDrawer.jsx";
import { closeFlow, escapeFlow, nudgeField, runSigningEffects, startCertSign } from "./certSignFlow.js";
import SignatureBanner from "./SignatureBanner.jsx";
import SignatureDateBar from "./SignatureDateBar.jsx";
import SignatureDialog from "./SignatureDialog.jsx";
import { addDateStamp, startSignature } from "./signaturePlacement.js";
import SignaturesPanel from "./SignaturesPanel.jsx";
import { onEditorClosed } from "./session.js";
import SignChoiceDialog from "./SignChoiceDialog.jsx";
import { SigningPageLayers, escapeEsign, esignDrawers, forgetEsign, leaveEsignFor, nudgeEsign, runEsignEffects, startEsign } from "./esign/index.js";
import EsignVerifyBanner from "./esign/verify/EsignVerifyBanner.jsx";
import { esignVerifyClosed, esignVerifyOpened } from "./esign/verify/verifyHooks.js";
import { DRAWER_ID, PANEL_ID, SIGNATURE_DIALOG, SIGN_CHOICE_DIALOG, dropReports, readBag, scheduleInspection } from "./state.js";

/** Arrow keys while the signature rectangle (or the box of E-sign) is selected in the position step. */
const nudge = (distance) => (editor, event) => {
  if (!readBag(editor.ui).flow?.positioning || !editor.ui.getState().interaction.selection.includes(SIGNATURE_FIELD_ID)) return nudgeEsign(editor, event, distance);
  return nudgeField(editor, event.keyEvent?.key, distance);
};

export default {
  id: "signing",
  // the certificate rectangle, the "Go to signature" outline and the box of E-sign (esign/SigningPageLayers.jsx)
  pageOverlay: SigningPageLayers,
  selectionBar: SignatureDateBar,
  panels: {
    [PANEL_ID]: { labelKey: tk("Signatures"), icon: "ShieldCheck", component: SignaturesPanel, order: 30 }
  },
  dialogs: {
    [SIGNATURE_DIALOG]: SignatureDialog,
    [SIGN_CHOICE_DIALOG]: SignChoiceDialog
  },
  drawers: {
    [DRAWER_ID]: CertificateDrawer,
    ...esignDrawers
  },
  // (the e-sign banner stays mounted for as long as the editor is: it also keeps the check of an e-signed file in
  // step with the signed-in account)
  banners: [SignatureBanner, EsignVerifyBanner],
  // one signing flow at a time: the one that is left asks first when it holds something the user made (E-sign:
  // a drawing, an image, a signed file waiting for "Try again"; startEsign asks the same of the certificate
  // drawer's typed input), as Escape does
  toolActivators: {
    esign: startEsign,
    signature: startSignature,
    certSign: async (editor) => (await leaveEsignFor(editor)) && startCertSign(editor)
  },
  commands: {
    dateStamp: (editor) => {
      addDateStamp(editor);
      return true;
    },
    nudge: nudge(1),
    nudgeBig: nudge(10),
    // Escape closes the certificate drawer (certSignFlow.js escapeFlow) or the E-sign drawer
    // (esign/esignFlow.js escapeEsign) when nothing else uses the key; at most one of them is open
    escape: (editor, event) => escapeFlow(editor, event) || escapeEsign(editor, event)
  },
  effectExecutor: (editor, effects, event) => {
    runSigningEffects(editor, effects, event);
    runEsignEffects(editor, effects, event);
  },
  onDocumentOpened(editor, { sourceId, facts }) {
    // an e-signed file carries no digital signature: its check (esign/verify) starts before the return below
    esignVerifyOpened(editor, { sourceId });
    const signatures = facts?.signatureCount || 0;
    if (!signatures && !(facts?.signatureFieldCount > 0)) return;
    scheduleInspection(editor, sourceId);
    // a signed document shows its signatures once, where there is room for the panel next to the pages
    if (signatures > 0 && editor.ui.getState().layout === "wide") editor.actions.openLeftPanel(PANEL_ID);
  },
  onDocumentClosed(editor) {
    closeFlow(editor);
    forgetEsign(editor);
    esignVerifyClosed(editor);
    dropReports(editor);
  },
  // the editor is left: the certificate, the remembered appearance and the lists kept for the page only are
  // forgotten (session.js, NOTES M1 / M9 of the second review), and so are an open E-sign flow and the check of an
  // e-signed file
  onEditorClosed(editor) {
    onEditorClosed(editor);
    forgetEsign(editor);
    esignVerifyClosed(editor);
  }
};
