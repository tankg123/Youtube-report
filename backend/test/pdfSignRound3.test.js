// E-sign of the PDF editor, round 3 (BRIEF-ROUND3), the server's two corrections, over HTTP against an in-memory
// database (the pattern of pdfSignRound2.test.js: the database module is swapped through the require cache and the
// app mounts the middlewares in the order of server.js, here with server.js's request log in front):
//   E3  the public limit counts an IPv6 network, not a single IPv6 address: the key of the limit is the address for
//       IPv4 (also for an IPv4-mapped IPv6 address) and the first 64 bits for IPv6 ("2001:db8:1:2::/64"), made by
//       pdfSignClientIp.publicLimitKey from the address the IP rule gives; the recorded address of a signing is the
//       address itself, and the message of the 429 stays
//   E4  the request log never prints a file hash: the query is taken off every URL under /api/pdf-sign AND under
//       /api/public/pdf-sign (round 2 took it off /api/pdf-sign only: a hand-made
//       GET /api/public/pdf-sign/verify?docId=...&sha256=... was logged with its hash)
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const Database = require("better-sqlite3");
const express = require("express");
const morgan = require("morgan");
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
const clientIpModule = require("../src/services/pdfSignClientIp");

// the request log exactly as server.js sets it up (the url token, then morgan "dev"), written into `logLines`
const logLines = [];
morgan.token("url", service.requestLogUrl);
const app = express();
app.use(morgan("dev", { stream: { write: (line) => logLines.push(line) } }));
app.use(express.json({ limit: "25mb" }));
app.use("/api", require("../src/middlewares/apiKeyMiddleware"));
app.use("/api/public", require("../src/routes/pdfSignPublicRoutes"));
app.use("/api/pdf-sign", require("../src/routes/pdfSignRoutes"));
app.use((req, res) => res.status(404).json({ success: false, message: "API endpoint not found" }));

const SIGNER = 1;
const KEY = process.env.BACKEND_API_KEY;
const LIMIT_MESSAGE = "At most 30 verifications a minute can be made from one address.";
let server, base, server6 = null, base6 = null;

test.before(async () => {
  db.prepare(`INSERT INTO users(id, full_name, email, password, role, status, email_verified, email_verified_at) VALUES
    (1, 'Signer Person', 'signer@example.org', 'x', 'user', 'active', 1, '2026-11-01 10:00:00')`).run();
  server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  base = "http://127.0.0.1:" + server.address().port;
  // a second listener on the IPv6 loopback, when this machine has one (the connection's own ::1)
  server6 = await new Promise((resolve) => {
    const s = app.listen(0, "::1");
    s.once("listening", () => resolve(s));
    s.once("error", () => resolve(null));
  });
  if (server6) base6 = "http://[::1]:" + server6.address().port;
});
test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  if (server6) await new Promise((resolve) => server6.close(resolve));
  db.close();
  setEnv();
});
const realNow = service.clock.now;
test.beforeEach(() => { service.resetPublicLimiter(); setEnv(); service.clock.now = realNow; });

async function call(url, { method = "GET", user, body, headers = {}, key = KEY, at = base } = {}) {
  const all = { "content-type": "application/json", ...headers };
  if (key) all["x-api-key"] = key;
  if (user) all.authorization = "Bearer " + jwt.sign({ id: user }, process.env.JWT_SECRET);
  const res = await fetch(at + url, { method, headers: all, body: method === "GET" || body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text, headers: res.headers };
}
let counter = 0;
const uniqueHash = () => (counter += 1).toString(16).padStart(64, "0");
const createBody = (overrides = {}) => ({ signerName: "Người Ký", originalSha256: uniqueHash(), pageCount: 3, method: "type", page: 1, locale: "vi", consent: true, ...overrides });
const create = (headers) => call("/api/pdf-sign/certificates", { method: "POST", user: SIGNER, body: createBody(), headers });
const verify = (headers, at) => call("/api/public/pdf-sign/verify", { method: "POST", body: { docId: "DOC-00000-00000-00000-00000", sha256: uniqueHash() }, headers, at });
const rowOf = (docId) => db.prepare("SELECT * FROM pdf_sign_certificates WHERE doc_id = ?").get(docId);

/** Calls 1..30 are answered, call 31 is the 429 with the message of round 2; `headersOf(index)` gives each call's headers. */
async function assertBudgetOf30(label, headersOf, at) {
  for (let index = 0; index < 30; index += 1) {
    const res = await verify(headersOf(index), at);
    assert.equal(res.status, 200, `${label}: check ${index + 1}: ${res.text}`);
  }
  const limited = await verify(headersOf(30), at);
  assert.deepEqual([limited.status, limited.json.success, limited.json.code, limited.json.message], [429, false, "PDF_SIGN_RATE_LIMITED", LIMIT_MESSAGE], label);
  assert.ok(Number(limited.headers.get("retry-after")) >= 1, label);
}

// --- E3: the key of the limit --------------------------------------------------------------------------------

test("E3: publicLimitKey: the address for IPv4 (also IPv4-mapped), the /64 network for IPv6 in one fixed form, null for no address", () => {
  const { publicLimitKey } = clientIpModule;
  assert.equal(typeof publicLimitKey, "function", "pdfSignClientIp exports publicLimitKey");
  for (const [input, expected] of [
    // IPv4: the address itself, as before
    ["203.0.113.9", "203.0.113.9"], [" 203.0.113.9 ", "203.0.113.9"], ["127.0.0.1", "127.0.0.1"], ["192.168.1.179", "192.168.1.179"],
    // an IPv4-mapped IPv6 address counts as its IPv4 address
    ["::ffff:203.0.113.9", "203.0.113.9"], ["::FFFF:cb00:7109", "203.0.113.9"], ["0:0:0:0:0:ffff:203.0.113.9", "203.0.113.9"],
    ["::ffff:127.0.0.1", "127.0.0.1"],
    // IPv6: the first 64 bits, written as the normal form of the network's first address with /64
    ["2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"], ["2001:db8:1:2::abcd", "2001:db8:1:2::/64"], ["2001:DB8:1:2::", "2001:db8:1:2::/64"],
    ["2001:0db8:0001:0002:ffff:ffff:ffff:ffff", "2001:db8:1:2::/64"], ["2001:db8:1:2:0:0:0:1", "2001:db8:1:2::/64"],
    ["2001:db8::1", "2001:db8::/64"], ["2001:db8:0:0:1::", "2001:db8::/64"], ["2001:db8:0:1::5", "2001:db8:0:1::/64"],
    ["2001:0:0:1::5", "2001:0:0:1::/64"], ["2001:db8:1:2:3::", "2001:db8:1:2::/64"], ["2a00:1450:4001:82a::200e", "2a00:1450:4001:82a::/64"],
    ["fd12:3456:789a:1abc:abcd:ef01:2345:6789", "fd12:3456:789a:1abc::/64"],
    // a zone is no part of the address
    ["fe80::1%eth0", "fe80::/64"], ["fe80::9933:eb0e:2210:890e%14", "fe80::/64"],
    // ::1 (the IPv6 loopback) and the unspecified address
    ["::1", "::/64"], ["::", "::/64"],
    // no address: no key (the service counts it under "unknown", as before)
    [null, null], [undefined, null], ["", null], ["garbage", null], ["2001:db8::1/64", null], ["203.0.113.9:80", null]
  ]) assert.equal(publicLimitKey(input), expected, String(input));
  // every address of one /64 gives the same key, and the key is itself no address that could be recorded
  const keys = new Set(["2001:db8:1:2::", "2001:db8:1:2::1", "2001:db8:1:2:ffff:ffff:ffff:ffff", "2001:DB8:0001:0002:0:0:0:abcd"].map(publicLimitKey));
  assert.deepEqual([...keys], ["2001:db8:1:2::/64"]);
  assert.equal(clientIpModule.normalizeIp("2001:db8:1:2::/64"), null);
  assert.notEqual(publicLimitKey("2001:db8:1:2::1"), publicLimitKey("2001:db8:1:3::1"), "two /64 networks, two keys");
});

test("E3: addresses of ONE IPv6 /64 share the budget of 30 a minute: the 31st check is 429, the message unchanged", async () => {
  setEnv({ PDF_SIGN_CLIENT_IP_HEADER: "x-real-ip" });
  const minute = Date.now();
  service.clock.now = () => minute;
  // a new address of the same /64 for every check (one IPv6 customer holds the whole /64)
  await assertBudgetOf30("2001:db8:1:2::/64", (index) => ({ "x-real-ip": `2001:db8:1:2:${(index + 1).toString(16)}:${((index * 7919) % 65536).toString(16)}::${(index + 3).toString(16)}` }));
  // written in any form, an address of that /64 is still out of budget
  for (const address of ["2001:DB8:1:2::1", "2001:0db8:0001:0002:ffff:ffff:ffff:ffff", "[2001:db8:1:2::99]:51000", "2001:db8:1:2::1%eth0"]) {
    assert.equal((await verify({ "x-real-ip": address })).status, 429, address);
  }
  // another /64 (even the next one) has a budget of its own, and so has a third
  await assertBudgetOf30("2001:db8:1:3::/64", (index) => ({ "x-real-ip": `2001:db8:1:3::${(index + 1).toString(16)}` }));
  assert.equal((await verify({ "x-real-ip": "2001:db8:2:2::1" })).status, 200, "a third /64");
  // a minute later the network may check again
  service.clock.now = () => minute + 60 * 1000 + 1;
  assert.equal((await verify({ "x-real-ip": "2001:db8:1:2::77" })).status, 200);
});

test("E3: IPv4 is unchanged: every address counts alone (its neighbours have budgets of their own), an IPv4-mapped address counts as its IPv4 address", async () => {
  setEnv({ PDF_SIGN_CLIENT_IP_HEADER: "x-real-ip" });
  const minute = Date.now();
  service.clock.now = () => minute;
  // 60 different IPv4 addresses of one /24, one check each: no 429
  for (let index = 1; index <= 60; index += 1) {
    assert.equal((await verify({ "x-real-ip": `198.51.100.${index}` })).status, 200, `198.51.100.${index}`);
  }
  // one IPv4 address: 30, then 429
  await assertBudgetOf30("203.0.113.9", () => ({ "x-real-ip": "203.0.113.9" }));
  assert.equal((await verify({ "x-real-ip": "203.0.113.10" })).status, 200, "the next IPv4 address has its own budget");
  // an IPv4-mapped IPv6 address is the IPv4 address: it shares that address's budget (not ::/64, not ::ffff:0:0/64)
  service.resetPublicLimiter();
  await assertBudgetOf30("::ffff:203.0.113.20 then 203.0.113.20", (index) => ({ "x-real-ip": index === 30 ? "203.0.113.20" : (index % 2 ? "::ffff:203.0.113.20" : "::FFFF:cb00:7114") }));
  assert.equal((await verify({ "x-real-ip": "::ffff:203.0.113.21" })).status, 200, "another mapped address is another IPv4 address");
});

test("E3: ::1 works: as the declared header's address and as the connection's own address", async (t) => {
  setEnv({ PDF_SIGN_CLIENT_IP_HEADER: "x-real-ip" });
  const minute = Date.now();
  service.clock.now = () => minute;
  await assertBudgetOf30("x-real-ip ::1", () => ({ "x-real-ip": "::1" }));
  // ::1 and its /64 neighbours are one key; IPv4 loopback is another
  assert.equal((await verify({ "x-real-ip": "::2" })).status, 429);
  assert.equal((await verify({ "x-real-ip": "127.0.0.1" })).status, 200);
  if (!server6) {
    t.diagnostic("this machine has no IPv6 loopback: the connection from ::1 was not tried");
    return;
  }
  // no header declared, a connection from ::1: its own budget of 30, a header cannot reset it
  service.resetPublicLimiter();
  setEnv();
  await assertBudgetOf30("connection ::1", (index) => ({ "x-real-ip": `2001:db8:${index}::1`, "x-forwarded-for": `198.51.100.${index}` }), base6);
  assert.equal((await verify({}, base)).status, 200, "the IPv4 loopback connection has its own budget");
});

test("E3: a header that was not declared still cannot reset the limit, also with IPv6 addresses of many networks", async () => {
  // (round 2's tests of this, pdfSignRound2.test.js D1, stay as they are; this adds IPv6 values)
  const minute = Date.now();
  service.clock.now = () => minute;
  await assertBudgetOf30("loopback, undeclared headers", (index) => [{ "x-real-ip": `2001:db8:${index}::1` }, { "x-forwarded-for": `2001:db8:${index}::2` },
    { forwarded: `for="[2001:db8:${index}::3]"` }, { "cf-connecting-ip": `2001:db8:${index}::4` }][index % 4]);
  // declared, but a value that is no address: the connection's address (127.0.0.1), which is out of budget
  setEnv({ PDF_SIGN_CLIENT_IP_HEADER: "x-real-ip" });
  assert.equal((await verify({ "x-real-ip": "2001:db8::/64" })).status, 429, "a key written as a header is no address");
  assert.equal((await verify({ "x-real-ip": "garbage" })).status, 429);
});

test("E3: only the key of the limit changes: a signing records the full IPv6 address, never its /64", async () => {
  setEnv({ PDF_SIGN_CLIENT_IP_HEADER: "x-real-ip" });
  const made = await create({ "x-real-ip": "2001:DB8:1:2:0:0:0:ABCD" });
  assert.equal(made.status, 201, made.text);
  assert.equal(made.json.certificate.ip, "2001:db8:1:2::abcd");
  assert.deepEqual([rowOf(made.json.certificate.docId).ip, rowOf(made.json.certificate.docId).ip_source], ["2001:db8:1:2::abcd", "x-real-ip"]);
  const mapped = await create({ "x-real-ip": "::ffff:203.0.113.5" });
  assert.equal(mapped.json.certificate.ip, "203.0.113.5");
  // what the public check answers about it is the recorded address too
  const signedSha256 = uniqueHash();
  const done = await call(`/api/pdf-sign/certificates/${made.json.certificate.docId}/complete`, { method: "POST", user: SIGNER, body: { signedSha256, signedPages: 4, signedBytes: 1234 } });
  assert.equal(done.status, 200, done.text);
  const checked = await call("/api/public/pdf-sign/verify", { method: "POST", body: { docId: made.json.certificate.docId, sha256: signedSha256 }, headers: { "x-real-ip": "2001:db8:9:9::1" } });
  assert.deepEqual([checked.json.matches, checked.json.certificate.ip], [true, "2001:db8:1:2::abcd"]);
  assert.equal(checked.text.includes("/64"), false);
});

test("E3: the controller makes the key with publicLimitKey from the address the IP rule gives", () => {
  const source = fs.readFileSync(path.join(__dirname, "../src/controllers/pdfSignController.js"), "utf8");
  assert.match(source, /takePublicVerifySlot\(publicLimitKey\(clientIp\(req\)\.ip\)\)/);
});

// --- E4: the request log --------------------------------------------------------------------------------------

test("E4: requestLogUrl takes the query off every URL under /api/pdf-sign and under /api/public/pdf-sign", () => {
  const sha256 = "ab".repeat(32);
  const logged = (url) => service.requestLogUrl({ originalUrl: url, url });
  for (const [url, expected] of [
    // the public path (round 2 logged these with their query)
    [`/api/public/pdf-sign/verify?docId=DOC-7K2QF-9XW3M-H4T8B-2NZ6D&sha256=${sha256}`, "/api/public/pdf-sign/verify"],
    [`/api/public/pdf-sign/verify/?sha256=${sha256}`, "/api/public/pdf-sign/verify/"],
    [`/api/public/pdf-sign?sha256=${sha256}`, "/api/public/pdf-sign"],
    [`/api/public/pdf-sign/?sha256=${sha256}`, "/api/public/pdf-sign/"],
    [`/API/Public/PDF-Sign/Verify?SHA256=${sha256.toUpperCase()}`, "/API/Public/PDF-Sign/Verify"],
    [`/api/public/pdf-sign/anything/else?x=1&sha256=${sha256}`, "/api/public/pdf-sign/anything/else"],
    // the signed-in path, as in round 2
    [`/api/pdf-sign/certificates/DOC-7K2QF-9XW3M-H4T8B-2NZ6D?sha256=${sha256}`, "/api/pdf-sign/certificates/DOC-7K2QF-9XW3M-H4T8B-2NZ6D"],
    [`/api/pdf-sign?sha256=${sha256}`, "/api/pdf-sign"],
    [`/API/PDF-SIGN/certificates/X?sha256=${sha256}`, "/API/PDF-SIGN/certificates/X"],
    // the same URL written otherwise: repeated slashes, an encoded character, an absolute-form request target
    // (Express routes "GET http://host/api/pdf-sign/... HTTP/1.1"), dot segments
    [`/api//public//pdf-sign/verify?sha256=${sha256}`, "/api//public//pdf-sign/verify"],
    [`//api/pdf-sign/certificates/X?sha256=${sha256}`, "//api/pdf-sign/certificates/X"],
    [`/api/public/pdf%2Dsign/verify?sha256=${sha256}`, "/api/public/pdf%2Dsign/verify"],
    [`/api/public/pdf%2dsign%2Fverify?sha256=${sha256}`, "/api/public/pdf%2dsign%2Fverify"],
    [`http://127.0.0.1:4015/api/pdf-sign/certificates/X?sha256=${sha256}`, "http://127.0.0.1:4015/api/pdf-sign/certificates/X"],
    [`HTTP://reports.example.com/api/public/pdf-sign/verify?sha256=${sha256}`, "HTTP://reports.example.com/api/public/pdf-sign/verify"],
    [`/api/x/../public/pdf-sign/verify?sha256=${sha256}`, "/api/x/../public/pdf-sign/verify"],
    [`/api/public/./pdf-sign/verify?sha256=${sha256}`, "/api/public/./pdf-sign/verify"],
    // a fragment in a hand-made request target goes with the query
    [`/api/public/pdf-sign/verify#sha256=${sha256}`, "/api/public/pdf-sign/verify"],
    [`/api/pdf-sign/certificates/X#x?sha256=${sha256}`, "/api/pdf-sign/certificates/X"],
    // every other route is logged as morgan logs it by default
    ["/api/reports?month=2026-11", "/api/reports?month=2026-11"],
    ["/api/public/ownership/abc?token=1", "/api/public/ownership/abc?token=1"],
    ["/api/public/pdf-signature?x=1", "/api/public/pdf-signature?x=1"],
    ["/api/pdf-signs?x=1", "/api/pdf-signs?x=1"],
    ["/api/publicpdf-sign?x=1", "/api/publicpdf-sign?x=1"],
    ["/pdf-sign/verify?x=1", "/pdf-sign/verify?x=1"],
    ["/api/public/pdf-sign/verify", "/api/public/pdf-sign/verify"],
    ["", ""]
  ]) assert.equal(logged(url), expected, url);
  assert.equal(service.requestLogUrl({ url: `/api/public/pdf-sign/verify?sha256=${sha256}` }), "/api/public/pdf-sign/verify", "req.url when there is no originalUrl");
  assert.equal(service.requestLogUrl(undefined), "");
});

/** Waits until the request log holds `count` lines (morgan writes when the response has finished). */
async function logOf(count) {
  for (let attempt = 0; attempt < 100 && logLines.length < count; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  return logLines.slice(0);
}

test("E4: over HTTP, the request log (morgan as server.js sets it up) prints no hash for the public path and the signed-in path", async () => {
  const hashes = Array.from({ length: 6 }, (_, index) => String.fromCharCode(97 + index).repeat(2).padEnd(64, String(index)));
  const docId = "DOC-7K2QF-9XW3M-H4T8B-2NZ6D";
  logLines.length = 0;
  const answers = [
    // a hand-made GET of the public path (the application never sends it): 404, and logged without its query
    await call(`/api/public/pdf-sign/verify?docId=${docId}&sha256=${hashes[0]}`),
    // the same without the API key: 401
    await call(`/api/public/pdf-sign/verify?docId=${docId}&sha256=${hashes[1]}`, { key: null }),
    // the public check itself with a query it does not need
    await call(`/api/public/pdf-sign/verify?sha256=${hashes[2]}`, { method: "POST", body: { docId, sha256: hashes[3] } }),
    // the signed-in lookup (round 2's case)
    await call(`/api/pdf-sign/certificates/${docId}?sha256=${hashes[4]}`, { user: SIGNER }),
    // another route keeps its query in the log
    await call(`/api/reports?month=2026-11&sha=${hashes[5]}`)
  ];
  assert.deepEqual(answers.map((answer) => answer.status), [404, 401, 200, 200, 404]);
  const lines = await logOf(5);
  assert.equal(lines.length, 5, lines.join(""));
  const text = lines.join("");
  for (const hash of hashes.slice(0, 5)) assert.equal(text.includes(hash), false, "no file hash in the log: " + hash + "\n" + text);
  assert.ok(lines[0].includes("GET /api/public/pdf-sign/verify ") && lines[0].includes("404"), lines[0]);
  assert.ok(lines[1].includes("GET /api/public/pdf-sign/verify ") && lines[1].includes("401"), lines[1]);
  assert.ok(lines[2].includes("POST /api/public/pdf-sign/verify ") && lines[2].includes("200"), lines[2]);
  assert.ok(lines[3].includes(`GET /api/pdf-sign/certificates/${docId} `) && lines[3].includes("200"), lines[3]);
  assert.ok(lines[4].includes(`GET /api/reports?month=2026-11&sha=${hashes[5]} `), "other routes are logged as before: " + lines[4]);
});

// --- review of round 3 (E4): the path the ROUTER sees ------------------------------------------------------------
// requestLogUrl compared the target with the WHATWG URL parser; Express routes it with parseurl, which falls back to
// Node's legacy url.parse for a target that does not start with "/". That parser accepts authorities the WHATWG URL
// refuses (a port above 65535, an IPv4 address with a part above 255, a broken IPv6 literal, "http:/" with one slash,
// backslashes): the router served /api/pdf-sign/... while the log compared "http://h:99999/api/..." as written and
// printed its query, hash and all (review round3/backend e3e4.mjs, log-forms.mjs).

/** A target exactly as written, over a raw socket (fetch cannot send an absolute-form target); the status code. */
function rawRequest(target, headers = {}) {
  const net = require("node:net");
  const all = { host: "127.0.0.1", "x-api-key": KEY, connection: "close", ...headers };
  return new Promise((resolve, reject) => {
    const socket = net.connect(server.address().port, "127.0.0.1", () => {
      socket.write(`GET ${target} HTTP/1.1\r\n` + Object.entries(all).map(([name, value]) => `${name}: ${value}\r\n`).join("") + "\r\n");
    });
    let text = "";
    socket.setEncoding("latin1");
    socket.on("data", (chunk) => { text += chunk; });
    socket.on("end", () => resolve(Number((/^HTTP\/1\.1 (\d{3})/.exec(text) || [])[1])));
    socket.on("error", reject);
  });
}

test("review of round 3 (E4): a target whose authority only the router's parser accepts is logged without its query", () => {
  const sha256 = "cd".repeat(32);
  const logged = (url) => service.requestLogUrl({ originalUrl: url, url });
  for (const [url, expected] of [
    // the reviewer's five
    [`http://h:99999/api/pdf-sign/certificates/X?sha256=${sha256}`, "http://h:99999/api/pdf-sign/certificates/X"],
    [`http://h:65536/api/public/pdf-sign/verify?docId=DOC-7K2QF-9XW3M-H4T8B-2NZ6D&sha256=${sha256}`, "http://h:65536/api/public/pdf-sign/verify"],
    [`https://x:70000/api/pdf-sign/certificates/X?sha256=${sha256}`, "https://x:70000/api/pdf-sign/certificates/X"],
    [`http://999.999.999.999/api/pdf-sign/certificates/X?sha256=${sha256}`, "http://999.999.999.999/api/pdf-sign/certificates/X"],
    [`http://[1:2:3]/api/pdf-sign/certificates/X?sha256=${sha256}`, "http://[1:2:3]/api/pdf-sign/certificates/X"],
    // more of the same kind: user and password before a bad port, another scheme, one slash, upper case, backslashes
    [`http://u:p@h:99999/api/pdf-sign/certificates/X?sha256=${sha256}`, "http://u:p@h:99999/api/pdf-sign/certificates/X"],
    [`foo://h:70000/api/public/pdf-sign/verify?sha256=${sha256}`, "foo://h:70000/api/public/pdf-sign/verify"],
    [`http:/api/pdf-sign/certificates/X?sha256=${sha256}`, "http:/api/pdf-sign/certificates/X"],
    [`HTTP:/API/PUBLIC/PDF-SIGN/verify?sha256=${sha256}`, "HTTP:/API/PUBLIC/PDF-SIGN/verify"],
    [`http:\\\\h\\api\\pdf-sign\\certificates\\X?sha256=${sha256}`, "http:\\\\h\\api\\pdf-sign\\certificates\\X"],
    // the same forms for another route: logged as before, query and all
    [`http://h:99999/api/reports?month=2026-11`, "http://h:99999/api/reports?month=2026-11"],
    [`http:/api/health?probe=1`, "http:/api/health?probe=1"],
    // a target the router does not route under the prefixes ("api/..." without its slash): as before
    [`http:api/pdf-sign/certificates/X?x=1`, "http:api/pdf-sign/certificates/X?x=1"]
  ]) assert.equal(logged(url), expected, url);
});

test("review of round 3 (E4): over HTTP, absolute-form targets the router serves under the e-sign paths are logged without the hash", async () => {
  const docId = "DOC-7K2QF-9XW3M-H4T8B-2NZ6D";
  const hashes = Array.from({ length: 3 }, (_, index) => String.fromCharCode(100 + index).repeat(2).padEnd(64, String(index)));
  const auth = { authorization: "Bearer " + jwt.sign({ id: SIGNER }, process.env.JWT_SECRET) };
  logLines.length = 0;
  const statuses = [
    // the router serves these as /api/pdf-sign/certificates/<ID> (the lookup) and /api/public/pdf-sign/verify
    await rawRequest(`http://h:99999/api/pdf-sign/certificates/${docId}?sha256=${hashes[0]}`, auth),
    await rawRequest(`http://h:65536/api/public/pdf-sign/verify?docId=${docId}&sha256=${hashes[1]}`),
    // another route keeps its query in the log
    await rawRequest(`http://h:99999/api/reports?month=2026-11&sha=${hashes[2]}`)
  ];
  assert.deepEqual(statuses, [200, 404, 404]);
  const lines = await logOf(3);
  assert.equal(lines.length, 3, lines.join(""));
  const text = lines.join("");
  for (const hash of hashes.slice(0, 2)) assert.equal(text.includes(hash), false, "no file hash in the log: " + hash + "\n" + text);
  assert.ok(lines[0].includes(`GET http://h:99999/api/pdf-sign/certificates/${docId} `) && lines[0].includes("200"), lines[0]);
  assert.ok(lines[1].includes("GET http://h:65536/api/public/pdf-sign/verify ") && lines[1].includes("404"), lines[1]);
  assert.ok(lines[2].includes(`GET http://h:99999/api/reports?month=2026-11&sha=${hashes[2]} `), "other routes are logged as before: " + lines[2]);
});
