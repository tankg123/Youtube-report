import { useId } from "react";
import { BadgeCheck, Info, UserRound } from "lucide-react";
import { useI18n } from "../../../../context/I18nContext";
import { useEditor } from "../../ui/editorHooks.js";
import { SIGNER_NAME_MAX, TEXTS, signerNameOf, updateEsign } from "./esignFlow.js";
import { useEsignFlow } from "./esignHooks.js";

// Step 1 of "E-sign" (BRIEF-ESIGN 2.2): the signer. The name is required (at most 120 characters) and starts as
// the full name of the signed-in account; the signing email is the account's own and is shown read-only (it is
// the one fact about the signer that the application itself knows). Without an account, or for an account
// without an email, the step says why the document cannot be e-signed and offers nothing that would fail.
// One sentence says what is recorded and that the document itself is not uploaded.
//
// Test hooks: pdfx-esign-step-1 (data-state "ready" | "no-account" | "no-email"); pdfx-esign-name,
// pdfx-esign-email, pdfx-esign-email-verified, pdfx-esign-signer-problem.
export default function EsignSignerStep({ signer }) {
  const { t } = useI18n();
  const editor = useEditor();
  const flow = useEsignFlow();
  const nameId = useId();
  const emailId = useId();
  const hintId = useId();
  if (!flow) return null;

  if (!signer.account || !signer.email) {
    return (
      <div className="pdfx-sign-step" data-testid="pdfx-esign-step-1" data-state={signer.account ? "no-email" : "no-account"}>
        <p className="pdfx-sign-error" role="alert" data-testid="pdfx-esign-signer-problem">
          {signer.account ? t(TEXTS.noEmail) : t(TEXTS.noAccount)}
        </p>
      </div>
    );
  }

  // the name as it stands: what the user typed, else the account's full name (bound by the drawer)
  const name = typeof flow.name === "string" ? flow.name : flow.fullName || signer.fullName;
  const empty = !signerNameOf({ ...flow, name });
  return (
    <div className="pdfx-sign-step" data-testid="pdfx-esign-step-1" data-state="ready">
      <p className="pdfx-sign-lead">{t("Your signature goes into a box on a page, and a certificate of signing is added as the last page. The server keeps a record of it, so that the file can be checked against it later.")}</p>
      <div className="pdfx-sign-group">
        <label className="pdfx-sign-label" htmlFor={nameId}>
          {t("Signer's name")}
        </label>
        <input
          id={nameId}
          className="pdfx-input"
          maxLength={SIGNER_NAME_MAX}
          autoComplete="name"
          spellCheck="false"
          required
          aria-invalid={empty ? "true" : undefined}
          aria-describedby={hintId}
          value={name}
          data-testid="pdfx-esign-name"
          onChange={(event) => updateEsign(editor, { name: event.target.value })}
        />
      </div>
      <div className="pdfx-sign-group">
        <label className="pdfx-sign-label" htmlFor={emailId}>
          {t("Signing email")}
        </label>
        <div className="pdfx-esign-email">
          <UserRound size={15} strokeWidth={1.75} aria-hidden="true" />
          <input id={emailId} className="pdfx-input" readOnly value={signer.email} data-testid="pdfx-esign-email" />
          {signer.emailVerified ? (
            <span className="pdfx-esign-verified" data-testid="pdfx-esign-email-verified">
              <BadgeCheck size={14} strokeWidth={2} aria-hidden="true" />
              {t("Verified")}
            </span>
          ) : null}
        </div>
        <p className="pdfx-sign-hint">{t("The email of the account you are signed in with. It cannot be changed here.")}</p>
      </div>
      <p id={hintId} className="pdfx-sign-note">
        <Info size={14} strokeWidth={2} aria-hidden="true" />
        <span>{t("Recorded on the server: the name above, the signing email, the time, the IP address of this device as the server sees it, and the browser and system you use. The document itself is not uploaded: only its fingerprint (a SHA-256 hash) is sent.")}</span>
      </p>
    </div>
  );
}
