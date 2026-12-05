// What the Signatures panel and the banner say (signing/verdict.js), from REAL reports of engine/sign
// inspectSignatures() for the cases that matter (self-signed, a chain to a trusted certificate, a forged byte,
// a second signature, content appended after signing) and from hand-made reports for the partial cases.
// The rules that must never break: nothing is "valid" (green) without trust.status "trusted" AND intact bytes
// AND a verified signature value AND a coverage that still stands for the document; and the level shown is
// never better than the engine's own verdict (the truth table below: engine fields in, level and sentences out).
// What may be added to a file after a signature has its own suite: tests/pdfSignAdditions.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { SUBFILTER_PKCS7, createSelfSigned, inspectSignatures, loadPkcs12, signPdf } from "../src/pages/pdfEditor/engine/sign/index.js";
import {
  LEVELS, LEVEL_ICONS, LEVEL_LABELS, LEVEL_RANK, LEVEL_TONES, bannerOf, describeAdditions, describeIntegrity, describeTrust, describeTrustFailures, integrityOf, levelOf, listSignatures,
  cardWords, certificationChipOf, goToLabel, readableName, signingTimeOf, summarize, timeLineOf, trustOf
} from "../src/pages/pdfEditor/signing/verdict.js";
import { hasTranslation, t as translate } from "../src/i18n/index.js";
import { CERTS, KEYS, P12, PASSWORD } from "./helpers/pdfSignFixtures.mjs";
import { appendContentRevision, craftSignedPdf, handMadeCms, makeSignablePdf, makeTestCertificate } from "./helpers/pdfSignKit.mjs";

const SIGNED_AT = new Date("2026-11-16T01:00:00Z");
const NOW = new Date("2026-11-16T03:00:00Z");
/** The translator of the tests: the English text with its {placeholders} filled in. */
const t = (text, params = {}) => String(text).replace(/\{(\w+)\}/g, (whole, name) => (name in params ? String(params[name]) : whole));
const entry = (report, patch = {}) => ({ sourceId: "s1", name: "contract.pdf", status: "done", report, ...patch });
const bannerText = (summary) => {
  const banner = bannerOf(summary);
  return banner ? t(banner.text, banner.params) : null;
};

const made = {};
test.before(async () => {
  made.pdf = await makeSignablePdf({ objectStreams: false });
  made.self = await createSelfSigned({ commonName: "Nguyễn Văn An", organization: "ANS Network", keyType: "P-256", now: new Date("2026-06-01T00:00:00Z") });
  made.signer1 = await loadPkcs12(P12.aes256.bytes, PASSWORD);
  made.signer2 = await loadPkcs12(P12.signer2.bytes, PASSWORD);
  made.selfSigned = (await signPdf(made.pdf, { signer: made.self, signingTime: SIGNED_AT })).bytes;
  made.chained = (await signPdf(made.pdf, { signer: made.signer1, signingTime: SIGNED_AT, reason: "Đồng ý" })).bytes;
  made.twice = (await signPdf(made.chained, { signer: made.signer2, signingTime: new Date(SIGNED_AT.getTime() + 60000) })).bytes;
});

const inspect = (bytes, trusted = []) => inspectSignatures(bytes, { trustedCertificates: trusted, now: NOW });
/** One byte changed inside the signed range: in the data of the first content stream. */
function forge(bytes) {
  const forged = bytes.slice();
  const at = Buffer.from(forged).indexOf("stream") + 12;
  assert.ok(at > 12 && at < forged.length / 2, "a stream early in the file");
  forged[at] ^= 0x01;
  return forged;
}

test("verdict: a self-signed signature is intact but never green; trusting that very certificate is the user's own decision", async () => {
  const report = await inspect(made.selfSigned);
  const [signature] = report.signatures;
  assert.equal(levelOf(signature), "unverified");
  assert.equal(trustOf(signature).state, "self-signed");
  assert.deepEqual(integrityOf(signature), { content: true, value: true, coverage: "whole-file", state: "intact", laterSignatures: 0, laterTimestamps: 0, onlyValidationData: false, changes: [], warnings: [], undetermined: [], additions: [] });
  assert.equal(describeIntegrity(integrityOf(signature), t).text, "Not modified since signing");
  assert.equal(describeTrust(trustOf(signature), t).text, "Self-signed certificate: the signer's identity is not confirmed");
  const summary = summarize([entry(report)]);
  assert.equal(summary.state, "ready");
  assert.equal(summary.worst, "unverified");
  assert.deepEqual(bannerOf(summary), { tone: "warning", level: "unverified", text: "This document has 1 digital signature. Its signer is not verified.", params: {} });

  const trusted = await inspect(made.selfSigned, [made.self.certificate]);
  assert.equal(levelOf(trusted.signatures[0]), "valid");
  assert.equal(trustOf(trusted.signatures[0]).state, "trusted");
  assert.equal(bannerText(summarize([entry(trusted)])), "This document has 1 digital signature. It is valid.");
  // another self-signed certificate in the list changes nothing
  const other = await createSelfSigned({ commonName: "Nguyễn Văn An", keyType: "P-256" });
  assert.equal(levelOf((await inspect(made.selfSigned, [other.certificate])).signatures[0]), "unverified");
});

test("verdict: a chain to a certificate of the trust list reads Valid; without the list the issuer is unknown", async () => {
  const plain = await inspect(made.chained);
  assert.equal(levelOf(plain.signatures[0]), "unverified");
  assert.equal(trustOf(plain.signatures[0]).state, "unknown-issuer");
  assert.equal(describeTrust(trustOf(plain.signatures[0]), t).text, "The issuer is not in your list of trusted certificates on this device.");

  const trusted = await inspect(made.chained, [CERTS.rootCa]);
  const [signature] = trusted.signatures;
  assert.equal(levelOf(signature), "valid");
  assert.deepEqual(trustOf(signature), { state: "trusted", anchor: "ANS Test Root CA", failures: [], mismatch: false });
  assert.match(describeTrust(trustOf(signature), t).text, /leads to ANS Test Root CA/);
  assert.deepEqual(signingTimeOf(signature), { value: "2026-11-16T01:00:00.000Z", source: "signer" });
  const banner = bannerOf(summarize([entry(trusted)]));
  assert.equal(banner.tone, "success");
  assert.equal(banner.level, "valid");
});

test("verdict: a forged byte inside the signed range is Invalid, whoever the signer is", async () => {
  const forged = forge(made.chained);
  for (const trust of [[], [CERTS.rootCa]]) {
    const report = await inspect(forged, trust);
    const [signature] = report.signatures;
    assert.equal(signature.digestMatches, false);
    assert.equal(levelOf(signature), "invalid");
    const integrity = integrityOf(signature);
    assert.equal(integrity.state, "modified");
    assert.equal(integrity.content, false);
    assert.equal(describeIntegrity(integrity, t).text, "Modified after signing");
    const banner = bannerOf(summarize([entry(report)]));
    assert.deepEqual([banner.tone, banner.level, banner.text], ["error", "invalid", "This document has 1 digital signature. It is invalid."]);
  }
  // the certificate chain of a forged file may still be perfectly fine: trust and integrity are separate facts
  assert.equal(trustOf((await inspect(forged, [CERTS.rootCa])).signatures[0]).state, "trusted");
});

test("verdict: a second signature: the first covers an earlier version (harmless), newest first, the worst state wins", async () => {
  const report = await inspect(made.twice, [CERTS.rootCa]);
  const listed = listSignatures(report);
  assert.deepEqual(listed.map((item) => item.signature.index), [2, 1]);
  assert.deepEqual(listed.map((item) => item.level), ["valid", "valid"]);
  const earlier = integrityOf(listed[1].signature);
  assert.equal(earlier.state, "earlier");
  assert.equal(earlier.coverage, "revision");
  assert.equal(earlier.laterSignatures, 1);
  assert.equal(describeIntegrity(earlier, t).text, "This signature covers an earlier version of the document. Added later: 1 signature.");
  assert.equal(describeIntegrity(integrityOf(listed[0].signature), t).text, "Not modified since signing");
  assert.equal(bannerText(summarize([entry(report)])), "This document has 2 digital signatures. All are valid.");

  // without the trust list both are "signer not verified"
  const untrusted = summarize([entry(await inspect(made.twice))]);
  assert.equal(bannerText(untrusted), "This document has 2 digital signatures. 2 have a signer that is not verified.");
  // one valid, one invalid: the invalid one decides
  const mixed = summarize([entry(report), entry(await inspect(forge(made.chained), [CERTS.rootCa]), { sourceId: "s2" })]);
  assert.equal(mixed.total, 3);
  assert.deepEqual(mixed.counts, { valid: 2, warnings: 0, unverified: 0, unknown: 0, certificate: 0, invalid: 1 });
  assert.equal(mixed.worst, "invalid");
  assert.deepEqual([bannerOf(mixed).tone, bannerText(mixed)], ["error", "This document has 3 digital signatures. 1 is invalid."]);
});

// signing#11: the banner counted signatures as people
test("verdict: one person who signs twice makes two signatures, not two people", async () => {
  const again = (await signPdf(made.chained, { signer: made.signer1, signingTime: new Date(SIGNED_AT.getTime() + 60000) })).bytes;
  const report = await inspect(again, [CERTS.rootCa]);
  assert.deepEqual(report.signatures.map((signature) => signature.signerName), ["Nguyễn Văn An", "Nguyễn Văn An"]);
  const summary = summarize([entry(report)]);
  assert.deepEqual([summary.signatures, summary.total, "signers" in summary], [2, 2, false]);
  const text = bannerText(summary);
  assert.equal(text, "This document has 2 digital signatures. All are valid.");
  assert.doesNotMatch(text, /people|person/);
  // the Vietnamese sentence speaks of signatures too, without the passive "ký bởi"
  const banner = bannerOf(summary);
  const vietnamese = translate(banner.text, banner.params, "vi");
  assert.equal(vietnamese, "Tài liệu có 2 chữ ký số. Tất cả đều hợp lệ.");
  assert.doesNotMatch(vietnamese, /ký bởi|người/);
});

// signing#2 and signing#5, from real reports: what the engine calls "valid-with-warnings" or an error of the
// certificate was shown as "Valid" / "Valid, signer not verified"
test("verdict: a weak checksum is never plain green; a certificate that was not valid or not for signing has a level of its own", async () => {
  const sha1 = await craftSignedPdf(made.pdf, {
    prepare: { subFilter: SUBFILTER_PKCS7 },
    container: (signed) => handMadeCms(signed, { certificate: CERTS.signer1, privateKeyPkcs8: KEYS.signer1, certificates: [CERTS.signer1, CERTS.intermediateCa, CERTS.rootCa], hash: "sha1" })
  });
  let report = await inspect(sha1, [CERTS.rootCa]);
  let [signature] = report.signatures;
  assert.deepEqual([signature.verdict, signature.trust.status, signature.problems.map((problem) => problem.code)], ["valid-with-warnings", "trusted", ["SIGN_WEAK_DIGEST"]]);
  assert.equal(levelOf(signature), "warnings");
  assert.deepEqual(bannerOf(summarize([entry(report)])), { tone: "warning", level: "warnings", text: "This document has 1 digital signature. It carries warnings.", params: {} });
  // without trust the worse of the two states is shown
  assert.equal(levelOf((await inspect(sha1)).signatures[0]), "unverified");

  // a certificate whose key usage excludes signing (here: its own issuer, and the user trusts exactly that certificate)
  const encryptionOnly = makeTestCertificate({ commonName: "Encryption only", keyUsage: [0x20, 5] });
  const wrongUsage = await craftSignedPdf(made.pdf, {
    prepare: { subFilter: SUBFILTER_PKCS7 },
    container: (signed) => handMadeCms(signed, { certificate: encryptionOnly.certificate, privateKeyPkcs8: encryptionOnly.privateKeyPkcs8, certificates: [encryptionOnly.certificate] })
  });
  for (const trust of [[], [encryptionOnly.certificate]]) {
    report = await inspect(wrongUsage, trust);
    [signature] = report.signatures;
    assert.deepEqual([signature.digestMatches, signature.signatureValid, signature.verdict], [true, true, "valid-with-warnings"]);
    assert.ok(signature.problems.some((problem) => problem.code === "CERT_KEY_USAGE_NO_SIGNING" && problem.severity === "warning"));
    assert.equal(levelOf(signature), "certificate", `trust list of ${trust.length}`);
    assert.deepEqual(bannerOf(summarize([entry(report)])), { tone: "error", level: "certificate", text: "This document has 1 digital signature. It was made with a certificate that was not valid.", params: {} });
  }

  // a certificate that had expired years before the document was signed
  const old = await createSelfSigned({ commonName: "Đỗ Hết Hạn", keyType: "P-256", years: 1, now: new Date("2020-01-01T00:00:00Z") });
  const expired = (await signPdf(made.pdf, { signer: old, signingTime: SIGNED_AT })).bytes;
  for (const trust of [[], [old.certificate], [CERTS.rootCa]]) {
    report = await inspect(expired, trust);
    [signature] = report.signatures;
    assert.deepEqual([signature.digestMatches, signature.signatureValid, signature.verdict, signature.problems.map((problem) => problem.code)], [true, true, "invalid", ["CERT_EXPIRED_AT_SIGNING"]]);
    assert.equal(levelOf(signature), "certificate", `trust list of ${trust.length}`);
    assert.doesNotMatch(LEVEL_LABELS[levelOf(signature)], /^Valid/, "the word Valid is not in this label");
    const banner = bannerOf(summarize([entry(report)]));
    assert.deepEqual([banner.tone, banner.level], ["error", "certificate"]);
  }
});

test("verdict: content appended after the signature: the signature covers an earlier version and no longer stands for the document", async () => {
  const appended = await appendContentRevision(made.chained, "APPENDED AFTER SIGNING: amount is 9999 USD");
  const report = await inspect(appended, [CERTS.rootCa]);
  const [signature] = report.signatures;
  // the engine's three facts: the signed bytes are intact, the value verifies, but only an earlier revision is covered
  assert.deepEqual([signature.digestMatches, signature.signatureValid, signature.coverage.status, signature.verdict], [true, true, "revision", "document-changed"]);
  assert.equal(levelOf(signature), "invalid", "a trusted signer does not make a changed document valid");
  const integrity = integrityOf(signature);
  assert.equal(integrity.state, "changed-later");
  assert.ok(integrity.changes.some((change) => change.code === "SIGN_CHANGE_PAGE_CONTENT"), JSON.stringify(integrity.changes));
  const words = describeIntegrity(integrity, t, (change) => `changed: ${change.code} page ${change.params.page ?? ""}`.trim());
  assert.equal(words.tone, "bad");
  assert.match(words.text, /covers an earlier version of the document/);
  assert.ok(words.details.some((detail) => detail.startsWith("changed: SIGN_CHANGE_PAGE_CONTENT page 1")), JSON.stringify(words.details));
  assert.equal(bannerText(summarize([entry(report)])), "This document has 1 digital signature. It is invalid.");
});

// ---- hand-made reports: the partial cases ------------------------------------------------------------------

const report = (patch = {}) => ({
  index: 1,
  kind: "signature",
  digestMatches: true,
  signatureValid: true,
  integrity: { digestMatches: true, signatureValid: true, ok: true },
  coverage: { status: "whole-file" },
  trust: { status: "trusted", reason: "anchored", anchorCommonName: "Root" },
  problems: [],
  verdict: "valid",
  ...patch
});

// The truth table: engine fields in, level out. The level is never better than the truth and never better than
// the engine's own verdict (second review: "valid-with-warnings" read plain green, an expired certificate read
// "Valid, signer not verified", an unsigned addition read "data for checking signatures").
test("verdict: the level table (nothing unknown is ever shown as valid, no level is better than the engine's verdict)", () => {
  const warning = (code, params = {}) => ({ code, severity: "warning", params });
  const earlier = (changes, patch = {}) => report({ coverage: { status: "revision" }, changesAfterSigning: { classification: "signatures-only", items: [], laterSignatures: [], onlyValidationData: false, ...changes }, ...patch });
  const item = (code, params = {}, more = {}) => ({ code, params, allowed: true, ...more });
  const cases = [
    ["everything holds", report(), "valid"],
    // the engine's "valid-with-warnings" is its own level, whatever the warning is
    ["a missing PAdES attribute", report({ verdict: "valid-with-warnings", problems: [warning("SIGN_PADES_NO_SIGNING_CERTIFICATE")] }), "warnings"],
    ["a weak checksum (SHA-1)", report({ verdict: "valid-with-warnings", problems: [warning("SIGN_WEAK_DIGEST", { algorithm: "SHA-1" })] }), "warnings"],
    ["a short key", report({ verdict: "valid-with-warnings", problems: [warning("CERT_WEAK_KEY", { bits: 1024 })] }), "warnings"],
    ["a legacy format", report({ verdict: "valid-with-warnings", problems: [warning("SIGN_LEGACY_SUBFILTER", { subFilter: "adbe.pkcs7.sha1" })] }), "warnings"],
    ["the verdict alone says so", report({ verdict: "valid-with-warnings" }), "warnings"],
    ["a warning the verdict forgot is still a warning", report({ verdict: "valid", problems: [warning("SIGN_CHAIN_BROKEN")] }), "warnings"],
    ["information does not take the green away", report({ problems: [{ code: "CERT_EXPIRED_SINCE", severity: "info", params: {} }] }), "valid"],
    ["warnings without trust: the signer comes first", report({ verdict: "valid-with-warnings", problems: [warning("SIGN_WEAK_DIGEST")], trust: { status: "not-checked" } }), "unverified"],
    ["trust was not checked", report({ trust: { status: "not-checked", reason: "no-trusted-certificates" } }), "unverified"],
    ["untrusted", report({ trust: { status: "untrusted", reason: "no-path" } }), "unverified"],
    ["no trust object at all", report({ trust: undefined }), "unverified"],
    // the signer's certificate: outside its validity at the signing time, or not issued for signing
    ["the certificate had expired when the document was signed", report({ verdict: "invalid", trust: { status: "untrusted", reason: "path-not-valid" }, problems: [{ code: "CERT_EXPIRED_AT_SIGNING", severity: "error" }] }), "certificate"],
    ["not yet valid at signing, whatever the trust says", report({ verdict: "invalid", problems: [{ code: "CERT_NOT_YET_VALID_AT_SIGNING", severity: "error" }] }), "certificate"],
    ["a key usage that excludes signing, signer trusted", report({ verdict: "valid-with-warnings", problems: [warning("CERT_KEY_USAGE_NO_SIGNING")] }), "certificate"],
    ["an extended key usage that excludes signing, no trust", report({ verdict: "valid-with-warnings", problems: [warning("CERT_EKU_NOT_FOR_SIGNING")], trust: { status: "not-checked" } }), "certificate"],
    ["an expired certificate does not hide a changed document", report({ verdict: "invalid", digestMatches: false, problems: [{ code: "CERT_EXPIRED_AT_SIGNING", severity: "error" }] }), "invalid"],
    ["the digest does not match", report({ digestMatches: false, integrity: { ok: false }, verdict: "invalid" }), "invalid"],
    ["the signature value does not verify", report({ signatureValid: false, verdict: "invalid" }), "invalid"],
    ["a structural error (byte range not from the start)", report({ verdict: "invalid", problems: [{ code: "SIGN_BYTE_RANGE_NOT_FROM_START", severity: "error" }] }), "invalid"],
    ["an altered signer certificate", report({ verdict: "invalid", problems: [{ code: "SIGN_SIGNER_CERTIFICATE_ALTERED", severity: "error" }] }), "invalid"],
    ["a certification that allowed no changes was signed over", report({ verdict: "invalid", problems: [{ code: "SIGN_DOCMDP_VIOLATION", severity: "error" }] }), "invalid"],
    ["the engine says invalid without an error this code knows", report({ verdict: "invalid" }), "invalid"],
    ["the digest could not be checked (unsupported algorithm)", report({ digestMatches: null, signatureValid: null, integrity: { ok: null }, verdict: "unknown" }), "unknown"],
    ["the value could not be checked", report({ signatureValid: null, verdict: "unknown" }), "unknown"],
    ["verdict unknown", report({ verdict: "unknown" }), "unknown"],
    ["covers a part of the file", report({ coverage: { status: "partial" } }), "invalid"],
    ["no coverage", report({ coverage: null }), "invalid"],
    // an earlier version: green needs a NAMED addition (a later signature, a timestamp, validation data)
    ["an earlier version, a signature added", earlier({ laterSignatures: [{ index: 2, kind: "signature" }], items: [item("SIGN_CHANGE_SIGNATURE_FIELD_ADDED", { object: "9 0" })] }), "valid"],
    ["an earlier version, a timestamp added", earlier({ laterSignatures: [{ index: 2, kind: "document-timestamp" }] }), "valid"],
    ["an earlier version, validation data only", earlier({ onlyValidationData: true, items: [item("SIGN_CHANGE_VALIDATION_DATA", { object: "1 0" })] }), "valid"],
    ["an earlier version, properties a later signer updated", earlier({ laterSignatures: [{ index: 2, kind: "signature" }], items: [item("SIGN_CHANGE_METADATA", { what: "info", covered: true })] }), "valid"],
    ["an earlier version, nothing that has a name", earlier({}), "warnings"],
    ["an earlier version, an empty signature field", earlier({ items: [item("SIGN_CHANGE_SIGNATURE_FIELD_EMPTY", { page: 1, object: "9 0" }, { warning: true })] }, { verdict: "valid-with-warnings" }), "warnings"],
    ["an earlier version, properties nobody signed, next to a signature", earlier({ laterSignatures: [{ index: 2, kind: "signature" }], items: [item("SIGN_CHANGE_METADATA", { what: "info", covered: false }, { warning: true })] }, { verdict: "valid-with-warnings" }), "warnings"],
    ["an unexplained addition the engine did not turn into a warning", earlier({ laterSignatures: [{ index: 2, kind: "signature" }], items: [item("SIGN_CHANGE_UNEXPLAINED_DATA", {}, { warning: true })] }), "warnings"],
    ["a certification with a later visible signature", earlier({ laterSignatures: [{ index: 2, kind: "signature" }] }, { verdict: "valid-with-warnings", problems: [warning("SIGN_DOCMDP_VISIBLE_SIGNATURE")] }), "warnings"],
    ["an earlier version, a signature field that draws and that nobody signed", earlier({ classification: "other", items: [{ code: "SIGN_CHANGE_SIGNATURE_FIELD_UNSIGNED", params: { page: 1, object: "9 0" }, allowed: false }] }, { verdict: "document-changed" }), "invalid"],
    ["a change that is not allowed under a classification that forgot it", earlier({ laterSignatures: [{ index: 2, kind: "signature" }], items: [{ code: "SIGN_CHANGE_PAGE_CONTENT", params: { page: 1 }, allowed: false }] }), "invalid"],
    ["an earlier version, something else changed", report({ coverage: { status: "revision" }, verdict: "document-changed", changesAfterSigning: { classification: "other", items: [] } }), "invalid"],
    ["an earlier version, the revisions could not be compared", report({ coverage: { status: "revision" }, changesAfterSigning: { classification: "unknown", reason: "load-failed", items: [] } }), "unknown"],
    ["an earlier version without a comparison", report({ coverage: { status: "revision" } }), "unknown"],
    ["document-changed is never valid", report({ verdict: "document-changed" }), "invalid"],
    ["a verdict this code does not know", report({ verdict: "splendid" }), "unknown"],
    ["no verdict at all", report({ verdict: undefined }), "unknown"],
    ["not a report", null, "unknown"],
    ["an empty object", {}, "unknown"]
  ];
  for (const [name, input, expected] of cases) assert.equal(levelOf(input), expected, name);

  // never better than the engine's verdict, over every combination of the fields that decide. The best a verdict
  // can become: "document-changed" with revisions that could not be compared is "Cannot be verified" (what was
  // changed is not known), "invalid" for the validity of the certificate alone is the level "certificate".
  const best = { valid: "valid", "valid-with-warnings": "warnings", unknown: "unknown", "document-changed": "unknown", invalid: "certificate" };
  for (const verdict of Object.keys(best)) {
    for (const trust of [{ status: "trusted" }, { status: "untrusted" }, { status: "not-checked" }, undefined]) {
      for (const problems of [[], [warning("SIGN_WEAK_DIGEST")], [warning("CERT_KEY_USAGE_NO_SIGNING")], [{ code: "CERT_EXPIRED_AT_SIGNING", severity: "error" }], [{ code: "SIGN_SIGNATURE_INVALID", severity: "error" }]]) {
        for (const coverage of [{ status: "whole-file" }, { status: "revision" }, { status: "partial" }]) {
          for (const classification of ["signatures-only", "other", "unknown"]) {
            const level = levelOf(report({ verdict, trust, problems, coverage, changesAfterSigning: { classification, items: [], laterSignatures: [{ index: 2, kind: "signature" }] } }));
            const label = JSON.stringify({ verdict, trust, problems, coverage, classification, level });
            assert.ok(LEVEL_RANK[level] >= LEVEL_RANK[best[verdict]], `better than the engine's verdict: ${label}`);
            if (level === "valid") assert.ok(verdict === "valid" && trust?.status === "trusted" && !problems.length && coverage.status !== "partial", label);
          }
        }
      }
    }
  }

  // every level has a label in both languages, an icon and a tone; the two new ones do not borrow a word they must not use
  assert.deepEqual([...LEVELS], ["valid", "warnings", "unverified", "unknown", "certificate", "invalid"]);
  for (const table of [LEVEL_LABELS, LEVEL_ICONS, LEVEL_TONES, LEVEL_RANK]) assert.deepEqual(Object.keys(table).sort(), [...LEVELS].sort());
  assert.deepEqual(LEVELS.map((level) => LEVEL_RANK[level]), [0, 1, 2, 3, 4, 5], "from good to bad");
  assert.deepEqual(LEVELS.map((level) => LEVEL_TONES[level]), ["success", "warning", "warning", "neutral", "danger", "danger"]);
  assert.deepEqual([LEVEL_LABELS.warnings, LEVEL_LABELS.certificate], ["Valid, with warnings", "Signer's certificate not valid"]);
  for (const level of LEVELS) assert.ok(hasTranslation(LEVEL_LABELS[level], "vi"), `no Vietnamese label for ${level}`);
  assert.deepEqual([translate(LEVEL_LABELS.warnings, {}, "vi"), translate(LEVEL_LABELS.certificate, {}, "vi")], ["Hợp lệ, có cảnh báo", "Chứng thư số của người ký không hợp lệ"]);
  assert.doesNotMatch(translate(LEVEL_LABELS.certificate, {}, "vi"), /^Hợp lệ/);
});

test("verdict: integrity and trust in words for every state", () => {
  const sentence = (patch) => describeIntegrity(integrityOf(report(patch)), t);
  assert.deepEqual(sentence({}), { tone: "ok", text: "Not modified since signing", details: [] });
  assert.equal(sentence({ digestMatches: false }).text, "Modified after signing");
  assert.equal(sentence({ digestMatches: null }).tone, "unknown");
  assert.equal(sentence({ coverage: { status: "partial" } }).text, "This signature covers only a part of the file.");
  assert.match(sentence({ coverage: { status: "revision" }, changesAfterSigning: { classification: "unknown" } }).text, /could not be determined/);
  const later = (laterSignatures, extra = {}) => integrityOf(report({ coverage: { status: "revision" }, changesAfterSigning: { classification: "signatures-only", laterSignatures, ...extra } }));
  assert.equal(describeAdditions(later([{ kind: "signature" }, { kind: "signature" }, { kind: "document-timestamp" }]), t), "2 signatures, 1 timestamp");
  assert.equal(describeAdditions(later([{ kind: "document-timestamp" }, { kind: "document-timestamp" }]), t), "2 timestamps");
  assert.equal(describeAdditions(later([], { onlyValidationData: true }), t), "data for checking signatures");
  // no fallback that guesses: without a later signature, a timestamp or the engine's word for validation data
  // nothing is named, the line says so in amber and lists what the engine found
  assert.equal(describeAdditions(later([]), t), "");
  assert.equal(describeAdditions(later([{ kind: "signature" }], { onlyValidationData: true }), t), "1 signature");
  const unexplained = [{ code: "SIGN_CHANGE_METADATA", params: { what: "info", covered: false }, allowed: true, warning: true }];
  const named = [{ code: "SIGN_CHANGE_SIGNATURE_WIDGET_ADDED", params: { page: 2, object: "9 0", visible: true }, allowed: true }];
  const bookkeeping = [{ code: "SIGN_CHANGE_SIGNATURE_FIELD_ADDED", params: { object: "9 0" }, allowed: true }, { code: "SIGN_CHANGE_SIGNATURE_WIDGET_ADDED", params: { page: 1, object: "8 0", visible: false }, allowed: true }];
  const say = (change) => `${change.code} ${change.params.page ?? ""}`.trim();
  assert.deepEqual(describeIntegrity(later([], { items: unexplained }), t, say), {
    tone: "warn", text: "This signature covers an earlier version of the document. What was added afterwards is not covered by any signature.", details: ["SIGN_CHANGE_METADATA"]
  });
  assert.deepEqual(describeIntegrity(later([{ kind: "signature" }], { items: [...bookkeeping, ...named, ...unexplained] }), t, say), {
    tone: "warn", text: "This signature covers an earlier version of the document. Added later: 1 signature.", details: ["SIGN_CHANGE_SIGNATURE_WIDGET_ADDED 2", "SIGN_CHANGE_METADATA"]
  });
  assert.deepEqual(describeIntegrity(later([{ kind: "signature" }], { items: [...bookkeeping, ...named] }), t, say), {
    tone: "info", text: "This signature covers an earlier version of the document. Added later: 1 signature.", details: ["SIGN_CHANGE_SIGNATURE_WIDGET_ADDED 2"]
  });
  assert.deepEqual(describeIntegrity(later([]), t, say).tone, "warn", "nothing named, nothing explained: never the calm tone");
  // Fix round 4 (NOTES M16, M20.2). What a later signature covers is named: changed document properties, and the
  // certification marker (/Perms). What every save refreshes ("housekeeping") and the settings that say nothing a
  // reader is shown (/Extensions, /Version) are explained without a word.
  const quiet = [
    { code: "SIGN_CHANGE_METADATA", params: { what: "info", covered: false, housekeeping: true }, allowed: true },
    { code: "SIGN_CHANGE_METADATA", params: { what: "xmp", covered: true, housekeeping: true }, allowed: true },
    { code: "SIGN_CHANGE_CATALOG_ENTRY", params: { key: "Extensions", covered: true }, allowed: true },
    { code: "SIGN_CHANGE_CATALOG_ENTRY", params: { key: "Version", covered: true }, allowed: true }
  ];
  const spoken = [
    { code: "SIGN_CHANGE_METADATA", params: { what: "info", covered: true }, allowed: true },
    { code: "SIGN_CHANGE_CATALOG_ENTRY", params: { key: "Perms", covered: true }, allowed: true }
  ];
  const sayKey = (change) => `${change.code} ${change.params.key ?? change.params.what}`;
  assert.deepEqual(describeIntegrity(later([{ kind: "document-timestamp" }], { items: quiet }), t, sayKey), {
    tone: "info", text: "This signature covers an earlier version of the document. Added later: 1 timestamp.", details: []
  });
  assert.deepEqual(describeIntegrity(later([{ kind: "signature" }], { items: [...quiet, ...spoken] }), t, sayKey), {
    tone: "info", text: "This signature covers an earlier version of the document. Added later: 1 signature.", details: ["SIGN_CHANGE_METADATA info", "SIGN_CHANGE_CATALOG_ENTRY Perms"]
  });
  // (a setting or properties that NO signature covers are warnings, listed as before)
  const uncovered = [{ code: "SIGN_CHANGE_CATALOG_ENTRY", params: { key: "Perms", covered: false }, allowed: true, warning: true }];
  assert.deepEqual(describeIntegrity(later([{ kind: "document-timestamp" }], { items: uncovered }), t, sayKey).details, ["SIGN_CHANGE_CATALOG_ENTRY Perms"]);
  assert.deepEqual(integrityOf(report({ coverage: { status: "revision" }, changesAfterSigning: { classification: "signatures-only", laterSignatures: [], items: [...quiet, ...uncovered] } })).additions, []);
  for (const sentence of ["This signature covers an earlier version of the document. What was added afterwards is not covered by any signature.", "Valid, with warnings", "Signer's certificate not valid", "Certificate of the timestamp service not valid"]) {
    assert.ok(hasTranslation(sentence, "vi"), sentence);
  }
  // changes that are allowed are not listed as what broke the signature
  const changed = integrityOf(report({ coverage: { status: "revision" }, changesAfterSigning: { classification: "other", items: [{ code: "SIGN_CHANGE_METADATA", params: { what: "info" }, allowed: true }, { code: "SIGN_CHANGE_PAGE_CONTENT", params: { page: 1 }, allowed: false }, { code: "SIGN_CHANGE_PAGE_CONTENT", params: { page: 1 }, allowed: false }] } }));
  assert.deepEqual(changed.changes.map((change) => change.code), ["SIGN_CHANGE_PAGE_CONTENT", "SIGN_CHANGE_PAGE_CONTENT"]);
  assert.deepEqual(describeIntegrity(changed, t, (change) => `page ${change.params.page}`).details, ["page 1"], "the same sentence is said once");

  const trust = (value) => trustOf({ trust: value }).state;
  assert.equal(trust({ status: "trusted", anchorCommonName: "A" }), "trusted");
  assert.equal(trust({ status: "not-checked", reason: "no-trusted-certificates", selfSigned: true }), "self-signed");
  assert.equal(trust({ status: "untrusted", reason: "no-path", selfSigned: false }), "unknown-issuer");
  assert.equal(trust({ status: "untrusted", reason: "no-path", failures: [{ reason: "link-not-verified", commonName: "CA" }] }), "chain-unverified");
  assert.equal(trust({ status: "untrusted", reason: "path-not-valid" }), "chain-invalid");
  assert.equal(trust({ status: "not-checked", reason: "no-signer-certificate" }), "no-certificate");
  assert.equal(trust({ status: "not-checked", reason: "not-evaluated" }), "not-evaluated");
  assert.equal(trust(undefined), "unknown-issuer");
  for (const state of ["trusted", "self-signed", "unknown-issuer", "chain-unverified", "chain-invalid", "no-certificate", "not-evaluated"]) {
    const words = describeTrust({ state, anchor: "", failures: [], mismatch: false }, t);
    assert.ok(words.text.length > 20 && (state === "trusted") === (words.tone === "ok"), state);
    assert.deepEqual(words.details, []);
  }
});

test("verdict: why a chain was not accepted is said per certificate, and a signer is never verified by anything but trust.status", () => {
  const reasons = ["link-not-verified", "not-valid-at-time", "not-a-ca", "anchor-not-valid-at-time", "anchor-not-a-ca", "no-certificate-signing-usage", "path-length-exceeded", "unsupported-critical-extension"];
  // every reason the engine can give has a sentence of its own; an unknown one gets the general sentence
  const sentences = describeTrustFailures(reasons.map((reason) => ({ reason, name: "" })), t);
  assert.equal(new Set(sentences).size, reasons.length);
  for (const sentence of sentences) assert.ok(sentence.length > 30 && !/[{}]/.test(sentence) && !reasons.some((reason) => sentence.includes(reason)), sentence);
  assert.deepEqual(describeTrustFailures([{ reason: "something-new", name: "" }], t), ["This certificate does not meet the rules for a chain of certificates."]);
  assert.deepEqual(describeTrustFailures([{ reason: "not-a-ca", name: "Leaf Ltd" }, { reason: "not-a-ca", name: "Leaf Ltd" }], t), ["Leaf Ltd: This certificate issued another certificate of the chain, but it is not the certificate of an issuing authority."], "said once, with the name of the certificate");

  // a link that could not be checked: the names lead to a trusted certificate, the signer is NOT verified
  const forged = { signatureValid: true, trust: { status: "untrusted", reason: "no-path", anchorCommonName: null, failures: [{ reason: "link-not-verified", commonName: "Forged Director" }] } };
  assert.deepEqual(trustOf(forged), { state: "chain-unverified", anchor: "", failures: [{ reason: "link-not-verified", name: "Forged Director" }], mismatch: false });
  const forgedWords = describeTrust(trustOf(forged), t);
  assert.equal(forgedWords.tone, "warn");
  assert.match(forgedWords.details[0], /^Forged Director: This certificate could not be checked against the certificate that issued it/);
  assert.equal(levelOf(report({ trust: forged.trust })), "unverified");

  // a chain that reaches the user's list but breaks a rule: the anchor is named, every broken rule is listed
  const broken = { signatureValid: true, trust: { status: "untrusted", reason: "path-not-valid", anchorCommonName: "Test Root", failures: [{ reason: "path-length-exceeded", commonName: "Test Root" }, { reason: "no-certificate-signing-usage", commonName: "Sub CA" }, { reason: 7 }, null] } };
  const brokenWords = describeTrust(trustOf(broken), t);
  assert.match(brokenWords.text, /lead to Test Root in your list of trusted certificates, but the chain breaks a rule/);
  assert.deepEqual(brokenWords.details, ["Test Root: This certificate allows fewer certificates below it than the chain has.", "Sub CA: This certificate is not allowed to issue certificates."]);
  assert.match(describeTrust(trustOf({ trust: { status: "untrusted", reason: "path-not-valid" } }), t).text, /^The chain of certificates breaks a rule/);
  assert.equal(levelOf(report({ trust: broken.trust })), "unverified");

  // "not-evaluated" also comes WITH a list of trusted certificates: the signature value decides the sentence
  const unchecked = trustOf({ signatureValid: null, trust: { status: "not-checked", reason: "not-evaluated" } });
  assert.deepEqual([unchecked.state, unchecked.mismatch], ["not-evaluated", false]);
  assert.match(describeTrust(unchecked, t).text, /could not be verified/);
  const wrongKey = trustOf({ signatureValid: false, trust: { status: "not-checked", reason: "not-evaluated" } });
  assert.deepEqual([wrongKey.state, wrongKey.mismatch], ["not-evaluated", true]);
  assert.match(describeTrust(wrongKey, t).text, /does not match the certificate/);
  // whatever else a report says (a complete chain, a self-signed flag, an anchor name), only the status counts
  for (const trust of [{ status: "untrusted", reason: "no-path", chainComplete: true, anchorCommonName: "Root" }, { status: "not-checked", reason: "not-evaluated", chainComplete: true, selfSigned: true }, { status: "weird", reason: "anchored", anchorCommonName: "Root" }]) {
    assert.notEqual(trustOf({ trust }).state, "trusted");
    assert.notEqual(levelOf(report({ trust })), "valid");
  }
});

test("verdict: no signing time is presented as proven: it is the signer's statement, or a timestamp whose service nobody verified", () => {
  const time = (signingTime) => signingTimeOf({ signingTime });
  assert.deepEqual(time({ value: "2026-01-02T03:04:05.000Z", source: "signing-time-attribute", proven: false }), { value: "2026-01-02T03:04:05.000Z", source: "signer" });
  assert.deepEqual(time({ value: "2026-01-02T03:04:05.000Z", source: "m-entry", proven: false }), { value: "2026-01-02T03:04:05.000Z", source: "signer" });
  // the engine says "proven" for a token that covers the signature; the authority behind it is never validated
  assert.deepEqual(time({ value: "2026-01-02T03:04:05.000Z", source: "signature-timestamp", proven: true }), { value: "2026-01-02T03:04:05.000Z", source: "timestamp" });
  assert.deepEqual(time({ value: "2026-01-02T03:04:05.000Z", source: "document-timestamp", proven: true }), { value: "2026-01-02T03:04:05.000Z", source: "timestamp" });
  assert.deepEqual(time({ value: null, source: null, proven: false }), { value: null, source: null });
  assert.deepEqual(time(undefined), { value: null, source: null });
  for (const answer of [time({ value: "2026-01-02T03:04:05.000Z", proven: true }), time({ value: "x", proven: false })]) assert.ok(!("proven" in answer), "the interface has no word for a proven time");
});

// signing#11 + open#7: the banner speaks of signatures, not of people, and names the worst state
test("verdict: the banner: signatures are counted, the worst state is named and gives the tone, a timestamp only matters when it is broken", () => {
  const signatures = (...levels) => ({ signatures: levels.map((level, index) => {
    const base = { index: index + 1 };
    if (level === "valid") return report(base);
    if (level === "warnings") return report({ ...base, verdict: "valid-with-warnings", problems: [{ code: "SIGN_WEAK_DIGEST", severity: "warning", params: { algorithm: "SHA-1" } }] });
    if (level === "unverified") return report({ ...base, trust: { status: "not-checked" } });
    if (level === "certificate") return report({ ...base, verdict: "invalid", problems: [{ code: "CERT_EXPIRED_AT_SIGNING", severity: "error", params: {} }] });
    if (level === "invalid") return report({ ...base, digestMatches: false });
    if (level === "stamp") return report({ ...base, kind: "document-timestamp", trust: { status: "untrusted", reason: "no-path" } });
    if (level === "bad-stamp") return report({ ...base, kind: "document-timestamp", digestMatches: false });
    return report({ ...base, verdict: "unknown" });
  }) });
  const banner = (...levels) => bannerOf(summarize([entry(signatures(...levels))]));
  const text = (...levels) => bannerText(summarize([entry(signatures(...levels))]));
  const said = (...levels) => [banner(...levels).tone, banner(...levels).level, text(...levels)];
  assert.deepEqual(said("valid"), ["success", "valid", "This document has 1 digital signature. It is valid."]);
  assert.deepEqual(said("valid", "valid", "valid"), ["success", "valid", "This document has 3 digital signatures. All are valid."]);
  assert.deepEqual(said("warnings"), ["warning", "warnings", "This document has 1 digital signature. It carries warnings."]);
  assert.deepEqual(said("valid", "warnings"), ["warning", "warnings", "This document has 2 digital signatures. 1 carries warnings."]);
  assert.deepEqual(said("warnings", "valid", "warnings"), ["warning", "warnings", "This document has 3 digital signatures. 2 carry warnings."]);
  assert.deepEqual(said("unverified"), ["warning", "unverified", "This document has 1 digital signature. Its signer is not verified."]);
  assert.deepEqual(said("valid", "warnings", "unverified"), ["warning", "unverified", "This document has 3 digital signatures. 1 has a signer that is not verified."]);
  assert.deepEqual(said("unverified", "unverified", "valid"), ["warning", "unverified", "This document has 3 digital signatures. 2 have a signer that is not verified."]);
  assert.deepEqual(said("unknown"), ["warning", "unknown", "This document has 1 digital signature. It could not be verified."]);
  assert.deepEqual(said("valid", "unknown", "unverified"), ["warning", "unknown", "This document has 3 digital signatures. 1 could not be verified."]);
  assert.deepEqual(said("unknown", "unknown"), ["warning", "unknown", "This document has 2 digital signatures. 2 could not be verified."]);
  assert.deepEqual(said("certificate"), ["error", "certificate", "This document has 1 digital signature. It was made with a certificate that was not valid."]);
  assert.deepEqual(said("unknown", "certificate", "unverified"), ["error", "certificate", "This document has 3 digital signatures. 1 was made with a certificate that was not valid."]);
  assert.deepEqual(said("certificate", "certificate"), ["error", "certificate", "This document has 2 digital signatures. 2 were made with a certificate that was not valid."]);
  assert.deepEqual(said("invalid"), ["error", "invalid", "This document has 1 digital signature. It is invalid."]);
  assert.deepEqual(said("valid", "warnings", "unverified", "unknown", "certificate", "invalid"), ["error", "invalid", "This document has 6 digital signatures. 1 is invalid."]);
  assert.deepEqual(said("invalid", "invalid"), ["error", "invalid", "This document has 2 digital signatures. 2 are invalid."]);
  // a document timestamp of an authority nobody trusts does not make a valid signature amber; it is not a signature
  assert.deepEqual(said("valid", "stamp"), ["success", "valid", "This document has 1 digital signature. It is valid."]);
  // a broken one is named as what it is: the signature beside it is not called invalid
  assert.deepEqual(said("valid", "bad-stamp"), ["error", "invalid", "A timestamp of this document is invalid."]);
  assert.deepEqual(said("invalid", "bad-stamp"), ["error", "invalid", "This document has 1 digital signature. It is invalid."]);
  const withStamp = summarize([entry(signatures("valid", "stamp", "bad-stamp"))]);
  assert.deepEqual([withStamp.signatures, withStamp.timestamps, withStamp.brokenTimestamps, withStamp.total, withStamp.counts.invalid], [1, 2, 1, 3, 0]);
  // no sentence speaks of people, and every one exists in Vietnamese with the same numbers and without "ký bởi"
  for (const levels of [["valid"], ["valid", "valid"], ["warnings"], ["valid", "warnings"], ["warnings", "warnings"], ["unverified"], ["valid", "unverified"], ["unverified", "unverified"], ["unknown"], ["valid", "unknown"], ["unknown", "unknown"], ["certificate"], ["valid", "certificate"], ["certificate", "certificate"], ["invalid"], ["valid", "invalid"], ["invalid", "invalid"], ["valid", "bad-stamp"]]) {
    const { text: key, params } = banner(...levels);
    assert.doesNotMatch(key, /people|person|Signed by/, key);
    assert.ok(hasTranslation(key, "vi"), `no Vietnamese sentence for: ${key}`);
    const vietnamese = translate(key, params, "vi");
    assert.doesNotMatch(vietnamese, /ký bởi|[{}]/, vietnamese);
    assert.match(vietnamese, /^(Tài liệu có \d+ chữ ký số\. |Một dấu thời gian)/, vietnamese);
  }

  // nothing to say, and the states before there is a report
  assert.equal(bannerOf(summarize([])), null);
  assert.equal(bannerOf(summarize([entry({ signatures: [] })])), null);
  assert.equal(summarize([entry({ signatures: [] })]).state, "none");
  assert.equal(bannerOf(summarize([{ sourceId: "s", status: "pending" }])).text, "Checking the signatures of this document…");
  assert.equal(bannerOf(summarize([{ sourceId: "s", status: "running" }])).tone, "info");
  assert.match(bannerOf(summarize([{ sourceId: "s", status: "unavailable" }])).text, /https/);
  assert.equal(bannerOf(summarize([{ sourceId: "s", status: "failed", code: "SIGN_INSPECTION_FAILED" }])).tone, "warning");
  assert.equal(summarize([{ sourceId: "s", status: "skipped" }]).state, "skipped");
  // a report that is there counts also while another file is still being checked
  const partial = summarize([entry(signatures("valid")), { sourceId: "s2", status: "running" }]);
  assert.equal(partial.state, "ready");
  assert.equal(partial.checking, true);
  // a certification that allows no changes locks the document
  assert.equal(summarize([entry({ signatures: [report()], document: { certification: { fieldName: "Signature1", level: 1 } } })]).locked, true);
  assert.equal(summarize([entry({ signatures: [report()], document: { certification: { fieldName: "Signature1", level: 2 } } })]).locked, false);
  // a document that holds nothing but a sound timestamp has nothing to say in the banner
  assert.equal(bannerOf(summarize([entry(signatures("stamp"))])), null);
  // every sentence of the banner is a key with its parameters (never a built string)
  for (const levels of [["valid"], ["valid", "valid"], ["warnings", "warnings"], ["unverified"], ["unverified", "unverified"], ["unknown"], ["unknown", "unknown"], ["certificate", "certificate"], ["invalid"], ["invalid", "invalid"]]) {
    const one = banner(...levels);
    assert.ok(!/\d{2,}/.test(one.text) && (levels.length === 1 || one.params.count === levels.length), one.text);
    if (levels.length > 1 && levels[0] !== "valid") assert.equal(one.params.bad, levels.length, one.text);
  }
});

// language#8: names of certificates are shown as people read them, never as "C=VN, O=..., CN=..."
test("verdict: certificate names read as name, organisation, country; the X.500 text only when nothing else is known", async () => {
  const regionName = (code, fallback) => ({ VN: "Việt Nam" })[code] || fallback;
  const report = await inspectSignatures((await signPdf(made.pdf, { signer: made.signer1, signingTime: SIGNED_AT })).bytes, { now: NOW });
  const certificate = report.signatures[0].signerCertificate;
  assert.match(certificate.subject.text, /CN=/, "the engine's text is the X.500 form");
  const subject = readableName(certificate.subject, regionName, certificate.displayName);
  const issuer = readableName(certificate.issuer, regionName, certificate.issuerDisplayName);
  assert.doesNotMatch(subject, /(^|, )(C|O|CN|emailAddress)=/);
  assert.doesNotMatch(issuer, /(^|, )(C|O|CN|emailAddress)=/);
  assert.equal(subject, [certificate.subject.commonName, certificate.subject.organization, "Việt Nam"].filter(Boolean).join(", "));
  assert.ok(issuer.startsWith(certificate.issuer.commonName));
  // the parts that are there, each once
  assert.equal(readableName({ commonName: "Nguyễn Văn An", organization: "ANS Network", country: "VN", text: "C=VN, O=ANS Network, CN=Nguyễn Văn An" }, regionName), "Nguyễn Văn An, ANS Network, Việt Nam");
  assert.equal(readableName({ commonName: "ANS Network", organization: "ANS Network" }), "ANS Network");
  assert.equal(readableName({ organization: "ANS Network", country: "XX" }, regionName, "ANS Network"), "ANS Network, XX");
  assert.equal(readableName({ commonName: "An" }), "An", "without a translator the code would stand");
  assert.equal(readableName({ email: "an@example.test", text: "emailAddress=an@example.test" }), "an@example.test");
  assert.equal(readableName({ text: "1.2.3.4=#0101" }), "1.2.3.4=#0101", "nothing readable: the text as it is");
  assert.equal(readableName(null), "");
});

test("the card's go-to button never calls a document timestamp a signature (regression pass 3, M11.4)", () => {
  assert.equal(goToLabel({ kind: "signature", visible: true }), "Go to signature");
  assert.equal(goToLabel({ kind: "signature", visible: false }), "Go to its page");
  assert.equal(goToLabel({ kind: "document-timestamp", visible: true }), "Go to timestamp");
  assert.equal(goToLabel({ kind: "document-timestamp", visible: false }), "Go to the timestamp's page");
  assert.equal(goToLabel({ kind: "signature" }), "Go to signature", "visibility unknown: as before");
  for (const key of ["Go to timestamp", "Go to the timestamp's page"]) {
    assert.ok(hasTranslation(key, "vi"), key);
    assert.match(translate(key, {}, "vi"), /dấu thời gian/);
    assert.doesNotMatch(translate(key, {}, "vi"), /chữ ký/);
  }
});

// ---- fix round 4b: the words of a document timestamp's own card ----------------------------------------------------

test("a document timestamp's own card never calls it a signature: integrity, the three facts, the time and the trust line (round 4b; M11.4)", () => {
  const STAMP = "document-timestamp";
  // "signature" may stand for what was added later ("1 signature", "not covered by any signature"), never for the entry itself
  // (a "self-signed certificate" is a kind of certificate, whoever holds it)
  const CALLS_IT_A_SIGNATURE = /this signature|the signature|^signature|signer|signing|(?<!self-)signed/i;
  const VI_SIGNATURE = /chữ ký số này|người ký|khi ký|đã ký|phạm vi ký|^chữ ký số|chính chữ ký/i;
  const texts = [];
  // integrity: every state
  const integrity = (state, patch = {}) => ({ content: true, value: true, coverage: "revision", state, laterSignatures: 0, laterTimestamps: 0, onlyValidationData: false, changes: [], warnings: [], additions: [], ...patch });
  const stampWords = (state, patch) => describeIntegrity(integrity(state, patch), (text) => text, () => "", STAMP).text;
  assert.equal(describeIntegrity(integrity("earlier", { laterSignatures: 1 }), t, () => "", STAMP).text, "This timestamp covers an earlier version of the document. Added later: 1 signature.");
  assert.equal(describeIntegrity(integrity("earlier", { laterSignatures: 1 }), t, () => "").text, "This signature covers an earlier version of the document. Added later: 1 signature.", "a signature keeps its words");
  texts.push(stampWords("intact"), stampWords("earlier", { laterSignatures: 1 }), stampWords("earlier"), stampWords("changed-later"), stampWords("earlier-unknown"), stampWords("modified"), stampWords("partial"), stampWords("unknown"));
  assert.equal(new Set(texts).size, 8, "one sentence per state");
  // the three facts and the time line
  const stamp = cardWords({ kind: STAMP });
  const own = cardWords({ kind: "signature" });
  assert.deepEqual([own.content.good, own.value.good, own.value.unknown, own.coverage.earlier, own.noTime], ["Signed content unchanged", "Signature matches the certificate", "Signature could not be checked", "Covers an earlier version", "The signing time is not stated."]);
  assert.deepEqual(cardWords(null), own, "anything else is worded as a signature");
  texts.push(...Object.values(stamp.content), ...Object.values(stamp.value), ...Object.values(stamp.coverage), stamp.noTime);
  // trust: every state
  const trust = (state, patch = {}) => ({ state, anchor: "", failures: [], mismatch: false, ...patch });
  const trustStates = [trust("trusted", { anchor: "Root" }), trust("trusted"), trust("self-signed"), trust("chain-unverified"), trust("chain-invalid", { anchor: "Root" }), trust("chain-invalid"), trust("no-certificate"), trust("not-evaluated"), trust("not-evaluated", { mismatch: true }), trust("unknown-issuer")];
  for (const entryState of trustStates) {
    const said = describeTrust(entryState, (text) => text, STAMP);
    assert.equal(said.tone, describeTrust(entryState, (text) => text).tone);
    texts.push(said.text);
  }
  assert.equal(describeTrust(trust("self-signed"), t).text, "Self-signed certificate: the signer's identity is not confirmed", "a signature keeps its words");
  assert.match(describeTrust(trust("trusted", { anchor: "ANS Test Root CA" }), t, STAMP).text, /^The certificate of the timestamp service leads to ANS Test Root CA,/);
  for (const key of new Set(texts)) {
    assert.doesNotMatch(key, CALLS_IT_A_SIGNATURE, key);
    assert.ok(hasTranslation(key, "vi"), key);
    const vi = translate(key, { items: "1 chữ ký số", name: "Root" }, "vi");
    assert.doesNotMatch(vi, VI_SIGNATURE, `${key} -> ${vi}`);
  }
  // most of them name the timestamp; the ones that name nothing are true of both
  const naming = [...new Set(texts)].filter((key) => /timestamp/i.test(key));
  assert.ok(naming.length >= 24, `${naming.length} sentences name the timestamp`);
  for (const key of naming) assert.match(translate(key, { items: "x", name: "Root" }, "vi"), /dấu thời gian/i, key);
});

// ---- regression pass 4 ------------------------------------------------------------------------------------------------

test("regression pass 4: the lock chip follows what the signer signed (its DocMDP declaration), never where /Perms points now", () => {
  // an approval signature that /Perms was pointed at later declares nothing: no chip, whoever covers the change
  assert.equal(certificationChipOf({ kind: "signature", isCertification: true, docMdp: null }), null);
  // the real certifier keeps its chip when a later version points /Perms elsewhere (or removes it)
  assert.equal(certificationChipOf({ kind: "signature", isCertification: false, docMdp: { level: 2, inCatalog: false } }), "certified");
  assert.equal(certificationChipOf({ kind: "signature", isCertification: false, docMdp: { level: 3, inCatalog: false } }), "certified");
  assert.equal(certificationChipOf({ kind: "signature", isCertification: true, docMdp: { level: 1, inCatalog: true } }), "locked");
  assert.equal(certificationChipOf({ kind: "signature", isCertification: false, docMdp: { level: 1, inCatalog: false } }), "locked");
  // a timestamp certifies nothing; nothing at all is no report
  assert.equal(certificationChipOf({ kind: "document-timestamp", isCertification: true, docMdp: { level: 2 } }), null);
  assert.equal(certificationChipOf(null), null);
  assert.equal(certificationChipOf({ isCertification: true }), null);
});

test("regression pass 4: a time that a token states is said as stated and not checked when the token could not be checked or failed, never as 'not stated'", () => {
  const AT = "2026-11-16T02:00:00.000Z";
  const unchecked = { value: null, source: null, proven: false, m: null, mText: null, signingTimeAttribute: null, timestamp: AT };
  // a document timestamp whose token could not be checked (SHA-224) or does not verify (wrong imprint)
  const stamp = { kind: "document-timestamp", signingTime: unchecked };
  assert.deepEqual(signingTimeOf(stamp), { value: AT, source: "timestamp", checked: false });
  const line = timeLineOf(stamp, "16/11/2026 09:00");
  assert.equal(t(line.key, line.params), "The time stated in the timestamp (16/11/2026 09:00) could not be checked here.");
  // a signature whose own timestamp could not be checked and that states no time of its own
  const signature = { kind: "signature", signingTime: unchecked };
  const own = timeLineOf(signature, "x");
  assert.equal(t(own.key, own.params), "The time stated in the timestamp of this signature (x) could not be checked here, and the signer states no time.");
  // a time of the signer wins over a token that could not be checked; a verified token is said as before
  assert.deepEqual(signingTimeOf({ signingTime: { ...unchecked, value: AT, source: "signing-time-attribute" } }), { value: AT, source: "signer" });
  const verified = timeLineOf({ kind: "document-timestamp", signingTime: { value: AT, source: "document-timestamp", proven: true, timestamp: AT } }, "x");
  assert.equal(verified.key, "Time of the timestamp: {time} (the timestamp service was not verified, so this time is not proven)");
  // nothing stated anywhere: the line of round 4b
  assert.equal(timeLineOf({ kind: "document-timestamp", signingTime: { value: null, timestamp: null } }, "").key, "The time of the timestamp is not stated.");
  assert.equal(timeLineOf({ kind: "signature" }, "").key, "The signing time is not stated.");
  for (const key of [line.key, own.key]) {
    assert.ok(hasTranslation(key, "vi"), key);
    assert.match(translate(key, { time: "x" }, "vi"), /dấu thời gian.*\(x\).*không kiểm tra được/i, key);
  }
});

test("regression pass 4: a timestamp whose content does not match is not said to be modified: the two causes cannot be told apart", () => {
  const integrity = { content: false, value: true, coverage: "whole-file", state: "modified", laterSignatures: 0, laterTimestamps: 0, onlyValidationData: false, changes: [], warnings: [], additions: [] };
  assert.equal(describeIntegrity(integrity, t, () => "", "document-timestamp").text, "The document as it is does not match the timestamp");
  assert.equal(describeIntegrity(integrity, t, () => "").text, "Modified after signing", "a signature keeps its words");
  assert.equal(cardWords({ kind: "document-timestamp" }).content.bad, "Content does not match the timestamp");
  for (const key of ["The document as it is does not match the timestamp", "Content does not match the timestamp"]) {
    assert.ok(hasTranslation(key, "vi"), key);
    assert.match(translate(key, {}, "vi"), /không khớp với dấu thời gian/, key);
  }
});

test("round 5: when what was changed could not be determined, the card says why: the file is encrypted without its key, or a part of the signed document cannot be read (M28, M29)", () => {
  const sayKey = (change) => `${change.code}:${change.params.reason}`;
  const undetermined = (reason, more = []) => report({
    coverage: { status: "revision" },
    verdict: "document-changed",
    problems: [{ code: "SIGN_CHANGED_AFTER_SIGNING", severity: "warning", params: {} }],
    changesAfterSigning: { classification: "unknown", reason, items: [...more, { code: "SIGN_CHANGE_UNDETERMINED", params: { reason }, allowed: true }], laterSignatures: [{ kind: "signature" }] }
  });
  for (const reason of ["encrypted", "unreadable"]) {
    const signature = undetermined(reason, [{ code: "SIGN_CHANGE_VALIDATION_DATA", params: { object: "9 0" }, allowed: true }]);
    // "Cannot be verified": never a level with the word Valid in it, never Invalid
    assert.equal(levelOf(signature), "unknown", reason);
    const integrity = integrityOf(signature);
    assert.deepEqual([integrity.state, integrity.undetermined, integrity.changes, integrity.warnings], ["earlier-unknown", [{ code: "SIGN_CHANGE_UNDETERMINED", params: { reason } }], [], []], reason);
    assert.deepEqual(describeIntegrity(integrity, t, sayKey), {
      tone: "unknown",
      text: "This signature covers an earlier version of the document. What was changed afterwards could not be determined.",
      details: [`SIGN_CHANGE_UNDETERMINED:${reason}`]
    }, reason);
    assert.equal(describeIntegrity(integrity, t, sayKey, "document-timestamp").text, "This timestamp covers an earlier version of the document. What was changed afterwards could not be determined.", reason);
    // one such signature makes the banner amber: it could not be verified
    const summary = summarize([entry({ signatures: [signature] })]);
    assert.deepEqual([summary.worst, bannerOf(summary).tone, bannerText(summary)], ["unknown", "warning", "This document has 1 digital signature. It could not be verified."], reason);
  }
  // a comparison that names no reason (it could not load a version, there were too many versions) says nothing more
  const plain = report({ coverage: { status: "revision" }, changesAfterSigning: { classification: "unknown", reason: "load-failed", items: [] } });
  assert.deepEqual(describeIntegrity(integrityOf(plain), t, sayKey).details, []);
  // next to a change that is not allowed the answer is that change: Invalid, and the reason is not a change
  const changed = report({
    coverage: { status: "revision" },
    verdict: "document-changed",
    changesAfterSigning: { classification: "other", reason: null, items: [{ code: "SIGN_CHANGE_PAGE_CONTENT", params: { page: 1 }, allowed: false }, { code: "SIGN_CHANGE_UNDETERMINED", params: { reason: "encrypted" }, allowed: true }] }
  });
  assert.equal(levelOf(changed), "invalid");
  assert.deepEqual(describeIntegrity(integrityOf(changed), t, (change) => change.code).details, ["SIGN_CHANGE_PAGE_CONTENT"]);
});
