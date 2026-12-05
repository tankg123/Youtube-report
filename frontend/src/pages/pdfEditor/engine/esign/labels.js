// The words the e-sign engine prints. The engine holds no text for the user: every label comes in through
// spec.labels, already in the language of the interface, and the flow writes the sentences from the list
// below alone. Values that are data (the document ID, the file name, the email, the IP address, the times,
// the hash) are printed as they are given; the two forms of the signing time are made by the engine.
//
// A label is a plain string. Placeholders are {name} tokens that the ENGINE fills (pass the sentence with its
// placeholders intact: t("...") of src/i18n without parameters keeps them). Each key accepts the placeholders
// listed with it, and every key also accepts {appName} and {docId}. A placeholder a key does not accept, or a
// required one that is missing, is ESIGN_LABEL_INVALID; a missing or empty label is ESIGN_LABEL_MISSING.
import { PdfEditorError } from "../errors.js";

const COMMON = Object.freeze(["appName", "docId"]);

/**
 * Every label of the certificate page and of the foot line: key -> { accepts: placeholders besides {appName}
 * and {docId}, requires: placeholders that must be there }. The comment of each key says what it is and an
 * English example.
 */
const LABELS = {
  // title of the certificate page: "Certificate of signing" (vi: "Chứng chỉ ký")
  title: {},
  // heading of the block about the document: "Document"
  sectionDocument: {},
  // label of the document ID: "Document ID"
  documentId: {},
  // label of the file name as the user saw it: "File name"
  fileName: {},
  // label of the number of pages of the document WITHOUT the certificate page: "Pages"
  pageCount: {},
  // label of the SHA-256 of the document before signing: "Fingerprint before signing (SHA-256)"
  fingerprint: {},
  // label of the ID of the certificate this one follows (printed only when the file already carried an ID):
  // "Follows certificate"
  follows: {},
  // heading of the block about the signer: "Signer"
  sectionSigner: {},
  // label of the signer's name as typed: "Name"
  signerName: {},
  // label of the email of the signed-in account: "Signing email"
  signerEmail: {},
  // appended to the email when the account's email is verified: "(verified)"
  emailVerified: {},
  // label of the IP address the server saw: "IP address of the signing device"
  ipAddress: {},
  // printed after a loopback address (127.x, ::1: facts.js ipScope), in the face of the other values (the address
  // keeps its fixed-width face). The server's own address: the signer was on its computer, or a proxy there did not
  // pass the device's address on: "(the server's own local address)"
  ipLoopback: {},
  // printed after an address of the server's local network (10.x, 192.168.x, fe80:: ...), in the same way. It is the
  // signing device's on that network OR a proxy's on that network that did not pass the device's address on (round 3,
  // E1), so the label names only the network: "(address on the server's local network)"
  ipPrivate: {},
  // label of the two lines of the signing time (local time with its UTC offset, and UTC): "Signed at"
  signedAt: {},
  // label of the browser of the signer (a short form of the user agent the server saw): "Browser"
  browser: {},
  // the value of that line when the browser and the system are both known: "{browser} on {system}"
  // ({browser} e.g. "Chrome 142", {system} e.g. "Windows"); when only one is known it is printed alone
  browserOn: { accepts: ["browser", "system"], requires: ["browser", "system"] },
  // what is printed for a fact the engine does not know (an unreadable user agent): "Unknown"
  unknown: {},
  // label of how the signature was made: "Signature made by"
  method: {},
  // the four values of that line: certificate.method "draw" -> "Drawing", "type" -> "Typed from the name",
  // "upload" -> "Uploaded picture", "saved" -> "Saved signature"
  methodDraw: {},
  methodType: {},
  methodUpload: {},
  methodSaved: {},
  // label of where the signature box is: "Signature box"
  boxPage: {},
  // its value: "Page {page} of {pages}" ({page} 1-based, {pages} = pages of the document without this page)
  boxPageValue: { accepts: ["page", "pages"], requires: ["page"] },
  // label of the signature picture: "Signature"
  signature: {},
  // the consent the signer gave: "The signer confirmed: I agree to sign this document electronically."
  consent: {},
  // heading of the lines on verification: "How to verify"
  verifyHeading: {},
  // how to verify in the editor: "Open this file in {appName}, panel Signatures: it is checked against the record
  // of document ID {docId}."
  verifyInEditor: {},
  // the address the server gives (printed only when certificate.verifyUrl is set): "Or open {url} and choose
  // this file."
  verifyOnline: { accepts: ["url"], requires: ["url"] },
  // the honest closing line: "This is an electronic signature with a record kept by the server. It is not a
  // digital signature made with a certificate."
  disclaimer: {},
  // the line at the foot of every page of the document: "E-signed · Document ID: {docId}"
  footer: { requires: ["docId"] }
};

/** The keys of spec.labels, in the order of the page. */
export const ESIGN_LABEL_KEYS = Object.freeze(Object.keys(LABELS));

/** The placeholders each key accepts (for tests and for the flow): { key: string[] } */
export const ESIGN_LABEL_PLACEHOLDERS = Object.freeze(Object.fromEntries(ESIGN_LABEL_KEYS.map((key) => [key, Object.freeze([...COMMON, ...(LABELS[key].accepts || [])])])));

const PLACEHOLDER = /\{([A-Za-z0-9_]+)\}/g;

/**
 * Checks spec.labels and returns a frozen copy with every key (NFC). Throws ESIGN_SPEC_INVALID (field
 * "labels"), ESIGN_LABEL_MISSING or ESIGN_LABEL_INVALID.
 */
export function checkLabels(labels) {
  if (!labels || typeof labels !== "object") throw new PdfEditorError("ESIGN_SPEC_INVALID", { field: "labels" });
  const out = {};
  for (const key of ESIGN_LABEL_KEYS) {
    const value = labels[key];
    if (typeof value !== "string" || value.trim() === "") throw new PdfEditorError("ESIGN_LABEL_MISSING", { key });
    const accepted = ESIGN_LABEL_PLACEHOLDERS[key];
    const named = [...value.matchAll(PLACEHOLDER)].map((match) => match[1]);
    for (const name of named) {
      if (!accepted.includes(name)) throw new PdfEditorError("ESIGN_LABEL_INVALID", { key, placeholder: name });
    }
    for (const name of LABELS[key].requires || []) {
      if (!named.includes(name)) throw new PdfEditorError("ESIGN_LABEL_INVALID", { key, placeholder: name });
    }
    out[key] = value.normalize("NFC");
  }
  return Object.freeze(out);
}

/** A checked label with its placeholders filled from `values` (every accepted placeholder has a value). */
export function fillLabel(labels, key, values) {
  return labels[key].replace(PLACEHOLDER, (whole, name) => (Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : whole));
}
