// The password a reader types opens an encrypted file for the signature check exactly when it opens it in the
// editor's viewer (check 5-1; fix round 5, NOTES M28.3: the editor passes the password the user typed). pdf.js
// 6.5 prepares the password of revision 6 with SASLprep (non-ASCII spaces become a space, the characters
// "commonly mapped to nothing" go, NFKC) and tries it first, then the password as typed; revisions 2 to 5 take
// it as typed. Before, the check took it as typed only: a password typed in another normal form (a Vietnamese
// password from a keyboard that writes decomposed accents) opened the file in the viewer, but the check had no
// key and an honest signed file read "Cannot be verified".
import test from "node:test";
import assert from "node:assert/strict";
import { inspectSignatures } from "../src/pages/pdfEditor/engine/sign/index.js";
import { saslPrep } from "../src/pages/pdfEditor/engine/sign/pdfCrypt.js";
import { levelOf } from "../src/pages/pdfEditor/signing/verdict.js";
import { pdfjs } from "./helpers/pdfTestKit.mjs";
import { appendHandSignature, encryptPdf, withForm, withHonestWriter } from "./helpers/pdfSignEncryptKit.mjs";
import { appendValidationData, issueCertificate, makeSignablePdf } from "./helpers/pdfSignKit.mjs";

const NOW = new Date("2026-11-16T03:00:00Z");
const ch = (...codes) => String.fromCodePoint(...codes);
const made = {};
test.before(async () => {
  made.root = issueCertificate({ commonName: "Password Test Root", key: "ec", ca: true });
  const issued = issueCertificate({ commonName: "Password Test Signer", key: "rsa", issuer: made.root.asIssuer });
  made.signer = { certificate: issued.certificate, privateKeyPkcs8: issued.privateKeyPkcs8, certificates: [issued.certificate, made.root.certificate] };
  made.plain = await withForm(await makeSignablePdf({ objectStreams: false }));
});

/** Does the editor's viewer open the file with this password? */
async function viewerOpens(bytes, password) {
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), password, verbosity: 0, isEvalSupported: false });
  try {
    await task.promise;
    return true;
  } catch {
    return false;
  } finally {
    await task.destroy();
  }
}

test("SASLprep as the viewer applies it: spaces, characters mapped to nothing, NFKC", () => {
  const nfc = "mật khẩu";
  const nfd = nfc.normalize("NFD");
  assert.notEqual(nfd, nfc, "the fixture is decomposed");
  assert.equal(saslPrep(nfd), nfc);
  assert.equal(saslPrep(`a${ch(0xa0)}b${ch(0x3000)}c`), "a b c");
  assert.equal(saslPrep(`pa${ch(0xad)}ss${ch(0x200d)}word${ch(0xfeff)}`), "password");
  assert.equal(saslPrep(`${ch(0xff21)}${ch(0x2075)}`), "A5", "NFKC folds compatibility characters");
  assert.equal(saslPrep(""), "");
});

test("check 5-1: a password the viewer accepts opens the file for the signature check (AES-256 revision 6: SASLprep, then as typed; revisions 2 to 5 as typed)", async () => {
  const nfc = "mật khẩu 2026";
  const cases = [
    // [what, method, password the file was made with, what the reader types, opens]
    ["revision 6, made with NFC, typed decomposed", "aes256", nfc, nfc.normalize("NFD"), true],
    ["revision 6, made with a space, typed with a no-break space", "aes256", "hop dong", `hop${ch(0xa0)}dong`, true],
    ["revision 6, made as typed with a no-break space (a writer without SASLprep)", "aes256", `hop${ch(0xa0)}dong`, `hop${ch(0xa0)}dong`, true],
    ["revision 6, made with a soft hyphen nobody prepared away, typed without it", "aes256", `hop${ch(0xad)}dong`, "hopdong", false],
    ["revision 4, made with a Latin-1 password, typed the same", "aes128", "café", "café", true],
    ["revision 4, made with NFC, typed decomposed (no SASLprep below revision 5)", "aes128", "café", "café", false]
  ];
  for (const [what, method, made_, typed, opens] of cases) {
    const encrypted = await encryptPdf(made.plain, { method, userPassword: made_ });
    const bytes = await withHonestWriter(made_, async () => appendValidationData(await appendHandSignature(encrypted, { signer: made.signer, fieldName: "Approval1" })));
    assert.equal(await viewerOpens(bytes, typed), opens, `${what}: the viewer ${opens ? "opens" : "refuses"} the file`);
    const report = await inspectSignatures(bytes, { trustedCertificates: [made.root.certificate], now: NOW, password: typed });
    const [one] = report.signatures;
    const told = `${levelOf(one)} ${one.changesAfterSigning?.classification}/${one.changesAfterSigning?.reason}`;
    // what the viewer opens is compared as the reader sees it; what it refuses cannot be read by the check either
    assert.equal(told, opens ? "valid signatures-only/null" : "unknown unknown/encrypted", `${what}: ${told}`);
  }
});
