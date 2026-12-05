// What a verification result says (signing/esign/verify/verifyText.js), and two rules of the section and the
// public page that a reading of the source can prove: nothing is written into the page as HTML, and the
// modules loaded at start import nothing of the engine or of the HTTP client.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { hasTranslation, translate } from "../src/i18n/index.js";
import { STATUS } from "../src/pages/pdfEditor/signing/esign/verify/verifyState.js";
import * as verifyText from "../src/pages/pdfEditor/signing/esign/verify/verifyText.js";
import { causeSentence, certificateFacts, describeAnswer, formatServerTime, methodLabel, previousSentence } from "../src/pages/pdfEditor/signing/esign/verify/verifyText.js";

// (round 2: keys of the public form only; round 1's signedPages is no longer in an answer. No consentAt: a record
// made before round 2, so that the list of facts below is the one of round 1.)
const certificate = {
  docId: "DOC-7K2QX-M9D4R-T3B8N-W5H6P",
  status: "completed",
  signerName: "Trần Thị Bích Ngọc",
  signerEmail: "ngoc@example.com",
  emailVerified: true,
  ip: "2001:db8::1",
  method: "type",
  page: 1,
  pageCount: 4,
  previousDocId: null,
  createdAt: "2026-12-02T07:03:05.000Z"
};

test("every answer has a headline in both languages; tones", () => {
  const cases = [
    [{ status: STATUS.CHECKING }, "info"],
    [{ status: STATUS.MATCH }, "success"],
    [{ status: STATUS.MISMATCH, certificate: { status: "completed" } }, "warning"],
    [{ status: STATUS.NOT_FOUND }, "warning"],
    [{ status: STATUS.SIGNED_OUT }, "info"],
    [{ status: STATUS.FAILED, cause: "offline" }, "error"]
  ];
  for (const [answer, tone] of cases) {
    const described = describeAnswer(answer);
    assert.equal(described.tone, tone, answer.status);
    assert.ok(hasTranslation(described.headline, "vi"), described.headline);
    if (described.detail) assert.ok(hasTranslation(described.detail, "vi"), described.detail);
  }
  for (const status of [STATUS.IDLE, STATUS.READING, STATUS.NONE, undefined]) assert.equal(describeAnswer({ status }), null);
});

test("a mismatch of a signing that was never completed says so", () => {
  assert.equal(describeAnswer({ status: STATUS.MISMATCH, certificate: { status: "pending" } }).detail, "The signing with this ID was never completed.");
  assert.equal(describeAnswer({ status: STATUS.MISMATCH, certificate: { status: "completed" } }).detail, "It was changed after the signing, or the ID was copied from another file.");
});

test("the causes of 'could not be made', with the 429 sentence of its own", () => {
  assert.match(causeSentence("rate-limited"), /Too many checks/);
  assert.match(causeSentence("offline"), /could not be reached/);
  assert.match(causeSentence("server"), /could not answer/);
  assert.match(causeSentence("refused"), /refused/);
  assert.equal(causeSentence("unknown"), null);
  for (const cause of ["rate-limited", "offline", "server", "refused"]) assert.ok(hasTranslation(causeSentence(cause), "vi"));
});

test("the server's time: local with its offset, and UTC, exactly as the certificate page prints it", async () => {
  // (integration: the panel and the public page are compared with the printed page, so both use the engine's form)
  assert.deepEqual(formatServerTime("2026-12-02T07:03:05.000Z", 420), { local: "2026-12-02 14:03:05 (UTC+07:00)", utc: "2026-12-02 07:03:05 UTC" });
  assert.deepEqual(formatServerTime("2026-12-31T23:30:00Z", -330), { local: "2026-12-31 18:00:00 (UTC-05:30)", utc: "2026-12-31 23:30:00 UTC" });
  assert.deepEqual(formatServerTime("2026-01-01T00:00:00Z", 0), { local: "2026-01-01 00:00:00 (UTC+00:00)", utc: "2026-01-01 00:00:00 UTC" });
  assert.equal(formatServerTime("not a time"), null);
  assert.equal(formatServerTime(null), null);
  assert.ok(formatServerTime("2026-12-02T07:03:05Z").utc.endsWith("UTC"));
  const engine = await import("../src/pages/pdfEditor/engine/esign/index.js");
  const date = new Date("2026-12-02T07:03:05.000Z");
  assert.deepEqual(formatServerTime(date.toISOString(), 420), engine.formatSigningTime(date, 420));
});

test("the facts of a match are the server's, in order, nothing invented", () => {
  // (review of 2026-12-02: no page count the signer's browser sent; UTC first, the reader's own time zone in a
  // note; completedAt is shown when the certificate has it, pdfEsignReview.test.mjs)
  const rows = certificateFacts(certificate, { offsetMinutes: 420 });
  assert.deepEqual(rows.map((row) => row.key), ["docId", "signer", "email", "signedAt", "ip", "method"]);
  const byKey = Object.fromEntries(rows.map((row) => [row.key, row]));
  assert.equal(byKey.signer.value, "Trần Thị Bích Ngọc");
  assert.equal(byKey.email.verified, true);
  assert.equal(byKey.signedAt.value, "2026-12-02 07:03:05 UTC");
  assert.deepEqual(byKey.signedAt.note, { key: "{time} in your time zone", params: { time: "2026-12-02 14:03:05 (UTC+07:00)" } });
  assert.equal(byKey.ip.value, "2001:db8::1");
  assert.equal(byKey.ip.note, undefined, "a public address needs no note");
  assert.equal(byKey.method.value, "Typed from the name");
  assert.equal(byKey.method.translate, true);
  for (const row of rows) assert.ok(hasTranslation(row.label, "vi"), row.label);
  const sparse = certificateFacts({ docId: certificate.docId, signerName: null, signerEmail: "x@y.z", emailVerified: false, previousDocId: "DOC-11111-22222-33333-44444" });
  assert.deepEqual(sparse.map((row) => row.key), ["docId", "email", "follows"]);
  assert.equal(sparse[1].verified, false);
  assert.deepEqual(certificateFacts(null), []);
});

test("methods and the certificate followed", () => {
  for (const method of ["draw", "type", "upload", "saved"]) assert.ok(hasTranslation(methodLabel(method), "vi"), method);
  assert.equal(methodLabel("other"), null);
  assert.equal(previousSentence(certificate, null), null);
  const following = { ...certificate, previousDocId: "DOC-11111-22222-33333-44444" };
  assert.match(previousSentence(following, null), /no certificate of signing with that ID/);
  // (review of 2026-12-02: what the signer's browser reported, worded as such)
  assert.match(previousSentence(following, { previousMatches: true }), /According to the signer, this signing started from exactly the file/);
  assert.match(previousSentence(following, { previousMatches: false }), /did not start from exactly the file/);
});

test("the Vietnamese sentences use the words of the glossary", () => {
  assert.equal(translate("Certificate of signing", {}, "vi"), "Chứng chỉ ký");
  assert.equal(translate("Document ID", {}, "vi"), "Mã tài liệu");
  assert.equal(translate("Signer", {}, "vi"), "Người ký");
  assert.equal(translate("Signing email", {}, "vi"), "Email ký");
  assert.equal(translate("IP address of the signing device", {}, "vi"), "IP máy ký");
  assert.equal(translate("Signed at", {}, "vi"), "Thời điểm ký");
  assert.equal(translate("Verify", {}, "vi"), "Kiểm tra");
  assert.equal(translate("Verify a certificate of signing", {}, "vi"), "Kiểm tra chứng chỉ ký");
  // never "chứng thư" for the certificate of signing (that is the X.509 certificate)
  for (const key of ["Certificate of signing {docId}: this file is exactly the file that was e-signed.", "Checking the certificate of signing…", "This server has no certificate of signing with this ID."]) {
    assert.doesNotMatch(translate(key, { docId: "X" }, "vi"), /chứng thư/i, key);
  }
});

// ---- BRIEF-ROUND2 ----------------------------------------------------------------------------------------------------

test("D1: a loopback address is 'the server's own local address', printed after the address; no dead entry", () => {
  const rowOf = (ip) => certificateFacts({ ...certificate, ip }).find((row) => row.key === "ip");
  for (const ip of ["::1", "127.0.0.1"]) {
    assert.equal(rowOf(ip).note.key, "(the server's own local address)", ip);
    assert.equal(rowOf(ip).note.inline, true, `${ip}: the label stands after the address, in the ordinary text face`);
    assert.equal(rowOf(ip).mono, true, "the address itself keeps its fixed-width face");
  }
  // (round 3, E1, changed on purpose: a private address may be a proxy's on the server's local network; round 2's
  // label presented it as the device's, and the next test pins that its key is gone)
  assert.equal(rowOf("192.168.1.20").note.key, "(address on the server's local network)");
  assert.equal(rowOf("192.168.1.20").note.inline, true);
  assert.equal(rowOf("203.113.152.7").note, undefined);
  assert.equal(translate("(the server's own local address)", {}, "vi"), "(địa chỉ nội bộ của chính máy chủ)");
  assert.equal(translate("(address on the server's local network)", {}, "vi"), "(địa chỉ trong mạng nội bộ của máy chủ)");
  const dictionary = fs.readFileSync(new URL("../src/i18n/vi/pdfEditorEsignVerify.js", import.meta.url), "utf8");
  assert.doesNotMatch(dictionary, /same computer as the server/, "the old key goes away with its entry");
  // the time-zone note stays a line of its own under the value
  const signedAt = certificateFacts(certificate, { offsetMinutes: 420 }).find((row) => row.key === "signedAt");
  assert.notEqual(signedAt.note.inline, true);
});

test("round 3 (E1): every private address (the brief's list) is labelled as an address on the server's local network, in both languages", () => {
  const rowOf = (ip) => certificateFacts({ ...certificate, ip }).find((row) => row.key === "ip");
  const label = "(address on the server's local network)";
  // 10/8, 172.16/12, 192.168/16, 169.254/16, 100.64/10, fc00::/7, fe80::/10, and a mapped IPv4 one
  for (const ip of ["10.0.0.5", "172.16.3.4", "172.31.255.1", "192.168.1.179", "169.254.0.9", "100.64.1.1", "fd12:3456:789a:1abc:abcd:ef01:2345:6789", "fc00::1", "fe80::1", "::ffff:192.168.1.179"]) {
    assert.deepEqual(rowOf(ip).note, { key: label, params: {}, inline: true }, ip);
    assert.equal(rowOf(ip).value, ip, `${ip}: the address itself as the server recorded it`);
  }
  assert.equal(translate(label, {}, "vi"), "(địa chỉ trong mạng nội bộ của máy chủ)");
  // loopback and public addresses are unchanged
  assert.equal(rowOf("127.0.0.1").note.key, "(the server's own local address)");
  for (const ip of ["203.0.113.9", "2001:db8::1"]) assert.equal(rowOf(ip).note, undefined, ip);
  // the old label is gone with its entry
  assert.equal(hasTranslation("(local network address)", "vi"), false);
  const dictionary = fs.readFileSync(new URL("../src/i18n/vi/pdfEditorEsignVerify.js", import.meta.url), "utf8");
  assert.ok(!dictionary.includes('"(local network address)"'), "no dead entry");
});

test("D1 / D9.4: the panel and the public page print the fixed-width face on the address only, the label in the text face", () => {
  const section = fs.readFileSync(new URL("../src/pages/pdfEditor/signing/esign/verify/EsignVerifySection.jsx", import.meta.url), "utf8");
  const page = fs.readFileSync(new URL("../src/pages/VerifySignaturePage.jsx", import.meta.url), "utf8");
  // round 1 put the monospace class on the whole <dd>, so the label after the address inherited it
  assert.doesNotMatch(section, /<dd className=\{row\.mono/);
  assert.doesNotMatch(page, /<dd className=\{`[^`]*row\.mono/);
  for (const [name, source, mono] of [["section", section, "pdfx-mono"], ["page", page, "font-mono"]]) {
    assert.match(source, new RegExp(`<span className=\\{row\\.mono \\? "${mono}"`), `${name}: the value in its own span`);
    assert.match(source, /row\.note\.inline/, `${name}: an inline note after the value`);
  }
});

test("D3: the consent is a fact of a match when the server recorded it; the provenance says who gave it", () => {
  const withConsent = certificateFacts({ ...certificate, consentAt: "2026-12-02T07:03:05.000Z" }, { offsetMinutes: 420 });
  const consent = withConsent.find((row) => row.key === "consent");
  assert.ok(consent, "the consent row");
  assert.equal(consent.label, "Consent to sign electronically");
  assert.equal(consent.value, "Recorded by the server");
  assert.equal(consent.translate, true);
  assert.equal(translate("Consent to sign electronically", {}, "vi"), "Đồng ý ký điện tử");
  assert.equal(translate("Recorded by the server", {}, "vi"), "Máy chủ đã ghi nhận");
  assert.deepEqual(withConsent.map((row) => row.key), ["docId", "signer", "email", "signedAt", "ip", "method", "consent"]);
  // a record made before round 2 (consentAt null): nothing is invented
  assert.equal(certificateFacts({ ...certificate, consentAt: null }).some((row) => row.key === "consent"), false);
  assert.equal(certificateFacts(certificate).some((row) => row.key === "consent"), false);
  // the line under the facts: the consent is given by the signer and recorded by the server
  assert.equal(typeof verifyText.provenanceOf, "function");
  const lines = verifyText.provenanceOf(withConsent);
  assert.deepEqual(lines, [verifyText.PROVENANCE, verifyText.CONSENT_PROVENANCE]);
  assert.match(verifyText.CONSENT_PROVENANCE, /given by the signer and recorded by the server/);
  assert.ok(hasTranslation(verifyText.CONSENT_PROVENANCE, "vi"));
  assert.deepEqual(verifyText.provenanceOf(certificateFacts(certificate)), [verifyText.PROVENANCE]);
  assert.deepEqual(verifyText.provenanceOf([]), []);
});

test("D4: the banner for an ID the server does not know, in the warning tone; only an answer of the server makes a banner", () => {
  assert.equal(typeof verifyText.bannerOf, "function");
  const notFound = verifyText.bannerOf(STATUS.NOT_FOUND);
  assert.equal(notFound.tone, "warning");
  assert.equal(notFound.text, "Certificate of signing {docId}: this server has no record of it. What is printed in the file is not confirmed.");
  assert.equal(
    translate(notFound.text, { docId: "DOC-X" }, "vi"),
    "Chứng chỉ ký DOC-X: máy chủ này không có bản ghi nào. Những gì in trong tệp không được xác nhận."
  );
  assert.deepEqual(verifyText.bannerOf(STATUS.MATCH), { tone: "success", text: "Certificate of signing {docId}: this file is exactly the file that was e-signed." });
  assert.deepEqual(verifyText.bannerOf(STATUS.MISMATCH), { tone: "warning", text: "Certificate of signing {docId}: this file is not the file that was e-signed." });
  for (const status of [STATUS.FAILED, STATUS.SIGNED_OUT, STATUS.CHECKING, STATUS.READING, STATUS.NONE, STATUS.IDLE, undefined]) {
    assert.equal(verifyText.bannerOf(status), null, String(status));
  }
  const banner = fs.readFileSync(new URL("../src/pages/pdfEditor/signing/esign/verify/EsignVerifyBanner.jsx", import.meta.url), "utf8");
  assert.match(banner, /bannerOf\(/, "the banner shows what bannerOf says");
  assert.doesNotMatch(banner, /status !== STATUS\.MATCH && status !== STATUS\.MISMATCH/, "round 1 showed only match and mismatch");
});

const FILES = [
  "../src/pages/VerifySignaturePage.jsx",
  "../src/pages/pdfEditor/signing/esign/verify/EsignVerifySection.jsx",
  "../src/pages/pdfEditor/signing/esign/verify/EsignVerifyBanner.jsx",
  "../src/pages/pdfEditor/signing/esign/verify/verifyHooks.js",
  "../src/pages/pdfEditor/signing/esign/verify/verifyState.js",
  "../src/pages/pdfEditor/signing/esign/verify/verifyText.js",
  "../src/pages/pdfEditor/signing/esign/verify/docId.js",
  "../src/pages/pdfEditor/signing/esign/verify/sha256.js"
];
const read = (relative) => fs.readFileSync(new URL(relative, import.meta.url), "utf8");

test("nothing is written into the page as HTML", () => {
  for (const file of FILES) {
    const source = read(file);
    assert.doesNotMatch(source, /dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML|document\.write/, file);
  }
});

test("the modules loaded at start import nothing of the engine, of axios or of the HTTP client statically", () => {
  for (const file of FILES) {
    const source = read(file);
    const statics = [...source.matchAll(/^import\s[^;]*?from\s+"([^"]+)"/gm)].map((match) => match[1]);
    for (const specifier of statics) {
      // (integration: the two library-free modules of the engine, the ID pattern and the printed form of a time,
      // may be imported statically; they import nothing themselves, checked below)
      if (/engine\/esign\/(ids|facts)\.js$/.test(specifier)) continue;
      assert.doesNotMatch(specifier, /engine\/esign|esignApi|axios|api\/api|engine\/lib|pdf-lib|verifyDeps/, `${file} imports ${specifier}`);
    }
  }
  for (const free of ["../src/pages/pdfEditor/engine/esign/ids.js", "../src/pages/pdfEditor/engine/esign/facts.js"]) {
    assert.deepEqual([...read(free).matchAll(/^\s*import\s/gm)], [], `${free} imports nothing`);
  }
  // the lazy module is the one place that names them
  const deps = read("../src/pages/pdfEditor/signing/esign/verify/verifyDeps.js");
  assert.match(deps, /import\("\.\.\/esignApi\.js"\)/);
  assert.match(deps, /import\("\.\.\/\.\.\/\.\.\/engine\/esign\/index\.js"\)/);
});
