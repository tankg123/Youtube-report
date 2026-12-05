// The HTTP client of "E-sign" (signing/esign/esignApi.js, BRIEF-ESIGN 3.2 and 4): the four calls with their
// paths and bodies on a stand-in of the axios instance, and every failure mapped to one EsignApiError code.
// Nothing of the document is sent: only hashes and counts.
import test from "node:test";
import assert from "node:assert/strict";
import { ESIGN_API_CODES, EsignApiError, apiErrorOf, createEsignApi, isEsignApiError } from "../src/pages/pdfEditor/signing/esign/esignApi.js";

const DOC_ID = "DOC-7K2QF-9XW3M-H4T8B-2NZ6D";
const HASH = "a".repeat(64);
const certificate = (extra = {}) => ({ docId: DOC_ID, status: "pending", signerName: "Nguyễn Văn An", createdAt: "2026-12-02T07:03:05.000Z", ...extra });

/** An axios stand-in: answers from `plan` (a function of method, url, body, config) and records the calls. */
function fakeHttp(plan) {
  const calls = [];
  const run = async (method, url, body, config) => {
    calls.push({ method, url, body, config });
    return plan(method, url, body, config);
  };
  return {
    calls,
    get: (url, config) => run("get", url, undefined, config),
    post: (url, body, config) => run("post", url, body, config)
  };
}

/** An axios error with a response (or none: the network). */
const httpError = (status, data = {}) => Object.assign(new Error(`Request failed with status code ${status}`), { isAxiosError: true, response: status ? { status, data } : undefined });

test("createCertificate posts the payload to /pdf-sign/certificates and answers the certificate", async () => {
  const http = fakeHttp(() => ({ status: 201, data: { success: true, certificate: certificate() } }));
  const api = createEsignApi(http);
  const payload = { signerName: "Nguyễn Văn An", originalSha256: HASH, pageCount: 2, method: "type", page: 1, locale: "vi" };
  const controller = new AbortController();
  const answer = await api.createCertificate(payload, { signal: controller.signal });
  assert.equal(answer.docId, DOC_ID);
  assert.equal(http.calls.length, 1);
  assert.equal(http.calls[0].method, "post");
  assert.equal(http.calls[0].url, "/pdf-sign/certificates");
  assert.deepEqual(http.calls[0].body, payload);
  assert.equal(http.calls[0].config.signal, controller.signal, "the flow can cancel the request");
});

test("completeCertificate posts the hash and the counts of the signed file to /pdf-sign/certificates/:docId/complete", async () => {
  const http = fakeHttp(() => ({ status: 200, data: { success: true, certificate: certificate({ status: "completed", signedSha256: HASH }) } }));
  const api = createEsignApi(http);
  const answer = await api.completeCertificate(DOC_ID, { signedSha256: HASH, signedPages: 3, signedBytes: 12345, extra: "dropped" });
  assert.equal(answer.status, "completed");
  assert.equal(http.calls[0].url, `/pdf-sign/certificates/${DOC_ID}/complete`);
  assert.deepEqual(http.calls[0].body, { signedSha256: HASH, signedPages: 3, signedBytes: 12345 }, "exactly the three facts");
  // an ID is a path segment, never a path
  await api.completeCertificate("../x?y", { signedSha256: HASH, signedPages: 1, signedBytes: 1 });
  assert.equal(http.calls[1].url, "/pdf-sign/certificates/..%2Fx%3Fy/complete");
});

test("lookupCertificate asks GET /pdf-sign/certificates/:docId?sha256= and verifyPublic posts to /public/pdf-sign/verify", async () => {
  const http = fakeHttp((method) => ({ status: 200, data: method === "get" ? { success: true, found: true, matches: true, certificate: certificate(), previous: null } : { success: true, found: true, matches: false, certificate: { docId: DOC_ID, status: "completed" } } }));
  const api = createEsignApi(http);
  assert.deepEqual(await api.lookupCertificate(DOC_ID, HASH.toUpperCase()), { found: true, matches: true, certificate: certificate(), previous: null });
  assert.equal(http.calls[0].method, "get");
  assert.equal(http.calls[0].url, `/pdf-sign/certificates/${DOC_ID}`);
  assert.deepEqual(http.calls[0].config.params, { sha256: HASH }, "lower-case hex");
  assert.deepEqual(await api.verifyPublic(` ${DOC_ID} `, HASH), { found: true, matches: false, certificate: { docId: DOC_ID, status: "completed" } });
  assert.equal(http.calls[1].url, "/public/pdf-sign/verify");
  assert.deepEqual(http.calls[1].body, { docId: DOC_ID, sha256: HASH });
  // an unknown ID is an answer, not an error
  const unknown = createEsignApi(fakeHttp(() => ({ status: 200, data: { success: true, found: false } })));
  assert.deepEqual(await unknown.lookupCertificate(DOC_ID, HASH), { found: false, matches: false, certificate: null, previous: null });
});

test("a lookup answer whose found / matches are not booleans is ESIGN_API_SERVER, never 'not found' (integration)", async () => {
  for (const data of [{ success: true }, { success: true, found: "yes", matches: true }, { success: true, found: 1 }, { success: true, found: true }, { success: true, found: true, matches: "true" }]) {
    const api = createEsignApi(fakeHttp(() => ({ status: 200, data })));
    await assert.rejects(api.lookupCertificate(DOC_ID, HASH), (error) => isEsignApiError(error) && error.code === "ESIGN_API_SERVER", JSON.stringify(data));
    await assert.rejects(api.verifyPublic(DOC_ID, HASH), (error) => isEsignApiError(error) && error.code === "ESIGN_API_SERVER", JSON.stringify(data));
  }
  // found: false needs no matches
  const api = createEsignApi(fakeHttp(() => ({ status: 200, data: { success: true, found: false, matches: false, certificate: null } })));
  assert.deepEqual(await api.verifyPublic(DOC_ID, HASH), { found: false, matches: false, certificate: null });
});

for (const [status, code, data] of [
  [0, "ESIGN_API_OFFLINE", null],
  [401, "ESIGN_API_SIGNED_OUT", { success: false, code: "AUTH_EXPIRED" }],
  [400, "ESIGN_API_REFUSED", { success: false, code: "PDF_SIGN_INVALID", field: "signerName" }],
  [403, "ESIGN_API_REFUSED", { success: false, message: "read only" }],
  [404, "ESIGN_API_REFUSED", { success: false, code: "PDF_SIGN_NOT_FOUND" }],
  [409, "ESIGN_API_REFUSED", { success: false, code: "PDF_SIGN_ALREADY_COMPLETED" }],
  [429, "ESIGN_API_RATE_LIMITED", { success: false, code: "PDF_SIGN_RATE_LIMITED" }],
  [500, "ESIGN_API_SERVER", { success: false }],
  [502, "ESIGN_API_SERVER", "<html>Bad gateway</html>"]
]) {
  test(`HTTP ${status || "without an answer"} -> ${code}`, async () => {
    const api = createEsignApi(fakeHttp(() => Promise.reject(httpError(status, data))));
    for (const call of [() => api.createCertificate({}), () => api.completeCertificate(DOC_ID, {}), () => api.lookupCertificate(DOC_ID, HASH), () => api.verifyPublic(DOC_ID, HASH)]) {
      await assert.rejects(call(), (error) => {
        assert.ok(error instanceof EsignApiError);
        assert.ok(isEsignApiError(error));
        assert.equal(error.code, code);
        assert.equal(error.status, status);
        if (data && typeof data === "object" && data.code) assert.equal(error.serverCode, data.code);
        if (data && typeof data === "object" && data.field) assert.equal(error.field, data.field);
        return true;
      });
    }
  });
}

test("a timeout, a cancelled request and an answer that is not the contract's shape", async () => {
  const timeout = Object.assign(new Error("timeout of 15000ms exceeded"), { code: "ECONNABORTED" });
  assert.equal(apiErrorOf(timeout).code, "ESIGN_API_OFFLINE");
  const cancelled = Object.assign(new Error("canceled"), { code: "ERR_CANCELED", name: "CanceledError" });
  assert.equal(apiErrorOf(cancelled).code, "ESIGN_API_OFFLINE");
  assert.equal(apiErrorOf(cancelled).aborted, true);
  assert.equal(apiErrorOf(new TypeError("boom")).code, "ESIGN_API_OFFLINE");
  // 2xx that is not the contract: no certificate, success false, no body
  for (const data of [{ success: true }, { success: true, certificate: { status: "pending" } }, { success: false, certificate: certificate() }, null, "ok"]) {
    const api = createEsignApi(fakeHttp(() => ({ status: 200, data })));
    await assert.rejects(api.createCertificate({}), (error) => error.code === "ESIGN_API_SERVER");
  }
  assert.deepEqual([...ESIGN_API_CODES].sort(), ["ESIGN_API_OFFLINE", "ESIGN_API_RATE_LIMITED", "ESIGN_API_REFUSED", "ESIGN_API_SERVER", "ESIGN_API_SIGNED_OUT"]);
  assert.throws(() => createEsignApi(null), TypeError);
});
