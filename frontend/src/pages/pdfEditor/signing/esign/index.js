// "E-sign" (Ký điện tử, BRIEF-ESIGN): what the signing feature's manifest (signing/index.js) plugs in for it.
//
//   EsignDrawer.jsx         the drawer with its four steps (Signer, Signature, Signature box, Sign) and the result
//   esignFlow.js            the flow without React and without the engine: steps, the box, "Sign and download"
//   esignApi.js             the HTTP client of the certificate-of-signing service (the only module that talks to it)
//   esignEngine.js          the lazy loader of engine/esign
//   esignLabels.js          every sentence the signed file prints, by label key (the engine holds no text)
//   esignBoxLayout.js       the box as it is written (pure); esignBoxRender.js paints it as ONE PNG
//   EsignBoxLayer.jsx       the box on a page (the rectangle of the certificate flow, SignFieldLayer.jsx)
//   SigningPageLayers.jsx   the page overlay of the signing feature: the certificate rectangle and the e-sign box
//   verify/                 the check of an e-signed file in the editor (plugged in by signing/index.js)
import EsignDrawer from "./EsignDrawer.jsx";
import { ESIGN_DRAWER_ID, ESIGN_TOOL, escapeEsign, forgetEsign, leaveEsignFor, nudgeEsignBox, readEsign, runEsignEffects, startEsign } from "./esignFlow.js";
import { SIGNATURE_FIELD_ID } from "../../tools/interaction.js";

export { default as SigningPageLayers } from "./SigningPageLayers.jsx";
export { ESIGN_DRAWER_ID, ESIGN_TOOL, escapeEsign, forgetEsign, leaveEsignFor, runEsignEffects, startEsign };

/** The drawers of the manifest. */
export const esignDrawers = Object.freeze({ [ESIGN_DRAWER_ID]: EsignDrawer });

/** Arrow keys while the box is selected in step 3 (the feature commands "nudge" / "nudgeBig"). */
export function nudgeEsign(editor, event, distance) {
  if (!readEsign(editor.ui)?.positioning || !editor.ui.getState().interaction.selection.includes(SIGNATURE_FIELD_ID)) return false;
  return nudgeEsignBox(editor, event.keyEvent?.key, distance);
}
