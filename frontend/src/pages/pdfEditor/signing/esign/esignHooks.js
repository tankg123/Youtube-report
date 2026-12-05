// Hooks of "E-sign" (kept out of the component files: those export components only).
import { useEffect, useState } from "react";
import { useAuth } from "../../../../context/AuthContext";
import { useI18n } from "../../../../context/I18nContext";
import { useSystemSettings } from "../../../../context/SystemSettingsContext";
import { useDocument, useEditor, useFeatureState } from "../../ui/editorHooks.js";
import { useSigningAccount } from "../signingHooks.js";
import { boxLines } from "./esignBoxLayout.js";
import { renderEsignBox } from "./esignBoxRender.js";
import { loadEsignEngine } from "./esignEngine.js";
import { ESIGN_FEATURE, esignAccountChanged, esignMarkersInUse, getEsignPicture, signerFactsOf, signerNameOf } from "./esignFlow.js";

/** The e-sign flow of the drawer (esignFlow.js), or null. */
export function useEsignFlow() {
  const [flow] = useFeatureState(ESIGN_FEATURE);
  return flow || null;
}


/**
 * The signer as the application knows them: { account, fullName, email, emailVerified } (account null = nobody
 * is signed in). It also keeps the open flow in step with the account: the first sight binds the flow to it,
 * another account or the end of the session closes the flow and forgets what it held (esignFlow.js
 * esignAccountChanged). useSigningAccount() keeps the rest of the signing feature in step as well.
 */
export function useEsignSigner() {
  const editor = useEditor();
  const account = useSigningAccount();
  const user = useAuth()?.user;
  // (esignFlow.js signerFactsOf: the email is "verified" only when the account proved it)
  const { fullName, email, emailVerified } = signerFactsOf(account ? user : null);
  useEffect(() => {
    esignAccountChanged(editor, { account, fullName, email, emailVerified });
  }, [editor, account, fullName, email, emailVerified]);
  return { account, fullName, email, emailVerified };
}

/** The name of the application as the interface shows it (the brand of the system settings). */
export function useAppName() {
  const settings = useSystemSettings()?.settings;
  return String(settings?.brand_name || settings?.web_title || "ANS Network").trim();
}

/**
 * The signature box of the open flow as a picture for a box of `width` x `height` points, with the placeholder
 * of the document ID: { url, empty, clipped, fontSize, dropped } or null while it is painted. The last picture
 * stays on screen until the next one is ready.
 */
export function useEsignBoxPreview(width, height, enabled = true) {
  const editor = useEditor();
  const { language } = useI18n();
  const flow = useEsignFlow();
  const [preview, setPreview] = useState(null);
  const w = Math.max(1, Math.round(width || 0));
  const h = Math.max(1, Math.round(height || 0));
  const on = Boolean(flow && enabled);
  const details = Boolean(flow?.details);
  const version = flow?.pictureVersion || 0;
  const name = flow ? signerNameOf(flow) : "";
  useEffect(() => {
    if (!on) return undefined;
    let live = true;
    renderEsignBox({ fonts: editor.fonts, width: w, height: h, picture: getEsignPicture(editor), details, lines: boxLines({ name, language }) })
      .then((box) => {
        if (live) setPreview({ url: box.dataUrl, empty: box.empty, clipped: box.clipped, fontSize: box.fontSize, dropped: box.dropped });
      })
      .catch(() => {
        if (live) setPreview(null);
      });
    return () => {
      live = false;
    };
  }, [editor, on, details, version, name, language, w, h]);
  return on ? preview : null;
}

/**
 * The document IDs that the files in use already carry (step 4: such a file keeps the foot line of its first
 * signing, no second one is printed). esignFlow.js esignMarkersInUse looks at the bytes without the PDF library
 * first (BRIEF-ROUND2 D8): the engine is loaded only for a file whose bytes hold a candidate, so that step 4 of a
 * large file without a marker does not freeze the page. [] while it is read, and while `enabled` is false.
 */
export function useEsignMarkersInUse(enabled = true) {
  const editor = useEditor();
  const sources = useDocument((state) => state.sources);
  const pages = useDocument((state) => state.pages);
  const [found, setFound] = useState([]);
  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    Promise.resolve()
      .then(() => esignMarkersInUse(editor, loadEsignEngine))
      .catch(() => [])
      .then((ids) => {
        if (live) setFound((before) => (before.length === ids.length && before.every((id, index) => id === ids[index]) ? before : ids));
      });
    return () => {
      live = false;
    };
  }, [editor, sources, pages, enabled]);
  return enabled ? found : [];
}
