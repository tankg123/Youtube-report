// What the signatures panel and the banner say about a signature: pure functions over the report of
// engine/sign inspectSignatures(). No DOM, no engine import: tests/pdfSigningVerdict.test.mjs.
//
// The rule above all others: the level shown is never better than the truth, and never better than the
// engine's own verdict. The six honest levels, from good to bad (UX specification 7.12; second review):
//   valid        the signed bytes are intact, the signature verifies, the signer's certificate chains to a
//                certificate the user trusts on this device (trust.status "trusted"), the engine's verdict is
//                "valid", and whatever was added later is a later signature that verifies, a document
//                timestamp that shows nothing on a page (a timestamp says when, never who: one that shows on
//                a page makes the signature before it invalid, and it covers nothing that was changed before
//                it), or validation data. White space after the signed part of the file is nothing: the
//                signature covers the whole file
//   warnings     as valid, but the engine's verdict is "valid-with-warnings": a weak checksum, a weak key, a
//                legacy format, or something harmless that was added later and that no signature explains
//   unverified   intact and verifies, but nothing vouches for WHO signed: self-signed, unknown issuer, a chain
//                that could not be checked
//   unknown      it could not be verified here (unsupported algorithm, unreadable data, revisions that could
//                not be compared)
//   certificate  intact and verifies, but the signer's certificate was expired or not yet valid at the signing
//                time, or was not issued for signing (key usage / extended key usage)
//   invalid      the signed bytes were changed, the signature value does not verify, a structural rule is
//                broken, or the document was changed after signing in a way that is not allowed (page content,
//                a signature field that draws and that nobody signed, a broken certification ...)
// A level is never "valid" without trust.status === "trusted": a self-signed or untrusted certificate is
// never shown in green. The three facts of a validation stay apart (integrityOf): the bytes, the signature
// value, what the signature covers.
// Words, not levels (regression pass 4): the lock chip follows the certification a signer SIGNED (its DocMDP
// declaration), never where the catalog's /Perms points now (certificationChipOf); a time that a token states is
// said as stated and not checked when the token could not be checked or does not verify (signingTimeOf,
// timeLineOf); a document timestamp whose content does not match is not said to be "modified", because a changed
// document and a token made for other data look the same.
import { tk } from "../../../i18n/index.js";

export const LEVELS = Object.freeze(["valid", "warnings", "unverified", "unknown", "certificate", "invalid"]);
/** How bad a level is for the banner: the worst state wins. */
export const LEVEL_RANK = Object.freeze({ valid: 0, warnings: 1, unverified: 2, unknown: 3, certificate: 4, invalid: 5 });
export const LEVEL_LABELS = Object.freeze({
  valid: tk("Valid"),
  warnings: tk("Valid, with warnings"),
  unverified: tk("Valid, signer not verified"),
  unknown: tk("Cannot be verified"),
  certificate: tk("Signer's certificate not valid"),
  invalid: tk("Invalid")
});
/** lucide-react names (ui/icons.js lists them). */
export const LEVEL_ICONS = Object.freeze({ valid: "CircleCheck", warnings: "TriangleAlert", unverified: "TriangleAlert", unknown: "CircleHelp", certificate: "FileWarning", invalid: "CircleX" });
export const LEVEL_TONES = Object.freeze({ valid: "success", warnings: "warning", unverified: "warning", unknown: "neutral", certificate: "danger", invalid: "danger" });

// The engine calls a certificate that was outside its validity period at the signing time an error. The
// bytes are intact and the signature verifies all the same: that is not "invalid", it is the level
// "certificate" (never a level with the word "Valid" in it).
const VALIDITY_CODES = Object.freeze(["CERT_EXPIRED_AT_SIGNING", "CERT_NOT_YET_VALID_AT_SIGNING"]);
/** The certificate was not issued for signing: a warning of the engine, the level "certificate" here. */
const USAGE_CODES = Object.freeze(["CERT_KEY_USAGE_NO_SIGNING", "CERT_EKU_NOT_FOR_SIGNING"]);
const VALIDATION_DATA = "SIGN_CHANGE_VALIDATION_DATA";
/** Why a comparison answers "unknown" (the file is encrypted without its key, a part of the signed document cannot be read ...). */
const UNDETERMINED = "SIGN_CHANGE_UNDETERMINED";
/** Data nobody signed: its sentence says "without changing the document" only where the comparison determined that. */
const UNEXPLAINED_DATA = "SIGN_CHANGE_UNEXPLAINED_DATA";
/** A later signature that shows on a page (in a new field, or in a field that was empty): said in the card. */
const SHOWN_WHEN_VISIBLE = Object.freeze(["SIGN_CHANGE_SIGNATURE_WIDGET_ADDED", "SIGN_CHANGE_SIGNATURE_FIELD_FILLED"]);

const list = (value) => (Array.isArray(value) ? value : []);
const isObject = (value) => Boolean(value) && typeof value === "object";
/** The kind of an entry whose card speaks of a timestamp: a document timestamp is never called a signature (M11.4). */
const STAMP = "document-timestamp";

/** The level of one entry of inspectSignatures(...).signatures. Anything that is not a report is "unknown". */
export function levelOf(signature) {
  if (!isObject(signature)) return "unknown";
  const problems = list(signature.problems).filter(isObject);
  const errors = problems.filter((problem) => problem.severity === "error");
  const hard = errors.filter((problem) => !VALIDITY_CODES.includes(problem.code));
  if (signature.digestMatches === false || signature.signatureValid === false || signature.integrity?.ok === false || hard.length) return "invalid";
  // what this function does not know about must never look better than the engine says
  if (signature.verdict === "invalid" && !errors.length) return "invalid";
  // the signer's certificate: outside its validity period at the signing time (the only errors left here), or
  // not issued for signing. Whatever else stays open, the level is then never milder than "certificate".
  const certificate = errors.length > 0 || problems.some((problem) => USAGE_CODES.includes(problem.code));
  const open = certificate ? "certificate" : "unknown";
  if (signature.digestMatches !== true || signature.signatureValid !== true || signature.verdict === "unknown") return open;
  const coverage = signature.coverage?.status;
  let remarks = false; // something was added later that is allowed, but that no signature explains
  if (coverage === "revision") {
    const after = signature.changesAfterSigning;
    const kind = after?.classification;
    if (kind === "other") return "invalid";
    if (kind !== "signatures-only") return open;
    const items = list(after.items).filter(isObject);
    if (items.some((item) => item.allowed === false)) return "invalid";
    // green needs a NAMED addition: a later signature or timestamp, or validation data the engine reports
    const named = list(after.laterSignatures).length > 0 || after.onlyValidationData === true || items.some((item) => item.code === VALIDATION_DATA);
    remarks = !named || items.some((item) => item.warning === true);
  } else if (coverage !== "whole-file") {
    return "invalid"; // a signature over a part of the file vouches for nothing a reader sees
  }
  if (signature.verdict === "document-changed") return "invalid";
  // intact and verifies from here on
  if (certificate) return "certificate";
  if (signature.verdict !== "valid" && signature.verdict !== "valid-with-warnings") return "unknown";
  if (signature.trust?.status !== "trusted") return "unverified";
  if (signature.verdict !== "valid" || remarks || problems.some((problem) => problem.severity === "warning")) return "warnings";
  return "valid";
}

/**
 * The three facts, each on its own, and what happened after the signature.
 * @returns {{
 *   content: boolean | null,        the signed bytes are the ones in the file
 *   value: boolean | null,          the signature value verifies with the certificate in the signature
 *   coverage: "whole-file" | "revision" | "partial" | null,
 *   state: "intact" | "earlier" | "changed-later" | "earlier-unknown" | "modified" | "partial" | "unknown",
 *   laterSignatures: number, laterTimestamps: number, onlyValidationData: boolean,
 *   changes: Array<{ code: string, params: object }>,    what was changed afterwards and is not allowed
 *   warnings: Array<{ code: string, params: object }>,   what was added afterwards that is allowed, but that no
 *                                                        signature, timestamp or validation data explains
 *   undetermined: Array<{ code: string, params: object }> why what was changed could not be determined (state
 *                                                        "earlier-unknown"): the file is encrypted and its key is
 *                                                        not known, or a part of the signed document cannot be read
 *   additions: Array<{ code: string, params: object }>   explained additions that are said in words of their own:
 *                                                        a visible signature placed on a page (and whether its
 *                                                        signer is verified), document properties or the
 *                                                        certification marker (/Perms) that a later signer
 *                                                        changed, validation data next to signatures
 * }}
 */
export function integrityOf(signature) {
  const safe = isObject(signature) ? signature : {};
  const content = safe.digestMatches === true ? true : safe.digestMatches === false ? false : null;
  const value = safe.signatureValid === true ? true : safe.signatureValid === false ? false : null;
  const status = safe.coverage?.status;
  const coverage = status === "whole-file" || status === "revision" || status === "partial" ? status : null;
  const after = isObject(safe.changesAfterSigning) ? safe.changesAfterSigning : null;
  const later = list(after?.laterSignatures);
  const onlyValidationData = Boolean(after?.onlyValidationData);
  const coded = list(after?.items).filter((item) => isObject(item) && typeof item.code === "string");
  const plain = (item) => ({ code: item.code, params: { ...(item.params || {}) } });
  let state = "unknown";
  if (content === false) state = "modified";
  else if (content !== true) state = "unknown";
  else if (coverage === "whole-file") state = "intact";
  else if (coverage === "revision") state = after?.classification === "signatures-only" ? "earlier" : after?.classification === "other" ? "changed-later" : "earlier-unknown";
  else if (coverage === "partial") state = "partial";
  const changes = coded.filter((item) => item.allowed === false).map(plain);
  // Under an answer that is "unknown" no sentence says that the document did not change: the data nobody signed is
  // told there with undetermined: true, and its sentence leaves "without changing the document" out (NOTES M34.2).
  const underUnknown = (item) => (state === "earlier-unknown" && item.code === UNEXPLAINED_DATA ? { code: item.code, params: { ...(item.params || {}), undetermined: true } } : plain(item));
  const warnings = coded.filter((item) => item.allowed === true && item.warning === true).map(underUnknown);
  const undetermined = coded.filter((item) => item.code === UNDETERMINED).map(plain);
  const additions = coded
    .filter((item) => item.allowed === true && item.warning !== true)
    .filter((item) => (SHOWN_WHEN_VISIBLE.includes(item.code) && item.params?.visible === true)
      // document properties a later signer covers (what every save refreshes, "housekeeping", names nothing)
      || (item.code === "SIGN_CHANGE_METADATA" && item.params?.housekeeping !== true)
      // the certification marker other viewers read (/Extensions and /Version say nothing a reader is shown)
      || (item.code === "SIGN_CHANGE_CATALOG_ENTRY" && item.params?.key === "Perms")
      || (item.code === VALIDATION_DATA && !onlyValidationData))
    .map(plain);
  return {
    content,
    value,
    coverage,
    state,
    laterSignatures: later.filter((entry) => entry?.kind !== "document-timestamp").length,
    laterTimestamps: later.filter((entry) => entry?.kind === "document-timestamp").length,
    onlyValidationData,
    changes,
    warnings,
    undetermined,
    additions
  };
}

/**
 * "1 signature, 1 timestamp": what was added after a signature that covers an earlier version, as far as it
 * has a NAME: later signatures, timestamps, and "data for checking signatures" only when the engine says that
 * validation data is all that was added. "" when nothing of that kind was added: there is no sentence that guesses.
 */
export function describeAdditions(integrity, t) {
  const parts = [];
  if (integrity.laterSignatures === 1) parts.push(t("1 signature"));
  else if (integrity.laterSignatures > 1) parts.push(t("{count} signatures", { count: integrity.laterSignatures }));
  if (integrity.laterTimestamps === 1) parts.push(t("1 timestamp"));
  else if (integrity.laterTimestamps > 1) parts.push(t("{count} timestamps", { count: integrity.laterTimestamps }));
  if (!parts.length && integrity.onlyValidationData) parts.push(t("data for checking signatures"));
  return parts.join(", ");
}

/**
 * Integrity in words (the line of the signature card).
 * @param {object} integrity  integrityOf(signature)
 * @param {(text: string, params?: object) => string} t
 * @param {(change: { code: string, params: object }) => string} [describeChange]  sentence for one change
 * @param {string} [kind]  signature.kind: the card of a "document-timestamp" speaks of a timestamp, never of a signature
 * @returns {{ tone: "ok" | "info" | "warn" | "bad" | "unknown", text: string, details: string[] }}
 *          "earlier" (an earlier version, nothing that is not allowed): the text names the later signatures,
 *          timestamps and validation data; the details say what else was added, each in its own sentence. The
 *          tone is "warn" as soon as one of them is explained by no signature. "earlier-unknown" (what was changed
 *          could not be determined): the details say why, where the engine names a reason, and then every finding
 *          of the comparison that no signature explains (document properties that were changed, data nobody signed).
 */
export function describeIntegrity(integrity, t, describeChange, kind) {
  const sentences = (changes) => (describeChange ? [...new Set(list(changes).map((change) => describeChange(change)).filter(Boolean))] : []);
  const stamp = kind === STAMP;
  switch (integrity.state) {
    case "intact":
      return { tone: "ok", text: stamp ? t("Not modified since the timestamp") : t("Not modified since signing"), details: [] };
    case "earlier": {
      const named = describeAdditions(integrity, t);
      const unexplained = list(integrity.warnings);
      let text;
      if (stamp) {
        text = named
          ? t("This timestamp covers an earlier version of the document. Added later: {items}.", { items: named })
          : t("This timestamp covers an earlier version of the document. What was added afterwards is not covered by any signature.");
      } else {
        text = named
          ? t("This signature covers an earlier version of the document. Added later: {items}.", { items: named })
          : t("This signature covers an earlier version of the document. What was added afterwards is not covered by any signature.");
      }
      return { tone: unexplained.length || !named ? "warn" : "info", text, details: sentences([...list(integrity.additions), ...unexplained]) };
    }
    case "changed-later":
      return {
        tone: "bad",
        text: stamp
          ? t("This timestamp covers an earlier version of the document. The document was changed after the timestamp.")
          : t("This signature covers an earlier version of the document. The document was changed after it was signed."),
        details: sentences(integrity.changes)
      };
    case "earlier-unknown":
      return {
        tone: "unknown",
        text: stamp
          ? t("This timestamp covers an earlier version of the document. What was changed afterwards could not be determined.")
          : t("This signature covers an earlier version of the document. What was changed afterwards could not be determined."),
        // Why (the file is encrypted, a part of the signed document cannot be read, the file as it is cannot be read,
        // more versions than are compared ...: every answer that does not know says it, fix round 6); and then what
        // the comparison DID find: the additions the card of a readable file puts into words (a visible signature
        // and whether its signer is verified: fix round 6; validation data is told on that card only next to
        // something else, and stays unsaid here as before), and what no signature explains (fix round 5b: a title
        // rewritten in such a file read exactly like honest validation data; "not everything is known" does not
        // make a finding go away).
        details: sentences([...list(integrity.undetermined), ...list(integrity.additions).filter((item) => item.code !== VALIDATION_DATA), ...list(integrity.warnings)])
      };
    case "modified":
      // (for a timestamp the two causes cannot be told apart: the stamped bytes were changed, or the token was
      // made for other data; regression pass 4)
      return { tone: "bad", text: stamp ? t("The document as it is does not match the timestamp") : t("Modified after signing"), details: [] };
    case "partial":
      return { tone: "bad", text: stamp ? t("This timestamp covers only a part of the file.") : t("This signature covers only a part of the file."), details: [] };
    default:
      return { tone: "unknown", text: t("Whether the document was changed could not be checked."), details: [] };
  }
}

// The three facts and the time line of a card, as English keys for t(): what the entry IS chooses the words.
const CARD_WORDS = Object.freeze({
  signature: Object.freeze({
    content: Object.freeze({ good: tk("Signed content unchanged"), bad: tk("Signed content changed"), unknown: tk("Content could not be checked") }),
    value: Object.freeze({ good: tk("Signature matches the certificate"), bad: tk("Signature does not match the certificate"), unknown: tk("Signature could not be checked") }),
    coverage: Object.freeze({ whole: tk("Covers the whole document"), part: tk("Covers only a part of the file"), earlier: tk("Covers an earlier version"), unknown: tk("Coverage unknown") }),
    noTime: tk("The signing time is not stated.")
  }),
  stamp: Object.freeze({
    content: Object.freeze({ good: tk("Timestamped content unchanged"), bad: tk("Content does not match the timestamp"), unknown: tk("Content could not be checked") }),
    value: Object.freeze({
      good: tk("Timestamp matches the certificate of its service"),
      bad: tk("Timestamp does not match the certificate of its service"),
      unknown: tk("Timestamp could not be checked")
    }),
    coverage: Object.freeze({
      whole: tk("The timestamp covers the whole document"),
      part: tk("The timestamp covers only a part of the file"),
      earlier: tk("The timestamp covers an earlier version"),
      unknown: tk("What the timestamp covers is unknown")
    }),
    noTime: tk("The time of the timestamp is not stated.")
  })
});

/**
 * The words of a card that depend on what the entry is (English keys for t()): the labels of the three facts
 * ({ good, bad, unknown } for the content and the value; { whole, part, earlier, unknown } for the coverage) and the
 * line for a time that is not stated. A document timestamp is never called a signature.
 */
export function cardWords(signature) {
  return signature?.kind === STAMP ? CARD_WORDS.stamp : CARD_WORDS.signature;
}

/**
 * Why a chain of certificates was not accepted (trust.failures[].reason of the engine) -> the sentence about
 * the certificate concerned. The engine only ever calls a signer trusted when EVERY link from the signer's
 * certificate up to a certificate of the user's list verified and the chain keeps the rules of its authorities.
 */
const FAILURE_SENTENCES = Object.freeze({
  "link-not-verified": tk("This certificate could not be checked against the certificate that issued it: the check failed, or it was signed with a method that is not supported here."),
  "not-valid-at-time": tk("This certificate was not valid at the signing time (expired, or not valid yet)."),
  "anchor-not-valid-at-time": tk("This certificate from your trusted list was not valid at the signing time (expired, or not valid yet)."),
  "not-a-ca": tk("This certificate issued another certificate of the chain, but it is not the certificate of an issuing authority."),
  "anchor-not-a-ca": tk("This certificate from your trusted list is not the certificate of an issuing authority, so it cannot vouch for other certificates."),
  "no-certificate-signing-usage": tk("This certificate is not allowed to issue certificates."),
  "path-length-exceeded": tk("This certificate allows fewer certificates below it than the chain has."),
  "unsupported-critical-extension": tk("This certificate carries a mandatory rule that the editor cannot evaluate, so the chain is not accepted.")
});
const FAILURE_OTHER = tk("This certificate does not meet the rules for a chain of certificates.");

/**
 * Who signed, as far as this device can tell. The interface goes by trust.status alone: "trusted" is the only
 * value that ever reads as a verified signer.
 * @returns {{ state: "trusted" | "self-signed" | "unknown-issuer" | "chain-unverified" | "chain-invalid" |
 *            "no-certificate" | "not-evaluated", anchor: string,
 *            failures: Array<{ reason: string, name: string }>,     why a chain was not accepted, per certificate
 *            mismatch: boolean }}     "not-evaluated": the signature value does not verify (false: it could not be checked)
 */
export function trustOf(signature) {
  const trust = isObject(signature?.trust) ? signature.trust : {};
  const anchor = String(trust.anchorCommonName || "");
  const failures = list(trust.failures)
    .filter((failure) => isObject(failure) && typeof failure.reason === "string" && failure.reason)
    .map((failure) => ({ reason: failure.reason, name: typeof failure.commonName === "string" ? failure.commonName : "" }));
  const answer = (state, extra = {}) => ({ state, anchor: "", failures: [], mismatch: false, ...extra });
  if (trust.status === "trusted") return answer("trusted", { anchor });
  if (trust.reason === "no-signer-certificate") return answer("no-certificate");
  // (also with a list of trusted certificates: a chain names a signer only through a signature value that verifies)
  if (trust.reason === "not-evaluated") return answer("not-evaluated", { mismatch: signature?.signatureValid === false });
  if (trust.reason === "path-not-valid") return answer("chain-invalid", { anchor, failures });
  if (failures.some((failure) => failure.reason === "link-not-verified")) return answer("chain-unverified", { failures });
  if (trust.selfSigned) return answer("self-signed");
  return answer("unknown-issuer");
}

/** One sentence per reason a chain was not accepted, each naming its certificate where the engine names it. */
export function describeTrustFailures(failures, t) {
  const sentences = list(failures).map((failure) => {
    const sentence = t(Object.prototype.hasOwnProperty.call(FAILURE_SENTENCES, failure?.reason) ? FAILURE_SENTENCES[failure.reason] : FAILURE_OTHER);
    return failure?.name ? t("{name}: {problem}", { name: failure.name, problem: sentence }) : sentence;
  });
  return [...new Set(sentences)];
}

/** The same sentences for a document timestamp: its certificate is the one of a timestamp service, not of a signer. */
function describeStampTrust(trust, t, details) {
  switch (trust.state) {
    case "trusted":
      return {
        tone: "ok",
        text: trust.anchor
          ? t("The certificate of the timestamp service leads to {name}, which is in your list of trusted certificates.", { name: trust.anchor })
          : t("The certificate of the timestamp service is in your list of trusted certificates."),
        details: []
      };
    case "self-signed":
      return { tone: "warn", text: t("Self-signed certificate: the identity of the timestamp service is not confirmed"), details: [] };
    case "chain-unverified":
      return { tone: "warn", text: t("A certificate between the timestamp service and its issuer could not be checked here, so the identity of the timestamp service is not confirmed."), details };
    case "chain-invalid":
      return {
        tone: "warn",
        text: trust.anchor
          ? t("The certificates lead to {name} in your list of trusted certificates, but the chain breaks a rule, so the identity of the timestamp service is not confirmed.", { name: trust.anchor })
          : t("The chain of certificates breaks a rule, so the identity of the timestamp service is not confirmed."),
        details
      };
    case "no-certificate":
      return { tone: "warn", text: t("The timestamp does not contain the certificate of its service."), details: [] };
    case "not-evaluated":
      return {
        tone: "warn",
        text: trust.mismatch
          ? t("The identity of the timestamp service was not checked because the timestamp does not match the certificate.")
          : t("The identity of the timestamp service was not checked because the timestamp itself could not be verified."),
        details: []
      };
    default:
      return { tone: "warn", text: t("The issuer is not in your list of trusted certificates on this device."), details: [] };
  }
}

/**
 * The sentence for trustOf(): { tone: "ok" | "warn", text, details: string[] } (details: why a chain was not accepted).
 * kind: signature.kind; on the card of a "document-timestamp" the sentences speak of the timestamp service.
 */
export function describeTrust(trust, t, kind) {
  const details = describeTrustFailures(trust.failures, t);
  if (kind === STAMP) return describeStampTrust(trust, t, details);
  switch (trust.state) {
    case "trusted":
      return {
        tone: "ok",
        text: trust.anchor
          ? t("The signer's certificate leads to {name}, which is in your list of trusted certificates.", { name: trust.anchor })
          : t("The signer's certificate is in your list of trusted certificates."),
        details: []
      };
    case "self-signed":
      return { tone: "warn", text: t("Self-signed certificate: the signer's identity is not confirmed"), details: [] };
    case "chain-unverified":
      return { tone: "warn", text: t("A certificate between the signer and its issuer could not be checked here, so the signer's identity is not confirmed."), details };
    case "chain-invalid":
      return {
        tone: "warn",
        text: trust.anchor
          ? t("The certificates lead to {name} in your list of trusted certificates, but the chain breaks a rule, so the signer's identity is not confirmed.", { name: trust.anchor })
          : t("The chain of certificates breaks a rule, so the signer's identity is not confirmed."),
        details
      };
    case "no-certificate":
      return { tone: "warn", text: t("The signature does not contain the signer's certificate."), details: [] };
    case "not-evaluated":
      return {
        tone: "warn",
        text: trust.mismatch
          ? t("The signer's identity was not checked because the signature does not match the certificate.")
          : t("The signer's identity was not checked because the signature itself could not be verified."),
        details: []
      };
    default:
      return { tone: "warn", text: t("The issuer is not in your list of trusted certificates on this device."), details: [] };
  }
}

/** Signatures newest first (the engine lists them in signing order), each with its level. */
export function listSignatures(report) {
  return list(report?.signatures)
    .map((signature, position) => ({ signature, level: levelOf(signature), position }))
    .sort((a, b) => (b.signature?.index ?? b.position + 1) - (a.signature?.index ?? a.position + 1));
}

/**
 * The state of the signatures of the working document, from the inspection of every source in use.
 * @param {Array<{ sourceId: string, name?: string, status: string, report?: object, code?: string }>} entries
 *        status: "pending" | "running" | "done" | "failed" | "unavailable" | "skipped"
 * @returns {{
 *   state: "none" | "checking" | "unavailable" | "failed" | "skipped" | "ready",
 *   items: Array<{ sourceId, name, signature, level }>,     newest first within a file
 *   counts: { valid, warnings, unverified, unknown, certificate, invalid },     SIGNATURES per level
 *   total: number,              every card: signatures and document timestamps
 *   signatures: number,         the signatures (what the banner counts; one person who signs twice makes two)
 *   timestamps: number, brokenTimestamps: number,     document timestamps, and the invalid ones among them
 *   worst: one of LEVELS | null,
 *   locked: boolean        a certification that allows no changes
 * }}
 */
export function summarize(entries) {
  const items = [];
  const counts = { valid: 0, warnings: 0, unverified: 0, unknown: 0, certificate: 0, invalid: 0 };
  let checking = false;
  let unavailable = false;
  let failed = false;
  let skipped = false;
  let done = 0;
  let locked = false;
  for (const entry of list(entries)) {
    if (entry.status === "pending" || entry.status === "running") checking = true;
    else if (entry.status === "unavailable") unavailable = true;
    else if (entry.status === "failed") failed = true;
    else if (entry.status === "skipped") skipped = true;
    if (entry.status !== "done" || !isObject(entry.report)) continue;
    done += 1;
    if (entry.report.document?.certification?.level === 1) locked = true;
    for (const { signature, level } of listSignatures(entry.report)) items.push({ sourceId: entry.sourceId, name: entry.name || "", signature, level });
  }
  // the banner counts SIGNATURES (not people): a document timestamp matters only when it is broken
  let signatures = 0;
  let timestamps = 0;
  let brokenTimestamps = 0;
  let worst = null;
  for (const item of items) {
    if (item.signature?.kind === "document-timestamp") {
      timestamps += 1;
      if (item.level !== "invalid") continue;
      brokenTimestamps += 1;
    } else {
      signatures += 1;
      counts[item.level] += 1;
    }
    if (worst === null || LEVEL_RANK[item.level] > LEVEL_RANK[worst]) worst = item.level;
  }
  let state = "none";
  if (items.length) state = "ready";
  else if (checking) state = "checking";
  else if (unavailable) state = "unavailable";
  else if (failed) state = "failed";
  else if (skipped) state = "skipped";
  else if (done) state = "none";
  return { state, items, counts, total: items.length, signatures, timestamps, brokenTimestamps, worst, locked, checking };
}

// The banner speaks of signatures and names the worst state: how many signatures the document has, then how
// many of them are in that state. `one`: the document has a single signature; `single` / `many`: one or several
// of {count} signatures are in the state ({bad} of them). The tone is the tone of the worst level.
const BANNER_SENTENCES = Object.freeze({
  valid: {
    tone: "success",
    one: tk("This document has 1 digital signature. It is valid."),
    many: tk("This document has {count} digital signatures. All are valid.")
  },
  warnings: {
    tone: "warning",
    one: tk("This document has 1 digital signature. It carries warnings."),
    single: tk("This document has {count} digital signatures. 1 carries warnings."),
    many: tk("This document has {count} digital signatures. {bad} carry warnings.")
  },
  unverified: {
    tone: "warning",
    one: tk("This document has 1 digital signature. Its signer is not verified."),
    single: tk("This document has {count} digital signatures. 1 has a signer that is not verified."),
    many: tk("This document has {count} digital signatures. {bad} have a signer that is not verified.")
  },
  unknown: {
    tone: "warning",
    one: tk("This document has 1 digital signature. It could not be verified."),
    single: tk("This document has {count} digital signatures. 1 could not be verified."),
    many: tk("This document has {count} digital signatures. {bad} could not be verified.")
  },
  certificate: {
    tone: "error",
    one: tk("This document has 1 digital signature. It was made with a certificate that was not valid."),
    single: tk("This document has {count} digital signatures. 1 was made with a certificate that was not valid."),
    many: tk("This document has {count} digital signatures. {bad} were made with a certificate that was not valid.")
  },
  invalid: {
    tone: "error",
    one: tk("This document has 1 digital signature. It is invalid."),
    single: tk("This document has {count} digital signatures. 1 is invalid."),
    many: tk("This document has {count} digital signatures. {bad} are invalid.")
  }
});

/**
 * The sentence of the banner under the tool bar: the worst state wins.
 * @param {object} summary  summarize(...)
 * @returns {{ tone: "success" | "warning" | "error" | "info", level: string | null, text: string, params: object } | null}
 *          text is a tk() text for t(text, params); null = no banner
 */
export function bannerOf(summary) {
  if (!summary) return null;
  if (summary.state === "checking") return { tone: "info", level: null, text: tk("Checking the signatures of this document…"), params: {} };
  if (summary.state === "unavailable") return { tone: "warning", level: null, text: tk("This document is signed, but signatures cannot be checked here because the page is not opened over a secure connection (https)."), params: {} };
  if (summary.state === "failed") return { tone: "warning", level: null, text: tk("This document is signed, but its signatures could not be checked."), params: {} };
  if (summary.state === "skipped") return { tone: "info", level: null, text: tk("This document is signed. The file is large, so its signatures are checked only when you ask for it in the Signatures panel."), params: {} };
  const level = summary.worst;
  if (summary.state !== "ready" || !level || !Object.prototype.hasOwnProperty.call(BANNER_SENTENCES, level)) return null;
  const sentences = BANNER_SENTENCES[level];
  const count = Number(summary.signatures) || 0;
  const bad = Number(summary.counts?.[level]) || 0;
  // the worst state is a broken document timestamp, and no signature is as bad
  if (!bad) return level === "invalid" ? { tone: "error", level, text: tk("A timestamp of this document is invalid."), params: {} } : null;
  if (count === 1) return { tone: sentences.tone, level, text: sentences.one, params: {} };
  if (level === "valid") return { tone: sentences.tone, level, text: sentences.many, params: { count } };
  if (bad === 1) return { tone: sentences.tone, level, text: sentences.single, params: { count } };
  return { tone: sentences.tone, level, text: sentences.many, params: { count, bad } };
}

/**
 * The time of a signature and who states it: { value: ISO string | null, source: "timestamp" | "signer" | null }.
 * NO time is ever proven here. The engine's `signingTime.proven` only says that a time-stamp token covers the
 * signature mathematically; the authority that issued the token is never validated (whoever forges a token
 * also chooses its certificate), so the interface presents every time as a statement: of the signer, or of a
 * timestamp whose service was not verified.
 * When nothing else states a time, but a token that could not be checked here or did not verify does (the
 * engine's signingTime.timestamp), that time is given with checked: false: the card says it is stated and could
 * not be checked, never that no time is stated (regression pass 4).
 */
export function signingTimeOf(signature) {
  const time = isObject(signature?.signingTime) ? signature.signingTime : {};
  const value = typeof time.value === "string" && time.value ? time.value : null;
  if (value === null && typeof time.timestamp === "string" && time.timestamp) return { value: time.timestamp, source: "timestamp", checked: false };
  const stamped = time.proven === true || time.source === "signature-timestamp" || time.source === "document-timestamp";
  return { value, source: value === null ? null : stamped ? "timestamp" : "signer" };
}

/**
 * The time line of a card (an English key and its parameters for t()), from signingTimeOf. `formatted` is the
 * time as the reader's locale writes it. No time is ever called proven.
 */
export function timeLineOf(signature, formatted) {
  const time = signingTimeOf(signature);
  const stamp = signature?.kind === STAMP;
  if (time.value === null) return { key: cardWords(signature).noTime, params: {} };
  const params = { time: formatted };
  if (time.checked === false) {
    return stamp
      ? { key: tk("The time stated in the timestamp ({time}) could not be checked here."), params }
      : { key: tk("The time stated in the timestamp of this signature ({time}) could not be checked here, and the signer states no time."), params };
  }
  if (stamp) return { key: tk("Time of the timestamp: {time} (the timestamp service was not verified, so this time is not proven)"), params };
  if (time.source === "timestamp") return { key: tk("Signed {time} (time of a timestamp in the signature; the timestamp service was not verified, so this time is not proven)"), params };
  return { key: tk("Signed {time} (time stated by the signer; it is not proven)"), params };
}

/**
 * The label of the card's "go to" button (an English key): where it leads. A document timestamp is never called
 * a signature (regression pass 3; M11.4): "Go to timestamp" / "Go to the timestamp's page".
 */
export function goToLabel(signature) {
  const timestamp = signature?.kind === "document-timestamp";
  if (signature?.visible === false) return timestamp ? tk("Go to the timestamp's page") : tk("Go to its page");
  return timestamp ? tk("Go to timestamp") : tk("Go to signature");
}

/**
 * The lock chip of a card: "locked" (a certification that allows no changes), "certified" (one that allows some)
 * or null. Only what the signer SIGNED counts: the DocMDP declaration in its own signature dictionary
 * (signature.docMdp), whether or not the catalog's /Perms still points at it. Where /Perms points is an entry
 * that anybody can rewrite in a later version, so it never puts the chip on a signature that declared nothing
 * (regression pass 4; the change of /Perms itself is reported by the engine).
 */
export function certificationChipOf(signature) {
  if (signature?.kind === STAMP) return null;
  const level = signature?.docMdp?.level;
  if (level === 1) return "locked";
  return level === 2 || level === 3 ? "certified" : null;
}

/**
 * A name of a certificate (subject or issuer of engine/sign certificateFacts) as people read it: name,
 * organisation, country ("Nguyễn Văn An, ANS Network Test, Việt Nam"), never the X.500 form "C=VN, O=..., CN=...".
 * The same form in the signing step and in the signatures panel; the raw form is the "technical name".
 * @param {{ commonName?, organization?, country?, email?, text? } | null} name
 * @param {(code: string, fallback: string) => string} [regionName]   the name of a country code (useI18n().regionName)
 * @param {string} [fallback]   the display name the engine chose, when the name has no fields
 */
export function readableName(name, regionName = (code) => code, fallback = "") {
  const text = (value) => (typeof value === "string" ? value.trim() : "");
  const own = text(name?.commonName);
  const organisation = text(name?.organization);
  const country = text(name?.country);
  const parts = [own || text(fallback), organisation === own ? "" : organisation, country ? regionName(country, country) || country : ""].filter(Boolean);
  if (parts.length) return [...new Set(parts)].join(", ");
  return text(name?.email) || text(name?.text);
}
