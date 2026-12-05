// engine/sign pictures.js readingOf + inspectSignatures.js: THE KEY OF AN ENCRYPTED FILE IS A FACT OF THE FILE, not of
// what the PDF library makes of it (fix round 5b; review 5 "ten bytes that make the PDF library refuse the whole file
// throw the key away").
//
// Round 5 (NOTES M28) compares the values of an encrypted file as a reader is shown them, with the key the empty
// user password (or the password the reader typed) gives. The key was worked out only when the PDF library could
// load the WHOLE file. A few bytes appended by anybody make the library give up ("\ntrailer\n("), and then every
// saved version of the file was compared without the key: masked, a content stream rewritten in place with the same
// length was no longer seen, and Invalid became "Cannot be verified". Nothing anybody appends may improve what is
// said (M16.7), and a viewer reads such a file as before: it follows the cross-reference data and never looks at
// the bytes behind the last saved version.
// Now the key is derived as a viewer derives it, from the bytes: the trailer of the newest cross-reference section
// and the encryption dictionary that section's data names. And where the library refuses the file as a whole, a
// newest version that no longer says how the file opens does not take the key from the versions before it.
import test from "node:test";
import assert from "node:assert/strict";
import { inspectSignatures } from "../src/pages/pdfEditor/engine/sign/index.js";
import { classifyChangesAfter } from "../src/pages/pdfEditor/engine/sign/revisionDiff.js";
import { bannerOf, levelOf, summarize } from "../src/pages/pdfEditor/signing/verdict.js";
import { closePdf, openPdf, pdfLib } from "./helpers/pdfTestKit.mjs";
import { appendHandSignature, encryptPdf, withForm, withHonestWriter } from "./helpers/pdfSignEncryptKit.mjs";
import { appendRaw, appendRevision, appendValidationData, hex, issueCertificate, latin1, makeSignablePdf, xrefTable } from "./helpers/pdfSignKit.mjs";

const { PDFDocument, PDFName } = pdfLib;
const NOW = new Date("2026-11-16T03:00:00Z");
const drawing = (amount) => `BT /Helv 24 Tf 60 120 Td (TOTAL: ${amount} USD) Tj ET`;
/** What anybody can append that makes the PDF library refuse the file (check round 4-2). */
const TAILS = ["\ntrailer\n(", "\nstartxref\nx\n", "\ntrailer\n<< /Root"];

const made = {};
test.before(async () => {
  made.root = issueCertificate({ commonName: "Encrypted Tail Test Root", key: "ec", ca: true });
  const issued = issueCertificate({ commonName: "Encrypted Tail Signer", key: "rsa", issuer: made.root.asIssuer });
  made.signer = { certificate: issued.certificate, privateKeyPkcs8: issued.privateKeyPkcs8, certificates: [issued.certificate, made.root.certificate] };
  // page 1 draws an amount from a content stream of its own (not compressed), next to its text
  const doc = await PDFDocument.load(await makeSignablePdf({ objectStreams: false }), { updateMetadata: false });
  const context = doc.context;
  const page = doc.getPages()[0];
  made.amount = context.register(context.stream(drawing(1000)));
  context.lookup(page.node.get(PDFName.of("Resources"))).set(PDFName.of("Font"), context.obj({ Helv: { Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" } }));
  page.node.set(PDFName.of("Contents"), context.obj([page.node.get(PDFName.of("Contents")), made.amount]));
  made.plain = await withForm(await doc.save({ useObjectStreams: false, updateFieldAppearances: false }));
});

const inspect = (bytes, password) => inspectSignatures(bytes, { trustedCertificates: [made.root.certificate], now: NOW, ...(password === undefined ? {} : { password }) });
const changes = (signature) => signature.changesAfterSigning.items.map((item) => `${item.allowed ? (item.warning ? "?" : "+") : "-"}${item.code}${item.params.reason ? `(${item.params.reason})` : ""}`);
const banner = (report) => bannerOf(summarize([{ sourceId: "s", name: "x.pdf", status: "done", report }])).tone;
const plus = (bytes, tail) => new Uint8Array(Buffer.concat([Buffer.from(bytes), Buffer.from(tail, "latin1")]));
/** The amount is written again in place with another figure: the same length, encrypted by a writer that knows the key. */
const rewriteAmount = ({ context }) => {
  context.assign(made.amount, context.stream(drawing(9000)));
  return { rewrite: [made.amount] };
};
/** The amounts pdf.js shows on page 1. */
async function shownAmounts(bytes, password = "") {
  const doc = await openPdf(bytes, { password });
  try {
    const content = await (await doc.getPage(1)).getTextContent();
    return content.items.map((item) => item.str).join(" ").match(/TOTAL: \d+ USD/g) || [];
  } finally {
    await closePdf(doc);
  }
}
const libraryRefuses = (bytes) => assert.rejects(PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false }), "the PDF library refuses the file as a whole");

test("encrypted tail: a content stream rewritten in place stays Invalid when bytes are appended that make the PDF library refuse the file: AES-256 and AES-128, a classic table and object streams, the empty user password and a typed one (review 5, C6)", async () => {
  for (const method of ["aes256", "aes128"]) {
    for (const objectStreams of [false, true]) {
      for (const userPassword of ["", "user"]) {
        const encrypted = await encryptPdf(made.plain, { method, userPassword, objectStreams });
        await withHonestWriter(userPassword, async () => {
          for (const certify of [0, 1, 2]) {
            const where = `${method}, ${objectStreams ? "object streams" : "a classic table"}, ${userPassword ? "a typed password" : "the empty user password"}, ${certify ? `certification level ${certify}` : "a signature"}`;
            const signed = await appendHandSignature(encrypted, { signer: made.signer, fieldName: "Approval1", certify });
            const forged = await appendRevision(signed, rewriteAmount);
            const typed = userPassword || undefined;
            let report = await inspect(forged, typed);
            let [one] = report.signatures;
            assert.deepEqual([one.changesAfterSigning.classification, levelOf(one), banner(report), changes(one)], ["other", "invalid", "error", ["-SIGN_CHANGE_OBJECT"]], `${where}: the amount rewritten`);
            for (const tail of TAILS) {
              const broken = plus(forged, tail);
              await libraryRefuses(broken);
              assert.deepEqual(await shownAmounts(broken, userPassword), ["TOTAL: 9000 USD"], `${where}: pdf.js shows the forged amount, with or without the bytes behind the file`);
              report = await inspect(broken, typed);
              [one] = report.signatures;
              const label = `${where} + ${JSON.stringify(tail)}: ${one.changesAfterSigning.classification}/${one.changesAfterSigning.reason} ${changes(one).join(" ")}`;
              assert.deepEqual([one.changesAfterSigning.classification, levelOf(one), banner(report)], ["other", "invalid", "error"], label);
              assert.ok(changes(one).includes("-SIGN_CHANGE_OBJECT") && !changes(one).includes("+SIGN_CHANGE_UNDETERMINED(encrypted)"), label);
            }
          }
        });
      }
    }
  }
});

test("encrypted tail: the honest side: an AES file with honest validation data and such bytes behind it is told exactly as the same file without encryption; the key is not what is missing", async () => {
  // the same document, signed, with validation data: once without encryption, once AES-encrypted
  const told = async (bytes, password) => {
    const report = await inspect(bytes, password);
    const [one] = report.signatures;
    return { summary: [one.changesAfterSigning.classification, one.changesAfterSigning.reason, levelOf(one), banner(report), changes(one).sort()], one };
  };
  const open = await appendValidationData(await appendHandSignature(made.plain, { signer: made.signer, fieldName: "Approval1" }));
  assert.equal(levelOf((await inspect(open)).signatures[0]), "valid");
  for (const [method, objectStreams] of [["aes256", false], ["aes256", true], ["aes128", false]]) {
    const encrypted = await encryptPdf(made.plain, { method, userPassword: "", objectStreams });
    await withHonestWriter("", async () => {
      const honest = await appendValidationData(await appendHandSignature(encrypted, { signer: made.signer, fieldName: "Approval1" }));
      assert.equal(levelOf((await inspect(honest)).signatures[0]), "valid", `${method}: honest validation data`);
      for (const tail of TAILS) {
        const expected = await told(plus(open, tail));
        const { summary, one } = await told(plus(honest, tail));
        const label = `${method}, ${objectStreams ? "object streams" : "a classic table"} + ${JSON.stringify(tail)}`;
        assert.deepEqual(summary, expected.summary, label);
        assert.deepEqual([summary[0], summary[1], summary[2]], ["unknown", "load-failed", "unknown"], label);
        assert.ok(one.changesAfterSigning.items.every((item) => item.allowed) && !changes(one).some((item) => item.includes("encrypted")), label);
      }
    });
  }
});

test("encrypted tail: a comparison that is given no documents works the key out from the bytes too", async () => {
  const encrypted = await encryptPdf(made.plain, { method: "aes256", userPassword: "" });
  await withHonestWriter("", async () => {
    const signed = await appendHandSignature(encrypted, { signer: made.signer, fieldName: "Approval1" });
    const broken = plus(await appendRevision(signed, rewriteAmount), TAILS[0]);
    const result = await classifyChangesAfter(broken, signed.length);
    // (the library cannot load the compared state at all: that is the reason, not the encryption)
    // (Rewritten in fix round 6: every answer that does not know now carries its reason as an item of its own, so
    // that the card can say it; until then this answer held the data item alone.)
    assert.deepEqual([result.classification, result.reason, result.items.map((item) => `${item.code}${item.params.reason ? `(${item.params.reason})` : ""}`)], ["unknown", "load-failed", ["SIGN_CHANGE_UNDETERMINED(load-failed)", "SIGN_CHANGE_UNEXPLAINED_DATA"]]);
    // ... and where the compared state does load, the rewritten amount is a change
    const seen = await classifyChangesAfter(broken.subarray(0, broken.length - TAILS[0].length), signed.length);
    assert.deepEqual([seen.classification, seen.items.map((item) => item.code)], ["other", ["SIGN_CHANGE_OBJECT"]]);
  });
});

test("encrypted tail: a newest version that no longer says how the file opens (its trailer names an encryption dictionary a viewer does not have), followed by such bytes, does not take the key from the versions before it (sibling of C6)", async () => {
  for (const method of ["aes256", "aes128"]) {
    const encrypted = await encryptPdf(made.plain, { method, userPassword: "" });
    await withHonestWriter("", async () => {
      for (const certify of [0, 2]) {
        const where = `${method}, ${certify ? `certification level ${certify}` : "a signature"}`;
        const signed = await appendHandSignature(encrypted, { signer: made.signer, fieldName: "Approval1", certify });
        const forged = await appendRevision(signed, rewriteAmount);
        const encrypt = /\/Encrypt (\d+) 0 R/.exec(latin1(forged))[1];
        // one more saved version: the encryption dictionary is marked free, the trailer still names it
        const lost = appendRaw(forged, (start, facts) => xrefTable(start, facts, [[Number(encrypt), 0, 1, "f"]], { extra: ` /Encrypt ${encrypt} 0 R /ID [<${hex(facts.id[0])}> <${hex(facts.id[1])}>]` }));
        // (as long as the library reads the file, the audit of the cross-reference data says what happened)
        let [one] = (await inspect(lost)).signatures;
        assert.deepEqual([one.changesAfterSigning.classification, levelOf(one)], ["other", "invalid"], `${where}, the dictionary freed: ${changes(one).join(" ")}`);
        for (const tail of TAILS) {
          const broken = plus(lost, tail);
          await libraryRefuses(broken);
          const report = await inspect(broken);
          [one] = report.signatures;
          const label = `${where}, the dictionary freed + ${JSON.stringify(tail)}: ${one.changesAfterSigning.classification}/${one.changesAfterSigning.reason} ${changes(one).join(" ")}`;
          assert.deepEqual([one.changesAfterSigning.classification, levelOf(one), banner(report)], ["other", "invalid", "error"], label);
          assert.ok(changes(one).includes("-SIGN_CHANGE_OBJECT"), label);
        }
        // The same version with the bytes the library refuses INSIDE it: no look at a saved version of the file
        // can say what its cross-reference data does (the library reads none of the states that hold it), and its
        // trailer is the one a viewer uses. What the version before it was found to be is still said.
        const junk = "trailer\n(\n";
        const inside = appendRaw(forged, (start, facts) => `${junk}${xrefTable(start + junk.length, facts, [[Number(encrypt), 0, 1, "f"]], { extra: ` /Encrypt ${encrypt} 0 R /ID [<${hex(facts.id[0])}> <${hex(facts.id[1])}>]` })}`);
        await libraryRefuses(inside);
        const report = await inspect(inside);
        [one] = report.signatures;
        const label = `${where}, the dictionary freed in a version the library cannot read: ${one.changesAfterSigning.classification}/${one.changesAfterSigning.reason} ${changes(one).join(" ")}`;
        assert.deepEqual([one.changesAfterSigning.classification, levelOf(one), banner(report)], ["other", "invalid", "error"], label);
        assert.ok(changes(one).includes("-SIGN_CHANGE_OBJECT"), label);
      }
    });
  }
});
