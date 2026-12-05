// The sentences of an e-signed file (BRIEF-ESIGN 2.4): what the certificate of signing and the foot line of every
// page print, and the lines of the signature box. The engine (engine/esign applyEsign) holds no text for the
// user: it gets every label already in the language of the interface (spec.labels). This is the ONE module that
// maps a label key to its sentence.
//
// The keys are the engine's ESIGN_LABEL_KEYS (engine/esign/labels.js says what each one is). Placeholders are
// filled by the ENGINE, so the sentences go to it with their placeholders intact: {appName} and {docId}
// everywhere, {browser} {system} in browserOn, {page} {pages} in boxPageValue, {url} in verifyOnline. The two
// forms of the signing time and the short form of the browser are made by the engine as well.
// A key of the engine that this table does not know is found BEFORE anything is sent to the server
// (checkLabelKeys); buildEsignLabels() refuses it instead of printing an empty line.
//
// The lines of the box (BOX_LABELS) are filled here: the box is painted by the interface as ONE picture
// (esignBoxLayout.js, esignBoxRender.js).
// resultVerifySentence / resultIpSentence: what the result of the drawer says about verifying, by what the
// server answered (a public address or none; a local IP address).
import { getLanguage, t, tk } from "../../../../i18n/index.js";

/** The labels of the certificate page and the foot line, by the engine's key. */
export const ESIGN_LABELS = Object.freeze({
  title: tk("Certificate of signing"),
  sectionDocument: tk("Document"),
  documentId: tk("Document ID"),
  fileName: tk("Document file"),
  pageCount: tk("Number of pages"),
  // the file as the signer opened it (B0 = Download's bytes of an untouched file); FINGERPRINT_OF_COPY below when
  // B0 is a copy the export rebuilt (edits, a protected or a digitally signed file)
  fingerprint: tk("Fingerprint before signing (SHA-256)"),
  follows: tk("Follows the certificate of signing"),
  sectionSigner: tk("Signer"),
  // the name is what the signer typed: nothing checks it, and the label says so (review of 2026-12-02)
  signerName: tk("Name given by the signer"),
  signerEmail: tk("Signing email"),
  emailVerified: tk("(verified)"),
  ipAddress: tk("IP address of the signing device"),
  // printed after a loopback or a local-network address, in the ordinary text face (BRIEF-ROUND2 D1: true also
  // behind a proxy on the server's machine that does not pass the address on; BRIEF-ROUND3 E1: a private address is
  // the signing device's on the server's local network OR a proxy's on that network, so the label names the network,
  // not the device). The keys are shared with the verify slice (verify/verifyText.js IP_NOTES spells them the same),
  // which holds their Vietnamese entries (src/i18n/vi/pdfEditorEsignVerify.js)
  ipLoopback: tk("(the server's own local address)"),
  ipPrivate: tk("(address on the server's local network)"),
  signedAt: tk("Signed at"),
  browser: tk("Browser"),
  browserOn: tk("{browser} on {system}"),
  unknown: tk("Unknown"),
  method: tk("How the signature was made"),
  methodDraw: tk("Drawn by hand"),
  methodType: tk("Typed from the name"),
  methodUpload: tk("Uploaded image"),
  methodSaved: tk("Saved signature"),
  boxPage: tk("Signature box"),
  boxPageValue: tk("Page {page} of {pages}"),
  signature: tk("Signature"),
  consent: tk("The signer confirmed: I agree to sign this document electronically."),
  verifyHeading: tk("How to verify"),
  // the editor is behind a sign-in: the sentence says so; the panel is named with its icon, because its
  // Vietnamese name "Chữ ký số" must not suggest that an e-signature is a digital one
  verifyInEditor: tk("With an account of {appName}: open this file in its PDF editor, panel Signatures (shield icon), section Certificate of signing. The file is checked against the server's record of document ID {docId}."),
  verifyOnline: tk("Without an account: open {url} and choose this file."),
  disclaimer: tk("This is an electronic signature with a record kept by the server. It is not a digital signature made with a certificate."),
  footer: tk("E-signed · Document ID: {docId}")
});

/** Every key this module can fill. */
export const KNOWN_LABEL_KEYS = Object.freeze(Object.keys(ESIGN_LABELS));

/** The keys of `keys` this module cannot fill (empty = every one can be printed). */
export function checkLabelKeys(keys) {
  if (!Array.isArray(keys)) return [];
  return keys.filter((key) => !Object.hasOwn(ESIGN_LABELS, key));
}

/**
 * spec.labels for applyEsign: every key in the language, placeholders intact.
 * @param {{ keys?: string[], language?: string, translate?: Function }} [options]
 *        keys: the engine's ESIGN_LABEL_KEYS (default: every key of this table)
 * @returns {Record<string, string>}
 * @throws {Error} with `missing` (the keys this module cannot fill)
 */
export function buildEsignLabels({ keys, language = getLanguage(), translate = t, rebuilt = false } = {}) {
  const wanted = Array.isArray(keys) && keys.length ? keys : KNOWN_LABEL_KEYS;
  const missing = checkLabelKeys(wanted);
  if (missing.length) {
    const error = new Error(`e-sign labels: no sentence for ${missing.join(", ")}`);
    error.missing = missing;
    throw error;
  }
  const labels = {};
  // (no parameters: the placeholders stay for the engine)
  for (const key of wanted) labels[key] = translate(key === "fingerprint" && rebuilt ? FINGERPRINT_OF_COPY : ESIGN_LABELS[key], undefined, language);
  return labels;
}

/** The label of the fingerprint when B0 is a copy the export rebuilt, not the file as it was opened. */
export const FINGERPRINT_OF_COPY = tk("Fingerprint of the copy prepared for signing (SHA-256)");

/**
 * The sentence of the result on how the certificate of signing is verified: the server may give a public
 * address (verifyUrl, printed on the certificate) or none (the default set-up: only the editor, which needs an
 * account). Nothing promises what the certificate does not say.
 * @param {{ verifyUrl?: string | null }} result
 */
export function resultVerifySentence(result) {
  return result?.verifyUrl
    ? tk("The certificate of signing is the last page of the file. It can be checked with this file and its document ID: without an account at the address printed on it, or with an account in this editor (panel Signatures).")
    : tk("The certificate of signing is the last page of the file. It can be checked with this file and its document ID in this editor, with an account of this application (panel Signatures). No public address for checking is printed on it, because the server has none set up.");
}

/**
 * What the result says about a loopback or local-network address the server recorded (engine facts.js ipScope), or
 * null. A loopback address is the server's own: the signer was on that computer, or a proxy on it did not pass the
 * address of the device on (BRIEF-ROUND2 D1: both are possible, the sentence says so). A private address is on the
 * server's local network: the signer's device is on that network, or a proxy on that network (nginx in another
 * container or on another machine) did not pass the address of the device on (BRIEF-ROUND3 E1: both are possible).
 */
export function resultIpSentence(scope) {
  if (scope === "loopback") {
    return tk(
      "The server recorded the IP address {ip}, its own local address: you signed on the computer that runs the server, or the server sits behind a proxy that does not pass on the address of the device. The certificate of signing says that it is a local address."
    );
  }
  if (scope === "private") {
    return tk(
      "The server recorded the IP address {ip}, an address on its local network: you signed from a device on the same network as the server, or the server sits behind a proxy on that network that does not pass on the address of the device. The certificate of signing says that it is an address on the server's local network."
    );
  }
  return null;
}

/**
 * What the result says about the document in the editor (BRIEF-ROUND2 D7): the signed file is shown now; or the
 * document stays as it was, because it was changed while the signed file waited for "Try again" (those changes are
 * not in the file), or because the signed file could not be opened here (said in the warning tone), or because the
 * user cancelled its opening (said in the ordinary tone: no failure). null while the signed file is still being opened
 * (the kernel's "Opening…" runs, and can be cancelled): nothing is claimed before it is true.
 * @param {{ shown?: boolean, openFailed?: boolean, openCancelled?: boolean, changedAfterPress?: boolean }} result
 */
export function resultDocumentSentence(result) {
  if (result?.openFailed) return tk("The signed file was downloaded, but it could not be opened here: the editor still shows the document as it was.");
  // the user cancelled the opening of the signed file: their choice, said in the ordinary tone (round-2 fix pass)
  if (result?.openCancelled) return tk("You chose not to open the signed file here: the editor still shows the document as it was. The signed file was downloaded.");
  if (result?.changedAfterPress) return tk("The downloaded file holds the document as it was when you pressed Sign and download. The changes you made since are not in it and stay unsaved in the editor.");
  if (!result?.shown) return null;
  return tk("The editor now shows the signed file: its last page is the certificate of signing. If you edit it further, the copy you download is no longer the e-signed file.");
}

/** The lines of the signature box (esignBoxLayout.js boxLines fills them). */
export const BOX_LABELS = Object.freeze({
  signedBy: tk("E-signed by {name}"),
  documentId: tk("Document ID: {docId}"),
  documentIdPending: tk("Document ID: assigned at signing")
});
