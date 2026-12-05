import { useEffect, useId, useRef, useState } from "react";
import { CircleCheck, CircleHelp, CircleX, Copy, Info, LoaderCircle, LogIn, RotateCw, TriangleAlert } from "lucide-react";
import { useI18n } from "../../../../../context/I18nContext";
import { useEsignVerification } from "./verifyHooks.js";
import { STATUS } from "./verifyState.js";
import { certificateFacts, describeAnswer, previousSentence, provenanceOf } from "./verifyText.js";
import "../../../styles/signing.css";
import "./esignVerify.css";

// The section "Certificate of signing" of the panel "Signatures" (BRIEF-ESIGN 2.5): shown when the opened file
// carries a document ID (the marker) and is still part of the working document. The document ID, then one of
// the answers of the check that starts by itself: exactly the e-signed file (with what the SERVER holds:
// the name the signer gave, email, times, IP, the certificate it follows, and which of these the server
// vouches for: verifyText.js PROVENANCE), not that file, unknown ID, signed out or could not be made (with "Try
// again"); and after a change of the document, that the answer applies to the file as it was opened. Nothing
// printed in the file is shown as a fact. Separate from the digital signatures above it.
//
// Round 2 (BRIEF-ROUND2): the facts are those of the public form of a certificate (D2), with the consent when the
// server recorded it (D3); the label after a local IP address stands after it in the ordinary text face, only the
// address is fixed-width (D1).
//
// Test hooks: pdfx-esign-verify (data-status: the status of verifyState.js, data-cause, data-changed),
// pdfx-esign-verify-docid, pdfx-esign-verify-summary (data-tone), pdfx-esign-verify-facts (rows with
// data-fact = docId | signer | email | signedAt | confirmedAt | ip | method | consent | follows; in a row
// pdfx-esign-verify-value and pdfx-esign-verify-label, the label after the value), pdfx-esign-verify-provenance
// (one or two lines), pdfx-esign-verify-previous,
// pdfx-esign-verify-changed, pdfx-action-esign-verify-retry, pdfx-action-esign-verify-copy.

const ICONS = { success: CircleCheck, warning: TriangleAlert, error: CircleX, info: Info };

function CopyButton({ text }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  // the clipboard of the browser exists only in a secure context: without it the ID is selected with one click
  if (typeof navigator === "undefined" || typeof navigator.clipboard?.writeText !== "function") return null;
  const copy = () => {
    navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 1500);
      },
      () => setCopied(false)
    );
  };
  return (
    <button type="button" className="pdfx-btn pdfx-btn-text pdfx-btn-outline pdfx-esign-verify-copy" data-testid="pdfx-action-esign-verify-copy" aria-label={t("Copy the document ID")} onClick={copy}>
      <Copy size={13} strokeWidth={1.75} aria-hidden="true" />
      <span className="pdfx-btn-label" aria-live="polite">{copied ? t("Copied") : t("Copy")}</span>
    </button>
  );
}

export default function EsignVerifySection() {
  const { t } = useI18n();
  const headingId = useId();
  const verification = useEsignVerification();
  if (!verification.visible) return null;
  const { status, cause, docId, certificate, previous, changed, canRetry, retry } = verification;
  const answer = describeAnswer(verification);
  const Icon = status === STATUS.CHECKING ? LoaderCircle : status === STATUS.SIGNED_OUT ? LogIn : ICONS[answer?.tone] || CircleHelp;
  const facts = status === STATUS.MATCH ? certificateFacts(certificate).filter((row) => row.key !== "docId") : [];
  const provenance = provenanceOf(facts);
  const follows = status === STATUS.MATCH ? previousSentence(certificate, previous) : null;

  return (
    <section className="pdfx-esign-verify" aria-labelledby={headingId} data-status={status} data-cause={cause || ""} data-changed={changed ? "true" : "false"} data-testid="pdfx-esign-verify">
      <h3 id={headingId}>{t("Certificate of signing")}</h3>
      <div className="pdfx-esign-verify-id">
        <span>{t("Document ID")}</span>
        <code className="pdfx-mono" data-testid="pdfx-esign-verify-docid">{docId}</code>
        <CopyButton text={docId} />
      </div>
      {answer ? (
        <p className="pdfx-signatures-summary" data-tone={answer.tone} role="status" data-testid="pdfx-esign-verify-summary">
          <Icon size={16} strokeWidth={2} aria-hidden="true" className={status === STATUS.CHECKING ? "pdfx-spin" : undefined} />
          <span>{t(answer.headline)}</span>
        </p>
      ) : null}
      {answer?.detail ? <p className="pdfx-sign-hint">{t(answer.detail)}</p> : null}
      {facts.length ? (
        <dl className="pdfx-signature-details pdfx-esign-verify-facts" data-testid="pdfx-esign-verify-facts">
          {facts.map((row) => (
            <div key={row.key} data-fact={row.key}>
              <dt>{t(row.label)}</dt>
              <dd>
                <span className={row.mono ? "pdfx-mono" : undefined} data-testid="pdfx-esign-verify-value">{row.translate ? t(row.value) : row.value}</span>
                {row.verified ? <span className="pdfx-esign-verify-verified"> {t("(verified)")}</span> : null}
                {row.note?.inline ? (
                  <span className="pdfx-esign-verify-label" data-testid="pdfx-esign-verify-label">
                    {" "}
                    {t(row.note.key, row.note.params)}
                  </span>
                ) : null}
                {row.note && !row.note.inline ? <small>{t(row.note.key, row.note.params)}</small> : null}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {provenance.length ? (
        <div className="pdfx-esign-verify-provenance" data-testid="pdfx-esign-verify-provenance">
          {provenance.map((line) => (
            <p key={line} className="pdfx-sign-hint">
              {t(line)}
            </p>
          ))}
        </div>
      ) : null}
      {follows ? <p className="pdfx-sign-hint" data-testid="pdfx-esign-verify-previous">{t(follows)}</p> : null}
      {changed ? (
        <p className="pdfx-signatures-edited" data-testid="pdfx-esign-verify-changed">
          <TriangleAlert size={14} strokeWidth={2} aria-hidden="true" />
          <span>{t("You changed the document. The certificate of signing applies to the file as it was opened.")}</span>
        </p>
      ) : null}
      {canRetry ? (
        <div className="pdfx-signatures-actions">
          <button type="button" className="pdfx-btn pdfx-btn-text pdfx-btn-outline" data-testid="pdfx-action-esign-verify-retry" onClick={() => retry()}>
            <RotateCw size={15} strokeWidth={1.75} aria-hidden="true" />
            <span className="pdfx-btn-label">{t("Try again")}</span>
          </button>
        </div>
      ) : null}
    </section>
  );
}
