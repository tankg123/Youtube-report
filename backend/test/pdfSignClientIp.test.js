// The IP address of the signing device (the certificate of signing prints it): the rule of round 2 (BRIEF-ROUND2
// D1, "only what the operator declared is believed") for every combination of connection and headers, including
// the connections an HTTP test from 127.0.0.1 cannot make (the LAN, the internet, IPv6).
//
// Rewritten in round 2 ON PURPOSE: round 1 believed X-Real-IP / X-Forwarded-For from every loopback or private
// connection (BRIEF-ESIGN section 4), so any caller on the server's own machine or on its LAN chose the address
// that the certificate prints, and a rotating header got round the public limit (security review of 2026-12-02,
// "The client chooses the recorded IP"; reproductions review-security/probe-http.mjs sections 6 and 7,
// probe-lan.mjs, ip-unit.cjs). The tests of normalizeIp and isLoopbackOrPrivate are kept as they were.
const assert = require("node:assert/strict");
const test = require("node:test");
const { clientIp, normalizeIp, isLoopbackOrPrivate } = require("../src/services/pdfSignClientIp");

const request = (remoteAddress, headers = {}) => ({ socket: { remoteAddress }, headers });
const ENV = ["PDF_SIGN_CLIENT_IP_HEADER", "PDF_SIGN_TRUSTED_PROXY"];
function setEnv(values = {}) {
  for (const name of ENV) delete process.env[name];
  Object.assign(process.env, values);
}
test.beforeEach(() => setEnv());
test.after(() => setEnv());

// connections as the socket reports them
const LOOPBACK = ["127.0.0.1", "127.9.9.9", "::1", "::ffff:127.0.0.1"];
const LAN = ["192.168.1.179", "10.0.0.2", "172.18.0.3", "fd00::2", "fe80::5%eth0", "::ffff:192.168.0.9"];
const INTERNET = ["203.0.113.77", "::ffff:203.0.113.78", "2001:db8::77", "172.32.0.1", "100.64.0.1"];
// what a caller can send to choose its address
const FORGED = [
  {},
  { "x-real-ip": "8.8.8.8" },
  { "x-forwarded-for": "6.6.6.6, 7.7.7.7" },
  { "x-forwarded-for": ["6.6.6.6", "7.7.7.7"] },
  { forwarded: "for=9.9.9.9;proto=https" },
  { forwarded: "for=\"[2001:db8::9]\";by=10.0.0.1" },
  { "cf-connecting-ip": "5.5.5.5" },
  { "true-client-ip": "4.4.4.4", "x-client-ip": "3.3.3.3" },
  { "x-real-ip": "fe80::1%verified-by-notary" },
  { "x-real-ip": "8.8.8.8", "x-forwarded-for": "7.7.7.7", forwarded: "for=9.9.9.9", "cf-connecting-ip": "5.5.5.5" }
];
const rawForwardedFor = (headers) => {
  const value = headers["x-forwarded-for"];
  if (value === undefined) return null;
  return Array.isArray(value) ? value.join(",") : value;
};

test("normalizeIp: valid addresses in canonical form, IPv4-mapped IPv6 as IPv4, everything else null", () => {
  for (const [input, expected] of [
    ["203.0.113.5", "203.0.113.5"], [" 203.0.113.5 ", "203.0.113.5"], ["::ffff:203.0.113.5", "203.0.113.5"],
    ["::FFFF:203.0.113.5", "203.0.113.5"], ["::ffff:cb00:7105", "203.0.113.5"], ["0:0:0:0:0:ffff:203.0.113.5", "203.0.113.5"],
    ["2001:DB8:0:0:0:0:0:1", "2001:db8::1"], ["::1", "::1"],
    ["203.0.113.5:8080", null], ["[2001:db8::1]", null], ["unknown", null], ["", null], [undefined, null], ["999.1.1.1", null],
    ["203.0.113.5, 198.51.100.1", null]
  ]) assert.equal(normalizeIp(input), expected, String(input));
});

test("isLoopbackOrPrivate: loopback, RFC 1918, IPv6 unique-local and link-local; public addresses are not", () => {
  for (const ip of ["127.0.0.1", "127.9.9.9", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.179", "::1", "::ffff:127.0.0.1",
    "::ffff:192.168.0.2", "fd12:3456::1", "fc00::1", "fe80::1"]) assert.equal(isLoopbackOrPrivate(ip), true, ip);
  for (const ip of ["8.8.8.8", "172.15.0.1", "172.32.0.1", "192.169.0.1", "11.0.0.1", "2001:db8::1", "::ffff:8.8.8.8", "fec0::1", "garbage", ""]) {
    assert.equal(isLoopbackOrPrivate(ip), false, ip);
  }
});

test("no PDF_SIGN_CLIENT_IP_HEADER (the default): the connection's address is recorded, always, whatever the caller sends", () => {
  for (const connection of [...LOOPBACK, ...LAN, ...INTERNET]) {
    for (const headers of FORGED) {
      const label = connection + " " + JSON.stringify(headers);
      assert.deepEqual(clientIp(request(connection, headers)),
        { ip: normalizeIp(connection), forwardedFor: rawForwardedFor(headers), source: "connection" }, label);
    }
  }
  // round 1's reproductions: loopback + X-Real-IP 8.8.8.8 gave 8.8.8.8, XFF "6.6.6.6, 7.7.7.7" gave 7.7.7.7, the LAN
  // 192.168.1.179 + X-Real-IP 203.0.113.77 gave 203.0.113.77, nginx-style XFF plus a client X-Real-IP gave 9.9.9.9
  assert.equal(clientIp(request("127.0.0.1", { "x-real-ip": "8.8.8.8" })).ip, "127.0.0.1");
  assert.equal(clientIp(request("127.0.0.1", { "x-forwarded-for": "6.6.6.6, 7.7.7.7" })).ip, "127.0.0.1");
  assert.equal(clientIp(request("192.168.1.179", { "x-real-ip": "203.0.113.77" })).ip, "192.168.1.179");
  assert.equal(clientIp(request("127.0.0.1", { "x-real-ip": "9.9.9.9", "x-forwarded-for": "9.9.9.9, 198.51.100.7" })).ip, "127.0.0.1");
});

test("a trusted proxy alone believes nothing: without a declared header PDF_SIGN_TRUSTED_PROXY changes nothing", () => {
  for (const trusted of ["loopback", "private", "any", "127.0.0.1, 192.168.1.179"]) {
    setEnv({ PDF_SIGN_TRUSTED_PROXY: trusted });
    for (const connection of ["127.0.0.1", "::1", "192.168.1.179", "203.0.113.77"]) {
      assert.deepEqual(clientIp(request(connection, { "x-real-ip": "8.8.8.8", "x-forwarded-for": "7.7.7.7" })),
        { ip: normalizeIp(connection), forwardedFor: "7.7.7.7", source: "connection" }, trusted + " " + connection);
    }
  }
});

test("an unusable header name counts as no setting: the connection's address", () => {
  for (const name of ["", "   ", "bad header name!", "x real ip", "x-real-ip;", "x_real_ip", "a".repeat(65), "x-real-ip,x-forwarded-for"]) {
    setEnv({ PDF_SIGN_CLIENT_IP_HEADER: name });
    for (const connection of ["127.0.0.1", "192.168.1.179"]) {
      assert.deepEqual(clientIp(request(connection, { "x-real-ip": "198.51.100.10", "x-forwarded-for": "198.51.100.11" })),
        { ip: connection, forwardedFor: "198.51.100.11", source: "connection" }, JSON.stringify(name) + " " + connection);
    }
  }
});

test("the declared header from a loopback connection (the default trusted proxy): believed, its right-most entry (the proxy's own)", () => {
  setEnv({ PDF_SIGN_CLIENT_IP_HEADER: " X-Real-IP " });
  for (const connection of LOOPBACK) {
    const socketIp = normalizeIp(connection);
    const ipOf = (headers) => clientIp(request(connection, headers));
    const believed = (value, expected) => assert.deepEqual(ipOf({ "x-real-ip": value }), { ip: expected, forwardedFor: null, source: "x-real-ip" },
      connection + " " + JSON.stringify(value));
    const fallsBack = (headers) => assert.deepEqual(ipOf(headers), { ip: socketIp, forwardedFor: rawForwardedFor(headers), source: "connection" },
      connection + " " + JSON.stringify(headers));
    believed("198.51.100.1", "198.51.100.1");
    believed(" 198.51.100.1 ", "198.51.100.1");
    // IPv6 forms
    believed("2001:DB8:0:0:0:0:0:1", "2001:db8::1");
    believed("2001:db8::1", "2001:db8::1");
    believed("::1", "::1");
    believed("fe80::1%eth0", "fe80::1");
    believed("fe80::1%verified-by-notary", "fe80::1");
    // an IPv4-mapped address is written as IPv4
    believed("::ffff:198.51.100.2", "198.51.100.2");
    believed("::FFFF:c633:6402", "198.51.100.2");
    // a list: the right-most entry, the one the proxy wrote (a proxy appends on the right)
    believed("6.6.6.6, 198.51.100.3", "198.51.100.3");
    // CHANGED in the round-2 fix pass ON PURPOSE (review of round 2, "A declared forwarding header is believed past
    // the proxy's own entry"): this line expected 198.51.100.3, the right-most VALID entry, so the scan walked left
    // past the proxy's own entry into what the client wrote. The right-most entry is "junk": nothing is believed.
    fallsBack({ "x-real-ip": "6.6.6.6,198.51.100.3, , junk" });
    assert.deepEqual(ipOf({ "x-real-ip": ["6.6.6.6", "198.51.100.4"] }), { ip: "198.51.100.4", forwardedFor: null, source: "x-real-ip" });
    // a port written by the proxy is no part of the address (CHANGED with the line above: "1.2.3.4:5678" and
    // "[2001:db8::1]" fell back to the connection; they are the written forms of an address and are read)
    believed("1.2.3.4:5678", "1.2.3.4");
    believed("[2001:db8::1]", "2001:db8::1");
    believed("[2001:DB8::1]:443", "2001:db8::1");
    // garbage falls back to the connection
    for (const value of ["junk", "", "  ", "unknown", "999.1.1.1", ", ,", "%zone", "1.2.3.4:", "1.2.3.4:abc", "[1.2.3.4]:80", "[junk]:80", "2001:db8::1:80:"]) {
      fallsBack({ "x-real-ip": value });
    }
    fallsBack({});
    // only the declared header is read: the others are whatever the caller sent
    fallsBack({ "x-forwarded-for": "198.51.100.5", forwarded: "for=198.51.100.6", "cf-connecting-ip": "198.51.100.7" });
    assert.deepEqual(ipOf({ "x-real-ip": "198.51.100.8", "x-forwarded-for": "6.6.6.6" }), { ip: "198.51.100.8", forwardedFor: "6.6.6.6", source: "x-real-ip" });
  }
});

test("the declared header is any header the proxy writes: X-Forwarded-For (right-most entry), CF-Connecting-IP", () => {
  setEnv({ PDF_SIGN_CLIENT_IP_HEADER: "x-forwarded-for" });
  // nginx with proxy_add_x_forwarded_for: the client's own X-Forwarded-For and X-Real-IP stay on the left / unread
  assert.deepEqual(clientIp(request("127.0.0.1", { "x-real-ip": "9.9.9.9", "x-forwarded-for": "9.9.9.9, 198.51.100.7" })),
    { ip: "198.51.100.7", forwardedFor: "9.9.9.9, 198.51.100.7", source: "x-forwarded-for" });
  assert.equal(clientIp(request("127.0.0.1", { "x-forwarded-for": ["9.9.9.9", "198.51.100.8"] })).ip, "198.51.100.8");
  assert.deepEqual(clientIp(request("127.0.0.1", { "x-forwarded-for": "junk" })), { ip: "127.0.0.1", forwardedFor: "junk", source: "connection" });
  setEnv({ PDF_SIGN_CLIENT_IP_HEADER: "CF-Connecting-IP" });
  // cloudflared (a Cloudflare Tunnel) connects from loopback
  assert.deepEqual(clientIp(request("::1", { "cf-connecting-ip": "2001:db8::42", "x-real-ip": "6.6.6.6" })),
    { ip: "2001:db8::42", forwardedFor: null, source: "cf-connecting-ip" });
  // the Forwarded header (RFC 7239): the "for=" of its last element, the one the proxy wrote. CHANGED in the
  // round-2 fix pass ON PURPOSE: this expected the connection ("not understood"), but the scan then walked left
  // into a client's plain "9.9.9.8, for=..." (review of round 2, repro-forwarded.mjs); now it is read as written.
  setEnv({ PDF_SIGN_CLIENT_IP_HEADER: "forwarded" });
  assert.deepEqual(clientIp(request("127.0.0.1", { forwarded: "for=198.51.100.9" })), { ip: "198.51.100.9", forwardedFor: null, source: "forwarded" });
});

test("round-2 review: a declared header counts only for the proxy's own, right-most entry; nothing left of it is ever believed", () => {
  // review-security/repro-forwarded.mjs and repro-xff-port.mjs: a proxy whose own entry is not a plain address
  // (Azure Application Gateway and IIS ARR append "<client>:<port>", Squid with forwarded_for off "unknown", an
  // RFC 7239 proxy "for=...") let the scan walk left into what the client wrote: 6.6.6.6 / 9.9.9.8 were recorded,
  // printed and verified, and the honest signer got the proxy's own 127.0.0.1.
  const from = (connection, headers) => clientIp(request(connection, headers));
  const believedAs = (header, value, expected, connection = "127.0.0.1") => {
    const headers = { [header]: value };
    assert.deepEqual(from(connection, headers), { ip: expected, forwardedFor: rawForwardedFor(headers), source: header }, header + ": " + value);
  };
  const connectionFor = (header, value, connection = "127.0.0.1") => {
    const headers = { [header]: value };
    assert.deepEqual(from(connection, headers), { ip: normalizeIp(connection), forwardedFor: rawForwardedFor(headers), source: "connection" }, header + ": " + value);
  };

  setEnv({ PDF_SIGN_CLIENT_IP_HEADER: "x-forwarded-for" });
  // the proxy's own entry with a port: the address the proxy saw, never the client's 6.6.6.6
  believedAs("x-forwarded-for", "6.6.6.6, 192.168.1.179:54923", "192.168.1.179");
  believedAs("x-forwarded-for", "6.6.6.6, [2001:db8::7]:51000", "2001:db8::7");
  believedAs("x-forwarded-for", "6.6.6.6, 203.0.113.50:51000", "203.0.113.50");
  believedAs("x-forwarded-for", "192.168.1.179:54923", "192.168.1.179");
  believedAs("x-forwarded-for", "6.6.6.6, [::ffff:203.0.113.51]:443", "203.0.113.51");
  // the proxy's own entry that is no address: the connection, never an entry further left
  for (const value of ["6.6.6.6, unknown", "6.6.6.6, ", "6.6.6.6,", "6.6.6.6, junk", "6.6.6.6, _hidden", "6.6.6.6, 192.168.1.179:port",
    "6.6.6.6, for=192.168.1.179", "6.6.6.6, 203.0.113.50 203.0.113.51", "6.6.6.6, [2001:db8::7", "6.6.6.6, 2001:db8::7]:5"]) {
    connectionFor("x-forwarded-for", value);
  }
  // the same on a LAN proxy that the operator trusts
  setEnv({ PDF_SIGN_CLIENT_IP_HEADER: "x-forwarded-for", PDF_SIGN_TRUSTED_PROXY: "private" });
  believedAs("x-forwarded-for", "6.6.6.6, 203.0.113.50:51000", "203.0.113.50", "192.168.1.10");
  connectionFor("x-forwarded-for", "6.6.6.6, unknown", "192.168.1.10");

  // Forwarded (RFC 7239), declared: the "for=" of the LAST element, quoted or not, with or without a port
  setEnv({ PDF_SIGN_CLIENT_IP_HEADER: "forwarded" });
  believedAs("forwarded", "9.9.9.8, for=192.168.1.179", "192.168.1.179");
  believedAs("forwarded", "9.9.9.8, for=\"[2001:db8::7]:51000\"", "2001:db8::7");
  believedAs("forwarded", "for=6.6.6.6, for=\"[2001:db8::7]\"", "2001:db8::7");
  believedAs("forwarded", "for=6.6.6.6;proto=http, For=\"192.0.2.43:47011\";proto=https;by=203.0.113.43", "192.0.2.43");
  believedAs("forwarded", "for=6.6.6.6, proto=https; for=192.0.2.44 ;by=_proxy", "192.0.2.44");
  believedAs("forwarded", "for=\"6.6.6.6, 7.7.7.7\", for=192.0.2.45", "192.0.2.45");
  believedAs("forwarded", "for=192.0.2.46:_port", "192.0.2.46");
  // a client's unbalanced quote on the left does not swallow the proxy's element
  believedAs("forwarded", "for=\"6.6.6.6, for=192.0.2.49", "192.0.2.49");
  for (const value of ["9.9.9.8", "for=6.6.6.6, 9.9.9.8", "for=6.6.6.6, for=unknown", "for=6.6.6.6, for=_hidden", "for=6.6.6.6, proto=https",
    "for=6.6.6.6, ", "for=6.6.6.6;for=7.7.7.7", "for=6.6.6.6, for=\"a,b\"", "for=6.6.6.6, for=\"192.0.2.47", "for=6.6.6.6, for=", "for=6.6.6.6, by=192.0.2.48"]) {
    connectionFor("forwarded", value);
  }

  // X-Real-IP / CF-Connecting-IP hold one address: a second line or a list is read the same way, right-most only
  setEnv({ PDF_SIGN_CLIENT_IP_HEADER: "x-real-ip" });
  believedAs("x-real-ip", "6.6.6.6, 192.168.1.179", "192.168.1.179");
  connectionFor("x-real-ip", "6.6.6.6, unknown");
  setEnv({ PDF_SIGN_CLIENT_IP_HEADER: "cf-connecting-ip" });
  connectionFor("cf-connecting-ip", "6.6.6.6, ");
});

test("the declared header from the LAN or the internet, with the default PDF_SIGN_TRUSTED_PROXY: not believed", () => {
  for (const trusted of [undefined, "", "   "]) {
    setEnv({ PDF_SIGN_CLIENT_IP_HEADER: "x-real-ip", ...(trusted === undefined ? {} : { PDF_SIGN_TRUSTED_PROXY: trusted }) });
    for (const connection of [...LAN, ...INTERNET]) {
      for (const headers of FORGED) {
        assert.deepEqual(clientIp(request(connection, headers)),
          { ip: normalizeIp(connection), forwardedFor: rawForwardedFor(headers), source: "connection" },
          JSON.stringify(trusted) + " " + connection + " " + JSON.stringify(headers));
      }
    }
    // the loopback connection is still believed
    assert.equal(clientIp(request("127.0.0.1", { "x-real-ip": "198.51.100.20" })).ip, "198.51.100.20", JSON.stringify(trusted));
  }
  // round 1's reproduction with the header declared: a client that reaches Node directly forged cf-connecting-ip
  setEnv({ PDF_SIGN_CLIENT_IP_HEADER: "cf-connecting-ip" });
  assert.deepEqual(clientIp(request("203.0.113.9", { "cf-connecting-ip": "1.2.3.4" })), { ip: "203.0.113.9", forwardedFor: null, source: "connection" });
});

/** -> which of the connections are believed under PDF_SIGN_TRUSTED_PROXY = trusted (header x-real-ip declared). */
function believedFrom(trusted, connections) {
  setEnv({ PDF_SIGN_CLIENT_IP_HEADER: "x-real-ip", ...(trusted === undefined ? {} : { PDF_SIGN_TRUSTED_PROXY: trusted }) });
  return connections.filter((connection) => {
    const result = clientIp(request(connection, { "x-real-ip": "198.51.100.99" }));
    if (result.source === "x-real-ip") {
      assert.equal(result.ip, "198.51.100.99");
      return true;
    }
    assert.deepEqual(result, { ip: normalizeIp(connection), forwardedFor: null, source: "connection" });
    return false;
  });
}

test("PDF_SIGN_TRUSTED_PROXY: loopback, private, any", () => {
  const all = [...LOOPBACK, ...LAN, ...INTERNET];
  for (const trusted of [undefined, "loopback", "LOOPBACK", " loopback "]) {
    assert.deepEqual(believedFrom(trusted, all), LOOPBACK, JSON.stringify(trusted));
  }
  for (const trusted of ["private", "Private", "loopback,private"]) {
    assert.deepEqual(believedFrom(trusted, all), [...LOOPBACK, ...LAN], trusted);
  }
  // the edges of the private ranges
  assert.deepEqual(believedFrom("private", ["172.16.0.1", "172.31.255.255", "172.15.255.255", "172.32.0.0", "10.255.255.255", "11.0.0.0",
    "192.168.255.255", "192.169.0.0", "fc00::1", "fdff::1", "fe00::1", "fe80::1", "febf::1", "fec0::1", "169.254.1.1"]),
  ["172.16.0.1", "172.31.255.255", "10.255.255.255", "192.168.255.255", "fc00::1", "fdff::1", "fe80::1", "febf::1"]);
  for (const trusted of ["any", "ANY", " any ", "loopback, any"]) {
    assert.deepEqual(believedFrom(trusted, all), all, trusted);
  }
});

test("PDF_SIGN_TRUSTED_PROXY: single addresses, compared in their normal form; several; a list replaces the default", () => {
  assert.deepEqual(believedFrom("10.0.0.2", ["10.0.0.2", "::ffff:10.0.0.2", "10.0.0.3", "127.0.0.1", "::1", "203.0.113.77"]), ["10.0.0.2", "::ffff:10.0.0.2"]);
  assert.deepEqual(believedFrom("::ffff:10.0.0.2", ["10.0.0.2", "10.0.0.3"]), ["10.0.0.2"]);
  assert.deepEqual(believedFrom("2001:DB8:0:0:0:0:0:10", ["2001:db8::10", "2001:db8::11", "127.0.0.1"]), ["2001:db8::10"]);
  assert.deepEqual(believedFrom("fe80::1%eth0", ["fe80::1", "fe80::1%eth1", "fe80::2"]), ["fe80::1", "fe80::1%eth1"]);
  // several
  assert.deepEqual(believedFrom("10.0.0.2, 2001:db8::10 ,loopback", ["10.0.0.2", "2001:db8::10", "127.0.0.1", "::1", "10.0.0.3", "192.168.1.1"]),
    ["10.0.0.2", "2001:db8::10", "127.0.0.1", "::1"]);
  assert.deepEqual(believedFrom("203.0.113.1,203.0.113.2", ["203.0.113.1", "203.0.113.2", "203.0.113.3", "127.0.0.1"]), ["203.0.113.1", "203.0.113.2"]);
  // something usable in the list: only that (the nonsense beside it adds nothing, loopback is not added)
  assert.deepEqual(believedFrom("garbage, 10.0.0.2", ["10.0.0.2", "127.0.0.1"]), ["10.0.0.2"]);
});

test("PDF_SIGN_TRUSTED_PROXY that holds nothing usable counts as loopback", () => {
  const connections = ["127.0.0.1", "::1", "10.0.0.2", "192.168.1.179", "203.0.113.77"];
  for (const trusted of ["", "   ", ",,,", "nonsense", "true", "1", "yes", "*", "10.0.0.0/8", "0.0.0.0/0", "999.1.1.1", "127.0.0.1:4015",
    "[::1]", "local", "lan", "none", "privat", "loopback-only"]) {
    assert.deepEqual(believedFrom(trusted, connections), ["127.0.0.1", "::1"], JSON.stringify(trusted));
  }
});

test("a connection without an address: no address, unless the operator trusts any connection", () => {
  assert.deepEqual(clientIp(request(undefined, { "x-real-ip": "1.2.3.4" })), { ip: null, forwardedFor: null, source: "connection" });
  setEnv({ PDF_SIGN_CLIENT_IP_HEADER: "x-real-ip" });
  assert.deepEqual(clientIp(request(undefined, { "x-real-ip": "1.2.3.4" })), { ip: null, forwardedFor: null, source: "connection" });
  setEnv({ PDF_SIGN_CLIENT_IP_HEADER: "x-real-ip", PDF_SIGN_TRUSTED_PROXY: "any" });
  assert.deepEqual(clientIp(request(undefined, { "x-real-ip": "1.2.3.4" })), { ip: "1.2.3.4", forwardedFor: null, source: "x-real-ip" });
  assert.deepEqual(clientIp({ headers: {} }), { ip: null, forwardedFor: null, source: "connection" });
});

test("the raw X-Forwarded-For is kept (bounded) beside the address, whatever is believed", () => {
  const long = Array.from({ length: 100 }, (_, index) => "198.51.100." + (index % 250)).join(", ");
  const plain = clientIp(request("127.0.0.1", { "x-forwarded-for": long }));
  assert.equal(plain.forwardedFor.length, 512);
  assert.equal(plain.forwardedFor, long.slice(0, 512));
  assert.equal(plain.ip, "127.0.0.1", "not declared: the connection");
  setEnv({ PDF_SIGN_CLIENT_IP_HEADER: "x-forwarded-for" });
  const declared = clientIp(request("127.0.0.1", { "x-forwarded-for": long }));
  assert.equal(declared.forwardedFor.length, 512);
  assert.equal(declared.ip, "198.51.100.99", "declared: the right-most entry of the whole header, not of the stored cut");
  assert.deepEqual(clientIp(request(undefined)), { ip: null, forwardedFor: null, source: "connection" });
});

test("an IPv6 zone is no part of a device's address: it is dropped, so no free text reaches the certificate", () => {
  // (review 2026-12-02: X-Real-IP "fe80::1%verified-by-notary" was recorded and printed as it came)
  assert.equal(normalizeIp("fe80::1%verified-by-notary"), "fe80::1");
  assert.equal(normalizeIp("FE80::1%eth0"), "fe80::1");
  assert.equal(normalizeIp("fe80::1%"), "fe80::1");
  assert.equal(normalizeIp("%zone"), null);
  // round 2: the header is read only when declared (round 1 read it from every loopback connection)
  assert.equal(clientIp(request("127.0.0.1", { "x-real-ip": "fe80::1%verified-by-notary" })).ip, "127.0.0.1");
  setEnv({ PDF_SIGN_CLIENT_IP_HEADER: "x-real-ip" });
  assert.equal(clientIp(request("127.0.0.1", { "x-real-ip": "fe80::1%verified-by-notary" })).ip, "fe80::1");
  assert.equal(clientIp(request("fe80::5%eth0")).ip, "fe80::5", "the socket's own zone is dropped as well");
});
