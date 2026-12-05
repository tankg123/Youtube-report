// E-sign of the PDF editor: the four endpoints of BRIEF-ESIGN section 4 over HTTP, against an in-memory database
// (the pattern of ownershipPublicHttp.test.js: the database module is swapped through the require cache and the
// app mounts the middlewares in the order of server.js).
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
for (const name of ["PDF_SIGN_ID_PREFIX", "PDF_SIGN_VERIFY_URL", "PDF_SIGN_CLIENT_IP_HEADER", "PDF_SIGN_TRUSTED_PROXY", "FRONTEND_URL"]) delete process.env[name];

const service = require("../src/services/pdfSignService");
const app = express();
app.use(express.json({ limit: "25mb" }));
app.use(express.urlencoded({ extended: true }));
app.use("/api", require("../src/middlewares/apiKeyMiddleware"));
app.use("/api/public", require("../src/routes/pdfSignPublicRoutes"));
app.use("/api/pdf-sign", require("../src/routes/pdfSignRoutes"));
app.use((req, res) => res.status(404).json({ success: false, message: "API endpoint not found" }));

const ADMIN = 1, OTHER = 2, READ_ONLY = 3, NO_EMAIL = 4, LOCKED = 5;
const KEY = process.env.BACKEND_API_KEY;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const hash = (character) => character.repeat(64);
let server, base;

test.before(async () => {
  // (email_verified_at: the accounts that proved their address through the email link; "(verified)" needs it,
  // pdfSignReview.test.js)
  db.prepare(`INSERT INTO users(id, full_name, email, password, role, status, email_verified, email_verified_at) VALUES
    (1, 'Admin Person', 'admin@example.org', 'x', 'admin', 'active', 1, '2026-11-01 10:00:00'),
    (2, 'Other Person', 'other@example.org', 'x', 'Content ID', 'active', 0, NULL),
    (3, 'Reader', 'reader@example.org', 'x', 'read only', 'active', 1, '2026-11-01 10:00:00'),
    (4, 'No Mail', '', 'x', 'user', 'active', 1, NULL),
    (5, 'Locked', 'locked@example.org', 'x', 'user', 'disabled', 1, '2026-11-01 10:00:00')`).run();
  server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  base = "http://127.0.0.1:" + server.address().port;
});
test.after(async () => { await new Promise((resolve) => server.close(resolve)); db.close(); });
test.beforeEach(() => service.resetPublicLimiter());

async function call(url, { method = "GET", user, token, key = KEY, body, headers = {}, raw } = {}) {
  const all = { "content-type": "application/json", "user-agent": UA, ...headers };
  if (key) all["x-api-key"] = key;
  if (user) all.authorization = "Bearer " + jwt.sign({ id: user }, process.env.JWT_SECRET);
  if (token) all.authorization = "Bearer " + token;
  const payload = method === "GET" ? undefined : raw ?? (body === undefined ? undefined : JSON.stringify(body));
  const res = await fetch(base + url, { method, headers: all, body: payload });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text, headers: res.headers };
}

// (round 2, BRIEF-ROUND2 D3: the create body carries the signer's consent, `consent: true`, or it is refused with
// field consent; pdfSignRound2.test.js pins that refusal)
function createBody(overrides = {}) {
  return { signerName: "Nguyễn Văn An", originalSha256: hash("a"), pageCount: 3, method: "type", page: 2, locale: "vi", consent: true, ...overrides };
}
const create = (user, overrides, options = {}) => call("/api/pdf-sign/certificates", { method: "POST", user, body: createBody(overrides), ...options });
const complete = (user, docId, body) => call(`/api/pdf-sign/certificates/${docId}/complete`, { method: "POST", user, body });
const lookup = (user, docId, sha256) => call(`/api/pdf-sign/certificates/${docId}` + (sha256 === undefined ? "" : "?sha256=" + sha256), { user });
const verify = (body, headers) => call("/api/public/pdf-sign/verify", { method: "POST", body, headers });
// The answer of create and complete (the signer's own record). Round 2 (BRIEF-ROUND2 D3) adds consentAt: 21 keys.
const CERTIFICATE_KEYS = ["docId", "status", "signerName", "signerEmail", "emailVerified", "ip", "userAgent", "method", "page", "pageCount",
  "locale", "originalSha256", "signedSha256", "signedPages", "signedBytes", "previousDocId", "previousSha256", "createdAt", "completedAt",
  "consentAt", "verifyUrl"].sort();
// Round 2 (BRIEF-ROUND2 D2): a lookup or a public verification that matches answers with the public form of the
// certificate, these 15 keys and no more (round 1 answered with the whole record, previousSha256 and the raw user
// agent included). pdfSignRound2.test.js pins the key lists of every answer.
const PUBLIC_KEYS = ["docId", "status", "signerName", "signerEmail", "emailVerified", "ip", "method", "page", "pageCount", "previousDocId",
  "createdAt", "completedAt", "consentAt", "signedSha256", "verifyUrl"];
const publicForm = (certificate) => Object.fromEntries(PUBLIC_KEYS.map((key) => [key, certificate[key]]));

async function signed(user = ADMIN, overrides = {}, finalHash = hash("b")) {
  const made = await create(user, overrides);
  assert.equal(made.status, 201, made.text);
  const done = await complete(user, made.json.certificate.docId, { signedSha256: finalHash, signedPages: 4, signedBytes: 12345 });
  assert.equal(done.status, 200, done.text);
  return done.json.certificate;
}

test("create: 201 with the server's facts, the document ID and exactly the fields of the contract", async () => {
  const before = Date.now();
  const res = await create(ADMIN, { signerName: "  Nguyễn   Văn An  " });
  assert.equal(res.status, 201, res.text);
  assert.equal(res.json.success, true);
  const certificate = res.json.certificate;
  assert.deepEqual(Object.keys(certificate).sort(), CERTIFICATE_KEYS);
  assert.match(certificate.docId, /^DOC(-[0-9A-HJKMNP-TV-Z]{5}){4}$/);
  assert.deepEqual({ ...certificate, docId: null, createdAt: null, consentAt: null }, {
    docId: null, status: "pending", signerName: "Nguyễn Văn An", signerEmail: "admin@example.org", emailVerified: true,
    ip: "127.0.0.1", userAgent: UA, method: "type", page: 2, pageCount: 3, locale: "vi", originalSha256: hash("a"),
    signedSha256: null, signedPages: null, signedBytes: null, previousDocId: null, previousSha256: null, createdAt: null,
    completedAt: null, consentAt: null, verifyUrl: null
  });
  assert.match(certificate.createdAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.equal(certificate.consentAt, certificate.createdAt, "round 2: the consent is recorded at the creation");
  assert.ok(Date.parse(certificate.createdAt) >= before - 5 && Date.parse(certificate.createdAt) <= Date.now() + 5);
  assert.equal(res.headers.get("cache-control"), "no-store");

  // the email and its flag come from the account, never from the body
  const other = await create(OTHER, { signerEmail: "forged@example.org", emailVerified: true, ip: "8.8.8.8", createdAt: "2000-01-01T00:00:00.000Z" });
  assert.equal(other.status, 201);
  assert.equal(other.json.certificate.signerEmail, "other@example.org");
  assert.equal(other.json.certificate.emailVerified, false);
  assert.equal(other.json.certificate.ip, "127.0.0.1");
  assert.notEqual(other.json.certificate.createdAt, "2000-01-01T00:00:00.000Z");

  // upper-case hashes are accepted and written lower case; previous* are kept
  const previous = await create(ADMIN, { originalSha256: "C".repeat(64), previousDocId: certificate.docId.toLowerCase(), previousSha256: "D".repeat(64), method: "saved", locale: "en", page: 3 });
  assert.equal(previous.status, 201, previous.text);
  assert.deepEqual([previous.json.certificate.originalSha256, previous.json.certificate.previousDocId, previous.json.certificate.previousSha256,
    previous.json.certificate.method, previous.json.certificate.locale], [hash("c"), certificate.docId, hash("d"), "saved", "en"]);

  // the table holds what the briefs list and no more (round 2 adds consent_at, BRIEF-ROUND2 D3, and ip_source, D1)
  const columns = db.prepare("PRAGMA table_info(pdf_sign_certificates)").all().map((column) => column.name).sort();
  assert.deepEqual(columns, ["completed_at", "consent_at", "created_at", "doc_id", "email_verified", "forwarded_for", "ip", "ip_source", "locale",
    "method", "original_sha256", "page", "page_count", "previous_doc_id", "previous_sha256", "signed_bytes", "signed_pages", "signed_sha256",
    "signer_email", "signer_name", "status", "user_agent", "user_id"]);
});

test("create: every invalid field is a 400 PDF_SIGN_INVALID that names the field", async () => {
  const cases = [
    [{ signerName: undefined }, "signerName"], [{ signerName: "   " }, "signerName"], [{ signerName: 42 }, "signerName"],
    [{ signerName: "x".repeat(121) }, "signerName"], [{ signerName: "a" + String.fromCharCode(7) + "b" }, "signerName"],
    [{ signerName: "a" + String.fromCharCode(0x9b) + "b" }, "signerName"],
    [{ originalSha256: undefined }, "originalSha256"], [{ originalSha256: hash("g") }, "originalSha256"], [{ originalSha256: "a".repeat(63) }, "originalSha256"],
    [{ pageCount: 0 }, "pageCount"], [{ pageCount: 1.5 }, "pageCount"], [{ pageCount: "3" }, "pageCount"], [{ pageCount: 100001 }, "pageCount"],
    [{ method: "scan" }, "method"], [{ method: undefined }, "method"],
    [{ page: 0 }, "page"], [{ page: 4 }, "page"], [{ page: "1" }, "page"],
    [{ locale: "fr" }, "locale"], [{ locale: undefined }, "locale"],
    [{ previousDocId: "DOC-12345" }, "previousDocId"], [{ previousDocId: "DOC-IIIII-00000-00000-00000" }, "previousDocId"],
    [{ previousDocId: "DOC-00000-00000-00000-00000", previousSha256: "xyz" }, "previousSha256"],
    [{ previousSha256: hash("e") }, "previousSha256"]
  ];
  for (const [overrides, field] of cases) {
    const res = await create(ADMIN, overrides);
    assert.equal(res.status, 400, JSON.stringify(overrides));
    assert.deepEqual([res.json.success, res.json.code, res.json.field], [false, "PDF_SIGN_INVALID", field], JSON.stringify(overrides));
    assert.equal(typeof res.json.message, "string");
  }
  assert.equal((await create(ADMIN, { signerName: "é".repeat(120) })).status, 201, "120 characters are allowed, counted as characters");
  // white space of any kind (tab, line break, U+2028) is folded into one space: a pasted name is not refused for it
  const folded = await create(ADMIN, { signerName: "a\t" + String.fromCharCode(0x2028) + "\nb" });
  assert.deepEqual([folded.status, folded.json.certificate.signerName], [201, "a b"]);
  const notJson = await call("/api/pdf-sign/certificates", { method: "POST", user: ADMIN, raw: "[1,2]" });
  assert.deepEqual([notJson.status, notJson.json.field], [400, "signerName"]);
  const noEmail = await create(NO_EMAIL);
  assert.deepEqual([noEmail.status, noEmail.json.code, noEmail.json.field], [400, "PDF_SIGN_INVALID", "signerEmail"]);
});

test("every endpoint needs the API key, and the signed-in ones an account", async () => {
  for (const [url, method] of [["/api/pdf-sign/certificates", "POST"], [`/api/pdf-sign/certificates/DOC-00000-00000-00000-00000/complete`, "POST"],
    [`/api/pdf-sign/certificates/DOC-00000-00000-00000-00000?sha256=${hash("a")}`, "GET"], ["/api/public/pdf-sign/verify", "POST"]]) {
    assert.equal((await call(url, { method, user: ADMIN, key: null, body: {} })).status, 401, url);
    assert.equal((await call(url, { method, user: ADMIN, key: "wrong", body: {} })).status, 401, url);
  }
  for (const [url, method] of [["/api/pdf-sign/certificates", "POST"], [`/api/pdf-sign/certificates/DOC-00000-00000-00000-00000/complete`, "POST"],
    [`/api/pdf-sign/certificates/DOC-00000-00000-00000-00000?sha256=${hash("a")}`, "GET"]]) {
    assert.equal((await call(url, { method, body: createBody() })).status, 401, url);
    assert.equal((await call(url, { method, token: "not-a-token", body: createBody() })).status, 401, url);
    assert.equal((await call(url, { method, user: LOCKED, body: createBody() })).status, 403, url);
  }
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM pdf_sign_certificates WHERE user_id = ?").get(LOCKED).n, 0);
});

test("a read-only account may e-sign and verify, and the allow-list opens nothing else", async () => {
  const made = await create(READ_ONLY);
  assert.equal(made.status, 201, made.text);
  const docId = made.json.certificate.docId;
  const done = await complete(READ_ONLY, docId, { signedSha256: hash("f"), signedPages: 4, signedBytes: 10 });
  assert.equal(done.status, 200, done.text);
  assert.equal((await lookup(READ_ONLY, docId, hash("f"))).json.matches, true);
  // other write paths under /api/pdf-sign stay closed to a read-only account
  for (const url of [`/api/pdf-sign/certificates/${docId}`, `/api/pdf-sign/certificates/${docId}/complete/x`, "/api/pdf-sign/other",
    `/api/pdf-sign/certificates/${docId}/cancel`]) {
    assert.equal((await call(url, { method: "POST", user: READ_ONLY, body: {} })).status, 403, url);
  }
  for (const method of ["PUT", "DELETE", "PATCH"]) {
    assert.equal((await call(`/api/pdf-sign/certificates/${docId}/complete`, { method, user: READ_ONLY, body: {} })).status, 403, method);
  }
  // for a full account the same unknown paths are simply not found
  assert.equal((await call(`/api/pdf-sign/certificates/${docId}`, { method: "POST", user: ADMIN, body: {} })).status, 404);
});

test("complete: 200, idempotent for the same hash, 409 for another, 404 for another account or an unknown ID", async () => {
  const made = await create(ADMIN, { originalSha256: hash("1") });
  const docId = made.json.certificate.docId;
  const body = { signedSha256: "2".repeat(64), signedPages: 4, signedBytes: 98765 };

  const stranger = await complete(OTHER, docId, body);
  assert.deepEqual([stranger.status, stranger.json.success, stranger.json.code], [404, false, "PDF_SIGN_NOT_FOUND"]);
  assert.equal(stranger.text.includes("admin@example.org"), false);
  assert.equal(db.prepare("SELECT status FROM pdf_sign_certificates WHERE doc_id = ?").get(docId).status, "pending", "another account changes nothing");
  const unknown = await complete(ADMIN, "DOC-00000-00000-00000-00000", body);
  assert.deepEqual([unknown.status, unknown.json.code], [404, "PDF_SIGN_NOT_FOUND"]);
  const malformed = await complete(ADMIN, "not-an-id", body);
  assert.deepEqual([malformed.status, malformed.json.code, malformed.json.field], [400, "PDF_SIGN_INVALID", "docId"]);

  for (const [overrides, field] of [[{ signedSha256: "zz" }, "signedSha256"], [{ signedSha256: hash("1") }, "signedSha256"],
    [{ signedPages: 0 }, "signedPages"], [{ signedPages: "4" }, "signedPages"], [{ signedBytes: 0 }, "signedBytes"], [{ signedBytes: 1.5 }, "signedBytes"]]) {
    const res = await complete(ADMIN, docId, { ...body, ...overrides });
    assert.deepEqual([res.status, res.json.code, res.json.field], [400, "PDF_SIGN_INVALID", field], JSON.stringify(overrides));
  }

  const first = await complete(ADMIN, docId.toLowerCase(), body);
  assert.equal(first.status, 200, first.text);
  assert.equal(first.json.success, true);
  const certificate = first.json.certificate;
  assert.deepEqual(Object.keys(certificate).sort(), CERTIFICATE_KEYS);
  assert.deepEqual([certificate.status, certificate.signedSha256, certificate.signedPages, certificate.signedBytes],
    ["completed", "2".repeat(64), 4, 98765]);
  assert.match(certificate.completedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

  const again = await complete(ADMIN, docId, { ...body, signedSha256: "2".repeat(64).toUpperCase() });
  assert.equal(again.status, 200);
  assert.deepEqual(again.json.certificate, certificate, "the second completion with the same hash changes nothing");
  const conflict = await complete(ADMIN, docId, { ...body, signedSha256: hash("3") });
  assert.deepEqual([conflict.status, conflict.json.success, conflict.json.code], [409, false, "PDF_SIGN_ALREADY_COMPLETED"]);
  assert.equal(db.prepare("SELECT signed_sha256 FROM pdf_sign_certificates WHERE doc_id = ?").get(docId).signed_sha256, "2".repeat(64));
  assert.equal((await complete(OTHER, docId, body)).status, 404, "also once completed, another account sees no certificate");
});

test("signed-in lookup: the three answers, and what a non-match must not reveal", async () => {
  const certificate = await signed(ADMIN, { originalSha256: hash("4") }, hash("5"));
  const docId = certificate.docId;

  const match = await lookup(OTHER, docId, hash("5").toUpperCase());
  assert.equal(match.status, 200);
  // (round 2, BRIEF-ROUND2 D2: the public form of the certificate, not the whole record)
  assert.deepEqual(match.json, { success: true, found: true, matches: true, certificate: publicForm(certificate), previous: null });

  for (const wrong of [hash("4") /* the hash before signing */, hash("6")]) {
    const miss = await lookup(OTHER, docId, wrong);
    assert.deepEqual(miss.json, { success: true, found: true, matches: false, previous: null,
      certificate: { docId, status: "completed", signerName: certificate.signerName, createdAt: certificate.createdAt } });
    for (const secret of ["admin@example.org", "127.0.0.1", hash("5"), hash("4"), UA]) assert.equal(miss.text.includes(secret), false, secret);
  }

  const pending = await create(ADMIN, { originalSha256: hash("7") });
  const pendingMiss = await lookup(OTHER, pending.json.certificate.docId, hash("7"));
  assert.deepEqual([pendingMiss.json.found, pendingMiss.json.matches, pendingMiss.json.certificate.status], [true, false, "pending"]);
  assert.equal(pendingMiss.text.includes("admin@example.org"), false);

  const unknown = await lookup(OTHER, "DOC-00000-00000-00000-00000", hash("5"));
  assert.deepEqual([unknown.status, unknown.json], [200, { success: true, found: false, matches: false, certificate: null, previous: null }]);

  for (const [docIdText, sha256, field] of [[docId, undefined, "sha256"], [docId, "abc", "sha256"], ["bad-id", hash("5"), "docId"]]) {
    const res = await lookup(OTHER, docIdText, sha256);
    assert.deepEqual([res.status, res.json.code, res.json.field], [400, "PDF_SIGN_INVALID", field]);
  }
  const twice = await call(`/api/pdf-sign/certificates/${docId}?sha256=${hash("5")}&sha256=${hash("5")}`, { user: OTHER });
  assert.deepEqual([twice.status, twice.json.field], [400, "sha256"]);
});

// Round 2 (BRIEF-ROUND2 D2) changes this on purpose: round 1 handed out the earlier record in full when the chain of
// hashes held; now `previous` is docId, status, signerName, createdAt and previousMatches whether it holds or not
// (whoever holds the earlier file looks it up with that file).
test("signed-in lookup: previous is the followed certificate's docId, status, signerName, createdAt and previousMatches, never in full", async () => {
  const first = await signed(OTHER, { originalSha256: hash("8") }, hash("9"));
  const chained = await signed(ADMIN, { originalSha256: hash("9"), previousDocId: first.docId, previousSha256: hash("9") }, "ab".repeat(32));
  const res = await lookup(ADMIN, chained.docId, "ab".repeat(32));
  assert.equal(res.json.matches, true);
  assert.deepEqual(res.json.previous, { docId: first.docId, status: "completed", signerName: first.signerName, createdAt: first.createdAt, previousMatches: true });
  assert.equal(res.text.includes("other@example.org"), false, "the earlier signer's email is not revealed, also when the chain holds");

  const broken = await signed(ADMIN, { originalSha256: hash("e"), previousDocId: first.docId, previousSha256: hash("e") }, "cd".repeat(32));
  const brokenRes = await lookup(ADMIN, broken.docId, "cd".repeat(32));
  assert.deepEqual(brokenRes.json.previous, { docId: first.docId, status: "completed", signerName: first.signerName, createdAt: first.createdAt, previousMatches: false });
  assert.equal(brokenRes.text.includes("other@example.org"), false, "the unproven previous signer's email is not revealed");

  const noHash = await signed(ADMIN, { originalSha256: hash("f"), previousDocId: first.docId }, "ef".repeat(32));
  assert.equal((await lookup(ADMIN, noHash.docId, "ef".repeat(32))).json.previous.previousMatches, false);

  const elsewhere = await signed(ADMIN, { originalSha256: "12".repeat(32), previousDocId: "ABC-00000-00000-00000-00000", previousSha256: "12".repeat(32) }, "34".repeat(32));
  const elsewhereRes = await lookup(ADMIN, elsewhere.docId, "34".repeat(32));
  assert.deepEqual([elsewhereRes.json.matches, elsewhereRes.json.previous, elsewhereRes.json.certificate.previousDocId], [true, null, "ABC-00000-00000-00000-00000"]);
});

test("public verify: the three answers without previous, and without a match nothing but docId and status", async () => {
  const certificate = await signed(ADMIN, { originalSha256: "56".repeat(32) }, "78".repeat(32));
  const match = await verify({ docId: certificate.docId, sha256: "78".repeat(32) });
  assert.equal(match.status, 200);
  // (round 2, BRIEF-ROUND2 D2: the public form of the certificate, not the whole record)
  assert.deepEqual(match.json, { success: true, found: true, matches: true, certificate: publicForm(certificate) });
  assert.equal("previous" in match.json, false);

  for (const wrong of ["56".repeat(32), "9a".repeat(32)]) {
    const miss = await verify({ docId: certificate.docId.toLowerCase(), sha256: wrong });
    assert.deepEqual(miss.json, { success: true, found: true, matches: false, certificate: { docId: certificate.docId, status: "completed" } });
    for (const secret of [certificate.signerName, "admin@example.org", "127.0.0.1", certificate.createdAt, "78".repeat(32), UA]) {
      assert.equal(miss.text.includes(secret), false, secret);
    }
  }
  const unknown = await verify({ docId: "DOC-00000-00000-00000-00000", sha256: "78".repeat(32) });
  assert.deepEqual([unknown.status, unknown.json], [200, { success: true, found: false, matches: false, certificate: null }]);

  for (const [body, field] of [[{ sha256: "78".repeat(32) }, "docId"], [{ docId: "x", sha256: "78".repeat(32) }, "docId"],
    [{ docId: certificate.docId }, "sha256"], [{ docId: certificate.docId, sha256: 5 }, "sha256"], [[certificate.docId], "docId"]]) {
    const res = await verify(body);
    assert.deepEqual([res.status, res.json.success, res.json.code, res.json.field], [400, false, "PDF_SIGN_INVALID", field]);
  }
  // no account is needed, and a token changes nothing
  assert.equal((await call("/api/public/pdf-sign/verify", { method: "POST", token: "garbage", body: { docId: certificate.docId, sha256: "78".repeat(32) } })).status, 200);
});

test("limits: 60 certificates an hour for one account, 30 public verifications a minute for one IP address", async (t) => {
  const realNow = service.clock.now;
  t.after(() => { service.clock.now = realNow; delete process.env.PDF_SIGN_CLIENT_IP_HEADER; });
  const hourStart = Date.now();
  db.prepare("DELETE FROM pdf_sign_certificates WHERE user_id = ?").run(OTHER);
  for (let index = 0; index < 60; index += 1) {
    const res = await create(OTHER, { originalSha256: index.toString(16).padStart(64, "0") });
    assert.equal(res.status, 201, `certificate ${index + 1}: ${res.text}`);
  }
  const limited = await create(OTHER);
  assert.deepEqual([limited.status, limited.json.success, limited.json.code], [429, false, "PDF_SIGN_RATE_LIMITED"]);
  assert.ok(Number(limited.headers.get("retry-after")) >= 3500);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM pdf_sign_certificates WHERE user_id = ?").get(OTHER).n, 60, "a refused request stores nothing");
  assert.equal((await create(ADMIN)).status, 201, "the limit is per account");
  // completion and lookups are not counted
  const someDoc = db.prepare("SELECT doc_id FROM pdf_sign_certificates WHERE user_id = ? LIMIT 1").get(OTHER).doc_id;
  assert.equal((await complete(OTHER, someDoc, { signedSha256: "fe".repeat(32), signedPages: 4, signedBytes: 1 })).status, 200);
  // an hour later the window has moved on
  service.clock.now = () => hourStart + 60 * 60 * 1000 + 60 * 1000;
  assert.equal((await create(OTHER)).status, 201);
  service.clock.now = realNow;

  // public: per IP address as the rule of the recorded address resolves it. Here X-Real-IP behind the loopback
  // proxy: round 2 (BRIEF-ROUND2 D1) believes it only when the operator declared it, so the test declares it (round 1
  // believed it from every loopback connection; pdfSignRound2.test.js shows that an undeclared header resets nothing)
  process.env.PDF_SIGN_CLIENT_IP_HEADER = "x-real-ip";
  const minute = Date.now();
  service.clock.now = () => minute;
  const body = { docId: someDoc, sha256: "fe".repeat(32) };
  for (let index = 0; index < 30; index += 1) {
    const res = await verify(index % 2 ? body : { docId: "bad" }, { "x-real-ip": "203.0.113.9" });
    assert.notEqual(res.status, 429, `verification ${index + 1}`);
  }
  const publicLimited = await verify(body, { "x-real-ip": "203.0.113.9" });
  assert.deepEqual([publicLimited.status, publicLimited.json.success, publicLimited.json.code], [429, false, "PDF_SIGN_RATE_LIMITED"]);
  assert.ok(Number(publicLimited.headers.get("retry-after")) >= 1);
  assert.equal(publicLimited.text.includes("other@example.org"), false);
  assert.equal((await verify(body, { "x-real-ip": "203.0.113.10" })).status, 200, "another address has its own budget");
  service.clock.now = () => minute + 60 * 1000 + 1;
  assert.equal((await verify(body, { "x-real-ip": "203.0.113.9" })).status, 200, "a minute later the address may verify again");
});

// Round 2 (BRIEF-ROUND2 D1) changes the rule on purpose: round 1 believed X-Real-IP, else the right-most valid
// X-Forwarded-For, from every loopback or private connection, so a caller on the server's machine or LAN chose the
// printed address. Now only a header the operator declared (PDF_SIGN_CLIENT_IP_HEADER) is believed, and only from a
// trusted proxy (PDF_SIGN_TRUSTED_PROXY, default loopback). The unit cases are in pdfSignClientIp.test.js.
test("the IP address: the connection unless a header is declared; the declared header's right-most entry (the proxy's own); the raw X-Forwarded-For is stored, not returned", async (t) => {
  t.after(() => { delete process.env.PDF_SIGN_CLIENT_IP_HEADER; delete process.env.PDF_SIGN_TRUSTED_PROXY; });
  const ipOf = async (headers) => {
    const res = await create(ADMIN, {}, { headers });
    assert.equal(res.status, 201, res.text);
    const row = db.prepare("SELECT ip, forwarded_for, ip_source FROM pdf_sign_certificates WHERE doc_id = ?").get(res.json.certificate.docId);
    assert.equal(row.ip, res.json.certificate.ip);
    assert.equal("forwardedFor" in res.json.certificate, false);
    assert.equal("ipSource" in res.json.certificate, false);
    if (row.forwarded_for) assert.equal(res.text.includes(row.forwarded_for), false, "the raw X-Forwarded-For is never returned");
    return [row.ip, row.forwarded_for, row.ip_source];
  };
  // the test client reaches the app from 127.0.0.1; nothing declared: the connection's address, whatever is sent
  assert.deepEqual(await ipOf({}), ["127.0.0.1", null, "connection"]);
  assert.deepEqual(await ipOf({ "x-real-ip": "198.51.100.7" }), ["127.0.0.1", null, "connection"]);
  assert.deepEqual(await ipOf({ "x-forwarded-for": "6.6.6.6, 198.51.100.20" }), ["127.0.0.1", "6.6.6.6, 198.51.100.20", "connection"]);
  // X-Real-IP declared (the default trusted proxy is loopback, as here)
  process.env.PDF_SIGN_CLIENT_IP_HEADER = "x-real-ip";
  assert.deepEqual(await ipOf({ "x-real-ip": "198.51.100.7" }), ["198.51.100.7", null, "x-real-ip"]);
  assert.deepEqual(await ipOf({ "x-real-ip": "::ffff:198.51.100.8" }), ["198.51.100.8", null, "x-real-ip"]);
  assert.deepEqual(await ipOf({ "x-real-ip": "2001:DB8::1" }), ["2001:db8::1", null, "x-real-ip"]);
  // (round-2 fix pass: the invalid value was "1.2.3.4:5678", which is now read as 1.2.3.4, a proxy's entry with the
  // client's port; the point of this line, an invalid declared header and another header beside it, is kept)
  assert.deepEqual(await ipOf({ "x-real-ip": "1.2.3.4:port", "x-forwarded-for": "6.6.6.6, 198.51.100.32" }), ["127.0.0.1", "6.6.6.6, 198.51.100.32", "connection"],
    "an invalid declared header falls back to the connection, not to another header");
  assert.deepEqual(await ipOf({ "x-real-ip": "1.2.3.4:5678" }), ["1.2.3.4", null, "x-real-ip"], "a port written by the proxy is no part of the address");
  // X-Forwarded-For declared: a client that sends its own does not choose its IP, the proxy appends on the right
  process.env.PDF_SIGN_CLIENT_IP_HEADER = "x-forwarded-for";
  assert.deepEqual(await ipOf({ "x-forwarded-for": "6.6.6.6, 198.51.100.20" }), ["198.51.100.20", "6.6.6.6, 198.51.100.20", "x-forwarded-for"]);
  // CHANGED in the round-2 fix pass ON PURPOSE: this expected 198.51.100.21, the right-most VALID entry, so the
  // scan walked left past the proxy's own entry ("garbage") into what the client wrote (review of round 2, "A
  // declared forwarding header is believed past the proxy's own entry"). Only the right-most entry counts.
  assert.deepEqual(await ipOf({ "x-forwarded-for": "6.6.6.6, 198.51.100.21, garbage" }), ["127.0.0.1", "6.6.6.6, 198.51.100.21, garbage", "connection"]);
  assert.deepEqual(await ipOf({ "x-forwarded-for": "6.6.6.6, 198.51.100.22:51000" }), ["198.51.100.22", "6.6.6.6, 198.51.100.22:51000", "x-forwarded-for"]);
  assert.deepEqual(await ipOf({ "x-forwarded-for": "not-an-ip" }), ["127.0.0.1", "not-an-ip", "connection"]);
  assert.deepEqual(await ipOf({ "x-real-ip": "198.51.100.30", "x-forwarded-for": "6.6.6.6, 198.51.100.31" }), ["198.51.100.31", "6.6.6.6, 198.51.100.31", "x-forwarded-for"]);
  // the configured header is the only one read
  process.env.PDF_SIGN_CLIENT_IP_HEADER = "CF-Connecting-IP";
  assert.deepEqual(await ipOf({ "cf-connecting-ip": "203.0.113.50", "x-real-ip": "198.51.100.40", "x-forwarded-for": "198.51.100.41" }),
    ["203.0.113.50", "198.51.100.41", "cf-connecting-ip"]);
  assert.deepEqual(await ipOf({ "x-real-ip": "198.51.100.40", "x-forwarded-for": "198.51.100.41" }), ["127.0.0.1", "198.51.100.41", "connection"],
    "with a configured header, X-Real-IP and X-Forwarded-For are not used");
  assert.deepEqual(await ipOf({ "cf-connecting-ip": "nonsense" }), ["127.0.0.1", null, "connection"]);
  // a declared header from a connection that is not a trusted proxy is not believed
  process.env.PDF_SIGN_TRUSTED_PROXY = "192.0.2.1";
  assert.deepEqual(await ipOf({ "cf-connecting-ip": "203.0.113.50" }), ["127.0.0.1", null, "connection"]);
});

test("verifyUrl follows PDF_SIGN_VERIFY_URL, then a public https FRONTEND_URL, else null", async (t) => {
  const saved = { verify: process.env.PDF_SIGN_VERIFY_URL, frontend: process.env.FRONTEND_URL };
  t.after(() => {
    for (const [name, value] of [["PDF_SIGN_VERIFY_URL", saved.verify], ["FRONTEND_URL", saved.frontend]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });
  const certificate = await signed(ADMIN, { originalSha256: "aa".repeat(32) }, "bb".repeat(32));
  const answer = async () => (await lookup(ADMIN, certificate.docId, "bb".repeat(32))).json.certificate.verifyUrl;
  process.env.FRONTEND_URL = "https://reports.example.com/";
  assert.equal(await answer(), `https://reports.example.com/verify-signature/${certificate.docId}`);
  assert.equal((await verify({ docId: certificate.docId, sha256: "bb".repeat(32) })).json.certificate.verifyUrl,
    `https://reports.example.com/verify-signature/${certificate.docId}`);
  process.env.PDF_SIGN_VERIFY_URL = "https://verify.example.com/check/";
  assert.equal(await answer(), `https://verify.example.com/check/${certificate.docId}`);
  delete process.env.PDF_SIGN_VERIFY_URL;
  for (const frontend of ["http://reports.example.com", "https://localhost:5173", "https://192.168.1.179:5173", "https://10.0.0.5", "https://127.0.0.1",
    "https://app.localhost", "https://printer.local", "https://[::1]:5173", "https://[fd00::5]", "https://169.254.1.1", "not a url", ""]) {
    process.env.FRONTEND_URL = frontend;
    assert.equal(await answer(), null, frontend);
  }
  for (const verifyAddress of ["ftp://verify.example.com", "nonsense"]) {
    process.env.PDF_SIGN_VERIFY_URL = verifyAddress;
    assert.equal(await answer(), null, verifyAddress);
  }
});

test("the document ID: prefix from PDF_SIGN_ID_PREFIX (2 to 6 capitals, else DOC), Crockford base 32, distinct", async (t) => {
  t.after(() => { delete process.env.PDF_SIGN_ID_PREFIX; });
  process.env.PDF_SIGN_ID_PREFIX = "ANS";
  const made = await create(ADMIN);
  assert.match(made.json.certificate.docId, /^ANS(-[0-9A-HJKMNP-TV-Z]{5}){4}$/);
  assert.equal((await lookup(ADMIN, made.json.certificate.docId, hash("0"))).json.found, true);
  for (const bad of ["A", "ABCDEFG", "ab1", "doc"]) {
    process.env.PDF_SIGN_ID_PREFIX = bad;
    assert.match((await create(ADMIN)).json.certificate.docId, /^DOC-/, bad);
  }
  const seen = new Set();
  const counts = new Map();
  for (let index = 0; index < 4000; index += 1) {
    const id = service.makeDocumentId("DOC");
    assert.ok(service.isDocumentId(id), id);
    seen.add(id);
    for (const character of id.slice(4).replaceAll("-", "")) counts.set(character, (counts.get(character) || 0) + 1);
  }
  assert.equal(seen.size, 4000);
  assert.equal(counts.size, 32, "all 32 characters of the alphabet occur");
  for (const letter of ["I", "L", "O", "U"]) assert.equal(counts.has(letter), false, letter);
});

test("the e-sign code logs no hash and no email, and the stored row holds no file name", async (t) => {
  const lines = [];
  for (const method of ["log", "info", "warn", "error"]) t.mock.method(console, method, (...args) => lines.push(args.map(String).join(" ")));
  const certificate = await signed(ADMIN, { originalSha256: "c1".repeat(32), fileName: "contract-secret.pdf" }, "c2".repeat(32));
  await lookup(ADMIN, certificate.docId, "c2".repeat(32));
  await verify({ docId: certificate.docId, sha256: "c2".repeat(32) });
  await complete(ADMIN, certificate.docId, { signedSha256: "c3".repeat(32), signedPages: 4, signedBytes: 1 });
  const text = lines.join("\n");
  for (const secret of ["c1".repeat(32), "c2".repeat(32), "c3".repeat(32), "admin@example.org"]) assert.equal(text.includes(secret), false, secret);
  const row = JSON.stringify(db.prepare("SELECT * FROM pdf_sign_certificates WHERE doc_id = ?").get(certificate.docId));
  assert.equal(row.includes("contract-secret"), false);
});
