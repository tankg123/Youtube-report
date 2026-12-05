// The state of the section "Certificate of signing" in the panel "Signatures" (BRIEF-ESIGN 2.5): does the file
// that was opened carry a document ID (the marker, 3.3), and is it exactly the file that the server recorded
// as e-signed with that ID? A module without React: everything that touches the platform comes in as a
// parameter, so the tests run it with fakes.
//
//   const verifier = createEsignVerifier({ load, idle, signedIn, scan });
//     load()        -> Promise<{ api, sha256, readMarker }>   asked on first need (the engine and the HTTP client
//                      are loaded lazily); `api` = createEsignApi(http) of signing/esign/esignApi.js (only
//                      api.lookupCertificate(docId, sha256, { signal }) is used: closing the document aborts the
//                      request), `sha256(bytes, { signal })` -> 64 hex,
//                      `readMarker(bytes)` -> a document ID or null (engine/esign readEsignMarker)
//     idle(callback) -> cancel()       when the browser has time (requestIdleCallback in the browser)
//     signedIn      boolean (default true): is an account signed in? The check needs one (the lookup endpoint
//                   is not public); accountChanged() keeps it in step. Unknown counts as signed in: the server
//                   then says ESIGN_API_SIGNED_OUT itself.
//     scan(bytes, { signal }) -> Promise<{ ids, named } | string[]>   the look at the bytes WITHOUT the PDF
//                   library (default docId.js findEsignMarkers: in pieces, with pauses and a budget). A file in
//                   which it finds no candidate is "no marker" and load() is never called for it (BRIEF-ROUND2 D8:
//                   opening a large file that has nothing to do with e-sign loads neither the engine nor the PDF
//                   library). A candidate is not the answer: readMarker (the engine) decides, as in round 1.
//
//   verifier.documentOpened({ sourceId, getBytes, pristine })   a file became part of the document; the check
//                      starts by itself, in idle time, only when the working document is exactly this one file
//                      (pristine) and only when the file carries a marker. One check per opened file.
//   verifier.retry()                     "Try again" (after "could not be made" or "signed out")
//   verifier.accountChanged(signedIn)    a sign-in after "signed out" runs the check again by itself
//   verifier.documentClosed()            cancels what runs and forgets the file (also the answers still on their way)
//   verifier.getSnapshot() / subscribe(listener)   for useSyncExternalStore
//
// The snapshot (frozen; a new object for every change):
//   { sourceId, docId, status, cause, sha256, certificate, previous }
//   status   "idle"       nothing opened, or a file that is not checked (more than one file opened together)
//            "reading"    waiting for idle time / reading the marker (the section shows nothing yet)
//            "none"       the file carries no marker: there is nothing to show
//            "checking"   the fingerprint and the lookup run
//            "match"      this file is exactly the file that was e-signed with this ID (certificate, previous:
//                         what the SERVER holds)
//            "mismatch"   the server knows the ID, but this file is not the file e-signed with it (certificate:
//                         only { docId, status }: a pending one was never completed)
//            "not-found"  the server has no certificate with this ID
//            "signed-out" the check needs a signed-in account ("Try again")
//            "failed"     the check could not be made; cause "offline" | "rate-limited" | "server" | "refused" |
//                         "unknown" ("Try again")
// "Changed since it was opened" is not a state of the check: the hash is the hash of the file AS OPENED (the
// bytes the store keeps for the source), so the answer stays true; the section derives it from the document
// (changedSinceOpened below) and says that the certificate applies to the file as it was opened.
import { pristineSourceId, sourcesInUse } from "../../../model/selectors.js";
import { findEsignMarkers, isDocumentId } from "./docId.js";

export const STATUS = Object.freeze({
  IDLE: "idle",
  READING: "reading",
  NONE: "none",
  CHECKING: "checking",
  MATCH: "match",
  MISMATCH: "mismatch",
  NOT_FOUND: "not-found",
  SIGNED_OUT: "signed-out",
  FAILED: "failed"
});

/** The answers after which "Try again" is offered. */
export const RETRYABLE = Object.freeze([STATUS.SIGNED_OUT, STATUS.FAILED]);

const SHA256_HEX = /^[0-9a-f]{64}$/;

const IDLE_SNAPSHOT = Object.freeze({ sourceId: null, docId: null, status: STATUS.IDLE, cause: null, sha256: null, certificate: null, previous: null });

// --- the server's answer, read defensively (it is shown to the user as facts) -----------------------------------

const text = (value) => (typeof value === "string" ? value : null);
const count = (value) => (Number.isInteger(value) && value >= 0 ? value : null);

/**
 * The fields of a certificate that the section may show, as plain strings / numbers / booleans. The server
 * answers a match with the PUBLIC form of a certificate (BRIEF-ROUND2 D2, 15 keys: docId, status, signerName,
 * signerEmail, emailVerified, ip, method, page, pageCount, previousDocId, createdAt, completedAt, consentAt,
 * signedSha256, verifyUrl); nothing else is read, so nothing else can be shown. consentAt is null for a record
 * made before round 2.
 */
export function readCertificate(raw) {
  if (!raw || typeof raw !== "object") return null;
  return Object.freeze({
    docId: text(raw.docId),
    status: raw.status === "completed" || raw.status === "pending" ? raw.status : null,
    signerName: text(raw.signerName),
    signerEmail: text(raw.signerEmail),
    emailVerified: raw.emailVerified === true,
    ip: text(raw.ip),
    method: ["draw", "type", "upload", "saved"].includes(raw.method) ? raw.method : null,
    page: count(raw.page),
    pageCount: count(raw.pageCount),
    signedSha256: text(raw.signedSha256),
    previousDocId: text(raw.previousDocId),
    createdAt: text(raw.createdAt),
    completedAt: text(raw.completedAt),
    consentAt: text(raw.consentAt),
    verifyUrl: text(raw.verifyUrl)
  });
}

/**
 * The answer of api.lookupCertificate / api.verifyPublic as the verification shows it:
 *   { status: "match" | "mismatch" | "not-found" | "failed", cause, certificate, previous }
 * A match is believed only when the server's certificate names this ID and this fingerprint: an answer that
 * does not hang together is "the check could not be made" (cause "server"), never a green result.
 */
export function readLookup(answer, docId, sha256) {
  if (!answer || typeof answer !== "object" || typeof answer.found !== "boolean") return { status: STATUS.FAILED, cause: "server", certificate: null, previous: null };
  if (!answer.found) return { status: STATUS.NOT_FOUND, cause: null, certificate: null, previous: null };
  const certificate = readCertificate(answer.certificate);
  if (answer.matches === true) {
    if (!certificate || certificate.docId !== docId || certificate.signedSha256 !== sha256 || certificate.status !== "completed") {
      return { status: STATUS.FAILED, cause: "server", certificate: null, previous: null };
    }
    // `previous` (the signed-in lookup only): { docId, status, signerName, createdAt, previousMatches }, never the
    // earlier record in full (BRIEF-ROUND2 D2)
    let previous = null;
    if (answer.previous && typeof answer.previous === "object") {
      const read = readCertificate(answer.previous);
      if (read?.docId && read.docId === certificate.previousDocId) {
        previous = Object.freeze({ docId: read.docId, status: read.status, signerName: read.signerName, createdAt: read.createdAt, previousMatches: answer.previous.previousMatches === true });
      }
    }
    return { status: STATUS.MATCH, cause: null, certificate, previous };
  }
  // without a match only the ID and whether its signing was ever completed: nothing printed on the page is
  // confirmed, so nothing of it is shown as a fact
  const status = certificate?.status || null;
  return { status: STATUS.MISMATCH, cause: null, certificate: Object.freeze({ docId, status }), previous: null };
}

/** The code of an EsignApiError (signing/esign/esignApi.js) as the cause of "could not be made". */
export function causeOf(error) {
  switch (error?.code) {
    case "ESIGN_API_SIGNED_OUT":
      return "signed-out";
    case "ESIGN_API_OFFLINE":
      return "offline";
    case "ESIGN_API_RATE_LIMITED":
      return "rate-limited";
    case "ESIGN_API_REFUSED":
      return "refused";
    case "ESIGN_API_SERVER":
      return "server";
    default:
      return "unknown";
  }
}

const isCancellation = (error) => error?.name === "AbortError" || error?.code === "CANCELLED";

/** Did the look find something the engine must read: an ID, or the name with a value the look cannot read? */
function hasCandidate(look) {
  if (Array.isArray(look)) return look.length > 0;
  if (!look || typeof look !== "object") return false;
  return (Array.isArray(look.ids) && look.ids.length > 0) || look.named === true;
}

// --- the verifier ---------------------------------------------------------------------------------------------

const defaultIdle = (callback) => {
  if (typeof requestIdleCallback === "function") {
    const handle = requestIdleCallback(() => callback(), { timeout: 3000 });
    return () => cancelIdleCallback(handle);
  }
  const timer = setTimeout(callback, 300);
  return () => clearTimeout(timer);
};

/**
 * @param {{ load: () => Promise<{ api, sha256, readMarker }>, idle?: (callback) => () => void, signedIn?: boolean }} options
 */
export function createEsignVerifier(options = {}) {
  if (typeof options.load !== "function") throw new TypeError("createEsignVerifier: load is required");
  const idle = typeof options.idle === "function" ? options.idle : defaultIdle;
  const scan = typeof options.scan === "function" ? options.scan : findEsignMarkers;
  let signedIn = options.signedIn !== false;
  const isSignedIn = () => signedIn;
  const listeners = new Set();
  let snapshot = IDLE_SNAPSHOT;
  // what belongs to the file of the snapshot and must never reach the snapshot of another file
  let session = null; // { token, sourceId, getBytes, controller, cancelIdle, running }
  let tokens = 0;
  let deps = null;

  const set = (patch) => {
    snapshot = Object.freeze({ ...snapshot, ...patch });
    for (const listener of [...listeners]) listener();
  };

  const loadDeps = async () => {
    if (deps) return deps;
    const loaded = await options.load();
    if (!loaded || !loaded.api || typeof loaded.api.lookupCertificate !== "function" || typeof loaded.sha256 !== "function" || typeof loaded.readMarker !== "function") {
      throw new TypeError("createEsignVerifier: load() must give { api, sha256, readMarker }");
    }
    deps = loaded;
    return deps;
  };

  const stop = () => {
    if (!session) return;
    session.cancelIdle?.();
    session.controller?.abort();
    session = null;
  };

  /** The fingerprint and the lookup; the marker is known. */
  const check = async (current) => {
    const live = () => session === current && !current.controller.signal.aborted;
    if (!isSignedIn()) {
      set({ status: STATUS.SIGNED_OUT, cause: null, certificate: null, previous: null });
      return;
    }
    current.running = true;
    set({ status: STATUS.CHECKING, cause: null, certificate: null, previous: null });
    try {
      const { api, sha256 } = await loadDeps();
      if (!live()) return;
      let hash = snapshot.sha256;
      if (!hash) {
        const bytes = current.getBytes();
        if (!bytes) {
          // the store no longer holds the file (it was closed meanwhile without telling us): nothing to show
          stop();
          set(IDLE_SNAPSHOT);
          return;
        }
        hash = String(await sha256(bytes, { signal: current.controller.signal })).toLowerCase();
        if (!live()) return;
        if (!SHA256_HEX.test(hash)) throw new TypeError("sha256 did not give 64 hex characters");
        set({ sha256: hash });
      }
      const answer = await api.lookupCertificate(snapshot.docId, hash, { signal: current.controller.signal });
      if (!live()) return;
      set(readLookup(answer, snapshot.docId, hash));
    } catch (error) {
      if (!live()) return;
      if (isCancellation(error)) return;
      const cause = causeOf(error);
      if (cause === "signed-out") {
        // the server knows better than the page: the next sign-in checks again by itself
        signedIn = false;
        set({ status: STATUS.SIGNED_OUT, cause: null, certificate: null, previous: null });
      }
      else set({ status: STATUS.FAILED, cause, certificate: null, previous: null });
    } finally {
      if (session === current) current.running = false;
    }
  };

  /** In idle time: the marker of the file (the look without the PDF library first), then the check. */
  const start = async (current) => {
    current.cancelIdle = null;
    const live = () => session === current && !current.controller.signal.aborted;
    try {
      const bytes = current.getBytes();
      if (!bytes) {
        set({ status: STATUS.NONE });
        return;
      }
      // no candidate: no marker, and neither the engine nor the PDF library is loaded
      const look = await scan(bytes, { signal: current.controller.signal });
      if (!live()) return;
      if (!hasCandidate(look)) {
        set({ status: STATUS.NONE });
        return;
      }
      const { readMarker } = await loadDeps();
      if (!live()) return;
      // a copy: whatever the reader hands the bytes to may detach them, and these are the store's own
      const docId = await readMarker(bytes.slice());
      if (!live()) return;
      if (typeof docId !== "string" || !isDocumentId(docId)) {
        set({ status: STATUS.NONE });
        return;
      }
      set({ docId });
      await check(current);
    } catch (error) {
      if (!live() || isCancellation(error)) return;
      // a marker that cannot be read is no marker: the file says nothing about a certificate of signing
      if (!snapshot.docId) set({ status: STATUS.NONE });
      else set({ status: STATUS.FAILED, cause: "unknown" });
    }
  };

  /** "Try again": only after an answer that offers it, never while a check runs. */
  const retry = () => {
    const current = session;
    if (!current || current.running || !snapshot.docId || !RETRYABLE.includes(snapshot.status)) return false;
    check(current);
    return true;
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /**
     * @param {{ sourceId: string, getBytes: () => Uint8Array | null, pristine: boolean }} file
     *   pristine: the working document is exactly this file (model/selectors.js pristineSourceId)
     */
    documentOpened({ sourceId, getBytes, pristine } = {}) {
      if (typeof sourceId !== "string" || !sourceId || typeof getBytes !== "function") return;
      // a file added to a document that was opened before: the check of that document stays (and the section
      // says that the document was changed since)
      if (!pristine) {
        if (!session) set(IDLE_SNAPSHOT);
        return;
      }
      stop();
      tokens += 1;
      const current = { token: tokens, sourceId, getBytes, controller: new AbortController(), cancelIdle: null, running: false };
      session = current;
      snapshot = IDLE_SNAPSHOT;
      set({ sourceId, status: STATUS.READING });
      current.cancelIdle = idle(() => {
        if (session === current) start(current);
      });
    },

    retry,

    /** The signed-in account changed: after a sign-in, an answer "signed out" is checked again by itself. */
    accountChanged(nowSignedIn) {
      const was = signedIn;
      signedIn = Boolean(nowSignedIn);
      if (signedIn && !was && snapshot.status === STATUS.SIGNED_OUT) return retry();
      return false;
    },

    documentClosed() {
      stop();
      if (snapshot !== IDLE_SNAPSHOT) set(IDLE_SNAPSHOT);
    }
  };
}

// --- what the section derives from the document -----------------------------------------------------------------

/** true while the file of the check is still part of the working document. */
export function fileInUse(documentState, sourceId) {
  if (!sourceId || !documentState) return false;
  return sourcesInUse(documentState).some((source) => source.id === sourceId);
}

/** true when the working document is no longer exactly the file that was opened (pages, order, objects). */
export function changedSinceOpened(documentState, sourceId) {
  if (!sourceId || !documentState) return false;
  return pristineSourceId(documentState) !== sourceId;
}

// (round 1's cheap look, mayCarryMarker, went in round 2: it said yes to every file with object streams, most PDFs
// of today, and so loaded the PDF library for them. The verifier and the e-sign flow both use docId.js
// findEsignMarkers, with the same idea of a candidate: an ID read, or the name with a value the look cannot read.)
