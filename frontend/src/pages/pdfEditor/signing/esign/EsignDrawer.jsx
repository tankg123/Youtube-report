import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, PenLine, RotateCcw, X } from "lucide-react";
import { useI18n } from "../../../../context/I18nContext";
import { BarButton } from "../../ui/controls.jsx";
import { useDocument, useEditor, useUi } from "../../ui/editorHooks.js";
import { renderEsignBox } from "./esignBoxRender.js";
import { getEsignApi } from "./esignApi.js";
import { loadEsignEngine } from "./esignEngine.js";
import { ESIGN_STEPS, cancelEsign, escapeEsign, esignBlock, esignDrawerGone, esignFootHint, esignNow, getEsignPicture, hasPendingEsign, retryEsign, setEsignPicture, setEsignStep, signerNameOf } from "./esignFlow.js";
import { useAppName, useEsignFlow, useEsignSigner } from "./esignHooks.js";
import EsignBoxStep from "./EsignBoxStep.jsx";
import EsignSignatureStep from "./EsignSignatureStep.jsx";
import EsignSignerStep from "./EsignSignerStep.jsx";
import EsignSignStep from "./EsignSignStep.jsx";
import "../../styles/signing.css";

// "E-sign" (Ký điện tử): the drawer that takes the place of the properties panel while a document is e-signed
// (BRIEF-ESIGN 2.2), built like the drawer of "Sign with certificate" (CertificateDrawer.jsx: the same frame,
// indicator, buttons and keyboard rules). Four steps: 1 Signer, 2 Signature, 3 Signature box, 4 Sign; then the
// result. Back and Cancel are always there (not while a job runs); Cancel leaves no trace of the flow. What the
// steps do is esign/esignFlow.js; this file is the frame, the indicator and the buttons.
// Escape cancels as well, one level at a time (esignFlow.js escapeEsign through the key dispatcher; in a text
// field of the drawer the first Escape leaves a field that holds something and closes the drawer from an empty
// one). When the drawer goes away because another drawer took its place, the flow is closed (the activator of
// "Sign with certificate" has asked first when the flow held something the user made: esignFlow.js leaveEsignFor);
// not while the signed file replaces the document after the signing: the drawer comes back with the result, which
// stays until "Done" (esignFlow.js esignDrawerGone, BRIEF-ROUND2 D7).
// The signed-in account is watched here (useEsignSigner): another account or the end of the session closes the
// flow and forgets what it held. The foot says why Next or Sign is not possible, unless the step says it already
// (step 1 without an account or an email: esignFlow.js esignFootHint).
//
// Test hooks: the kernel's slot is pdfx-drawer-esign; pdfx-esign-drawer (data-step, data-done);
// pdfx-esign-step-indicator with pdfx-esign-step-tab (data-step, data-state, aria-current); pdfx-esign-blocked;
// pdfx-esign-problem; pdfx-action-esign-back, pdfx-action-esign-next, pdfx-action-esign-now,
// pdfx-action-esign-retry, pdfx-action-esign-cancel, pdfx-action-esign-close, pdfx-action-esign-done.

const TEXT_FIELDS = 'input:not([type="checkbox"], [type="radio"], [type="range"], [type="button"], [type="file"], [type="color"]), textarea, select';

export default function EsignDrawer() {
  const { t } = useI18n();
  const editor = useEditor();
  const flow = useEsignFlow();
  const signer = useEsignSigner();
  const appName = useAppName();
  const busy = useUi((state) => state.job !== null);
  // the box must be on a page of the document (a page deleted after step 3 blocks the press and says so)
  const pageIds = useDocument((state) => state.pages).map((page) => page.id);
  const [problem, setProblem] = useState("");
  const [taking, setTaking] = useState(false);
  const bodyRef = useRef(null);
  const headingRef = useRef(null);
  const signatureRef = useRef(null);
  const step = flow?.step || 0;
  const done = Boolean(flow?.result);

  // a new step starts at its top, with the keyboard on its heading
  useEffect(() => {
    if (!step) return;
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
    headingRef.current?.focus({ preventScroll: true });
  }, [step, done]);

  // another drawer took this one's place ("Sign with certificate" was chosen): the flow goes with it (not while the
  // signed file replaces the document: the drawer comes back with the result)
  useEffect(() => () => esignDrawerGone(editor), [editor]);

  if (!flow) return null;
  // what the flow takes as parameters: the server, the engine (loaded on first use), the painter of the box
  const depsOf = () => ({
    api: getEsignApi(),
    loadEngine: loadEsignEngine,
    renderBox: (options) => renderEsignBox({ fonts: editor.fonts, ...options }),
    fonts: (fontKey) => editor.getPipelineEnv().then((env) => env.fonts(fontKey)),
    appName
  });
  const cancel = () => cancelEsign(editor);
  const onKeyDown = (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent?.isComposing || busy) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target?.matches(TEXT_FIELDS)) return;
    event.preventDefault();
    if (target.tagName === "SELECT" || (target.value && !target.readOnly)) headingRef.current?.focus({ preventScroll: true });
    else escapeEsign(editor, { scope: "viewer" });
  };

  const current = ESIGN_STEPS.find((entry) => entry.id === flow.step) || ESIGN_STEPS[0];
  const hasPicture = Boolean(getEsignPicture(editor));
  const retry = Boolean(flow.run?.retry) && hasPendingEsign(editor);
  // step 2 makes the picture on Next; the other steps say what is missing (at the foot, unless the step's body says
  // it already: step 1 without an account or an email)
  const blockFacts = flow.step === 2 ? undefined : { hasPicture, pageIds };
  const blockKey = done ? null : esignBlock(flow, blockFacts);
  const blocked = blockKey ? t(blockKey) : "";
  const footKey = done ? null : esignFootHint(flow, blockFacts);
  const footHint = footKey ? t(footKey) : "";

  const next = async () => {
    if (blocked || taking) return;
    setProblem("");
    if (flow.step === 2) {
      setTaking(true);
      try {
        const made = await signatureRef.current?.take();
        if (!made?.picture) {
          setProblem(made?.problem || t("The signature image could not be created. Try again."));
          return;
        }
        setEsignPicture(editor, made.picture, made.method);
      } catch {
        setProblem(t("The signature image could not be created. Try again."));
        return;
      } finally {
        setTaking(false);
      }
    }
    setEsignStep(editor, flow.step + 1);
  };
  const back = () => {
    setProblem("");
    setEsignStep(editor, flow.step - 1);
  };

  return (
    <section className="pdfx-sign-drawer pdfx-esign-drawer" aria-label={t("E-sign")} data-step={flow.step} data-done={done ? "true" : "false"} data-testid="pdfx-esign-drawer" onKeyDown={onKeyDown}>
      <header className="pdfx-panel-head">
        <PenLine size={16} strokeWidth={1.75} aria-hidden="true" />
        <h2>{t("E-sign")}</h2>
        <BarButton icon={X} label={t("Cancel e-signing")} tipAlign="end" disabled={busy} testId="pdfx-action-esign-close" onClick={cancel} />
      </header>
      <ol className="pdfx-sign-steps" aria-label={t("Steps")} data-testid="pdfx-esign-step-indicator">
        {ESIGN_STEPS.map((entry) => {
          const state = done || entry.id < flow.step ? "done" : entry.id === flow.step ? "current" : "todo";
          return (
            <li key={entry.id} data-state={state} data-step={entry.id} aria-current={!done && entry.id === flow.step ? "step" : undefined} data-testid="pdfx-esign-step-tab">
              <span className="pdfx-sign-step-number" aria-hidden="true">
                {entry.id}
              </span>
              <span className="pdfx-sign-step-name">{t(entry.label)}</span>
            </li>
          );
        })}
      </ol>
      <div ref={bodyRef} className="pdfx-panel-body pdfx-sign-body">
        <h3 ref={headingRef} tabIndex={-1} className="pdfx-sign-heading">
          {done ? t("The document is e-signed") : t("Step {number} of {total}: {name}", { number: flow.step, total: ESIGN_STEPS.length, name: t(current.label) })}
        </h3>
        {!done && flow.step === 1 ? <EsignSignerStep signer={signer} /> : null}
        {/* step 2 stays mounted while the drawer is open: a drawing or a typed name survives Back and Next */}
        {!done ? <EsignSignatureStep ref={signatureRef} active={flow.step === 2} signerName={signerNameOf(flow) || signer.fullName} /> : null}
        {!done && flow.step === 3 ? <EsignBoxStep /> : null}
        {flow.step === 4 || done ? <EsignSignStep /> : null}
        {problem ? (
          <p className="pdfx-sign-error" role="alert" data-testid="pdfx-esign-problem">
            {problem}
          </p>
        ) : null}
      </div>
      <footer className="pdfx-sign-foot">
        {footHint && !retry ? (
          <p className="pdfx-sign-foot-hint" data-testid="pdfx-esign-blocked">
            {footHint}
          </p>
        ) : null}
        <div className="pdfx-sign-foot-buttons">
          {done ? (
            <button type="button" className="pdfx-btn pdfx-btn-text pdfx-btn-primary" data-testid="pdfx-action-esign-done" onClick={cancel}>
              <span className="pdfx-btn-label">{t("Done")}</span>
            </button>
          ) : (
            <>
              <button type="button" className="pdfx-btn pdfx-btn-text pdfx-btn-outline" disabled={flow.step === 1 || busy || retry} data-testid="pdfx-action-esign-back" onClick={back}>
                <ArrowLeft size={16} strokeWidth={1.75} aria-hidden="true" />
                <span className="pdfx-btn-label">{t("Back")}</span>
              </button>
              <button type="button" className="pdfx-btn pdfx-btn-text" disabled={busy} data-testid="pdfx-action-esign-cancel" onClick={cancel}>
                <span className="pdfx-btn-label">{t("Cancel")}</span>
              </button>
              {flow.step < 4 ? (
                <button type="button" className="pdfx-btn pdfx-btn-text pdfx-btn-primary" aria-disabled={blocked || taking ? "true" : undefined} data-testid="pdfx-action-esign-next" onClick={next}>
                  <span className="pdfx-btn-label">{flow.step === 3 ? t("Use this position") : t("Next")}</span>
                  <ArrowRight size={16} strokeWidth={1.75} aria-hidden="true" />
                </button>
              ) : retry ? (
                <button type="button" className="pdfx-btn pdfx-btn-text pdfx-btn-primary" disabled={busy} data-testid="pdfx-action-esign-retry" onClick={() => retryEsign(editor, depsOf())}>
                  <RotateCcw size={16} strokeWidth={1.75} aria-hidden="true" />
                  <span className="pdfx-btn-label">{t("Try again")}</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="pdfx-btn pdfx-btn-text pdfx-btn-primary"
                  aria-disabled={blocked ? "true" : undefined}
                  disabled={busy}
                  data-testid="pdfx-action-esign-now"
                  onClick={() => (blocked ? undefined : esignNow(editor, depsOf()))}
                >
                  <PenLine size={16} strokeWidth={1.75} aria-hidden="true" />
                  <span className="pdfx-btn-label">{t("Sign and download")}</span>
                </button>
              )}
            </>
          )}
        </div>
      </footer>
    </section>
  );
}
