// The verification of a certificate of signing inside the editor: one verifier per editor (verifyState.js),
// the hooks the feature manifest calls, and the React hook of the section and the banner.
//
// Wiring (signing/index.js, by the integrator):
//   onDocumentOpened(editor, info)  -> esignVerifyOpened(editor, info)   (BEFORE the early return of the
//                                      digital-signature inspection: an e-signed file has no digital signature)
//   onDocumentClosed(editor)        -> esignVerifyClosed(editor)
//   onEditorClosed(editor)          -> esignVerifyClosed(editor)
// This module imports nothing of the engine or the HTTP client: verifyDeps.js is loaded with import() when the
// first check really starts.
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useAuth } from "../../../../../context/AuthContext";
import { pristineSourceId } from "../../../model/selectors.js";
import { useDocument, useEditor } from "../../../ui/editorHooks.js";
import { STATUS, changedSinceOpened, createEsignVerifier, fileInUse } from "./verifyState.js";

const verifiers = new WeakMap();

const loadDeps = () => import("./verifyDeps.js").then((module) => module.loadVerifyDeps());

/** The verifier of this editor (created on first use). */
export function verifierOf(editor) {
  if (!verifiers.has(editor)) verifiers.set(editor, createEsignVerifier({ load: loadDeps }));
  return verifiers.get(editor);
}

/** Manifest hook: a file became part of the document. */
export function esignVerifyOpened(editor, { sourceId } = {}) {
  if (!editor?.store || typeof sourceId !== "string") return;
  const verifier = verifierOf(editor);
  const state = editor.store.getState();
  // the document was replaced without a close (opening without resetting the history): the old file is gone
  const checked = verifier.getSnapshot().sourceId;
  if (checked && checked !== sourceId && !fileInUse(state, checked)) verifier.documentClosed();
  verifier.documentOpened({ sourceId, pristine: pristineSourceId(state) === sourceId, getBytes: () => editor.store.getSourceBytes(sourceId) || null });
}

/** Manifest hook: the document is closed or replaced, or the editor is left. */
export function esignVerifyClosed(editor) {
  if (!editor) return;
  verifiers.get(editor)?.documentClosed();
}

/** Statuses for which the section has something to say (a marker was found). */
const SHOWN = new Set([STATUS.CHECKING, STATUS.MATCH, STATUS.MISMATCH, STATUS.NOT_FOUND, STATUS.SIGNED_OUT, STATUS.FAILED]);

/**
 * The verification of the working document:
 *   { status, cause, docId, certificate, previous, visible, changed, canRetry, retry() }
 * visible: the opened file carries a document ID and is still part of the document; changed: the document is
 * no longer exactly that file (the answer applies to the file as it was opened).
 */
export function useEsignVerification() {
  const editor = useEditor();
  const verifier = verifierOf(editor);
  const snapshot = useSyncExternalStore(verifier.subscribe, verifier.getSnapshot);
  const pages = useDocument((state) => state.pages);
  const sources = useDocument((state) => state.sources);
  const objects = useDocument((state) => state.objects);
  return useMemo(() => {
    const documentState = { pages, sources, objects };
    const visible = Boolean(snapshot.docId) && SHOWN.has(snapshot.status) && fileInUse(documentState, snapshot.sourceId);
    return {
      ...snapshot,
      visible,
      changed: visible && changedSinceOpened(documentState, snapshot.sourceId),
      canRetry: snapshot.status === STATUS.FAILED || snapshot.status === STATUS.SIGNED_OUT,
      retry: verifier.retry
    };
  }, [snapshot, pages, sources, objects, verifier]);
}

/**
 * Keeps the verifier in step with the signed-in account (a sign-in after "signed out" checks again by itself).
 * Used by the banner, which is mounted for as long as the editor is.
 */
export function useEsignVerifyAccount() {
  const editor = useEditor();
  const signedIn = Boolean(useAuth()?.user);
  useEffect(() => {
    verifierOf(editor).accountChanged(signedIn);
  }, [editor, signedIn]);
}
