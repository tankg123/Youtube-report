// E-sign of the PDF editor: the server's record of a certificate of signing (BRIEF-ESIGN section 4).
//
// The editor signs in the browser. It sends only the SHA-256 of the document (never the document, never its
// file name); this module adds what the server itself knows (the account's email and its verified flag, the IP
// address of the signing device, the user agent, the time), makes the document ID and keeps the record so that a
// signed file can later be verified by its document ID and its hash.
//
// Lifecycle: create (status "pending", hash of the document before signing) -> complete (status "completed",
// hash of the signed file; idempotent for the same hash). A file "matches" a certificate only when its hash is
// the signedSha256 of a COMPLETED certificate.
//
// Rules that keep the record honest (security review of 2026-12-02):
//   - "(verified)" (emailVerified) only for an address the account PROVED it owns: email_verified = 1 alone means
//     "not a registration still waiting" in this application (legacy rows and the seeded admin have it without
//     ever proving anything); the proof is email_verified_at, which authController.updateProfile takes away when
//     the address changes
//   - a pending certificate is completed only within COMPLETE_WINDOW_MS of its creation: the editor completes
//     seconds after it creates, and "Signed at" (createdAt) must be a time at which the signed file existed
//     (410 PDF_SIGN_EXPIRED); pending rows older than PENDING_KEEP_MS can never be completed and are removed
//   - the hash of a signed file belongs to ONE certificate (409 PDF_SIGN_DUPLICATE_FILE, and a partial unique
//     index): the genuine signer completes before the file exists outside the browser, so nobody completes a
//     record of their own with somebody else's signed file
//   - the signer's name carries no bidirectional controls (they reverse what follows when the name is shown)
//   - the consent is part of the record (BRIEF-ROUND2 D3): a certificate is made only for a body with
//     `consent: true` (exactly the boolean), and consent_at is the server's time of the creation
//   - the IP address follows only what the operator declared (pdfSignClientIp.js, BRIEF-ROUND2 D1); where it came
//     from is stored as ip_source ("connection" or the header's name) for audit and never returned
//
// What each answer holds (BRIEF-ROUND2 D2):
//   - create and complete answer the signer about the signer's own record: the full object (toCertificate, 21 keys;
//     the flow needs originalSha256 and the raw user agent for the certificate page)
//   - a lookup or a public verification that MATCHES answers with the public form (toPublicCertificate, 15 keys):
//     what the views show and no more. Never previousSha256 (with the earlier document ID it is the key to the
//     earlier signer's record), originalSha256, the raw user agent, signedPages, signedBytes, locale
//   - `previous` of a lookup is never the earlier record: { docId, status, signerName, createdAt, previousMatches }
//     (whoever holds the earlier file looks it up with that file)
//   - without a match: docId and status (and, for a signed-in account, signerName and createdAt)
//
// Privacy rules kept here: the table holds what the briefs list and no more; nothing logs a hash together with an
// email; the raw X-Forwarded-For and ip_source are stored for audit but never returned; user_id is never returned;
// the request log carries no query of /api/pdf-sign or /api/public/pdf-sign, so no hash (requestLogUrl, used by
// server.js for morgan; BRIEF-ROUND3 E4).
//
// The table: created here (CREATE TABLE IF NOT EXISTS). Round 1 made it without consent_at and ip_source, and the
// owner's database may hold rows of it: the two columns are added when missing (PRAGMA table_info, then ALTER TABLE
// ... ADD COLUMN, as config/database.js does for users). Nothing else is ever done to an existing table.
const crypto = require("node:crypto");
const db = require("../config/database");
const { isLoopbackOrPrivate, normalizeIp } = require("./pdfSignClientIp");

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const DOC_ID_PATTERN = /^[A-Z]{2,6}(-[0-9A-HJKMNP-TV-Z]{5}){4}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const METHODS = new Set(["draw", "type", "upload", "saved"]);
const LOCALES = new Set(["en", "vi"]);
const MAX_NAME_LENGTH = 120;
const MAX_PAGES = 100000;
const MAX_USER_AGENT_LENGTH = 512;
const CREATE_LIMIT = 60;
const CREATE_WINDOW_MS = 60 * 60 * 1000;
const PUBLIC_VERIFY_LIMIT = 30;
const PUBLIC_VERIFY_WINDOW_MS = 60 * 1000;
const PUBLIC_LIMITER_MAX_KEYS = 10000;
/** A pending certificate is completed within this time of its creation, or never. */
const COMPLETE_WINDOW_MS = 15 * 60 * 1000;
/** Pending certificates older than this are removed (they can never be completed). */
const PENDING_KEEP_MS = 24 * 60 * 60 * 1000;
/** The engine prints a verification address of at most this many characters (code points after NFC). */
const MAX_VERIFY_URL_LENGTH = 256;
const MAX_IP_SOURCE_LENGTH = 64;

db.exec(`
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
    completed_at TEXT,
    consent_at TEXT,
    ip_source TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_pdf_sign_certificates_user_created ON pdf_sign_certificates (user_id, created_at);
`);
// round 2 (BRIEF-ROUND2 D1, D3): the columns a table made by round 1 does not have yet, added at its end in this
// order (a new table has them in the same place). Only ADD COLUMN: the rows and everything else stay as they are.
const ROUND2_COLUMNS = [["consent_at", "TEXT"], ["ip_source", "TEXT"]];
const existingColumns = new Set(db.prepare("PRAGMA table_info(pdf_sign_certificates)").all().map((column) => column.name));
for (const [name, type] of ROUND2_COLUMNS) {
  if (!existingColumns.has(name)) db.exec(`ALTER TABLE pdf_sign_certificates ADD COLUMN ${name} ${type}`);
}
// one signed file, one certificate (completeCertificate checks it too; the index also covers a second process).
// A database that already holds two certificates of one file keeps working without the index.
try {
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_pdf_sign_certificates_signed_sha256 ON pdf_sign_certificates (signed_sha256) WHERE signed_sha256 IS NOT NULL");
} catch (error) {
  console.warn("[pdf-sign] the unique index of signed files was not created:", error?.code || error?.name || "Error");
}

const statements = {
  insert: db.prepare(`
    INSERT INTO pdf_sign_certificates (doc_id, user_id, status, signer_name, signer_email, email_verified, ip,
      forwarded_for, user_agent, method, page, page_count, locale, original_sha256, previous_doc_id, previous_sha256,
      created_at, consent_at, ip_source)
    VALUES (@doc_id, @user_id, 'pending', @signer_name, @signer_email, @email_verified, @ip, @forwarded_for,
      @user_agent, @method, @page, @page_count, @locale, @original_sha256, @previous_doc_id, @previous_sha256,
      @created_at, @consent_at, @ip_source)
  `),
  byId: db.prepare("SELECT * FROM pdf_sign_certificates WHERE doc_id = ?"),
  byIdAndUser: db.prepare("SELECT * FROM pdf_sign_certificates WHERE doc_id = ? AND user_id = ?"),
  complete: db.prepare(`
    UPDATE pdf_sign_certificates
    SET status = 'completed', signed_sha256 = @signed_sha256, signed_pages = @signed_pages,
        signed_bytes = @signed_bytes, completed_at = @completed_at
    WHERE doc_id = @doc_id AND user_id = @user_id AND status = 'pending'
  `),
  recentForUser: db.prepare(`
    SELECT COUNT(*) AS count, MIN(created_at) AS oldest FROM pdf_sign_certificates
    WHERE user_id = ? AND created_at > ?
  `),
  otherWithSignedHash: db.prepare("SELECT doc_id FROM pdf_sign_certificates WHERE signed_sha256 = ? AND doc_id != ? LIMIT 1"),
  purgeStalePending: db.prepare("DELETE FROM pdf_sign_certificates WHERE status = 'pending' AND created_at < ?")
};

// tests replace clock.now to move time
const clock = { now: () => Date.now() };

class PdfSignError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.name = "PdfSignError";
    this.status = status;
    this.code = code;
    Object.assign(this, extra);
  }
}

function invalid(field, message) {
  return new PdfSignError(400, "PDF_SIGN_INVALID", message, { field });
}

function notFound() {
  return new PdfSignError(404, "PDF_SIGN_NOT_FOUND", "No certificate of signing with this document ID belongs to this account.");
}

function expired() {
  return new PdfSignError(410, "PDF_SIGN_EXPIRED", "This certificate of signing was not completed in time. Sign the document again.");
}

function duplicateFile() {
  return new PdfSignError(409, "PDF_SIGN_DUPLICATE_FILE", "This signed file already belongs to another certificate of signing.");
}

function rateLimited(retryAfterSeconds, message) {
  return new PdfSignError(429, "PDF_SIGN_RATE_LIMITED", message, { retryAfter: Math.max(1, Math.ceil(retryAfterSeconds)) });
}

function idPrefix() {
  const prefix = String(process.env.PDF_SIGN_ID_PREFIX || "").trim();
  return /^[A-Z]{2,6}$/.test(prefix) ? prefix : "DOC";
}

// <PREFIX>-XXXXX-XXXXX-XXXXX-XXXXX: twenty Crockford base 32 characters = 100 random bits
function makeDocumentId(prefix = idPrefix()) {
  const bytes = crypto.randomBytes(13); // 104 bits, the first 100 are used
  let bits = 0n;
  for (const byte of bytes) bits = (bits << 8n) | BigInt(byte);
  bits >>= 4n;
  let characters = "";
  for (let index = 0; index < 20; index += 1) {
    characters = CROCKFORD[Number(bits & 31n)] + characters;
    bits >>= 5n;
  }
  return prefix + "-" + characters.match(/.{5}/g).join("-");
}

function isDocumentId(text) {
  return typeof text === "string" && DOC_ID_PATTERN.test(text);
}

function isPrivateHost(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host === "0.0.0.0" || host === "::") return true;
  const address = normalizeIp(host);
  if (!address) return false;
  return isLoopbackOrPrivate(address) || /^169\.254\./.test(address) /* IPv4 link local */;
}

/** The address as the certificate page prints it, or null when it is longer than the engine prints (BRIEF-ROUND2 D9.1). */
function printableVerifyUrl(address) {
  return [...address.normalize("NFC")].length > MAX_VERIFY_URL_LENGTH ? null : address;
}

function verifyUrl(docId) {
  const configured = String(process.env.PDF_SIGN_VERIFY_URL || "").trim();
  if (configured) {
    try {
      const url = new URL(configured);
      if (url.protocol !== "https:" && url.protocol !== "http:") return null;
      return printableVerifyUrl(configured.replace(/\/+$/, "") + "/" + docId);
    } catch {
      return null;
    }
  }
  const frontend = String(process.env.FRONTEND_URL || "").trim();
  if (!frontend) return null;
  try {
    const url = new URL(frontend);
    if (url.protocol !== "https:" || isPrivateHost(url.hostname)) return null;
    return printableVerifyUrl((url.origin + url.pathname).replace(/\/+$/, "") + "/verify-signature/" + docId);
  } catch {
    return null;
  }
}

// The whole record, for the signer who made it (create and complete): 21 keys.
function toCertificate(row) {
  return {
    docId: row.doc_id,
    status: row.status,
    signerName: row.signer_name,
    signerEmail: row.signer_email,
    emailVerified: Boolean(row.email_verified),
    ip: row.ip ?? null,
    userAgent: row.user_agent ?? null,
    method: row.method,
    page: row.page,
    pageCount: row.page_count,
    locale: row.locale,
    originalSha256: row.original_sha256,
    signedSha256: row.signed_sha256 ?? null,
    signedPages: row.signed_pages ?? null,
    signedBytes: row.signed_bytes ?? null,
    previousDocId: row.previous_doc_id ?? null,
    previousSha256: row.previous_sha256 ?? null,
    createdAt: row.created_at,
    completedAt: row.completed_at ?? null,
    consentAt: row.consent_at ?? null,
    verifyUrl: verifyUrl(row.doc_id)
  };
}

// The public form of a certificate (BRIEF-ROUND2 D2): what the verification views show, exactly these 15 keys in
// this order. The ONE place that makes it: the signed-in lookup and the public verification both answer a match
// with it.
function toPublicCertificate(row) {
  return {
    docId: row.doc_id,
    status: row.status,
    signerName: row.signer_name,
    signerEmail: row.signer_email,
    emailVerified: Boolean(row.email_verified),
    ip: row.ip ?? null,
    method: row.method,
    page: row.page,
    pageCount: row.page_count,
    previousDocId: row.previous_doc_id ?? null,
    createdAt: row.created_at,
    completedAt: row.completed_at ?? null,
    consentAt: row.consent_at ?? null,
    signedSha256: row.signed_sha256 ?? null,
    verifyUrl: verifyUrl(row.doc_id)
  };
}

// --- input -------------------------------------------------------------------------------------------------

function isPresent(value) {
  return value !== undefined && value !== null && value !== "";
}

function readSha256(value, field) {
  if (typeof value !== "string" || !SHA256_PATTERN.test(value.trim().toLowerCase())) {
    throw invalid(field, `${field} must be 64 hexadecimal characters (SHA-256).`);
  }
  return value.trim().toLowerCase();
}

function readDocId(value, field = "docId") {
  const text = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!isDocumentId(text)) throw invalid(field, `${field} is not a document ID.`);
  return text;
}

function readInteger(value, field, min, max) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw invalid(field, `${field} must be a whole number from ${min} to ${max}.`);
  }
  return value;
}

// C0 and C1 control characters, and the line and paragraph separators (U+2028, U+2029)
const CONTROL_CHARACTERS = new RegExp("[" + String.fromCharCode(0) + "-" + String.fromCharCode(0x1f) + String.fromCharCode(0x7f) +
  "-" + String.fromCharCode(0x9f) + String.fromCharCode(0x2028) + String.fromCharCode(0x2029) + "]");
// bidirectional controls (embeddings, overrides, isolates, the marks LRM / RLM / ALM) and the invisible zero-width
// space, word joiner and byte order mark: removed, never stored
const BIDI_CONTROLS = new RegExp("[" + String.fromCharCode(0x202a) + "-" + String.fromCharCode(0x202e) + String.fromCharCode(0x2066) + "-" +
  String.fromCharCode(0x2069) + String.fromCharCode(0x200e) + String.fromCharCode(0x200f) + String.fromCharCode(0x061c) +
  String.fromCharCode(0x200b) + String.fromCharCode(0x2060) + String.fromCharCode(0xfeff) + "]", "g");
// a name needs one visible character (not only format characters such as joiners)
const VISIBLE = /[^\s\p{Cf}]/u;

function readSignerName(value) {
  const name = typeof value === "string" ? value.replace(BIDI_CONTROLS, "").normalize("NFC").trim().replace(/\s+/g, " ") : "";
  if (!name || !VISIBLE.test(name)) throw invalid("signerName", "signerName is required.");
  if ([...name].length > MAX_NAME_LENGTH) throw invalid("signerName", `signerName must be at most ${MAX_NAME_LENGTH} characters.`);
  if (CONTROL_CHARACTERS.test(name)) throw invalid("signerName", "signerName contains control characters.");
  return name;
}

function readCreateInput(body) {
  const input = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const signerName = readSignerName(input.signerName);
  const originalSha256 = readSha256(input.originalSha256, "originalSha256");
  const pageCount = readInteger(input.pageCount, "pageCount", 1, MAX_PAGES);
  if (typeof input.method !== "string" || !METHODS.has(input.method)) {
    throw invalid("method", "method must be one of draw, type, upload, saved.");
  }
  const page = readInteger(input.page, "page", 1, pageCount);
  if (typeof input.locale !== "string" || !LOCALES.has(input.locale)) throw invalid("locale", "locale must be en or vi.");
  const previousDocId = isPresent(input.previousDocId) ? readDocId(input.previousDocId, "previousDocId") : null;
  const previousSha256 = isPresent(input.previousSha256) ? readSha256(input.previousSha256, "previousSha256") : null;
  if (previousSha256 && !previousDocId) throw invalid("previousSha256", "previousSha256 needs previousDocId.");
  // the consent printed on the certificate page is part of the record (BRIEF-ROUND2 D3): exactly the boolean true
  if (input.consent !== true) throw invalid("consent", "consent must be true: the signer agrees to sign this document electronically.");
  return { signerName, originalSha256, pageCount, method: input.method, page, locale: input.locale, previousDocId, previousSha256 };
}

function readCompleteInput(body) {
  const input = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  return {
    signedSha256: readSha256(input.signedSha256, "signedSha256"),
    signedPages: readInteger(input.signedPages, "signedPages", 1, MAX_PAGES + 1),
    signedBytes: readInteger(input.signedBytes, "signedBytes", 1, Number.MAX_SAFE_INTEGER)
  };
}

// --- the four operations -----------------------------------------------------------------------------------

const insertWithLimit = db.transaction((record, windowStart) => {
  const recent = statements.recentForUser.get(record.user_id, windowStart);
  if (recent.count >= CREATE_LIMIT) return { limited: true, oldest: recent.oldest };
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const docId = makeDocumentId();
    if (statements.byId.get(docId)) continue;
    statements.insert.run({ ...record, doc_id: docId });
    return { docId };
  }
  throw new Error("Could not allocate a unique document ID");
});

/** The account proved it owns its email address: verified through the email link (email_verified_at is set). */
function emailProven(user) {
  return Number(user?.email_verified) === 1 && Boolean(user?.email_verified_at);
}

// user: req.user of the auth middleware; request: { ip, forwardedFor, ipSource, userAgent } (pdfSignClientIp.clientIp)
function createCertificate(user, body, request = {}) {
  const input = readCreateInput(body);
  const email = typeof user?.email === "string" ? user.email.trim() : "";
  if (!email) throw invalid("signerEmail", "The signed-in account has no email address.");
  const now = clock.now();
  const createdAt = new Date(now).toISOString();
  // pending certificates that can no longer be completed
  statements.purgeStalePending.run(new Date(now - PENDING_KEEP_MS).toISOString());
  const userAgent = typeof request.userAgent === "string" && request.userAgent ? request.userAgent.slice(0, MAX_USER_AGENT_LENGTH) : null;
  const ipSource = typeof request.ipSource === "string" && request.ipSource ? request.ipSource.slice(0, MAX_IP_SOURCE_LENGTH) : null;
  const result = insertWithLimit({
    user_id: user.id,
    signer_name: input.signerName,
    signer_email: email,
    email_verified: emailProven(user) ? 1 : 0,
    ip: request.ip || null,
    forwarded_for: request.forwardedFor || null,
    user_agent: userAgent,
    method: input.method,
    page: input.page,
    page_count: input.pageCount,
    locale: input.locale,
    original_sha256: input.originalSha256,
    previous_doc_id: input.previousDocId,
    previous_sha256: input.previousSha256,
    created_at: createdAt,
    // the consent was given with this request: the same instant as the creation
    consent_at: createdAt,
    ip_source: ipSource
  }, new Date(now - CREATE_WINDOW_MS).toISOString());
  if (result.limited) {
    const freeAt = Date.parse(result.oldest) + CREATE_WINDOW_MS;
    throw rateLimited((freeAt - now) / 1000, `At most ${CREATE_LIMIT} certificates of signing an hour can be made for one account.`);
  }
  return toCertificate(statements.byId.get(result.docId));
}

const completeOnce = db.transaction((docId, userId, input, now) => {
  const row = statements.byIdAndUser.get(docId, userId);
  if (!row) throw notFound();
  if (input.signedSha256 === row.original_sha256) {
    throw invalid("signedSha256", "signedSha256 is the hash of the document before signing.");
  }
  if (row.status === "pending") {
    // no backdating: "Signed at" is the creation time, so the signed file must exist shortly after it
    if (now - Date.parse(row.created_at) > COMPLETE_WINDOW_MS) throw expired();
    // one signed file, one certificate
    if (statements.otherWithSignedHash.get(input.signedSha256, docId)) throw duplicateFile();
    let changed = 0;
    try {
      changed = statements.complete.run({ signed_sha256: input.signedSha256, signed_pages: input.signedPages,
        signed_bytes: input.signedBytes, completed_at: new Date(now).toISOString(), doc_id: docId, user_id: userId }).changes;
    } catch (error) {
      if (String(error?.code || "").startsWith("SQLITE_CONSTRAINT")) throw duplicateFile();
      throw error;
    }
    if (changed) return statements.byId.get(docId);
  }
  const current = statements.byIdAndUser.get(docId, userId);
  if (current.signed_sha256 === input.signedSha256) return current;
  throw new PdfSignError(409, "PDF_SIGN_ALREADY_COMPLETED", "This certificate of signing was already completed for another file.");
});

function completeCertificate(user, docIdParam, body) {
  const docId = readDocId(docIdParam);
  const input = readCompleteInput(body);
  return toCertificate(completeOnce(docId, user.id, input, clock.now()));
}

function matchesRow(row, sha256) {
  return row.status === "completed" && row.signed_sha256 === sha256;
}

// signed-in lookup: { found, matches, certificate, previous }
function lookupCertificate(docIdParam, sha256Param) {
  const docId = readDocId(docIdParam);
  const sha256 = readSha256(sha256Param, "sha256");
  const row = statements.byId.get(docId);
  if (!row) return { found: false, matches: false, certificate: null, previous: null };
  if (!matchesRow(row, sha256)) {
    return { found: true, matches: false, certificate: { docId: row.doc_id, status: row.status, signerName: row.signer_name, createdAt: row.created_at }, previous: null };
  }
  let previous = null;
  const previousRow = row.previous_doc_id ? statements.byId.get(row.previous_doc_id) : null;
  if (previousRow) {
    // previousMatches: the hash the signer gave for the file this signing started from is the signed file of the
    // earlier certificate (the signer's statement, checked against the record). Either way the earlier record is
    // never handed out: whoever holds the earlier file looks it up with that file.
    const previousMatches = Boolean(row.previous_sha256) && matchesRow(previousRow, row.previous_sha256);
    previous = { docId: previousRow.doc_id, status: previousRow.status, signerName: previousRow.signer_name, createdAt: previousRow.created_at, previousMatches };
  }
  return { found: true, matches: true, certificate: toPublicCertificate(row), previous };
}

// public verify (no account): { found, matches, certificate }
function verifyPublic(body) {
  const input = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const docId = readDocId(input.docId);
  const sha256 = readSha256(input.sha256, "sha256");
  const row = statements.byId.get(docId);
  if (!row) return { found: false, matches: false, certificate: null };
  if (!matchesRow(row, sha256)) return { found: true, matches: false, certificate: { docId: row.doc_id, status: row.status } };
  return { found: true, matches: true, certificate: toPublicCertificate(row) };
}

// --- the public limit: at most 30 verifications a minute for one key (memory of this process) -----------------
// The key is pdfSignClientIp.publicLimitKey of the request's address (BRIEF-ROUND3 E3), made by the controller: an
// IPv4 address, or an IPv6 /64 network ("2001:db8:1:2::/64"). The message still says "from one address".

const publicHits = new Map();

function prunePublicHits(now) {
  for (const [key, hits] of publicHits) {
    while (hits.length && hits[0] <= now - PUBLIC_VERIFY_WINDOW_MS) hits.shift();
    if (!hits.length) publicHits.delete(key);
  }
}

function takePublicVerifySlot(limitKey) {
  const now = clock.now();
  const key = limitKey || "unknown";
  if (publicHits.size >= PUBLIC_LIMITER_MAX_KEYS) prunePublicHits(now);
  const hits = publicHits.get(key) || [];
  while (hits.length && hits[0] <= now - PUBLIC_VERIFY_WINDOW_MS) hits.shift();
  if (hits.length >= PUBLIC_VERIFY_LIMIT) {
    publicHits.set(key, hits);
    throw rateLimited((hits[0] + PUBLIC_VERIFY_WINDOW_MS - now) / 1000, `At most ${PUBLIC_VERIFY_LIMIT} verifications a minute can be made from one address.`);
  }
  if (publicHits.size >= PUBLIC_LIMITER_MAX_KEYS && !publicHits.has(key)) {
    // still full after pruning: the oldest key is forgotten rather than the memory growing without bound
    publicHits.delete(publicHits.keys().next().value);
  }
  hits.push(now);
  publicHits.set(key, hits);
}

function resetPublicLimiter() {
  publicHits.clear();
}

// the paths whose query never reaches the request log: the signed-in part and the public part of e-sign
const LOGGED_WITHOUT_QUERY = /^\/api\/(?:public\/)?pdf-sign(?:\/|$)/;

/**
 * The path of a request target as it is compared with LOGGED_WITHOUT_QUERY: the path of an absolute-form target
 * ("http://host/api/..."), dot segments resolved, percent-escapes decoded, repeated slashes as one, lower case (the
 * router ignores letter case). So "/API//public/pdf%2Dsign/verify" is under /api/public/pdf-sign as well.
 */
function pathForLogMatching(target) {
  let path = target;
  try {
    path = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(target) ? target : "http://request.invalid" + (target.startsWith("/") ? "" : "/") + target).pathname;
  } catch {
    // not a URL: compared as it is written
  }
  try {
    path = decodeURIComponent(path);
  } catch {
    // a broken escape: compared as it is written
  }
  return path.replace(/\/{2,}/g, "/").toLowerCase();
}

// The parser the router itself routes with: Express 5's router reads the path through parseurl, which falls back to
// Node's legacy url.parse for a target that does not start with "/" (an absolute-form target). That parser accepts
// authorities the WHATWG URL refuses ("http://h:99999/...", "http://999.999.999.999/...", "http://[1:2:3]/...",
// "http:/api/...", backslashes): pathForLogMatching then compared the target as written and logged its query, while
// the router served it as /api/pdf-sign/... (review of round 3). parseurl is a dependency of express; should it be
// missing, the lenient comparison alone stands.
let routerUrlParser = null;
try {
  routerUrlParser = require("parseurl");
} catch {
  routerUrlParser = null;
}

/** The path the router sees for a request target (parseurl, as above), or null (also for a path without its first
 * "/", such as "api/..." of "http:api/...": the router routes no such path under /api). */
function routedPathOf(target) {
  if (typeof routerUrlParser !== "function") return null;
  try {
    const parsed = routerUrlParser({ url: target });
    return parsed && typeof parsed.pathname === "string" && parsed.pathname.startsWith("/") ? parsed.pathname : null;
  } catch {
    return null;
  }
}

/**
 * The URL of a request as the request log (morgan, server.js) prints it. For every URL under /api/pdf-sign and under
 * /api/public/pdf-sign (BRIEF-ROUND3 E4) the path without its query (and without a fragment, should a hand-made
 * request carry one), so that no file hash lands in the console: a lookup's ?sha256= next to its document ID, or a
 * hand-made GET /api/public/pdf-sign/verify?docId=...&sha256=... (the application never sends it; it answers 404).
 * "Under" holds when the target as written (compared leniently) OR the path the router sees lies there. Every other
 * route as morgan prints it by default.
 */
function requestLogUrl(req) {
  const url = String(req?.originalUrl || req?.url || "");
  const end = url.search(/[?#]/);
  if (end === -1) return url;
  const path = url.slice(0, end);
  const under = (candidate) => typeof candidate === "string" && LOGGED_WITHOUT_QUERY.test(pathForLogMatching(candidate));
  return under(path) || under(routedPathOf(url)) ? path : url;
}

module.exports = {
  PdfSignError,
  DOC_ID_PATTERN,
  CREATE_LIMIT,
  PUBLIC_VERIFY_LIMIT,
  COMPLETE_WINDOW_MS,
  PENDING_KEEP_MS,
  MAX_VERIFY_URL_LENGTH,
  requestLogUrl,
  clock,
  makeDocumentId,
  isDocumentId,
  verifyUrl,
  toCertificate,
  toPublicCertificate,
  createCertificate,
  completeCertificate,
  lookupCertificate,
  verifyPublic,
  takePublicVerifySlot,
  resetPublicLimiter
};
