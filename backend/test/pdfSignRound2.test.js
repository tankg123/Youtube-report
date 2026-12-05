// E-sign of the PDF editor, round 2 (BRIEF-ROUND2, the coordinator's decisions), over HTTP against an in-memory
// database (the pattern of pdfSign.test.js: the database module is swapped through the require cache and the app
// mounts the middlewares in the order of server.js):
//   D1  the recorded IP address and the public limit follow only what the operator declared; ip_source is stored
//       for audit and never returned
//   D2  a lookup and a public verification answer with the public form of a certificate (15 keys), `previous` is
//       never the earlier record in full; create and complete answer the signer with the full record (21 keys)
//   D3  the consent is part of the record: `consent: true` (exactly) or 400 field consent; consent_at = created_at
//   D9.1 no verifyUrl when the address would be longer than 256 characters (the engine prints at most 256)
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const Database = require("better-sqlite3");
const express = require("express");
const jwt = require("jsonwebtoken");

const db = new Database(":memory:");
const schema = fs.readFileSync(path.join(__dirname, "../src/config/database.js"), "utf8");
db.exec(schema.match(/CREATE TABLE IF NOT EXISTS users \([\s\S]*?\n\s*\);/)[0]);
function substitute(modulePath, exports) {
  const filename = require.resolve(modulePath);
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}
substitute("../src/config/database", db);

process.env.JWT_SECRET = "test-only";
process.env.BACKEND_API_KEY = "internal-test-only";
const PDF_SIGN_ENV = ["PDF_SIGN_ID_PREFIX", "PDF_SIGN_VERIFY_URL", "PDF_SIGN_CLIENT_IP_HEADER", "PDF_SIGN_TRUSTED_PROXY", "FRONTEND_URL"];
function setEnv(values = {}) {
  for (const name of PDF_SIGN_ENV) delete process.env[name];
  Object.assign(process.env, values);
}
setEnv();

const service = require("../src/services/pdfSignService");
const app = express();
app.use(express.json({ limit: "25mb" }));
app.use("/api", require("../src/middlewares/apiKeyMiddleware"));
app.use("/api/public", require("../src/routes/pdfSignPublicRoutes"));
app.use("/api/pdf-sign", require("../src/routes/pdfSignRoutes"));
app.use((req, res) => res.status(404).json({ success: false, message: "API endpoint not found" }));

const SIGNER = 1, OTHER = 2, LINH = 3, MAL = 4;
const KEY = process.env.BACKEND_API_KEY;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0 Safari/537.36 internal-build-7781 corp-device-id=ABC123";
let server, base;

test.before(async () => {
  db.prepare(`INSERT INTO users(id, full_name, email, password, role, status, email_verified, email_verified_at) VALUES
    (1, 'Signer Person', 'signer@example.org', 'x', 'user', 'active', 1, '2026-11-01 10:00:00'),
    (2, 'Other Person', 'other@example.org', 'x', 'user', 'active', 1, '2026-11-01 10:00:00'),
    (3, 'Linh Signer', 'linh@example.test', 'x', 'user', 'active', 1, '2026-11-01 10:00:00'),
    (4, 'Mallory', 'mal@example.test', 'x', 'read only', 'active', 1, '2026-11-01 10:00:00')`).run();
  server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  base = "http://127.0.0.1:" + server.address().port;
});
test.after(async () => { await new Promise((resolve) => server.close(resolve)); db.close(); setEnv(); });
test.beforeEach(() => { service.resetPublicLimiter(); setEnv(); });

async function call(url, { method = "GET", user, body, headers = {} } = {}) {
  const all = { "content-type": "application/json", "user-agent": UA, "x-api-key": KEY, ...headers };
  if (user) all.authorization = "Bearer " + jwt.sign({ id: user }, process.env.JWT_SECRET);
  const res = await fetch(base + url, { method, headers: all, body: method === "GET" || body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text, headers: res.headers };
}
let counter = 0;
const uniqueHash = () => (counter += 1).toString(16).padStart(64, "0");
const createBody = (overrides = {}) => ({ signerName: "Người Ký", originalSha256: uniqueHash(), pageCount: 3, method: "type", page: 1, locale: "vi", consent: true, ...overrides });
const create = (user, overrides, headers) => call("/api/pdf-sign/certificates", { method: "POST", user, body: createBody(overrides), headers });
const complete = (user, docId, signedSha256) => call(`/api/pdf-sign/certificates/${docId}/complete`, { method: "POST", user, body: { signedSha256, signedPages: 4, signedBytes: 1234 } });
const lookup = (user, docId, sha256) => call(`/api/pdf-sign/certificates/${docId}?sha256=${sha256}`, { user });
const verify = (docId, sha256, headers) => call("/api/public/pdf-sign/verify", { method: "POST", body: { docId, sha256 }, headers });
const rowOf = (docId) => db.prepare("SELECT * FROM pdf_sign_certificates WHERE doc_id = ?").get(docId);
const countRows = () => db.prepare("SELECT COUNT(*) AS n FROM pdf_sign_certificates").get().n;

async function signed(user = SIGNER, overrides = {}) {
  const made = await create(user, overrides);
  assert.equal(made.status, 201, made.text);
  const signedSha256 = uniqueHash();
  const done = await complete(user, made.json.certificate.docId, signedSha256);
  assert.equal(done.status, 200, done.text);
  return done.json.certificate;
}

// --- the exact key lists (BRIEF-ROUND2, "The contract between the parts after this round") ---------------------
const FULL_KEYS = ["docId", "status", "signerName", "signerEmail", "emailVerified", "ip", "userAgent", "method", "page", "pageCount", "locale",
  "originalSha256", "signedSha256", "signedPages", "signedBytes", "previousDocId", "previousSha256", "createdAt", "completedAt", "consentAt",
  "verifyUrl"];
const PUBLIC_KEYS = ["docId", "status", "signerName", "signerEmail", "emailVerified", "ip", "method", "page", "pageCount", "previousDocId",
  "createdAt", "completedAt", "consentAt", "signedSha256", "verifyUrl"];
const NOT_PUBLIC = ["userAgent", "originalSha256", "previousSha256", "signedPages", "signedBytes", "locale", "user_id", "userId", "forwarded_for",
  "forwardedFor", "ip_source", "ipSource"];
const sorted = (keys) => [...keys].sort();
const keysOf = (object) => Object.keys(object).sort();

test("D2: the key lists of every answer of every endpoint (match, no match, unknown)", async () => {
  assert.equal(FULL_KEYS.length, 21);
  assert.equal(PUBLIC_KEYS.length, 15);
  // create and complete answer the signer about the signer's own record: the full object plus consentAt
  const made = await create(SIGNER);
  assert.equal(made.status, 201, made.text);
  assert.deepEqual(keysOf(made.json), ["certificate", "success"]);
  assert.deepEqual(keysOf(made.json.certificate), sorted(FULL_KEYS));
  const docId = made.json.certificate.docId;
  const signedSha256 = uniqueHash();
  const done = await complete(SIGNER, docId, signedSha256);
  assert.deepEqual(keysOf(done.json), ["certificate", "success"]);
  assert.deepEqual(keysOf(done.json.certificate), sorted(FULL_KEYS));
  const again = await complete(SIGNER, docId, signedSha256);
  assert.deepEqual([again.status, keysOf(again.json.certificate)], [200, sorted(FULL_KEYS)], "the idempotent completion");
  const full = done.json.certificate;

  // signed-in lookup
  const match = await lookup(OTHER, docId, signedSha256);
  assert.deepEqual(keysOf(match.json), ["certificate", "found", "matches", "previous", "success"]);
  assert.deepEqual(Object.keys(match.json.certificate), PUBLIC_KEYS, "the public form, in the order of the brief");
  assert.deepEqual([match.json.found, match.json.matches, match.json.previous], [true, true, null]);
  for (const key of PUBLIC_KEYS) assert.deepEqual(match.json.certificate[key], full[key], key);
  const miss = await lookup(OTHER, docId, uniqueHash());
  assert.deepEqual(keysOf(miss.json), ["certificate", "found", "matches", "previous", "success"]);
  assert.deepEqual(keysOf(miss.json.certificate), ["createdAt", "docId", "signerName", "status"]);
  assert.deepEqual([miss.json.found, miss.json.matches, miss.json.previous], [true, false, null]);
  const unknown = await lookup(OTHER, "DOC-00000-00000-00000-00000", signedSha256);
  assert.deepEqual(unknown.json, { success: true, found: false, matches: false, certificate: null, previous: null });

  // public verification
  const publicMatch = await verify(docId, signedSha256);
  assert.deepEqual(keysOf(publicMatch.json), ["certificate", "found", "matches", "success"]);
  assert.deepEqual(Object.keys(publicMatch.json.certificate), PUBLIC_KEYS);
  assert.deepEqual(publicMatch.json.certificate, match.json.certificate, "both verification answers come from one public form");
  const publicMiss = await verify(docId, uniqueHash());
  assert.deepEqual(publicMiss.json, { success: true, found: true, matches: false, certificate: { docId, status: "completed" } });
  const publicUnknown = await verify("DOC-00000-00000-00000-00000", signedSha256);
  assert.deepEqual(publicUnknown.json, { success: true, found: false, matches: false, certificate: null });

  // what the public form leaves out appears nowhere in a verification answer
  for (const answer of [match, publicMatch]) {
    for (const key of NOT_PUBLIC) assert.equal(answer.text.includes(`"${key}"`), false, key);
    for (const secret of [UA, full.originalSha256, "internal-build-7781"]) assert.equal(answer.text.includes(secret), false, secret);
  }

  // errors: { success, code, message } and field for PDF_SIGN_INVALID
  const invalid = await create(SIGNER, { consent: false });
  assert.deepEqual(keysOf(invalid.json), ["code", "field", "message", "success"]);
  const notFound = await complete(OTHER, docId, uniqueHash());
  assert.deepEqual(keysOf(notFound.json), ["code", "message", "success"]);
});

test("D2: previous is never the earlier record in full: { docId, status, signerName, createdAt, previousMatches }", async () => {
  const first = await signed(OTHER, { signerName: "First Signer" });
  // the chain holds (the earlier file is exactly the file e-signed with that ID)
  const holds = await signed(SIGNER, { originalSha256: first.signedSha256, previousDocId: first.docId, previousSha256: first.signedSha256 });
  const holdsAnswer = await lookup(SIGNER, holds.docId, holds.signedSha256);
  assert.equal(holdsAnswer.json.matches, true);
  assert.deepEqual(holdsAnswer.json.previous, { docId: first.docId, status: "completed", signerName: "First Signer", createdAt: first.createdAt, previousMatches: true });
  // the chain does not hold
  const broken = await signed(SIGNER, { previousDocId: first.docId, previousSha256: uniqueHash() });
  const brokenAnswer = await lookup(SIGNER, broken.docId, broken.signedSha256);
  assert.deepEqual(brokenAnswer.json.previous, { docId: first.docId, status: "completed", signerName: "First Signer", createdAt: first.createdAt, previousMatches: false });
  // a followed certificate of another server
  const elsewhere = await signed(SIGNER, { previousDocId: "ABC-00000-00000-00000-00000" });
  assert.equal((await lookup(SIGNER, elsewhere.docId, elsewhere.signedSha256)).json.previous, null);
  // the earlier signer's email, the hashes of the earlier record (previousSha256 is the key to it) and the raw user
  // agent are in neither answer
  for (const answer of [holdsAnswer, brokenAnswer]) {
    for (const secret of ["other@example.org", first.signedSha256, first.originalSha256, UA]) assert.equal(answer.text.includes(secret), false, secret);
  }
});

test("D2: the earlier signer's record cannot be reached any more the way probe-chain.mjs reached it", async () => {
  // review-security/scenario-sec.mjs step 6 + probe-chain.mjs: Linh e-signs; Mal makes a record that claims to follow
  // Linh's certificate (previousSha256 = the hash of Linh's signed file) and completes it with an unrelated document.
  const linh = await signed(LINH, { signerName: "Linh Signer" });
  const malMade = await create(MAL, { signerName: "Mal", previousDocId: linh.docId, previousSha256: linh.signedSha256 });
  assert.equal(malMade.status, 201, malMade.text);
  const later = uniqueHash();
  assert.equal((await complete(MAL, malMade.json.certificate.docId, later)).status, 200);

  // a visitor without an account who holds only the later file
  const first = await verify(malMade.json.certificate.docId, later);
  assert.equal(first.json.matches, true);
  assert.deepEqual(Object.keys(first.json.certificate), PUBLIC_KEYS);
  assert.equal(first.json.certificate.previousDocId, linh.docId, "the ID it follows is printed on the file anyway");
  assert.equal("previousSha256" in first.json.certificate, false);
  assert.equal(first.text.includes(linh.signedSha256), false, "the key to Linh's record is not in the answer");
  // every hash the answer holds, tried against Linh's ID: none unlocks it
  const hashes = [...new Set(first.text.match(/[0-9a-f]{64}/g) || [])];
  assert.deepEqual(hashes, [later]);
  for (const candidate of hashes) {
    const earlier = await verify(linh.docId, candidate);
    assert.deepEqual(earlier.json, { success: true, found: true, matches: false, certificate: { docId: linh.docId, status: "completed" } });
  }
  // the signed-in lookup of the later file: Linh's name only, never her email or address or file hash
  const signedIn = await lookup(OTHER, malMade.json.certificate.docId, later);
  assert.deepEqual(signedIn.json.previous, { docId: linh.docId, status: "completed", signerName: "Linh Signer", createdAt: linh.createdAt, previousMatches: true });
  for (const secret of ["linh@example.test", linh.signedSha256, linh.originalSha256, UA]) assert.equal(signedIn.text.includes(secret), false, secret);
  // whoever holds Linh's own file looks it up with that file
  const withFile = await verify(linh.docId, linh.signedSha256);
  assert.deepEqual([withFile.json.matches, withFile.json.certificate.signerEmail], [true, "linh@example.test"]);
});

test("D3: consent missing, false, \"true\", 1 (and any other value but true) is refused with field consent, nothing stored", async () => {
  const before = countRows();
  const cases = [{ consent: undefined }, { consent: false }, { consent: "true" }, { consent: 1 }, { consent: null }, { consent: "yes" },
    { consent: {} }, { consent: [true] }, { consent: 0 }, { consent: "" }];
  for (const overrides of cases) {
    const res = await create(SIGNER, overrides);
    assert.equal(res.status, 400, JSON.stringify(overrides) + " " + res.text);
    assert.deepEqual([res.json.success, res.json.code, res.json.field], [false, "PDF_SIGN_INVALID", "consent"], JSON.stringify(overrides));
    assert.equal(typeof res.json.message, "string");
  }
  const { consent: _omitted, ...withoutConsent } = createBody();
  const missing = await call("/api/pdf-sign/certificates", { method: "POST", user: SIGNER, body: withoutConsent });
  assert.deepEqual([missing.status, missing.json.field], [400, "consent"]);
  assert.equal(countRows(), before, "nothing stored");
});

test("D3: consent_at is the server's time of the creation, returned as consentAt by every answer", async () => {
  const made = await create(SIGNER);
  assert.equal(made.status, 201, made.text);
  const certificate = made.json.certificate;
  assert.match(certificate.consentAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.equal(certificate.consentAt, certificate.createdAt, "the same instant as created_at");
  const row = rowOf(certificate.docId);
  assert.deepEqual([row.consent_at, row.created_at], [certificate.createdAt, certificate.createdAt]);
  const signedSha256 = uniqueHash();
  const done = await complete(SIGNER, certificate.docId, signedSha256);
  assert.equal(done.json.certificate.consentAt, certificate.createdAt);
  assert.equal((await lookup(OTHER, certificate.docId, signedSha256)).json.certificate.consentAt, certificate.createdAt);
  assert.equal((await verify(certificate.docId, signedSha256)).json.certificate.consentAt, certificate.createdAt);
  // the client's own time is never taken
  const forged = await create(SIGNER, { consentAt: "2000-01-01T00:00:00.000Z", consent_at: "2000-01-01T00:00:00.000Z" });
  assert.equal(forged.json.certificate.consentAt, forged.json.certificate.createdAt);
});

test("D1: without a declared header the connection's address is recorded: forged X-Real-IP, X-Forwarded-For, Forwarded change nothing", async () => {
  for (const headers of [{}, { "x-real-ip": "8.8.8.8" }, { "x-forwarded-for": "6.6.6.6, 7.7.7.7" }, { forwarded: "for=9.9.9.9;proto=https" },
    { "cf-connecting-ip": "5.5.5.5" }, { "x-real-ip": "fe80::1%verified-by-notary" },
    { "x-real-ip": "8.8.8.8", "x-forwarded-for": "7.7.7.7", forwarded: "for=9.9.9.9", "cf-connecting-ip": "5.5.5.5" }]) {
    const res = await create(SIGNER, {}, headers);
    assert.equal(res.status, 201, res.text);
    assert.equal(res.json.certificate.ip, "127.0.0.1", JSON.stringify(headers));
    const row = rowOf(res.json.certificate.docId);
    assert.deepEqual([row.ip, row.ip_source, row.forwarded_for], ["127.0.0.1", "connection", headers["x-forwarded-for"] || null], JSON.stringify(headers));
  }
  // a trusted proxy alone declares no header
  setEnv({ PDF_SIGN_TRUSTED_PROXY: "any" });
  const trustedOnly = await create(SIGNER, {}, { "x-real-ip": "8.8.8.8" });
  assert.equal(trustedOnly.json.certificate.ip, "127.0.0.1");
});

test("D1: a declared header is believed from a loopback connection; ip_source is stored and never returned", async () => {
  setEnv({ PDF_SIGN_CLIENT_IP_HEADER: "X-Real-IP" });
  const believed = await create(SIGNER, {}, { "x-real-ip": "198.51.100.7", "x-forwarded-for": "6.6.6.6" });
  assert.equal(believed.json.certificate.ip, "198.51.100.7");
  assert.deepEqual([rowOf(believed.json.certificate.docId).ip_source, rowOf(believed.json.certificate.docId).forwarded_for], ["x-real-ip", "6.6.6.6"]);
  const garbage = await create(SIGNER, {}, { "x-real-ip": "garbage" });
  assert.deepEqual([garbage.json.certificate.ip, rowOf(garbage.json.certificate.docId).ip_source], ["127.0.0.1", "connection"]);
  // a loopback connection is not trusted when the operator named other proxies
  setEnv({ PDF_SIGN_CLIENT_IP_HEADER: "x-real-ip", PDF_SIGN_TRUSTED_PROXY: "10.0.0.2" });
  const notTrusted = await create(SIGNER, {}, { "x-real-ip": "198.51.100.8" });
  assert.deepEqual([notTrusted.json.certificate.ip, rowOf(notTrusted.json.certificate.docId).ip_source], ["127.0.0.1", "connection"]);
  // never returned: not by create, complete, lookup or the public verification
  setEnv({ PDF_SIGN_CLIENT_IP_HEADER: "x-real-ip" });
  const made = await create(SIGNER, {}, { "x-real-ip": "198.51.100.9" });
  const signedSha256 = uniqueHash();
  const answers = [made, await complete(SIGNER, made.json.certificate.docId, signedSha256), await lookup(OTHER, made.json.certificate.docId, signedSha256),
    await verify(made.json.certificate.docId, signedSha256)];
  for (const answer of answers) {
    assert.equal(answer.status < 300, true, answer.text);
    for (const key of ["ip_source", "ipSource", "source", "forwarded_for", "forwardedFor"]) assert.equal(answer.text.includes(`"${key}"`), false, key);
    assert.equal(answer.text.includes("x-real-ip"), false);
  }
});

test("D1: the public limit counts per address by the same rule: a header that was not declared cannot reset it", async () => {
  const target = await signed(SIGNER);
  const rotating = (index) => [{ "x-real-ip": `198.18.0.${index}` }, { "x-forwarded-for": `6.6.6.6, 198.19.0.${index}` },
    { forwarded: `for=198.20.0.${index}` }, { "cf-connecting-ip": `198.21.0.${index}` }][index % 4];
  for (let index = 0; index < 30; index += 1) {
    const res = await verify(target.docId, uniqueHash(), rotating(index));
    assert.equal(res.status, 200, `verification ${index + 1}`);
  }
  for (const headers of [{}, { "x-real-ip": "203.0.113.200" }, { "x-forwarded-for": "203.0.113.201" }, { forwarded: "for=203.0.113.202" }]) {
    const limited = await verify(target.docId, target.signedSha256, headers);
    assert.deepEqual([limited.status, limited.json.code], [429, "PDF_SIGN_RATE_LIMITED"], JSON.stringify(headers));
  }

  // declared (and from the trusted loopback proxy): per address in that header, and the other headers still change nothing
  service.resetPublicLimiter();
  setEnv({ PDF_SIGN_CLIENT_IP_HEADER: "x-real-ip" });
  for (let index = 0; index < 30; index += 1) {
    assert.equal((await verify(target.docId, uniqueHash(), { "x-real-ip": "203.0.113.9", "x-forwarded-for": `198.19.1.${index}` })).status, 200);
  }
  assert.equal((await verify(target.docId, target.signedSha256, { "x-real-ip": "203.0.113.9", "x-forwarded-for": "198.19.2.1" })).status, 429);
  assert.equal((await verify(target.docId, target.signedSha256, { "x-real-ip": "203.0.113.10" })).status, 200, "another declared address has its own budget");
});

test("round-2 review: behind a proxy that appends '<client>:<port>' (or writes Forwarded) the record and the limit follow the proxy's own entry, never the client's", async () => {
  // review-security/repro-xff-port.mjs: X-Forwarded-For declared as the README said for "a proxy that appends";
  // the proxy appends "<client>:<port>" (Azure Application Gateway, IIS ARR). A caller's own "6.6.6.6" was
  // recorded, printed and verified; the honest signer got 127.0.0.1; a rotating header never reached 429.
  setEnv({ PDF_SIGN_CLIENT_IP_HEADER: "x-forwarded-for" });
  const honest = await create(SIGNER, {}, { "x-forwarded-for": "192.168.1.179:54919" });
  assert.equal(honest.status, 201, honest.text);
  assert.equal(honest.json.certificate.ip, "192.168.1.179");
  assert.deepEqual([rowOf(honest.json.certificate.docId).ip, rowOf(honest.json.certificate.docId).ip_source], ["192.168.1.179", "x-forwarded-for"]);
  const forged = await create(SIGNER, {}, { "x-forwarded-for": "6.6.6.6, 192.168.1.179:54923" });
  assert.equal(forged.status, 201, forged.text);
  assert.equal(forged.json.certificate.ip, "192.168.1.179");
  const forgedRow = rowOf(forged.json.certificate.docId);
  assert.deepEqual([forgedRow.ip, forgedRow.ip_source, forgedRow.forwarded_for], ["192.168.1.179", "x-forwarded-for", "6.6.6.6, 192.168.1.179:54923"]);
  const squid = await create(SIGNER, {}, { "x-forwarded-for": "6.6.6.6, unknown" });
  assert.deepEqual([squid.json.certificate.ip, rowOf(squid.json.certificate.docId).ip_source], ["127.0.0.1", "connection"]);
  setEnv({ PDF_SIGN_CLIENT_IP_HEADER: "forwarded" });
  const rfc = await create(SIGNER, {}, { forwarded: "9.9.9.8, for=192.168.1.179" });
  assert.deepEqual([rfc.json.certificate.ip, rowOf(rfc.json.certificate.docId).ip_source], ["192.168.1.179", "forwarded"]);

  // the public limit: the client's part rotates, the proxy's own entry is the same device: the 31st call is 429
  setEnv({ PDF_SIGN_CLIENT_IP_HEADER: "x-forwarded-for" });
  service.resetPublicLimiter();
  const target = await signed(SIGNER);
  for (let index = 0; index < 30; index += 1) {
    const res = await verify(target.docId, uniqueHash(), { "x-forwarded-for": `198.51.100.${index + 1}, 192.168.1.179:${50000 + index}` });
    assert.equal(res.status, 200, `verification ${index + 1}`);
  }
  const limited = await verify(target.docId, target.signedSha256, { "x-forwarded-for": "198.51.100.200, 192.168.1.179:50999" });
  assert.deepEqual([limited.status, limited.json.code], [429, "PDF_SIGN_RATE_LIMITED"]);
  // a header whose proxy entry is no address counts as the connection (the proxy), which has its own budget
  const proxyItself = await verify(target.docId, target.signedSha256, { "x-forwarded-for": "198.51.100.201, unknown" });
  assert.equal(proxyItself.status, 200);
  // another device behind the same proxy has its own budget, and its public answer is the proxy's entry
  const other = await verify(honest.json.certificate.docId, "0".repeat(64), { "x-forwarded-for": "6.6.6.6, 192.168.1.180:1" });
  assert.equal(other.status, 200);
});

test("D9.1: no verifyUrl when the address with the document ID would be longer than 256 characters (counted as the engine counts)", async () => {
  const certificate = await signed(SIGNER);
  const docId = certificate.docId; // 27 characters with the prefix DOC
  const urlFor = async () => (await lookup(OTHER, docId, certificate.signedSha256)).json.certificate.verifyUrl;
  const baseOfLength = (total) => "https://verify.example.com/" + "p".repeat(total - "https://verify.example.com/".length - 1 - docId.length);
  setEnv({ PDF_SIGN_VERIFY_URL: baseOfLength(256) });
  assert.equal((await urlFor()).length, 256);
  setEnv({ PDF_SIGN_VERIFY_URL: baseOfLength(257) });
  assert.equal(await urlFor(), null);
  setEnv({ PDF_SIGN_VERIFY_URL: baseOfLength(257) + "/" }); // a trailing slash is removed before counting
  assert.equal(await urlFor(), null);
  // the signing itself succeeds: the record is made and answers without an address
  const made = await create(SIGNER);
  assert.deepEqual([made.status, made.json.certificate.verifyUrl], [201, null]);
  assert.equal((await verify(docId, certificate.signedSha256)).json.certificate.verifyUrl, null);
  // FRONTEND_URL the same way: https://<host>/<path>/verify-signature/<ID>
  const frontendOfLength = (total) => "https://app.example.com/" + "q".repeat(total - "https://app.example.com/".length - "/verify-signature/".length - docId.length);
  setEnv({ FRONTEND_URL: frontendOfLength(256) });
  assert.equal((await urlFor()).length, 256);
  setEnv({ FRONTEND_URL: frontendOfLength(257) });
  assert.equal(await urlFor(), null);
  // characters, not UTF-16 units: an emoji counts once, as in the engine's limit
  const emoji = String.fromCodePoint(0x1f600);
  const emojiBase = "https://verify.example.com/" + emoji.repeat(256 - "https://verify.example.com/".length - 1 - docId.length);
  setEnv({ PDF_SIGN_VERIFY_URL: emojiBase });
  const withEmoji = await urlFor();
  assert.equal([...withEmoji].length, 256);
  assert.ok(withEmoji.length > 256);
});
