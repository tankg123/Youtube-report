import { CircleCheck, CircleHelp, CircleX, Info, LoaderCircle, TriangleAlert } from "lucide-react";
import { useI18n } from "../../../context/I18nContext";
import { useEditor, useUi } from "../ui/editorHooks.js";
import { useSignatures, useSigningAccount } from "./signingHooks.js";
import { PANEL_ID } from "./state.js";
import { bannerOf } from "./verdict.js";
import "../styles/signing.css";

// The banner under the tool bar for a document with digital signatures (UX specification 7.12 and 8): one
// sentence for all signatures. It speaks of signatures, not of people, and names the worst state ("This
// document has 2 digital signatures. All are valid." / "... 1 has a signer that is not verified." / "... 1 was
// made with a certificate that was not valid." / "... 1 is invalid."); its tone is the tone of that state.
// Never green unless every signature is valid without a remark, its signer verified against the trusted
// certificates of this device. After an edit it adds that the downloaded copy will not carry the signatures.
// The banner slot is mounted for as long as the editor is: it also keeps the account of the signing feature in
// step with the signed-in user (signingHooks.js useSigningAccount), before any document is inspected.
//
// Test hooks: pdfx-sign-banner (data-tone "success" | "warning" | "error" | "info", data-level "valid" |
// "warnings" | "unverified" | "unknown" | "certificate" | "invalid" | "", data-state, data-edited),
// pdfx-action-show-signatures.

const ICONS = { success: CircleCheck, warning: TriangleAlert, error: CircleX, info: Info };

export default function SignatureBanner() {
  const { t } = useI18n();
  const { actions } = useEditor();
  useSigningAccount();
  const panelOpen = useUi((state) => state.leftPanel === PANEL_ID);
  const { summary, edited } = useSignatures();
  const banner = bannerOf(summary);
  if (!banner) return null;
  const Icon = ICONS[banner.tone] || CircleHelp;
  return (
    <div className="pdfx-sign-banner" role="status" data-tone={banner.tone} data-level={banner.level || ""} data-state={summary.state} data-edited={edited ? "true" : "false"} data-testid="pdfx-sign-banner">
      {summary.state === "checking" ? <LoaderCircle size={16} strokeWidth={2} aria-hidden="true" className="pdfx-spin" /> : <Icon size={16} strokeWidth={2} aria-hidden="true" />}
      <p>
        {t(banner.text, banner.params)}
        {edited ? <span className="pdfx-sign-banner-edited"> {t("You changed the document: the copy you download will not carry these signatures.")}</span> : null}
      </p>
      {panelOpen ? null : (
        <button type="button" className="pdfx-btn pdfx-btn-text pdfx-btn-outline pdfx-sign-banner-button" data-testid="pdfx-action-show-signatures" onClick={() => actions.openLeftPanel(PANEL_ID)}>
          <span className="pdfx-btn-label">{t("Show signatures")}</span>
        </button>
      )}
    </div>
  );
}
