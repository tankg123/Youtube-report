// The IP address of the device that e-signs a PDF (the certificate of signing prints it), and the key of the
// public verification limit (publicLimitKey, made from that same address).
//
// Rule (BRIEF-ROUND2 D1, "only what the operator declared is believed"; it replaces BRIEF-ESIGN section 4, which
// believed X-Real-IP / X-Forwarded-For from every loopback or private connection and so let any caller on the
// server's machine or its LAN choose the address on the certificate):
//   - PDF_SIGN_CLIENT_IP_HEADER not set (the default): the address of the connection (the socket), always. No
//     header is read for the address.
//   - PDF_SIGN_CLIENT_IP_HEADER=<one header name> (x-real-ip, x-forwarded-for, cf-connecting-ip, ...): the
//     operator declares that the proxy in front of Node always writes this header. It is believed only on a
//     connection from a trusted proxy (PDF_SIGN_TRUSTED_PROXY), and then only its RIGHT-MOST entry counts, the one
//     the proxy wrote (a proxy appends what it saw on the right; whatever is on the left came from the client):
//     a plain address, or one with the port of the client's connection ("a.b.c.d:port", "[v6]:port"), and for a
//     declared `forwarded` (RFC 7239) the "for=" of its last element. When that entry is not an address ("unknown",
//     garbage), or on any other connection, the address of the connection. The scan never walks further left:
//     BRIEF-ROUND2 D1 words it "the right-most valid address", and read literally that believed a client's entry
//     whenever the proxy's own was not a plain address (review of round 2, repro-xff-port.mjs / repro-forwarded.mjs).
//   - PDF_SIGN_TRUSTED_PROXY: which connections come from that proxy, a comma-separated list of `loopback`
//     (127.0.0.0/8 and ::1), `private` (loopback plus 10/8, 172.16/12, 192.168/16, fc00::/7, fe80::/10), `any`, or
//     single IP addresses (compared in their normal form; no ranges). Not set = `loopback`; a value that holds
//     nothing usable counts as `loopback`; a value that holds something usable means exactly that.
//   - An IPv4-mapped IPv6 address is written as IPv4, an IPv6 zone is dropped. The raw X-Forwarded-For is returned
//     beside the address (the service stores it cut at 512 characters and never returns it), and `source` says
//     where the address came from: "connection" or the declared header's name in lower case (stored as ip_source,
//     never returned).
//   - `trust proxy` is deliberately NOT set on the application: it would change req.ip for every other route.
//
// The key of the public verification limit (BRIEF-ROUND3 E3, publicLimitKey): made from the address this rule gives
// (so a header that was not declared can still not reset the limit). An IPv4 address counts alone, as before (an
// IPv4-mapped IPv6 address is its IPv4 address); an IPv6 address counts by its /64 network, because one IPv6
// customer holds a whole /64 and can use a new address for every request. Only the limit uses the key: the recorded
// address of a signing is the address itself.
const net = require("node:net");

const MAX_FORWARDED_LENGTH = 512;
const CONNECTION = "connection";

function mappedV4(canonical) {
  // URL canonicalisation writes ::ffff:1.2.3.4 as ::ffff:102:304
  const match = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(canonical);
  if (!match) return null;
  const high = parseInt(match[1], 16);
  const low = parseInt(match[2], 16);
  return [high >> 8, high & 255, low >> 8, low & 255].join(".");
}

// -> the address in its canonical written form, or null when the text is not a single valid IP address.
// An IPv6 zone ("fe80::1%eth0") names an interface of the machine that saw the address, not a part of the
// device's address: it is dropped (it could otherwise carry any text onto a certificate, "%verified-by-notary").
function normalizeIp(value) {
  if (typeof value !== "string") return null;
  let text = value.trim();
  if (!text || text.length > 64) return null;
  if (text.includes("%")) text = text.slice(0, text.indexOf("%"));
  if (!text) return null;
  const kind = net.isIP(text);
  if (kind === 4) return text;
  if (kind !== 6) return null;
  let canonical;
  try {
    canonical = new URL("http://[" + text.toLowerCase() + "]/").hostname.slice(1, -1);
  } catch {
    return null;
  }
  return mappedV4(canonical) || canonical;
}

/** 127.0.0.0/8 and ::1 (an IPv4-mapped loopback address is written as IPv4 first). */
function isLoopback(ip) {
  const address = normalizeIp(ip);
  if (!address) return false;
  return net.isIPv4(address) ? address.split(".")[0] === "127" : address === "::1";
}

function isLoopbackOrPrivate(ip) {
  const address = normalizeIp(ip);
  if (!address) return false;
  if (net.isIPv4(address)) {
    const [a, b] = address.split(".").map(Number);
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  const bare = address;
  if (bare === "::1") return true;
  const first = parseInt(bare.split(":")[0] || "0", 16);
  return (first & 0xfe00) === 0xfc00 /* fc00::/7 unique local */ || (first & 0xffc0) === 0xfe80 /* fe80::/10 link local */;
}

function headerText(req, name) {
  const value = req.headers?.[String(name).toLowerCase()];
  if (Array.isArray(value)) return value.join(",");
  return typeof value === "string" ? value : "";
}

// One entry as a proxy writes it: a plain address, or with the port of the client's connection ("203.0.113.5:51000",
// "[2001:db8::7]:51000"; Azure Application Gateway and IIS ARR append it so), or an IPv6 address in brackets.
// An RFC 7239 node may carry an obfuscated port ("_abc"). -> the address in normal form, or null.
const WITH_PORT_V4 = /^(\d{1,3}(?:\.\d{1,3}){3}):(?:\d{1,5}|_[A-Za-z0-9._-]{1,64})$/;
const BRACKETED_V6 = /^\[([^\][\s]+)\](?::(?:\d{1,5}|_[A-Za-z0-9._-]{1,64}))?$/;
function addressOfEntry(entry) {
  const text = String(entry || "").trim();
  if (!text) return null;
  const plain = normalizeIp(text);
  if (plain) return plain;
  const v4 = WITH_PORT_V4.exec(text);
  if (v4) return normalizeIp(v4[1]);
  const v6 = BRACKETED_V6.exec(text);
  if (v6 && net.isIPv6(v6[1].split("%")[0])) return normalizeIp(v6[1]);
  return null;
}

/** `text` cut at every `separator` that is not inside a quoted string (RFC 7230 quoted-string, backslash escapes). */
function splitOutsideQuotes(text, separator) {
  const parts = [];
  let current = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted && char === "\\" && index + 1 < text.length) {
      current += char + text[index + 1];
      index += 1;
      continue;
    }
    if (char === "\"") quoted = !quoted;
    if (char === separator && !quoted) {
      parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts;
}

/**
 * The `for=` node of the LAST element of a Forwarded header (RFC 7239), unquoted; null when it has none or two.
 * The elements are cut at every comma, quotes or not: the element a proxy appends holds no comma (an address, a
 * port, an obfuscated node have none), so a client's unbalanced quote on the left cannot swallow it.
 */
function forwardedForOfLastElement(text) {
  const elements = text.split(",");
  const last = elements[elements.length - 1];
  let node = null;
  for (const pair of splitOutsideQuotes(last, ";")) {
    const equals = pair.indexOf("=");
    if (equals === -1) {
      if (pair.trim()) return null; // not a forwarded-pair: the element is not one a proxy wrote
      continue;
    }
    if (pair.slice(0, equals).trim().toLowerCase() !== "for") continue;
    if (node !== null) return null; // a parameter occurs at most once in an element
    let value = pair.slice(equals + 1).trim();
    if (value.startsWith("\"")) {
      if (value.length < 2 || !value.endsWith("\"")) return null;
      value = value.slice(1, -1).replace(/\\(.)/g, "$1");
    }
    node = value;
  }
  return node;
}

/**
 * The address in the declared header: ONLY its right-most entry, the one the trusted proxy wrote (a proxy appends on
 * the right; everything left of it came from the client). For `forwarded`, the `for=` of the last element. When that
 * entry is not an address (a proxy that writes "unknown", an obfuscated node, garbage): null, and the connection's
 * address is recorded. The scan never walks left: an entry the client wrote is never believed (review of round 2:
 * walking left past a proxy's "<client>:<port>" or "for=..." entry let the caller choose the recorded address).
 */
function proxyEntryOf(name, text) {
  const value = String(text || "");
  if (!value.trim()) return null;
  if (name === "forwarded") return addressOfEntry(forwardedForOfLastElement(value));
  const entries = value.split(",");
  return addressOfEntry(entries[entries.length - 1]);
}

/** The header the operator declared (PDF_SIGN_CLIENT_IP_HEADER), in lower case, or "" (not set, or not a header name). */
function declaredHeaderName() {
  const name = String(process.env.PDF_SIGN_CLIENT_IP_HEADER || "").trim().toLowerCase();
  return /^[a-z0-9-]{1,64}$/.test(name) ? name : "";
}

/**
 * PDF_SIGN_TRUSTED_PROXY read: { any, loopback, private, addresses: Set }. Keywords in any letter case; single
 * addresses in their normal form; anything else in the list is ignored. Nothing usable (not set, empty, nonsense)
 * gives `loopback`.
 */
function trustedProxyRule() {
  const rule = { any: false, loopback: false, private: false, addresses: new Set() };
  let usable = false;
  for (const entry of String(process.env.PDF_SIGN_TRUSTED_PROXY || "").split(",")) {
    const text = entry.trim();
    const keyword = text.toLowerCase();
    if (keyword === "any" || keyword === "loopback" || keyword === "private") {
      rule[keyword] = true;
      usable = true;
      continue;
    }
    const address = normalizeIp(text);
    if (address) {
      rule.addresses.add(address);
      usable = true;
    }
  }
  if (!usable) rule.loopback = true;
  return rule;
}

/** Is the connection from `socketIp` (normalized, or null) one of the trusted proxies? */
function fromTrustedProxy(socketIp, rule = trustedProxyRule()) {
  if (rule.any) return true;
  if (!socketIp) return false;
  return (rule.loopback && isLoopback(socketIp)) || (rule.private && isLoopbackOrPrivate(socketIp)) || rule.addresses.has(socketIp);
}

// -> { ip: string | null, forwardedFor: string | null, source: "connection" | <declared header name> }
// forwardedFor is the raw X-Forwarded-For (stored, never returned), whatever was believed
function clientIp(req) {
  const socketIp = normalizeIp(req?.socket?.remoteAddress || req?.connection?.remoteAddress || "");
  const forwardedRaw = headerText(req || {}, "x-forwarded-for");
  const forwardedFor = forwardedRaw ? forwardedRaw.slice(0, MAX_FORWARDED_LENGTH) : null;
  const declared = declaredHeaderName();
  if (declared && fromTrustedProxy(socketIp)) {
    const fromHeader = proxyEntryOf(declared, headerText(req, declared));
    if (fromHeader) return { ip: fromHeader, forwardedFor, source: declared };
  }
  return { ip: socketIp, forwardedFor, source: CONNECTION };
}

/** The eight 16-bit groups of an IPv6 address in the normal form of normalizeIp (hex groups, at most one "::"). */
function ipv6Groups(address) {
  const gap = address.indexOf("::");
  if (gap === -1) return address.split(":");
  const left = gap ? address.slice(0, gap).split(":") : [];
  const right = address.slice(gap + 2) ? address.slice(gap + 2).split(":") : [];
  return [...left, ...new Array(8 - left.length - right.length).fill("0"), ...right];
}

/**
 * The key of the public verification limit for an address (BRIEF-ROUND3 E3): an IPv4 address itself (an
 * IPv4-mapped IPv6 address as its IPv4 address); for IPv6 the first 64 bits, written in one fixed form: the normal
 * form of the network's first address followed by "/64" ("2001:db8:1:2::/64", "2001:db8::/64", "::/64" for ::1).
 * null when `ip` is not an address (the limit then counts it under "unknown", as before). A key is never recorded.
 */
function publicLimitKey(ip) {
  const address = normalizeIp(ip);
  if (!address) return null;
  if (net.isIPv4(address)) return address;
  const network = normalizeIp(ipv6Groups(address).slice(0, 4).join(":") + "::");
  return network ? network + "/64" : null;
}

module.exports = { clientIp, normalizeIp, isLoopback, isLoopbackOrPrivate, trustedProxyRule, fromTrustedProxy, publicLimitKey };
