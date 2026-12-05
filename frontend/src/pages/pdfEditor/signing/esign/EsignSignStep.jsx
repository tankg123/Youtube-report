import { useId, useRef, useState } from "react";
import { Check, CircleAlert, CircleCheck, Circle, Copy, Info, LoaderCircle, LockOpen, TriangleAlert } from "lucide-react";
import { useI18n } from "../../../../context/I18nContext";
import { useDocument, useEditor, useHistoryState } from "../../ui/editorHooks.js";
import { FILE_EXTENSION } from "../../ui/fileNames.js";
import { fieldScreenBox } from "../fieldGeometry.js";
import { ESIGN_STAGES, esignBoxSummary, esignDocumentFacts, esignPendingChanged, hasPendingEsign, signerNameOf, updateEsign } from "./esignFlow.js";
import { useEsignBoxPreview, useEsignFlow, useEsignMarkersInUse } from "./esignHooks.js";
import { resultDocumentSentence, resultIpSentence, resultVerifySentence } from "./esignLabels.js";

// Step 4 of "E-sign" (BRIEF-ESIGN 2.2): the summary (signer, email, the document, the page of the box), the two
// options ("Print the document ID at the foot of every page", "Show frame and details"), the name of the signed
// file, the consent the signer must tick, a note when the document carries digital signatures (an e-signed copy
// is a rewritten document: they are not kept), a note when it is protected with a password (the e-signed copy
// opens without one), and while and after "Sign and download" its four named stages. A file that already
// carries a document ID keeps the foot line of its first signing: the option is then off and says why.
// While a signed file waits for "Try again" and the document was changed since the press, a note says that the
// waiting file holds the document as it was then (the result says it again).
// After a failure nothing was downloaded: the step says so in the stage where it happened; when only the
// server's confirmation failed, the drawer offers "Try again" and Cancel. After the signing: the result (the
// document ID with a copy button, the name of the downloaded file, how the certificate of signing is verified:
// with or without the public address the server gave; what a local IP address the server recorded means; what the
// editor shows now: the signed file, or in the warning tone the document as it was, BRIEF-ROUND2 D7). The summary
// line of the box says so when the box's page went away (D9.3).
//
// Test hooks: pdfx-esign-step-4 (data-run-stage, data-run-failed, data-retry); pdfx-esign-summary with
// pdfx-esign-summary-box; pdfx-esign-signatures-note; pdfx-esign-encrypted-note; pdfx-esign-footer (data-marked),
// pdfx-esign-footer-hint; pdfx-esign-details-4, pdfx-esign-filename, pdfx-esign-consent; pdfx-esign-pending-changed;
// pdfx-esign-stages with pdfx-esign-stage (data-state); pdfx-esign-run-error; pdfx-esign-result (data-doc-id)
// with pdfx-esign-result-id, pdfx-action-esign-copy-id, pdfx-esign-result-file, pdfx-esign-result-verify,
// pdfx-esign-verify-url, pdfx-esign-result-ip, and (once the signed file was opened, or not) one of
// pdfx-esign-result-shown, pdfx-esign-result-changed, pdfx-esign-result-open-failed, pdfx-esign-result-open-cancelled.
const STAGE_ICONS = { pending: Circle, running: LoaderCircle, done: CircleCheck, failed: CircleAlert };

/** The document ID with a copy button; without a clipboard (plain http) the ID is selected for Ctrl+C. */
function DocumentIdCopy({ docId }) {
  const { t } = useI18n();
  const [state, setState] = useState("idle"); // idle | copied | select
  const inputRef = useRef(null);
  const copy = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("no clipboard");
      await navigator.clipboard.writeText(docId);
      setState("copied");
    } catch {
      inputRef.current?.focus();
      inputRef.current?.select();
      setState("select");
    }
  };
  return (
    <>
      <div className="pdfx-esign-id">
        <input ref={inputRef} className="pdfx-input pdfx-esign-id-text" readOnly value={docId} aria-label={t("Document ID")} data-testid="pdfx-esign-result-id" onFocus={(event) => event.target.select()} />
        <button type="button" className="pdfx-btn pdfx-btn-text pdfx-btn-outline" data-testid="pdfx-action-esign-copy-id" onClick={copy}>
          {state === "copied" ? <Check size={15} strokeWidth={2} aria-hidden="true" /> : <Copy size={15} strokeWidth={1.75} aria-hidden="true" />}
          <span className="pdfx-btn-label">{state === "copied" ? t("Copied") : t("Copy")}</span>
        </button>
      </div>
      {state === "select" ? (
        <p className="pdfx-sign-hint" role="status">
          {t("The ID is selected: press Ctrl+C to copy it.")}
        </p>
      ) : null}
    </>
  );
}

function Result({ result }) {
  const { t } = useI18n();
  return (
    <div className="pdfx-sign-step pdfx-esign-result" role="status" data-testid="pdfx-esign-result" data-doc-id={result.docId}>
      <p className="pdfx-esign-result-title">
        <CircleCheck size={18} strokeWidth={2} aria-hidden="true" />
        <span>{t("E-signed and downloaded")}</span>
      </p>
      <section className="pdfx-sign-summary">
        <h3>{t("Document ID")}</h3>
        <DocumentIdCopy docId={result.docId} />
      </section>
      <section className="pdfx-sign-summary">
        <h3>{t("Downloaded file")}</h3>
        <p className="pdfx-esign-wrap" data-testid="pdfx-esign-result-file">
          {result.fileName}
        </p>
      </section>
      <p className="pdfx-sign-note" data-testid="pdfx-esign-result-verify">
        <span>{t(resultVerifySentence(result))}</span>
      </p>
      {result.verifyUrl ? (
        <p className="pdfx-esign-wrap">
          <a href={result.verifyUrl} target="_blank" rel="noreferrer" data-testid="pdfx-esign-verify-url">
            {result.verifyUrl}
          </a>
        </p>
      ) : null}
      {resultIpSentence(result.ipScope) ? (
        <p className="pdfx-sign-warning" data-testid="pdfx-esign-result-ip">
          <Info size={14} strokeWidth={2} aria-hidden="true" />
          <span>{t(resultIpSentence(result.ipScope), { ip: result.ip })}</span>
        </p>
      ) : null}
      {/* the document in the editor: the signed file now, or (the two exceptions, in the warning tone) the document as
          it was; nothing while the signed file is still being opened */}
      {result.changedAfterPress || result.openFailed ? (
        <p className="pdfx-sign-warning" data-testid={result.openFailed ? "pdfx-esign-result-open-failed" : "pdfx-esign-result-changed"}>
          <TriangleAlert size={14} strokeWidth={2} aria-hidden="true" />
          <span>{t(resultDocumentSentence(result))}</span>
        </p>
      ) : result.shown || result.openCancelled ? (
        <p className="pdfx-sign-hint" data-testid={result.shown ? "pdfx-esign-result-shown" : "pdfx-esign-result-open-cancelled"}>
          {t(resultDocumentSentence(result))}
        </p>
      ) : null}
    </div>
  );
}

export default function EsignSignStep() {
  const { t } = useI18n();
  const editor = useEditor();
  const flow = useEsignFlow();
  // the summary follows the document while the drawer is open
  const pages = useDocument((state) => state.pages);
  useDocument((state) => state.sources);
  useHistoryState();
  const footerId = useId();
  const detailsId = useId();
  const nameId = useId();
  const consentId = useId();
  const fieldPage = flow?.field ? pages.find((page) => page.id === flow.field.pageId) : null;
  const box = fieldPage ? fieldScreenBox(flow.field, fieldPage) : null;
  const preview = useEsignBoxPreview(box?.width, box?.height, Boolean(box) && !flow?.result);
  // (not after the signing: the result needs no marker, and the shown file is checked by the panel)
  const markers = useEsignMarkersInUse(Boolean(flow) && !flow.result);
  if (!flow) return null;
  if (flow.result) return <Result result={flow.result} />;
  const boxSummary = esignBoxSummary(flow, pages);

  const facts = esignDocumentFacts(editor);
  const run = flow.run;
  const locked = hasPendingEsign(editor) || Boolean(run?.retry);
  // the file already carries a document ID at the foot of its pages: no second foot line is printed
  const marked = markers.length > 0;
  const pendingChanged = esignPendingChanged(editor);
  const stageState = (number) => {
    if (!run || !run.stage) return "pending";
    if (number < run.stage) return "done";
    if (number > run.stage) return "pending";
    return run.failed ? "failed" : "running";
  };

  return (
    <div className="pdfx-sign-step" data-testid="pdfx-esign-step-4" data-run-stage={run?.stage || ""} data-run-failed={run?.failed ? "true" : "false"} data-retry={run?.retry ? "true" : "false"}>
      <dl className="pdfx-esign-summary" data-testid="pdfx-esign-summary">
        <dt>{t("Signer")}</dt>
        <dd>{signerNameOf(flow)}</dd>
        <dt>{t("Signing email")}</dt>
        <dd>{flow.email}</dd>
        <dt>{t("Document")}</dt>
        <dd>{facts.fileName}</dd>
        <dt>{t("Signature box")}</dt>
        {/* a box whose page went away says what the hint says (esignBoxSummary) */}
        <dd data-testid="pdfx-esign-summary-box">{t(boxSummary.key, boxSummary.params)}</dd>
      </dl>
      {preview && !preview.empty && box ? (
        <div className="pdfx-sign-preview pdfx-sign-preview-small" style={{ aspectRatio: `${Math.max(1, Math.round(box.width))} / ${Math.max(1, Math.round(box.height))}` }}>
          <img src={preview.url} alt={t("Preview of the signature box")} />
        </div>
      ) : null}

      {facts.signatures > 0 ? (
        <p className="pdfx-sign-warning" data-testid="pdfx-esign-signatures-note">
          <TriangleAlert size={14} strokeWidth={2} aria-hidden="true" />
          <span>
            {facts.signatures === 1
              ? t("This document carries a digital signature. It is not kept: an e-signed copy is a rewritten document.")
              : t("This document carries {count} digital signatures. They are not kept: an e-signed copy is a rewritten document.", { count: facts.signatures })}
          </span>
        </p>
      ) : null}

      {facts.encrypted ? (
        <p className="pdfx-sign-warning" data-testid="pdfx-esign-encrypted-note">
          <LockOpen size={14} strokeWidth={2} aria-hidden="true" />
          <span>{t("This file is protected with a password. The e-signed copy opens without one.")}</span>
        </p>
      ) : null}

      <div className="pdfx-sign-group">
        <label className="pdfx-sign-check" htmlFor={footerId}>
          <input
            id={footerId}
            type="checkbox"
            checked={Boolean(flow.footer) && !marked}
            disabled={locked || marked}
            aria-describedby={marked ? `${footerId}-hint` : undefined}
            data-marked={marked ? "true" : "false"}
            data-testid="pdfx-esign-footer"
            onChange={(event) => updateEsign(editor, { footer: event.target.checked })}
          />
          <span>{t("Print the document ID at the foot of every page")}</span>
        </label>
        {marked ? (
          <p id={`${footerId}-hint`} className="pdfx-sign-hint" data-testid="pdfx-esign-footer-hint">
            {t("The file already carries the document ID of its first signing at the foot of every page.")}
          </p>
        ) : null}
        <label className="pdfx-sign-check" htmlFor={detailsId}>
          <input id={detailsId} type="checkbox" checked={Boolean(flow.details)} disabled={locked} data-testid="pdfx-esign-details-4" onChange={(event) => updateEsign(editor, { details: event.target.checked })} />
          <span>{t("Show frame and details")}</span>
        </label>
      </div>

      <div className="pdfx-sign-group">
        <label className="pdfx-sign-label" htmlFor={nameId}>
          {t("Name of the signed file")}
        </label>
        <div className="pdfx-sign-filename">
          <input id={nameId} className="pdfx-input" maxLength={150} value={flow.fileName} disabled={locked} data-testid="pdfx-esign-filename" onChange={(event) => updateEsign(editor, { fileName: event.target.value })} />
          <span aria-hidden="true">{FILE_EXTENSION}</span>
        </div>
      </div>

      <div className="pdfx-sign-group pdfx-esign-consent">
        <label className="pdfx-sign-check" htmlFor={consentId}>
          <input id={consentId} type="checkbox" checked={Boolean(flow.consent)} disabled={locked} required data-testid="pdfx-esign-consent" onChange={(event) => updateEsign(editor, { consent: event.target.checked })} />
          <span>{t("I agree to sign this document electronically.")}</span>
        </label>
      </div>

      {pendingChanged ? (
        <p className="pdfx-sign-warning" data-testid="pdfx-esign-pending-changed">
          <TriangleAlert size={14} strokeWidth={2} aria-hidden="true" />
          <span>{t("The signed file that waits holds the document as it was when you pressed Sign and download. The changes you made since are not in it.")}</span>
        </p>
      ) : null}

      <ol className="pdfx-sign-stages" aria-label={t("Steps of e-signing")} data-testid="pdfx-esign-stages">
        {ESIGN_STAGES.map((label, index) => {
          const state = stageState(index + 1);
          const Icon = STAGE_ICONS[state];
          return (
            <li key={label} data-state={state} data-testid="pdfx-esign-stage">
              <Icon size={15} strokeWidth={2} aria-hidden="true" className={state === "running" ? "pdfx-spin" : undefined} />
              <span>{t(label)}</span>
            </li>
          );
        })}
      </ol>
      {run?.failed && run.message ? (
        <p className="pdfx-sign-error" role="alert" data-testid="pdfx-esign-run-error">
          {run.message}
        </p>
      ) : null}
    </div>
  );
}
