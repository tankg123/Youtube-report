// engine/sign inspectSignatures.js + pictures.js encryptionEntriesOf: A SAVED VERSION IS READ AS A VIEWER OF THAT
// VERSION READS IT (check 5-2, found by the property test of NOTES M16.7 on the bases of round 5b).
//
// How an encrypted file opens (its /Encrypt, the /ID its key is derived from) is said by the newest cross-reference
// section, and every saved version of the file has a newest section of its own. Until check 5-2 every saved version
// was read with the reading of the WHOLE file. An "empty revision" anybody can append (a cross-reference section
// with no objects and a trailer without /Encrypt) made the whole file read as not encrypted; the earlier versions
// of an AES file with object streams were then read without their key, their pages were lost ("page-tree"), and a
// content stream rewritten in place, which pdf.js shows as 9000 USD instead of 1000 USD in that version, turned
// from Invalid into "Cannot be verified". Nothing appended by nobody may improve what is said.
// A version whose newest section says what the newest section of the file says is read exactly as before.
import test from "node:test";
import assert from "node:assert/strict";
import { inspectSignatures } from "../src/pages/pdfEditor/engine/sign/index.js";
import { encryptionEntriesOf } from "../src/pages/pdfEditor/engine/sign/pictures.js";
import { bannerOf, levelOf, summarize } from "../src/pages/pdfEditor/signing/verdict.js";
import { closePdf, openPdf, pdfLib } from "./helpers/pdfTestKit.mjs";
import { appendHandSignature, encryptPdf, withForm, withHonestWriter } from "./helpers/pdfSignEncryptKit.mjs";
import { appendRaw, appendRevision, appendValidationData, issueCertificate, makeSignablePdf, xrefTable } from "./helpers/pdfSignKit.mjs";

const { PDFDocument, PDFName } = pdfLib;
const NOW = new Date("2026-11-16T03:00:00Z");
const drawing = (amount) => `BT /Helv 24 Tf 60 120 Td (TOTAL: ${amount} USD) Tj ET`;

const made = {};
test.before(async () => {
  made.root = issueCertificate({ commonName: "Version Reading Test Root", key: "ec", ca: true });
  const issued = issueCertificate({ commonName: "Version Reading Signer", key: "rsa", issuer: made.root.asIssuer });
  made.signer = { certificate: issued.certificate, privateKeyPkcs8: issued.privateKeyPkcs8, certificates: [issued.certificate, made.root.certificate] };
  const doc = await PDFDocument.load(await makeSignablePdf({ objectStreams: false }), { updateMetadata: false });
  const context = doc.context;
  const page = doc.getPages()[0];
  made.amount = context.register(context.stream(drawing(1000)));
  context.lookup(page.node.get(PDFName.of("Resources"))).set(PDFName.of("Font"), context.obj({ Helv: { Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" } }));
  page.node.set(PDFName.of("Contents"), context.obj([page.node.get(PDFName.of("Contents")), made.amount]));
  made.plain = await withForm(await doc.save({ useObjectStreams: false, updateFieldAppearances: false }));
});

const inspect = (bytes) => inspectSignatures(bytes, { trustedCertificates: [made.root.certificate], now: NOW });
const changes = (signature) => signature.changesAfterSigning.items.map((item) => `${item.allowed ? (item.warning ? "?" : "+") : "-"}${item.code}`);
const banner = (report) => bannerOf(summarize([{ sourceId: "s", name: "x.pdf", status: "done", report }])).tone;
const rewriteAmount = ({ context }) => {
  context.assign(made.amount, context.stream(drawing(9000)));
  return { rewrite: [made.amount] };
};
/** An empty revision as the repository kit writes one: a section without objects, a trailer without /Encrypt and /ID. */
const emptyRevisions = (bytes, count) => {
  let out = bytes;
  for (let i = 0; i < count; i++) out = appendRaw(out, (start, trailer) => xrefTable(start, trailer, []));
  return out;
};
async function shownAmounts(bytes) {
  const doc = await openPdf(bytes, { password: "" });
  try {
    const content = await (await doc.getPage(1)).getTextContent();
    return content.items.map((item) => item.str).join(" ").match(/TOTAL: \d+ USD/g) || [];
  } finally {
    await closePdf(doc);
  }
}

test("an AES file with object streams: a content change stays Invalid when empty revisions without /Encrypt follow (check 5-2)", async () => {
  for (const [method, certify] of [["aes128", 2], ["aes256", 1], ["aes256", 0]]) {
    const encrypted = await encryptPdf(made.plain, { method, userPassword: "", objectStreams: true });
    await withHonestWriter("", async () => {
      const signed = await appendHandSignature(encrypted, { signer: made.signer, fieldName: "Approval1", certify });
      const forged = await appendRevision(signed, rewriteAmount);
      assert.deepEqual(await shownAmounts(forged), ["TOTAL: 9000 USD"], `${method}: the version a viewer shows`);
      const where = `${method}, level ${certify}`;
      const before = (await inspect(forged)).signatures[0];
      assert.deepEqual([before.changesAfterSigning.classification, levelOf(before), changes(before)], ["other", "invalid", ["-SIGN_CHANGE_OBJECT"]], where);
      for (const count of [1, 30]) {
        const bytes = emptyRevisions(forged, count);
        // (the trailer of the newest section no longer names the encryption: the file as a whole opens otherwise)
        assert.notEqual(encryptionEntriesOf(bytes), encryptionEntriesOf(forged), where);
        const report = await inspect(bytes);
        const [one] = report.signatures;
        const text = `${where} + ${count} empty revision(s): ${one.changesAfterSigning.classification}/${one.changesAfterSigning.reason} ${changes(one).join(" ")}`;
        assert.equal(one.changesAfterSigning.classification, "other", text);
        assert.ok(changes(one).includes("-SIGN_CHANGE_OBJECT"), text);
        assert.equal(levelOf(one), "invalid", text);
        assert.equal(banner(report), "error", text);
      }
    });
  }
});

test("the key is known but the library refuses the whole file: the reason and date of a signature are read from the bytes (check 5-2, own-5)", async () => {
  const codes = (signature) => signature.problems.map((entry) => entry.code);
  for (const [userPassword, objectStreams] of [["", false], ["", true], ["user", false]]) {
    const encrypted = await encryptPdf(made.plain, { method: "aes256", userPassword, objectStreams });
    await withHonestWriter(userPassword, async () => {
      const signed = await appendHandSignature(encrypted, { signer: made.signer, fieldName: "Approval1", reason: "Approved by the board" });
      const refused = new Uint8Array(Buffer.concat([Buffer.from(signed), Buffer.from("\ntrailer\n(", "latin1")]));
      await assert.rejects(() => PDFDocument.load(refused, { ignoreEncryption: true, updateMetadata: false }), undefined, "the library refuses the file");
      for (const password of userPassword ? [undefined, userPassword] : [undefined]) {
        const where = `${objectStreams ? "object streams" : "a classic table"}, user password ${JSON.stringify(userPassword)}, ${password ? "given" : "not given"}`;
        const report = await inspectSignatures(refused, { trustedCertificates: [made.root.certificate], now: NOW, ...(password ? { password } : {}) });
        const [one] = report.signatures;
        const known = !userPassword || Boolean(password);
        // before check 5-2 the card asked for the password of a document whose key was known
        assert.equal(one.encryptedStrings === true, !known, where);
        assert.equal(codes(one).includes("SIGN_ENCRYPTED_STRINGS"), !known, where);
        assert.equal(one.reason, known ? "Approved by the board" : null, where);
        assert.equal(one.signingTime.mText, known ? "D:20261116010000Z" : null, where);
        assert.equal(report.document.parser.decryptedStrings, known, where);
        // the level is what it was: data nobody signed behind a version the library refuses
        assert.equal(levelOf(one), "unknown", where);
      }
    });
  }
});

test("versions that name the same encryption are read as before: honest AES appends keep their verdicts (check 5-2)", async () => {
  const encrypted = await encryptPdf(made.plain, { method: "aes256", userPassword: "", objectStreams: true });
  await withHonestWriter("", async () => {
    const signed = await appendHandSignature(encrypted, { signer: made.signer, fieldName: "Approval1" });
    const honest = await appendValidationData(signed);
    // every saved version names what the file names (the second part of /ID may be renewed: it is no part of the key)
    assert.equal(encryptionEntriesOf(signed), encryptionEntriesOf(honest));
    const [one] = (await inspect(honest)).signatures;
    assert.deepEqual([one.changesAfterSigning.classification, levelOf(one)], ["signatures-only", "valid"], changes(one).join(" "));
    const twice = await appendValidationData(await appendRevision(honest, ({ catalogRef }) => ({ rewrite: [catalogRef] })));
    const [again] = (await inspect(twice)).signatures;
    assert.notEqual(levelOf(again), "invalid", changes(again).join(" "));
  });
  // a file without encryption: the entries say so, and nothing changes
  const plainSigned = await appendHandSignature(made.plain, { signer: made.signer, fieldName: "Approval1" });
  assert.match(encryptionEntriesOf(plainSigned), /^\|/);
  assert.equal(encryptionEntriesOf(new Uint8Array([1, 2, 3])), null);
});
