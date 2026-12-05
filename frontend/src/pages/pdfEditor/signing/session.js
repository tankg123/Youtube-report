// What the signing feature keeps for the tab belongs to the signed-in account that created it AND to one visit
// of the editor (NOTES M1 of the second review, privacy#1 = code#1):
//   * the signing identity: the certificate chain, the non-extractable key, the .p12 of a self-signed one
//     (identity.js),
//   * the remembered appearance: picture, reason, location, the chosen details and layout (certSignFlow.js),
//   * the lists kept "for the page only" while nobody is signed in (state.js, account ""),
//   * an open signing flow (the bag of the UI store).
// forgetSigningSession() drops all of it. It runs
//   1. when the signed-in account changes in any way, the change to "nobody" (session ended) included:
//      accountChanged(), which useSigningAccount() (signingHooks.js) calls for the account of useAuth(); a user
//      whose session ended is told by a notice when a certificate was open;
//   2. when the editor is left: onEditorClosed, the manifest member the kernel calls in the unmount cleanup of
//      the editor (signing/index.js). It tolerates being called twice and with nothing open (StrictMode).
// After that the next person is asked for a certificate file and its password again.
import { tk } from "../../../i18n/index.js";
import { closeFlow, forgetAppearance } from "./certSignFlow.js";
import { forgetIdentity } from "./identity.js";
import { dropPageOnlyLists, reinspectAll, setSigningAccount } from "./state.js";

export const CERTIFICATE_FORGOTTEN_NOTICE = "signing-certificate-forgotten";
export const CERTIFICATE_FORGOTTEN_TEXT = tk("Your session has ended, so the certificate that was open for signing was forgotten. After you sign in again, open it again with its password.");

/**
 * Forgets everything of the signing feature that belongs to the account and the visit (see the head of this file).
 * @param {object | null} editor   the editor whose open flow is closed (null: only the module state)
 * @returns {boolean} true when a signing identity was open
 */
export function forgetSigningSession(editor) {
  if (editor) {
    try {
      closeFlow(editor);
    } catch {
      // an editor that is being taken apart: its flow goes with its UI store
    }
  }
  const had = forgetIdentity();
  // (after closeFlow, which remembers the appearance of the flow it closes)
  forgetAppearance();
  dropPageOnlyLists();
  return had;
}

/**
 * The signed-in account is `account` (accountOf(useAuth().user), null = nobody). When it changed, everything of
 * the previous account is forgotten and the signatures are checked again against the trust list of the new one.
 * @returns {boolean} true when it changed
 */
export function accountChanged(editor, account) {
  if (!setSigningAccount(account)) return false;
  const had = forgetSigningSession(editor);
  if (editor) {
    if (had && !account) editor.ui.addNotice({ id: CERTIFICATE_FORGOTTEN_NOTICE, tone: "info", text: CERTIFICATE_FORGOTTEN_TEXT, scope: "session" });
    else if (account) editor.ui.dismissNotice(CERTIFICATE_FORGOTTEN_NOTICE);
    reinspectAll(editor);
  }
  return true;
}

/** The manifest member onEditorClosed (NOTES M9): the editor is left. */
export function onEditorClosed(editor) {
  forgetSigningSession(editor);
}
