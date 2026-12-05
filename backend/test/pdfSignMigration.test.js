// E-sign of the PDF editor, round 2 (BRIEF-ROUND2 D3): the table pdf_sign_certificates already exists in the owner's
// database, made by round 1, and may hold rows. The service adds the new columns consent_at and ip_source when they
// are missing (PRAGMA table_info, then ALTER TABLE ... ADD COLUMN, as config/database.js does for users) and does
// nothing else to an existing table: no drop, no rename, no rewrite, no deleted row.
//
// The test starts the service on a database FILE that holds the table exactly as round 1 made it, with a completed
// row in it; the row is still there and is found by the lookup and the public verification; a new signing writes
// both new columns; a second start changes nothing. Every start is a fresh require of the service, its controller
// and its routers on a new connection to the same file (as a restart of the server).
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Database = require("better-sqlite3");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = "test-only";
process.env.BACKEND_API_KEY = "internal-test-only";
for (const name of ["PDF_SIGN_ID_PREFIX", "PDF_SIGN_VERIFY_URL", "PDF_SIGN_CLIENT_IP_HEADER", "PDF_SIGN_TRUSTED_PROXY", "FRONTEND_URL"]) delete process.env[name];

// The table and its indexes EXACTLY as round 1 created them (backend/src/services/pdfSignService.js of the tree
// round 1 left, scratchpad/snap/esign-final), copied verbatim: this is what the owner's database holds.
const ROUND1_SCHEMA = `
  CREATE TABLE IF NOT EXISTS pdf_sign_certificates (
    doc_id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'completed')),
    signer_name TEXT NOT NULL,
    signer_email TEXT NOT NULL,
    email_verified INTEGER NOT NULL DEFAULT 0,
    ip TEXT,
    forwarded_for TEXT,
    user_agent TEXT,
    method TEXT NOT NULL,
    page INTEGER NOT NULL,
    page_count INTEGER NOT NULL,
    locale TEXT NOT NULL,
    original_sha256 TEXT NOT NULL,
    signed_sha256 TEXT,
    signed_pages INTEGER,
    signed_bytes INTEGER,
    previous_doc_id TEXT,
    previous_sha256 TEXT,
    created_at TEXT NOT NULL,
    completed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_pdf_sign_certificates_user_created ON pdf_sign_certificates (user_id, created_at);
`;
const ROUND1_UNIQUE_INDEX = "CREATE UNIQUE INDEX IF NOT EXISTS idx_pdf_sign_certificates_signed_sha256 ON pdf_sign_certificates (signed_sha256) WHERE signed_sha256 IS NOT NULL";
const ROUND1_COLUMNS = ["doc_id", "user_id", "status", "signer_name", "signer_email", "email_verified", "ip", "forwarded_for", "user_agent", "method",
  "page", "page_count", "locale", "original_sha256", "signed_sha256", "signed_pages", "signed_bytes", "previous_doc_id", "previous_sha256",
  "created_at", "completed_at"];
const PUBLIC_KEYS = ["docId", "status", "signerName", "signerEmail", "emailVerified", "ip", "method", "page", "pageCount", "previousDocId",
  "createdAt", "completedAt", "consentAt", "signedSha256", "verifyUrl"];

// a completed signing of round 1, as round 1 stored it
const OLD = {
  doc_id: "DOC-7K2QF-9XW3M-H4T8B-2NZ6D", user_id: 1, status: "completed", signer_name: "Trần Thị Lan", signer_email: "lan@example.test",
  email_verified: 1, ip: "192.168.1.179", forwarded_for: "203.0.113.5", user_agent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/142.0",
  method: "draw", page: 2, page_count: 3, locale: "vi", original_sha256: "a1".repeat(32), signed_sha256: "b2".repeat(32), signed_pages: 4,
  signed_bytes: 54321, previous_doc_id: null, previous_sha256: null, created_at: "2026-12-02T13:18:33.205Z", completed_at: "2026-12-02T13:18:36.410Z"
};

const SERVICE_MODULES = ["../src/services/pdfSignService", "../src/services/pdfSignClientIp", "../src/controllers/pdfSignController",
  "../src/routes/pdfSignRoutes", "../src/routes/pdfSignPublicRoutes", "../src/middlewares/authMiddleware", "../src/middlewares/apiKeyMiddleware"];

let folder;
test.before(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-sign-migration-")); });
test.after(() => { fs.rmSync(folder, { recursive: true, force: true }); });

/** A database file with the users table of config/database.js, round 1's table and its indexes, and one completed row. */
function round1Database(file, { extraSql = "" } = {}) {
  const db = new Database(file);
  const schema = fs.readFileSync(path.join(__dirname, "../src/config/database.js"), "utf8");
  db.exec(schema.match(/CREATE TABLE IF NOT EXISTS users \([\s\S]*?\n\s*\);/)[0]);
  db.prepare(`INSERT INTO users(id, full_name, email, password, role, status, email_verified, email_verified_at) VALUES
    (1, 'Trần Thị Lan', 'lan@example.test', 'x', 'user', 'active', 1, '2026-11-01 10:00:00'),
    (2, 'Other Person', 'other@example.org', 'x', 'user', 'active', 1, '2026-11-01 10:00:00')`).run();
  db.exec(ROUND1_SCHEMA);
  db.exec(ROUND1_UNIQUE_INDEX);
  if (extraSql) db.exec(extraSql);
  db.prepare(`INSERT INTO pdf_sign_certificates (${ROUND1_COLUMNS.join(", ")}) VALUES (${ROUND1_COLUMNS.map((name) => "@" + name).join(", ")})`).run(OLD);
  db.close();
}

/**
 * A start of the server's pdf-sign part on `file`: a new connection, the modules required afresh, an app listening.
 * It is stopped when the test ends, also when an assertion failed (an open server would keep the run alive).
 */
async function start(t, file) {
  for (const modulePath of SERVICE_MODULES) delete require.cache[require.resolve(modulePath)];
  const db = new Database(file);
  const filename = require.resolve("../src/config/database");
  require.cache[filename] = { id: filename, filename, loaded: true, exports: db };
  let server = null;
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    if (server) await new Promise((resolve) => server.close(resolve));
    db.close();
  };
  t.after(stop);
  const service = require("../src/services/pdfSignService");
  const app = express();
  app.use(express.json());
  app.use("/api", require("../src/middlewares/apiKeyMiddleware"));
  app.use("/api/public", require("../src/routes/pdfSignPublicRoutes"));
  app.use("/api/pdf-sign", require("../src/routes/pdfSignRoutes"));
  server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = "http://127.0.0.1:" + server.address().port;
  const call = async (url, { method = "GET", user, body } = {}) => {
    const headers = { "content-type": "application/json", "x-api-key": process.env.BACKEND_API_KEY };
    if (user) headers.authorization = "Bearer " + jwt.sign({ id: user }, process.env.JWT_SECRET);
    const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: await res.json() };
  };
  return { db, service, call, stop };
}

/** Everything about the table that a start could change: columns, schema text, indexes, every row. */
function tableState(file) {
  const db = new Database(file, { readonly: true });
  const state = {
    columns: db.prepare("PRAGMA table_info(pdf_sign_certificates)").all(),
    master: db.prepare("SELECT type, name, sql FROM sqlite_master WHERE tbl_name = 'pdf_sign_certificates' ORDER BY type, name").all(),
    rows: db.prepare("SELECT * FROM pdf_sign_certificates ORDER BY doc_id").all()
  };
  db.close();
  return state;
}

test("a round-1 table with a completed row: the service adds consent_at and ip_source and changes nothing else", async (t) => {
  const file = path.join(folder, "round1.sqlite");
  round1Database(file);
  const before = tableState(file);
  assert.deepEqual(before.columns.map((column) => column.name), ROUND1_COLUMNS);
  assert.equal(before.rows.length, 1);

  // first start
  const first = await start(t, file);
  const migrated = tableState(file);
  assert.deepEqual(migrated.columns.map((column) => column.name), [...ROUND1_COLUMNS, "consent_at", "ip_source"]);
  assert.deepEqual(migrated.columns.slice(0, ROUND1_COLUMNS.length), before.columns, "the existing columns are untouched (names, types, constraints, order)");
  assert.deepEqual(migrated.columns.slice(ROUND1_COLUMNS.length).map((column) => [column.name, column.type, column.notnull, column.dflt_value, column.pk]),
    [["consent_at", "TEXT", 0, null, 0], ["ip_source", "TEXT", 0, null, 0]]);
  assert.deepEqual(migrated.master.filter((entry) => entry.type === "index"), before.master.filter((entry) => entry.type === "index"), "the indexes are untouched");
  assert.deepEqual(migrated.rows, before.rows.map((row) => ({ ...row, consent_at: null, ip_source: null })), "the row is still there, unchanged");

  // the row of round 1 is found by the lookup and by the public verification (no consent recorded then)
  const lookup = await first.call(`/api/pdf-sign/certificates/${OLD.doc_id}?sha256=${OLD.signed_sha256}`, { user: 2 });
  assert.equal(lookup.status, 200, JSON.stringify(lookup.json));
  assert.deepEqual([lookup.json.found, lookup.json.matches, lookup.json.previous], [true, true, null]);
  assert.deepEqual(Object.keys(lookup.json.certificate), PUBLIC_KEYS);
  assert.deepEqual(lookup.json.certificate, {
    docId: OLD.doc_id, status: "completed", signerName: OLD.signer_name, signerEmail: OLD.signer_email, emailVerified: true, ip: OLD.ip,
    method: "draw", page: 2, pageCount: 3, previousDocId: null, createdAt: OLD.created_at, completedAt: OLD.completed_at, consentAt: null,
    signedSha256: OLD.signed_sha256, verifyUrl: null
  });
  const verify = await first.call("/api/public/pdf-sign/verify", { method: "POST", body: { docId: OLD.doc_id, sha256: OLD.signed_sha256 } });
  assert.equal(verify.status, 200);
  assert.deepEqual(verify.json, { success: true, found: true, matches: true, certificate: lookup.json.certificate });

  // a new signing writes both new columns
  const made = await first.call("/api/pdf-sign/certificates", { method: "POST", user: 1,
    body: { signerName: "Trần Thị Lan", originalSha256: "c3".repeat(32), pageCount: 1, method: "type", page: 1, locale: "vi", consent: true } });
  assert.equal(made.status, 201, JSON.stringify(made.json));
  const done = await first.call(`/api/pdf-sign/certificates/${made.json.certificate.docId}/complete`, { method: "POST", user: 1,
    body: { signedSha256: "d4".repeat(32), signedPages: 2, signedBytes: 999 } });
  assert.equal(done.status, 200, JSON.stringify(done.json));
  const row = first.db.prepare("SELECT created_at, consent_at, ip, ip_source FROM pdf_sign_certificates WHERE doc_id = ?").get(made.json.certificate.docId);
  assert.deepEqual(row, { created_at: made.json.certificate.createdAt, consent_at: made.json.certificate.createdAt, ip: "127.0.0.1", ip_source: "connection" });
  assert.equal(done.json.certificate.consentAt, made.json.certificate.createdAt);
  await first.stop();

  // second start: nothing changes
  const afterFirst = tableState(file);
  const second = await start(t, file);
  assert.deepEqual(tableState(file), afterFirst, "a second start changes nothing (columns, schema text, indexes, rows)");
  const again = await second.call(`/api/pdf-sign/certificates/${OLD.doc_id}?sha256=${OLD.signed_sha256}`, { user: 2 });
  assert.deepEqual([again.json.matches, again.json.certificate.consentAt], [true, null]);
  await second.stop();
});

test("a table that already has one of the new columns gets only the other one; a new table gets both", async (t) => {
  const file = path.join(folder, "partial.sqlite");
  round1Database(file, { extraSql: "ALTER TABLE pdf_sign_certificates ADD COLUMN consent_at TEXT" });
  const before = tableState(file);
  const started = await start(t, file);
  const after = tableState(file);
  assert.deepEqual(after.columns.map((column) => column.name), [...ROUND1_COLUMNS, "consent_at", "ip_source"]);
  assert.deepEqual(after.rows, before.rows.map((row) => ({ ...row, ip_source: null })));
  await started.stop();

  const fresh = path.join(folder, "fresh.sqlite");
  const db = new Database(fresh);
  db.exec(fs.readFileSync(path.join(__dirname, "../src/config/database.js"), "utf8").match(/CREATE TABLE IF NOT EXISTS users \([\s\S]*?\n\s*\);/)[0]);
  db.close();
  const newStart = await start(t, fresh);
  assert.deepEqual(tableState(fresh).columns.map((column) => column.name), [...ROUND1_COLUMNS, "consent_at", "ip_source"],
    "a new database gets the same columns in the same order as a migrated one");
  await newStart.stop();
});
