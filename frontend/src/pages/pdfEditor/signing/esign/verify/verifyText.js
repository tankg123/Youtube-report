// What a verification result says, shared by the section "Certificate of signing" of the editor and the public
// page /verify-signature: the sentence of each answer, its tone, and the facts of a match as the SERVER holds
// them. Pure (no React): the texts are tk() keys rendered later with t(); the Vietnamese entries are in
// src/i18n/vi/pdfEditorEsignVerify.js. Nothing printed in the file is shown as a fact: every value comes from
// the server's certificate (verifyState.js readCertificate).
//
// What the server can vouch for and what it only keeps (review of 2026-12-02): the email of the account, the IP
// address and the two times are the server's own facts; the name, how the signature was made and the
// certificate a signing follows are what the signer's browser sent. The labels and PROVENANCE say so, the
// certificate followed is worded as the signer's statement, and a loopback or LAN address says that it is one
// (round 3: a LAN address as "an address on the server's local network", which may be a proxy's).
// Times: the UTC line first (the certificate prints it the same way), then the time in the reader's own time
// zone, labelled as such (the certificate's local line is the SIGNER's time zone).
// Round 2 (BRIEF-ROUND2): the facts come from the public form of a certificate only (D2); the consent is a fact
// when the server recorded it (consentAt, D3: given by the signer, recorded by the server, and the lines under
// the facts say so: provenanceOf); a loopback address is "(the server's own local address)", printed right after
// the address in the ordinary text face (D1); bannerOf is the banner of the editor, also for an ID the server
// does not know (D4).
import { tk } from "../../../../../i18n/index.js";
// (library-free: the same two forms of a time as the certificate page prints them, and the scope of an address)
import { formatSigningTime, ipScope, platformOffset } from "../../../engine/esign/facts.js";
import { STATUS } from "./verifyState.js";

/** The headline and the tone of an answer: { tone: "success" | "warning" | "info" | "error", headline, detail }. */
export function describeAnswer(answer) {
  const status = answer?.status;
  const cause = answer?.cause || null;
  switch (status) {
    case STATUS.CHECKING:
      return { tone: "info", headline: tk("Checking the certificate of signing…"), detail: null };
    case STATUS.MATCH:
      return { tone: "success", headline: tk("This file is exactly the file that was e-signed with this ID."), detail: tk("Compare these facts with the certificate of signing printed in the file.") };
    case STATUS.MISMATCH:
      return {
        tone: "warning",
        headline: tk("This file is not the file that was e-signed with this ID."),
        detail: answer?.certificate?.status === "pending" ? tk("The signing with this ID was never completed.") : tk("It was changed after the signing, or the ID was copied from another file.")
      };
    case STATUS.NOT_FOUND:
      return { tone: "warning", headline: tk("This server has no certificate of signing with this ID."), detail: tk("What is printed in the file is not confirmed by this server.") };
    case STATUS.SIGNED_OUT:
      return { tone: "info", headline: tk("Sign in to check the certificate of signing."), detail: null };
    case STATUS.FAILED:
      return { tone: "error", headline: tk("The check could not be made."), detail: causeSentence(cause) };
    default:
      return null;
  }
}

/** Why a check could not be made, or null. */
export function causeSentence(cause) {
  switch (cause) {
    case "offline":
      return tk("The server could not be reached. Check the connection and try again.");
    case "rate-limited":
      return tk("Too many checks in a short time. Wait a minute, then try again.");
    case "server":
      return tk("The server could not answer. Try again later.");
    case "refused":
      return tk("The server refused the check.");
    default:
      return null;
  }
}

const METHOD_LABELS = Object.freeze({
  draw: tk("Drawn by hand"),
  type: tk("Typed from the name"),
  upload: tk("Uploaded image"),
  saved: tk("Saved signature")
});

/** The label of how the signature was made, or null. */
export const methodLabel = (method) => METHOD_LABELS[method] || null;

/**
 * A time of the server (ISO 8601, UTC) exactly as the certificate of signing prints it (engine/esign/facts.js
 * formatSigningTime): "2026-12-02 14:03:05 (UTC+07:00)" and "2026-12-02 07:03:05 UTC". Digits only, the same in
 * both languages. null for a value that is not a time.
 * @param {string} iso
 * @param {number} [offsetMinutes]  minutes EAST of UTC (default: this device's offset at that time)
 * @returns {{ local: string, utc: string } | null}
 */
export function formatServerTime(iso, offsetMinutes) {
  if (typeof iso !== "string" || !iso) return null;
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return null;
  const date = new Date(time);
  return formatSigningTime(date, Number.isFinite(offsetMinutes) ? Math.trunc(offsetMinutes) : platformOffset(date));
}

/** Under the facts of a match: which of them the server vouches for and which the signer gave. */
export const PROVENANCE = tk("The email, the IP address and the times are recorded by the server. The name, how the signature was made and the certificate it follows are given by the signer.");

/** Under the facts, when the consent is one of them (BRIEF-ROUND2 D3): the signer gives it, the server records it. */
export const CONSENT_PROVENANCE = tk("The consent to sign electronically was given by the signer and recorded by the server.");

/** The lines under the facts of a match, in order (tk keys); [] when there are no facts. */
export function provenanceOf(facts) {
  if (!Array.isArray(facts) || !facts.length) return [];
  return facts.some((row) => row.key === "consent") ? [PROVENANCE, CONSENT_PROVENANCE] : [PROVENANCE];
}

/**
 * The banner under the tool bar for an answer of the server, or null: { tone, text (tk key with {docId}) }.
 * Only an answer of the server makes a banner (BRIEF-ROUND2 D4): exactly the e-signed file (calm), not that file,
 * and an ID the server has no record of (both in the warning tone: an invented ID printed on every page is the
 * likeliest forgery). Nothing while the check runs, when it could not be made, or when nobody is signed in.
 */
export function bannerOf(status) {
  switch (status) {
    case STATUS.MATCH:
      return { tone: "success", text: tk("Certificate of signing {docId}: this file is exactly the file that was e-signed.") };
    case STATUS.MISMATCH:
      return { tone: "warning", text: tk("Certificate of signing {docId}: this file is not the file that was e-signed.") };
    case STATUS.NOT_FOUND:
      return { tone: "warning", text: tk("Certificate of signing {docId}: this server has no record of it. What is printed in the file is not confirmed.") };
    default:
      return null;
  }
}

/** The public page, after a mismatch: a file e-signed twice is checked with the ID of its LAST certificate. */
export const mismatchAdvice = tk("A file e-signed more than once is checked with the document ID on its last certificate of signing (the last page), not with the ID at the foot of its pages.");

// (BRIEF-ROUND2 D1: true whether the signer sat at the server's own computer or the server sits behind a proxy that
// does not pass on the address of the device; BRIEF-ROUND3 E1: a private address is the device's on the server's
// local network or a proxy's on that network, and the label says only what is sure: whose network it is. The same
// keys are printed on the certificate page, esignLabels.js ESIGN_LABELS ipLoopback / ipPrivate)
const IP_NOTES = Object.freeze({ loopback: tk("(the server's own local address)"), private: tk("(address on the server's local network)") });

/**
 * The facts of a matching certificate, in the order the section and the page show them:
 * [{ key, label (tk key), value (string), verified?, mono?, translate?, note?: { key (tk key), params, inline? } }].
 * `note` is a small line under the value (the reader's own time zone), or with `inline` a label that stands right
 * after the value, in the ordinary text face also when the value is printed fixed-width (what a local IP address
 * is, as the certificate page prints it). Missing values are left out, never invented: only what the public form
 * of a certificate holds (BRIEF-ROUND2 D2), and the consent only when the server recorded it (consentAt, D3). The
 * page count the signer's browser sent is not shown (the opened file has its own).
 */
export function certificateFacts(certificate, { offsetMinutes } = {}) {
  if (!certificate) return [];
  const rows = [];
  const push = (key, label, value, extra = {}) => {
    if (value === null || value === undefined || value === "") return;
    rows.push({ key, label, value: String(value), ...extra });
  };
  const timeRow = (key, label, iso) => {
    const time = formatServerTime(iso, offsetMinutes);
    if (time) push(key, label, time.utc, { note: { key: tk("{time} in your time zone"), params: { time: time.local } } });
  };
  push("docId", tk("Document ID"), certificate.docId, { mono: true });
  push("signer", tk("Name given by the signer"), certificate.signerName);
  push("email", tk("Signing email"), certificate.signerEmail, { verified: certificate.emailVerified === true });
  timeRow("signedAt", tk("Signed at"), certificate.createdAt);
  timeRow("confirmedAt", tk("Confirmed by the server at"), certificate.completedAt);
  const scope = ipScope(certificate.ip);
  push("ip", tk("IP address of the signing device"), certificate.ip, { mono: true, ...(IP_NOTES[scope] ? { note: { key: IP_NOTES[scope], params: {}, inline: true } } : {}) });
  push("method", tk("How the signature was made"), methodLabel(certificate.method), { translate: true });
  if (formatServerTime(certificate.consentAt)) push("consent", tk("Consent to sign electronically"), tk("Recorded by the server"), { translate: true });
  push("follows", tk("Follows the certificate of signing"), certificate.previousDocId, { mono: true });
  return rows;
}

/**
 * What can be said about the certificate a matching one follows (lookup `previous`), or null: a tk key. Only the
 * signed-in lookup tells it; the public answer has no `previous`. previousMatches compares the hash the SIGNER'S
 * browser sent (the file it started from, sent only while the document was exactly that file) with the hash of
 * the earlier signed file: the server sees no file, so this is the signer's statement and is worded as one.
 */
export function previousSentence(certificate, previous) {
  if (!certificate?.previousDocId) return null;
  if (!previous) return tk("This server has no certificate of signing with that ID.");
  return previous.previousMatches
    ? tk("According to the signer, this signing started from exactly the file e-signed with that ID (that certificate of signing is complete).")
    : tk("This signing did not start from exactly the file e-signed with that ID: that file was changed before this signing, or that certificate of signing was never completed.");
}
