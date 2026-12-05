// The HTTP client of "E-sign" (Ký điện tử): the four calls of the certificate-of-signing service of the backend
// (BRIEF-ESIGN section 4). It is the ONLY module of the feature that talks to the server; everything that needs
// the server takes the api object as a parameter, so that tests pass a fake.
//
//   createEsignApi(http)   http = the axios instance of src/api/api.js (base URL ".../api", the x-api-key and the
//                          Bearer token of the signed-in account are added by its interceptors). Returns
//     createCertificate(payload, { signal }?)                               -> certificate
//         POST /pdf-sign/certificates  { signerName, originalSha256, pageCount, method, page, locale, consent: true,
//                                        previousDocId?, previousSha256? }
//         (BRIEF-ROUND2 D3: the server refuses a body without `consent: true` with 400 PDF_SIGN_INVALID, field
//         "consent"; the flow sends it, the payload is passed on as given; the answer carries consentAt)
//     completeCertificate(docId, { signedSha256, signedPages, signedBytes }, { signal }?)   -> certificate
//         POST /pdf-sign/certificates/:docId/complete
//     lookupCertificate(docId, sha256, { signal }?)  -> { found, matches, certificate, previous }
//         GET  /pdf-sign/certificates/:docId?sha256=<64 hex>   (a signed-in account)
//     verifyPublic(docId, sha256, { signal }?)       -> { found, matches, certificate }
//         POST /public/pdf-sign/verify { docId, sha256 }        (no account needed)
//   getEsignApi()          the api of the application (src/api/api.js, loaded on first use: that module reads
//                          the build's environment and cannot be loaded under node --test)
//
// Every call rejects with an EsignApiError { code, status, serverCode, field, aborted }:
//   ESIGN_API_OFFLINE        no answer at all (no network, the server is down, a timeout; also a request that the
//                            caller aborted: aborted = true)
//   ESIGN_API_SIGNED_OUT     401: the session ended (the interceptor of api.js also tells the application)
//   ESIGN_API_REFUSED        400 / 403 / 404 / 409 and other 4xx: the server answered and said no (serverCode =
//                            its own code, e.g. PDF_SIGN_INVALID, PDF_SIGN_NOT_FOUND, PDF_SIGN_ALREADY_COMPLETED)
//   ESIGN_API_RATE_LIMITED   429
//   ESIGN_API_SERVER         5xx, or an answer that is not the shape of the contract (also a lookup whose found /
//                            matches are not booleans: never read as "not found")
// Nothing of the document is ever sent: only its SHA-256 and counts.

export const ESIGN_API_CODES = Object.freeze(["ESIGN_API_OFFLINE", "ESIGN_API_SIGNED_OUT", "ESIGN_API_REFUSED", "ESIGN_API_RATE_LIMITED", "ESIGN_API_SERVER"]);

const SHA256_HEX = /^[0-9a-f]{64}$/;

export class EsignApiError extends Error {
  /**
   * @param {string} code      one of ESIGN_API_CODES
   * @param {{ status?: number, serverCode?: string | null, field?: string | null, aborted?: boolean, cause?: unknown }} [details]
   */
  constructor(code, { status = 0, serverCode = null, field = null, aborted = false, cause } = {}) {
    super(`e-sign api: ${code}${status ? ` (HTTP ${status})` : ""}${serverCode ? ` ${serverCode}` : ""}`, cause === undefined ? undefined : { cause });
    this.name = "EsignApiError";
    this.code = code;
    this.status = status;
    this.serverCode = serverCode;
    this.field = field;
    this.aborted = aborted;
  }
}

export const isEsignApiError = (value) => value instanceof EsignApiError || (Boolean(value) && value.name === "EsignApiError" && ESIGN_API_CODES.includes(value.code));

/** The EsignApiError for whatever the http client threw (an axios error, or anything else). */
export function apiErrorOf(error) {
  if (isEsignApiError(error)) return error;
  const response = error?.response;
  const aborted = error?.code === "ERR_CANCELED" || error?.name === "CanceledError" || error?.name === "AbortError";
  if (!response || !Number.isInteger(response.status) || response.status === 0) return new EsignApiError("ESIGN_API_OFFLINE", { aborted, cause: error });
  const { status } = response;
  const body = response.data && typeof response.data === "object" ? response.data : {};
  const details = { status, serverCode: typeof body.code === "string" ? body.code : null, field: typeof body.field === "string" ? body.field : null, cause: error };
  if (status === 401) return new EsignApiError("ESIGN_API_SIGNED_OUT", details);
  if (status === 429) return new EsignApiError("ESIGN_API_RATE_LIMITED", details);
  if (status >= 400 && status < 500) return new EsignApiError("ESIGN_API_REFUSED", details);
  return new EsignApiError("ESIGN_API_SERVER", details);
}

/** A certificate object of the contract (only what every caller relies on is checked). */
function certificateOf(body) {
  const certificate = body?.certificate;
  if (!certificate || typeof certificate !== "object" || typeof certificate.docId !== "string" || !certificate.docId) throw new EsignApiError("ESIGN_API_SERVER", { status: 200 });
  return certificate;
}

function answerOf(response) {
  const body = response?.data;
  if (!body || typeof body !== "object" || body.success === false) throw new EsignApiError("ESIGN_API_SERVER", { status: response?.status || 200 });
  return body;
}

/** found / matches of a lookup: booleans of the contract, else the answer is not the contract's shape. */
function lookupOf(body) {
  if (typeof body.found !== "boolean" || (body.found && typeof body.matches !== "boolean")) throw new EsignApiError("ESIGN_API_SERVER", { status: 200 });
  return { found: body.found, matches: body.found && body.matches, certificate: body.certificate ?? null };
}

const idPath = (docId) => encodeURIComponent(String(docId ?? "").trim());
const requestOptions = (options) => (options?.signal ? { signal: options.signal } : {});

/**
 * @param {{ get: Function, post: Function }} http   the axios instance of src/api/api.js (or a stand-in)
 */
export function createEsignApi(http) {
  if (!http || typeof http.get !== "function" || typeof http.post !== "function") throw new TypeError("createEsignApi needs an http client with get and post");
  const call = async (run) => {
    let response;
    try {
      response = await run();
    } catch (error) {
      throw apiErrorOf(error);
    }
    return answerOf(response);
  };
  return Object.freeze({
    async createCertificate(payload, options) {
      const body = await call(() => http.post("/pdf-sign/certificates", payload, requestOptions(options)));
      return certificateOf(body);
    },
    async completeCertificate(docId, { signedSha256, signedPages, signedBytes } = {}, options) {
      const body = await call(() => http.post(`/pdf-sign/certificates/${idPath(docId)}/complete`, { signedSha256, signedPages, signedBytes }, requestOptions(options)));
      return certificateOf(body);
    },
    async lookupCertificate(docId, sha256, options) {
      const hash = String(sha256 ?? "").toLowerCase();
      const body = await call(() => http.get(`/pdf-sign/certificates/${idPath(docId)}`, { ...requestOptions(options), params: SHA256_HEX.test(hash) ? { sha256: hash } : {} }));
      return { ...lookupOf(body), previous: body.previous ?? null };
    },
    async verifyPublic(docId, sha256, options) {
      const body = await call(() => http.post("/public/pdf-sign/verify", { docId: String(docId ?? "").trim(), sha256: String(sha256 ?? "").toLowerCase() }, requestOptions(options)));
      return lookupOf(body);
    }
  });
}

let applicationApi = null;

/** The api of the application: src/api/api.js, loaded on first use (the promise is kept; a failed load is tried again). */
export function getEsignApi() {
  if (!applicationApi) {
    applicationApi = import("../../../../api/api.js").then(
      (module) => createEsignApi(module.default),
      (error) => {
        applicationApi = null;
        throw error;
      }
    );
  }
  return applicationApi;
}
