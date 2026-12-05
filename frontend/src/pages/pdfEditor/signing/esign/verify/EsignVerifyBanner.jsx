import { CircleCheck, TriangleAlert } from "lucide-react";
import { useI18n } from "../../../../../context/I18nContext";
import { useEditor, useUi } from "../../../ui/editorHooks.js";
import { PANEL_ID } from "../../state.js";
import { useEsignVerification, useEsignVerifyAccount } from "./verifyHooks.js";
import { bannerOf } from "./verifyText.js";
import "../../../styles/signing.css";
import "./esignVerify.css";

// The small banner under the tool bar for an e-signed file (BRIEF-ESIGN 2.5, BRIEF-ROUND2 D4): only for an answer
// of the server (verifyText.js bannerOf): "is exactly the e-signed file" (calm), "is not" and "this server has no
// record of this ID" (warning: an invented ID printed on every page is the likeliest forgery). Nothing while the
// check runs, when it could not be made, or when nobody is signed in. After a change of the document it adds that
// the answer applies to the file as it was opened. Its own banner: the banner of the digital signatures
// (SignatureBanner.jsx) is not touched. Mounted for as long as the editor is, it also keeps the verifier in step
// with the signed-in account (verifyHooks.js useEsignVerifyAccount).
//
// Test hooks: pdfx-esign-verify-banner (data-tone "success" | "warning", data-status, data-changed),
// pdfx-action-esign-verify-show.

export default function EsignVerifyBanner() {
  const { t } = useI18n();
  const { actions } = useEditor();
  useEsignVerifyAccount();
  const verification = useEsignVerification();
  const panelOpen = useUi((state) => state.leftPanel === PANEL_ID);
  const { status, docId, changed, visible } = verification;
  const banner = visible ? bannerOf(status) : null;
  if (!banner) return null;
  const Icon = banner.tone === "success" ? CircleCheck : TriangleAlert;
  return (
    <div className="pdfx-sign-banner pdfx-esign-verify-banner" role="status" data-tone={banner.tone} data-status={status} data-changed={changed ? "true" : "false"} data-testid="pdfx-esign-verify-banner">
      <Icon size={16} strokeWidth={2} aria-hidden="true" />
      <p>
        {t(banner.text, { docId })}
        {changed ? <span className="pdfx-sign-banner-edited"> {t("You changed the document: this applies to the file as it was opened.")}</span> : null}
      </p>
      {panelOpen ? null : (
        <button type="button" className="pdfx-btn pdfx-btn-text pdfx-btn-outline pdfx-sign-banner-button" data-testid="pdfx-action-esign-verify-show" onClick={() => actions.openLeftPanel(PANEL_ID)}>
          <span className="pdfx-btn-label">{t("Show details")}</span>
        </button>
      )}
    </div>
  );
}
