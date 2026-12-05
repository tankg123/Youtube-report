// The signing identity of this tab: the certificate and the handle of its private key.
//
// It lives in the variables of THIS MODULE and nowhere else: not in React state, not in a store, not in
// localStorage or IndexedDB (engine/sign: the private key is a non-extractable CryptoKey; a browser would
// write such a key to disk in clear text if it were put into IndexedDB). The interface only ever sees the
// summary below, which holds facts about the certificate and no key. The identity belongs to the signed-in
// account that opened it and to one visit of the editor (NOTES M1 of the second review, signing/session.js): it
// stays, so that several documents can be signed in a row, until "Forget this certificate", until the editor is
// left, or until the signed-in account changes (the session that ended included). Then it is forgotten.
//
// A self-signed certificate that was just created also keeps its password-protected .p12 here until the
// certificate is forgotten (only a still-encrypted .p12 may ever be kept; it is offered for download).

let signer = null; // { certificate: Uint8Array, chain: Uint8Array[], privateKey: CryptoKey }
let backup = null; // { bytes: Uint8Array, fileName: string } of a certificate created in this tab
let summary = null;
// counts the times the identity was forgotten: work that started before (a key derivation, a signing job) and
// ends after it must not bring the forgotten identity back or use it
let generation = 0;
const listeners = new Set();

const publish = () => {
  for (const listener of [...listeners]) listener();
};

const plain = (value) => {
  try {
    return structuredClone(value);
  } catch {
    return null;
  }
};

/** The smallest RSA key the signing engine signs with (engine/sign/cms.js: SIGN_WEAK_KEY below it). */
export const MIN_RSA_BITS = 2048;
/** What the certificate says when it was not issued for signing (key usage, extended key usage). */
const NOT_FOR_SIGNING = ["CERT_KEY_USAGE_NO_SIGNING", "CERT_EKU_NOT_FOR_SIGNING"];

/**
 * Why this certificate cannot sign, so that step 1 says it at once and not the last step:
 *   "expired" | "notYetValid"   its validity
 *   "weakKey"                   an RSA key the engine refuses (SIGN_WEAK_KEY)
 *   "notForSigning"             issued for something else (CERT_KEY_USAGE_NO_SIGNING, CERT_EKU_NOT_FOR_SIGNING):
 *                               the signatures panel would show such a signature as made with a certificate
 *                               that is not valid for it. A certificate without these extensions may sign.
 * or null.
 */
export function blockOf(facts, warnings = []) {
  if (facts?.validity === "expired") return "expired";
  if (facts?.validity === "notYetValid") return "notYetValid";
  const key = facts?.publicKey;
  if ((key?.type === "RSA" && Number.isFinite(key.bits) && key.bits < MIN_RSA_BITS) || warnings.some((entry) => entry.code === "CERT_WEAK_KEY")) return "weakKey";
  if (warnings.some((entry) => NOT_FOR_SIGNING.includes(entry.code))) return "notForSigning";
  return null;
}

/** The warnings the reason of a block already says (step 1 does not say them twice). */
export const BLOCK_WARNINGS = Object.freeze({
  expired: Object.freeze(["CERT_EXPIRED"]),
  notYetValid: Object.freeze(["CERT_NOT_YET_VALID"]),
  weakKey: Object.freeze(["CERT_WEAK_KEY"]),
  notForSigning: Object.freeze(NOT_FOR_SIGNING)
});

/** How often the identity was forgotten until now: compare before and after work that takes time. */
export const identityGeneration = () => generation;

/**
 * Keeps what loadPkcs12() or createSelfSigned() of engine/sign returned.
 * @param {object} identity    { privateKey, certificate, chain, keyAlgorithm, info, p12Bytes? }
 * @param {{ origin: "file" | "created", fileName?: string, generation?: number }} details
 *        generation: identityGeneration() when the work that produced the identity started; when the identity
 *        was forgotten since (another account signed in, the editor was left), nothing is kept
 * @returns {object | null} the summary (see getIdentity), null when it was not kept
 */
export function setIdentity(identity, { origin, fileName = "", generation: startedAt } = {}) {
  if (Number.isInteger(startedAt) && startedAt !== generation) return null;
  const facts = plain(identity.info?.certificate) || {};
  // what the container said (weak encryption, no password ...) and what the certificate itself says
  const warnings = [...(plain(identity.info?.warnings) || []), ...(facts.warnings || [])].filter((entry) => entry && typeof entry.code === "string");
  signer = { certificate: identity.certificate, chain: identity.chain || [identity.certificate], privateKey: identity.privateKey };
  backup = origin === "created" && identity.p12Bytes instanceof Uint8Array ? { bytes: identity.p12Bytes, fileName } : null;
  summary = Object.freeze({
    origin,
    fileName,
    facts,
    key: String(identity.keyAlgorithm?.description || facts.publicKey?.description || ""),
    warnings,
    chainComplete: identity.info?.chainComplete ?? null,
    chainLength: (identity.chain || []).length || 1,
    block: blockOf(facts, warnings),
    // "none": opened from a file | "pending": created here, not downloaded yet | "declined": the user went on
    // without downloading (asked once) | "downloaded"
    backup: backup ? "pending" : "none"
  });
  publish();
  return summary;
}

/**
 * What the interface may know: { origin, fileName, facts (certificateFacts), key, warnings, chainComplete,
 * chainLength, block, backup } or null. The same object until something changes (useSyncExternalStore).
 */
export const getIdentity = () => summary;

/** The `signer` option of signPdf: { certificate, chain, privateKey }, or null. Hand it to the engine and nowhere else. */
export const getSigner = () => signer;

/** The .p12 of a certificate created in this tab: { bytes, fileName } until it was forgotten, else null. */
export const getBackup = () => backup;

function setBackupState(state) {
  if (!summary || summary.backup === "none" || summary.backup === state) return;
  summary = Object.freeze({ ...summary, backup: state });
  publish();
}

/** The user downloaded the .p12 (it stays available: a second download is harmless). */
export const markBackupDownloaded = () => setBackupState("downloaded");

/** The user was asked once and goes on without the .p12. */
export const markBackupDeclined = () => {
  if (summary?.backup === "pending") setBackupState("declined");
};

/**
 * "Forget this certificate", the editor was left, or the account changed: nothing of the identity stays in
 * this tab, and work that started before cannot bring it back.
 * @returns {boolean} true when there was an identity
 */
export function forgetIdentity() {
  const had = Boolean(summary || signer);
  if (backup) backup.bytes.fill(0);
  signer = null;
  backup = null;
  summary = null;
  generation += 1;
  publish();
  return had;
}

export function subscribeIdentity(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
