// E-sign of the PDF editor: the defects the security review of 2026-12-02 found in the record of a certificate of
// signing, each reproduced over HTTP against an in-memory database (the pattern of pdfSign.test.js: the
// database module is swapped through the require cache and the app mounts the middlewares in the order of
// server.js).
//   - "(verified)" only for an email the account proved it owns (email_verified_at), and a profile change of the
//     email takes that proof away
//   - a pending certificate is completed only shortly after it was made (no backdating), old pending rows go
//   - the hash of a signed file belongs to ONE certificate: nobody completes their record with another's file
//   - the signer's name carries no bidirectional controls (they reverse what follows when shown)
//   - the request log of a lookup carries no hash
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
substitute("../src/services/mailService", { sendVerificationEmail: async () => {}, sendPasswordResetEmail: async () => {} });

process.env.JWT_SECRET = "test-only";
process.env.BACKEND_API_KEY = "internal-test-only";
for (const name of ["PDF_SIGN_ID_PREFIX", "PDF_SIGN_VERIFY_URL", "PDF_SIGN_CLIENT_IP_HEADER", "PDF_SIGN_TRUSTED_PROXY", "FRONTEND_URL"]) delete process.env[name];

const service = require("../src/services/pdfSignService");
const authController = require("../src/controllers/authController");
const app = express();
app.use(express.json({ limit: "25mb" }));
app.use("/api", require("../src/middlewares/apiKeyMiddleware"));
app.use("/api/public", require("../src/routes/pdfSignPublicRoutes"));
app.use("/api/pdf-sign", require("../src/routes/pdfSignRoutes"));
app.use((req, res) => res.status(404).json({ success: false, message: "API endpoint not found" }));

const PROVEN = 1, LEGACY = 2, MALLORY = 3, BOB = 4, ALICE = 5;
const KEY = process.env.BACKEND_API_KEY;
let server, base;

test.before(async () => {
  db.prepare(`INSERT INTO users(id, full_name, email, password, role, status, email_verified, email_verified_at) VALUES
    (1, 'Proven Person', 'proven@example.org', 'x', 'user', 'active', 1, '2026-11-01 10:00:00'),
    (2, 'Legacy Person', 'legacy@example.org', 'x', 'user', 'active', 1, NULL),
    (3, 'Mallory', 'mallory@example.test', 'x', 'read only', 'active', 1, '2026-11-01 10:00:00'),
    (4, 'Bob User', 'bob@example.test', 'x', 'user', 'active', 1, '2026-11-01 10:00:00'),
    (5, 'Alice User', 'alice@example.test', 'x', 'user', 'active', 1, '2026-11-01 10:00:00')`).run();
  server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  base = "http://127.0.0.1:" + server.address().port;
});
test.after(async () => { await new Promise((resolve) => server.close(resolve)); db.close(); });
test.beforeEach(() => service.resetPublicLimiter());

async function call(url, { method = "GET", user, body, headers = {} } = {}) {
  const all = { "content-type": "application/json", "x-api-key": KEY, ...headers };
  if (user) all.authorization = "Bearer " + jwt.sign({ id: user }, process.env.JWT_SECRET);
  const res = await fetch(base + url, { method, headers: all, body: method === "GET" || body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text };
}
const hash = (character) => character.repeat(64);
let counter = 0;
const uniqueHash = () => (counter += 1).toString(16).padStart(64, "0");
// (round 2, BRIEF-ROUND2 D3: the create body carries the signer's consent, `consent: true`, or it is refused)
const createBody = (overrides = {}) => ({ signerName: "Người Ký", originalSha256: uniqueHash(), pageCount: 3, method: "type", page: 1, locale: "vi", consent: true, ...overrides });
const create = (user, overrides) => call("/api/pdf-sign/certificates", { method: "POST", user, body: createBody(overrides) });
const complete = (user, docId, signedSha256) => call(`/api/pdf-sign/certificates/${docId}/complete`, { method: "POST", user, body: { signedSha256, signedPages: 4, signedBytes: 1234 } });
const verify = (docId, sha256) => call("/api/public/pdf-sign/verify", { method: "POST", body: { docId, sha256 } });

/** authController.updateProfile with a fake request and response (no router: the controller is the unit). */
function updateProfile(userId, body) {
  return new Promise((resolve) => {
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(payload) { resolve({ status: this.statusCode, json: payload }); return this; } };
    authController.updateProfile({ user: { id: userId }, body }, res);
  });
}

test("(verified) is printed only for an email the account proved it owns: email_verified alone is not a proof", async () => {
  const proven = await create(PROVEN);
  assert.equal(proven.status, 201, proven.text);
  assert.equal(proven.json.certificate.emailVerified, true, "verified through the email link (email_verified_at is set)");
  // legacy rows and the seeded admin: email_verified defaults to 1, but nothing was ever proved
  const legacy = await create(LEGACY);
  assert.equal(legacy.status, 201, legacy.text);
  assert.equal(legacy.json.certificate.emailVerified, false, "an account that never verified its email is not '(verified)'");
});

test("a profile change of the email takes the proof away: the certificate no longer says (verified)", async () => {
  const changed = await updateProfile(MALLORY, { full_name: "Nguyễn Văn Giám Đốc", email: "giamdoc@bank-partner.example" });
  assert.equal(changed.status, 200, JSON.stringify(changed.json));
  const row = db.prepare("SELECT email, email_verified, email_verified_at FROM users WHERE id = ?").get(MALLORY);
  assert.equal(row.email, "giamdoc@bank-partner.example");
  assert.equal(row.email_verified_at, null, "the new address was never proved");
  assert.equal(row.email_verified, 1, "signing in still works: only the proof of the address is gone");
  const made = await create(MALLORY);
  assert.equal(made.status, 201, made.text);
  assert.deepEqual([made.json.certificate.signerEmail, made.json.certificate.emailVerified], ["giamdoc@bank-partner.example", false]);
  // the same address saved again keeps a proof it had
  const before = db.prepare("SELECT email_verified_at FROM users WHERE id = ?").get(PROVEN).email_verified_at;
  const same = await updateProfile(PROVEN, { full_name: "Proven Person (HN)", email: "PROVEN@example.org" });
  assert.equal(same.status, 200);
  assert.equal(db.prepare("SELECT email_verified_at FROM users WHERE id = ?").get(PROVEN).email_verified_at, before);
});

test("no backdating: a pending certificate older than the completion window is not completed", async (t) => {
  const realNow = service.clock.now;
  t.after(() => { service.clock.now = realNow; });
  const start = Date.now();
  service.clock.now = () => start;
  const made = await create(BOB);
  assert.equal(made.status, 201, made.text);
  const docId = made.json.certificate.docId;
  // a month later, with the hash of a document written today
  service.clock.now = () => start + 30 * 24 * 60 * 60 * 1000;
  const late = await complete(BOB, docId, uniqueHash());
  assert.equal(late.status, 410, late.text);
  assert.deepEqual([late.json.success, late.json.code], [false, "PDF_SIGN_EXPIRED"]);
  assert.equal(db.prepare("SELECT status FROM pdf_sign_certificates WHERE doc_id = ?").get(docId).status, "pending", "nothing was recorded");
  // within the window it works, and a completed certificate answers its own hash again later (idempotent)
  service.clock.now = () => start;
  const fresh = await create(BOB);
  const signedHash = uniqueHash();
  service.clock.now = () => start + service.COMPLETE_WINDOW_MS - 1000;
  const done = await complete(BOB, fresh.json.certificate.docId, signedHash);
  assert.equal(done.status, 200, done.text);
  service.clock.now = () => start + 7 * 24 * 60 * 60 * 1000;
  assert.equal((await complete(BOB, fresh.json.certificate.docId, signedHash)).status, 200, "the same hash again, long after: the stored record");
});

test("pending certificates that can no longer be completed are removed after a day", async (t) => {
  const realNow = service.clock.now;
  t.after(() => { service.clock.now = realNow; });
  const start = Date.now();
  service.clock.now = () => start;
  const stale = await create(ALICE);
  const kept = await create(ALICE);
  const keptHash = uniqueHash();
  assert.equal((await complete(ALICE, kept.json.certificate.docId, keptHash)).status, 200);
  service.clock.now = () => start + 25 * 60 * 60 * 1000;
  assert.equal((await create(ALICE)).status, 201);
  const ids = db.prepare("SELECT doc_id FROM pdf_sign_certificates WHERE user_id = ?").all(ALICE).map((row) => row.doc_id);
  assert.equal(ids.includes(stale.json.certificate.docId), false, "the stale pending row is gone");
  assert.equal(ids.includes(kept.json.certificate.docId), true, "completed certificates are kept");
});

test("the hash of a signed file belongs to one certificate: another account cannot complete its record with it", async () => {
  const bobRecord = await create(BOB);
  const signedHash = uniqueHash();
  assert.equal((await complete(BOB, bobRecord.json.certificate.docId, signedHash)).status, 200);
  const aliceRecord = await create(ALICE, { signerName: "Bob User" });
  const stolen = await complete(ALICE, aliceRecord.json.certificate.docId, signedHash);
  assert.equal(stolen.status, 409, stolen.text);
  assert.deepEqual([stolen.json.success, stolen.json.code], [false, "PDF_SIGN_DUPLICATE_FILE"]);
  assert.equal(stolen.text.includes("bob@example.test"), false, "the refusal says nothing about the other certificate");
  // the public page does not confirm Bob's file under Alice's ID
  const answer = await verify(aliceRecord.json.certificate.docId, signedHash);
  assert.equal(answer.json.matches, false);
  // nor under a second record of Bob's own (one file, one certificate)
  const again = await create(BOB);
  assert.equal((await complete(BOB, again.json.certificate.docId, signedHash)).status, 409);
});

test("the signer's name: bidirectional controls are removed (they reverse what follows when shown)", async () => {
  const controls = [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0x200e, 0x200f, 0x061c].map((code) => String.fromCharCode(code));
  const made = await create(PROVEN, { signerName: "Nguyễn " + controls.join("") + "Văn B" });
  assert.equal(made.status, 201, made.text);
  assert.equal(made.json.certificate.signerName, "Nguyễn Văn B");
  const only = await create(PROVEN, { signerName: controls.join("") });
  assert.deepEqual([only.status, only.json.field], [400, "signerName"], "nothing but controls is no name");
});

test("the request log: a lookup is logged without its hash", () => {
  const sha256 = "ab".repeat(32);
  const url = `/api/pdf-sign/certificates/DOC-7K2QF-9XW3M-H4T8B-2NZ6D?sha256=${sha256}`;
  assert.equal(service.requestLogUrl({ originalUrl: url, url }), "/api/pdf-sign/certificates/DOC-7K2QF-9XW3M-H4T8B-2NZ6D");
  assert.equal(service.requestLogUrl({ originalUrl: "/api/reports?month=2026-11", url: "/api/reports?month=2026-11" }), "/api/reports?month=2026-11", "other routes are logged as before");
  // server.js gives morgan this url
  const source = fs.readFileSync(path.join(__dirname, "../src/server.js"), "utf8");
  assert.match(source, /morgan\.token\("url",\s*require\("\.\/services\/pdfSignService"\)\.requestLogUrl\)/);
});

test("the signer's name needs one visible character: zero-width spaces or joiners alone are no name", async () => {
  const invisible = [0x200b, 0x200b, 0x200d, 0xfeff].map((code) => String.fromCharCode(code)).join("");
  const res = await create(PROVEN, { signerName: invisible });
  assert.deepEqual([res.status, res.json.field], [400, "signerName"]);
  const kept = await create(PROVEN, { signerName: "An" + String.fromCharCode(0x200b) + " Nguyễn" });
  assert.equal(kept.json.certificate.signerName, "An Nguyễn", "the zero-width space is removed");
});
