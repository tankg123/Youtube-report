import { useEffect, useId, useImperativeHandle, useRef, useState } from "react";
import { ImagePlus, Keyboard, PenLine, Signature, X } from "lucide-react";
import { useI18n } from "../../../../context/I18nContext";
import { pictureForStorage, pictureFromSaved } from "../signatureImages.js";
import { TypeTab, UploadTab } from "../SignatureDialog.jsx";
import SignaturePad from "../SignaturePad.jsx";
import { useSavedSignatures, useSigningAccount } from "../signingHooks.js";
import { signatureShelfOf } from "../state.js";
import { MAX_SAVED_SIGNATURES } from "../storage.js";
import { useEditor } from "../../ui/editorHooks.js";
import { holdEsignInput } from "./esignFlow.js";

// Step 2 of "E-sign" (BRIEF-ESIGN 2.2): the signature, made in one of the ways of "Add signature"
// (SignatureDialog.jsx: Draw with SignaturePad.jsx, Type it, Image; the same components, not copies) or taken
// from the saved signatures of the account. "Type it" opens with the signer's name of step 1 and a script face
// already chosen: a signature made from the name is ready without a stroke. Without saved signatures the step
// opens on "Type it"; with them, on the newest one.
// The drawer keeps this step mounted (hidden) while the other steps are shown, so that a drawing, a typed name
// or a chosen picture survive Back and Next. ref -> { take(): Promise<{ picture, method } | { problem }> }:
// what "Next" uses.
// A drawing on the pad or a chosen image counts as something the user made from the first stroke on, before
// Next takes it: the flow is told (esignFlow.js holdEsignInput), so that Escape and another signing tool ask
// before it is discarded.
//
// Test hooks: pdfx-esign-step-2 (data-tab "saved" | "draw" | "type" | "upload"); pdfx-esign-tab-<tab>;
// pdfx-esign-saved with pdfx-action-esign-use-saved (data-id, aria-pressed) and pdfx-action-esign-remove-saved;
// pdfx-esign-save; inside the tabs the hooks of SignaturePad / TypeTab / UploadTab (pdfx-sig-pad, pdfx-sig-name,
// pdfx-sig-face, pdfx-sig-upload-input ...).

const MAKERS = ["draw", "type", "upload"];
const ICONS = { saved: Signature, draw: PenLine, type: Keyboard, upload: ImagePlus };

export default function EsignSignatureStep({ ref, active, signerName }) {
  const { t } = useI18n();
  const account = useSigningAccount();
  const saved = useSavedSignatures();
  const [tab, setTab] = useState(() => (saved.length ? "saved" : "type"));
  const [chosenId, setChosenId] = useState(() => saved[0]?.id ?? null);
  const [save, setSave] = useState(false);
  // the active maker holds a drawing or a chosen image (Draw / Image tabs; a switch of tab drops it)
  const [held, setHeld] = useState(false);
  const editor = useEditor();
  const maker = useRef(null);
  const tabsId = useId();
  const full = saved.length >= MAX_SAVED_SIGNATURES;
  const tabs = saved.length ? ["saved", ...MAKERS] : MAKERS;
  const current = tabs.includes(tab) ? tab : "type";
  const chosen = saved.find((entry) => entry.id === chosenId) || null;
  // (a short word for the first tab: four tabs share the width of the drawer)
  const labels = { saved: t("Saved"), draw: t("Draw"), type: t("Type it"), upload: t("Image") };
  const holds = held && (current === "draw" || current === "upload");
  useEffect(() => {
    holdEsignInput(editor, holds);
  }, [editor, holds]);
  useEffect(() => () => holdEsignInput(editor, false), [editor]);
  const chooseTab = (next) => {
    if (next !== current) setHeld(false);
    setTab(next);
  };

  useImperativeHandle(ref, () => ({
    async take() {
      if (current === "saved") {
        const picture = chosen ? pictureFromSaved(chosen) : null;
        return picture ? { picture, method: "saved" } : { problem: t("Choose one of the saved signatures, or make a new one.") };
      }
      const picture = await maker.current?.getPicture();
      if (!picture) return { problem: current === "draw" ? t("Draw your signature first.") : current === "type" ? t("Type your name first.") : t("Choose an image first.") };
      if (save && !full) {
        // a failure to save never stops the signing; saved once, not at every Next
        const small = await pictureForStorage(picture).catch(() => null);
        if (small) signatureShelfOf(account).add({ dataUrl: small.dataUrl, width: small.width, height: small.height, kind: current });
        setSave(false);
      }
      return { picture, method: current };
    }
  }));

  const onTabKey = (event) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = tabs[(tabs.indexOf(current) + step + tabs.length) % tabs.length];
    chooseTab(next);
    queueMicrotask(() => document.getElementById(`${tabsId}-${next}`)?.focus());
  };

  return (
    <div className="pdfx-sign-step pdfx-esign-signature" hidden={!active} data-tab={current} data-testid="pdfx-esign-step-2">
      <div className="pdfx-sig-tabs pdfx-esign-tabs" role="tablist" aria-label={t("How to make the signature")} onKeyDown={onTabKey}>
        {tabs.map((id) => {
          const Icon = ICONS[id];
          return (
            <button
              key={id}
              id={`${tabsId}-${id}`}
              type="button"
              role="tab"
              className="pdfx-sig-tab"
              aria-selected={current === id ? "true" : "false"}
              aria-controls={`${tabsId}-panel`}
              tabIndex={current === id ? 0 : -1}
              data-testid={`pdfx-esign-tab-${id}`}
              onClick={() => chooseTab(id)}
            >
              <Icon size={15} strokeWidth={1.75} aria-hidden="true" />
              {labels[id]}
            </button>
          );
        })}
      </div>
      <div id={`${tabsId}-panel`} className="pdfx-sig-panel pdfx-esign-panel" role="tabpanel" aria-labelledby={`${tabsId}-${current}`}>
        {current === "saved" ? (
          <ul className="pdfx-sig-saved pdfx-esign-saved" aria-label={t("Saved signatures")} data-testid="pdfx-esign-saved">
            {saved.map((entry, index) => (
              <li key={entry.id} className="pdfx-sig-saved-item" data-id={entry.id}>
                <button
                  type="button"
                  className="pdfx-sig-saved-use pdfx-sig-checker"
                  aria-label={t("Use saved signature {number}", { number: index + 1 })}
                  aria-pressed={chosen?.id === entry.id ? "true" : "false"}
                  data-id={entry.id}
                  data-testid="pdfx-action-esign-use-saved"
                  onClick={() => setChosenId(entry.id)}
                >
                  <img src={entry.dataUrl} alt="" />
                </button>
                <button
                  type="button"
                  className="pdfx-sig-saved-remove"
                  aria-label={t("Remove saved signature {number}", { number: index + 1 })}
                  data-id={entry.id}
                  data-testid="pdfx-action-esign-remove-saved"
                  onClick={() => signatureShelfOf(account).remove(entry.id)}
                >
                  <X size={12} strokeWidth={2} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {current === "draw" ? <SignaturePad ref={maker} onChange={(strokes) => setHeld(strokes > 0)} /> : null}
        {current === "type" ? <TypeTab ref={maker} initialName={signerName} /> : null}
        {current === "upload" ? <UploadTab ref={maker} onChange={setHeld} /> : null}
      </div>
      {current !== "saved" ? (
        <>
          <label className="pdfx-sign-check">
            <input type="checkbox" checked={save && !full} disabled={full} data-testid="pdfx-esign-save" onChange={(event) => setSave(event.target.checked)} />
            <span>{t("Save signature on this device")}</span>
          </label>
          <p className="pdfx-sign-hint">
            {full
              ? t("{count} signatures are saved, which is the most this device keeps. Remove one to save another.", { count: MAX_SAVED_SIGNATURES })
              : t("Saved signatures are stored only in this browser on this device. On a shared computer, leave this off.")}
          </p>
        </>
      ) : null}
    </div>
  );
}
