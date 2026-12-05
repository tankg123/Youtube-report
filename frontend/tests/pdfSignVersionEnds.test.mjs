// engine/sign inspectSignatures.js: A SAVED VERSION ENDS WHERE A VIEWER STARTS READING (fix round 6, NOTES M34.1;
// coordinator-1 and attack 6b-2).
//
// The comparison of revisions looks at the file where every saved version after a signature ends, so that what a
// version was found to be is still said when something is appended behind it (NOTES M16.7). Until round 6 a
// version ended, for the engine, at "startxref <offset> %%EOF" with an offset that leads to a cross-reference
// section. A viewer needs less: the last "startxref" of the file, with or without "%%EOF" behind it. So a last
// version without its "%%EOF", followed by a few bytes that make the PDF library refuse the whole file, was looked
// at nowhere: the final look failed ("the library refuses the file"), and a rewritten page read "Cannot be
// verified" instead of Invalid, while pdf.js showed the forged amount. The same on an encrypted file, whose
// versions are read with their own key.
// Now every "startxref <offset>" is a place where a look is taken. Nothing gets better by it: a file the library
// refuses as a whole still answers "unknown" unless a look finds a change that is not allowed.
import test from "node:test";
import assert from "node:assert/strict";
import { inspectSignatures } from "../src/pages/pdfEditor/engine/sign/index.js";
import { readLastXrefSection } from "../src/pages/pdfEditor/engine/sign/pdfRaw.js";
import { bannerOf, levelOf, summarize } from "../src/pages/pdfEditor/signing/verdict.js";
import { closePdf, openPdf, pdfLib } from "./helpers/pdfTestKit.mjs";
import { appendHandSignature, encryptPdf, withForm, withHonestWriter } from "./helpers/pdfSignEncryptKit.mjs";
import { appendDocumentTimestamp, appendRaw, appendRevision, appendValidationData, issueCertificate, latin1, makeSignablePdf, makeTestCertificate, xrefTable } from "./helpers/pdfSignKit.mjs";

const { PDFDocument, PDFName } = pdfLib;
const NOW = new Date("2026-11-16T03:00:00Z");
const drawing = (amount) => `BT /Helv 24 Tf 60 120 Td (TOTAL: ${amount} USD) Tj ET`;
/** What anybody can append that makes the PDF library refuse the file (check round 4-2). */
const TAILS = ["\ntrailer\n(", "\nstartxref\nx\n", "\ntrailer\n<< /Root"];

const made = {};
test.before(async () => {
  made.root = issueCertificate({ commonName: "Version Ends Test Root", key: "ec", ca: true });
  const issued = issueCertificate({ commonName: "Version Ends Signer", key: "rsa", issuer: made.root.asIssuer });
  made.signer = { certificate: issued.certificate, privateKeyPkcs8: issued.privateKeyPkcs8, certificates: [issued.certificate, made.root.certificate] };
  const mallory = makeTestCertificate({ commonName: "Mallory TSA", extendedKeyUsage: ["1.3.6.1.5.5.7.3.8"] });
  made.tsa = { certificate: mallory.certificate, privateKeyPkcs8: mallory.privateKeyPkcs8 };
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
/** The file without the "%%EOF" of its last saved version (and what follows it). */
const withoutEof = (bytes) => bytes.subarray(0, latin1(bytes).lastIndexOf("%%EOF"));
const amountAs = (amount) => ({ context }) => {
  context.assign(made.amount, context.stream(drawing(amount)));
  return { rewrite: [made.amount] };
};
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
async function told(bytes, password) {
  const report = await inspect(bytes, password);
  const [one] = report.signatures;
  const after = one.changesAfterSigning;
  return { answer: [after.classification, levelOf(one), banner(report)], reason: after.reason, items: changes(one), line: `${after.classification}/${after.reason} ${changes(one).join(" ")}` };
}
const INVALID = ["other", "invalid", "error"];

test("version ends: a rewritten page stream in a last version WITHOUT \"%%EOF\", followed by bytes the PDF library refuses, is Invalid as with the marker: the line of the last \"startxref\" is where a viewer starts reading (coordinator-1, NOTES M34.1)", async () => {
  for (const certify of [0, 1, 2]) {
    const label = certify ? `certification level ${certify}` : "a signature";
    const signed = await appendHandSignature(made.plain, { signer: made.signer, fieldName: "Approval1", certify });
    assert.equal(levelOf((await inspect(signed)).signatures[0]), "valid", label);
    const forged = await appendRevision(signed, amountAs(9000));
    const cut = withoutEof(forged);
    // the controls: with the marker, without it, and with nothing the library refuses behind it
    for (const [what, file] of [["complete", forged], ["no %%EOF", cut], ["no %%EOF, white space", plus(cut, "\n\n")], ["no %%EOF, a comment", plus(cut, "% end\n")], ["%%EOF spelled %%EOX", plus(cut, "%%EOX\n")]]) {
      const answer = await told(file);
      assert.deepEqual(answer.answer, INVALID, `${label}, ${what}: ${answer.line}`);
    }
    for (const tail of TAILS) {
      for (const [what, file] of [["complete", plus(forged, tail)], ["no %%EOF", plus(cut, tail)]]) {
        await libraryRefuses(file);
        assert.deepEqual(await shownAmounts(file), ["TOTAL: 9000 USD"], `${label}, ${what} + ${JSON.stringify(tail)}: pdf.js shows the forged amount`);
        const answer = await told(file);
        assert.deepEqual(answer.answer, INVALID, `${label}, ${what} + ${JSON.stringify(tail)}: ${answer.line}`);
        assert.ok(answer.items.includes("-SIGN_CHANGE_OBJECT"), `${label}, ${what} + ${JSON.stringify(tail)}: ${answer.line}`);
      }
    }
  }
});

test("version ends: the same on an encrypted file: the version that ends at the last \"startxref\" is read with its own key (attack 6b-2)", async () => {
  for (const [method, objectStreams] of [["aes256", false], ["aes256", true], ["aes128", false]]) {
    const encrypted = await encryptPdf(made.plain, { method, userPassword: "", objectStreams });
    await withHonestWriter("", async () => {
      const where = `${method}${objectStreams ? ", object streams" : ""}`;
      const signed = await appendHandSignature(encrypted, { signer: made.signer, fieldName: "Approval1" });
      const forged = await appendRevision(signed, amountAs(9000));
      const cut = withoutEof(forged);
      assert.deepEqual((await told(forged)).answer, INVALID, `${where}: the amount rewritten`);
      for (const tail of TAILS) {
        const file = plus(cut, tail);
        await libraryRefuses(file);
        assert.deepEqual(await shownAmounts(file), ["TOTAL: 9000 USD"], `${where} + ${JSON.stringify(tail)}: pdf.js shows the forged amount`);
        const answer = await told(file);
        assert.deepEqual(answer.answer, INVALID, `${where}, no %%EOF + ${JSON.stringify(tail)}: ${answer.line}`);
        assert.ok(answer.items.includes("-SIGN_CHANGE_OBJECT") && !answer.items.includes("+SIGN_CHANGE_UNDETERMINED(encrypted)"), `${where} + ${JSON.stringify(tail)}: ${answer.line}`);
      }
    });
  }
});

test("version ends: a version that ends without \"%%EOF\", or whose \"startxref\" leads to no cross-reference section, is still looked at when a later version puts the page back: nothing appended improves what was found (NOTES M16.7)", async () => {
  const signed = await appendHandSignature(made.plain, { signer: made.signer, fieldName: "Approval1" });
  const forged = await appendRevision(signed, amountAs(9000));
  const content = drawing(9000);
  // (a version typed by hand: the amount written again, then a "startxref" that leads nowhere; a viewer rebuilds such a file)
  const nowhere = (marker) => appendRaw(signed, () => `\n${made.amount.objectNumber} 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\nstartxref\n0\n${marker}`);
  const versions = {
    "with %%EOF (the control)": forged,
    "without %%EOF": plus(withoutEof(forged), ""),
    "a startxref that leads nowhere, with %%EOF": nowhere("%%EOF\n"),
    "a startxref that leads nowhere, without %%EOF": nowhere("")
  };
  // (a version typed by hand that puts the amount back, on the cross-reference data of the signed document: the
  // kit's writer cannot append to a file whose last "startxref" leads nowhere)
  const facts = readLastXrefSection(signed);
  const putBackByHand = (changed) => {
    const object = `\n${made.amount.objectNumber} 0 obj\n<< /Length ${drawing(1000).length} >>\nstream\n${drawing(1000)}\nendstream\nendobj\n`;
    return plus(changed, object + xrefTable(changed.length + object.length, facts, [[made.amount.objectNumber, changed.length + 1, 0, "n"]]));
  };
  for (const [what, changed] of Object.entries(versions)) {
    assert.deepEqual(await shownAmounts(changed), ["TOTAL: 9000 USD"], `${what}: pdf.js shows the forged amount`);
    assert.deepEqual((await told(changed)).answer, INVALID, `${what}: the changed version alone`);
    // ... and then the amount is put back, alone and inside the revision of a self-made timestamp
    const byKit = !what.includes("nowhere");
    const files = byKit
      ? [["put back", await appendRevision(changed, amountAs(1000))], ["put back inside a timestamp's revision", await appendDocumentTimestamp(changed, { tsa: made.tsa, alongside: amountAs(1000) })]]
      : [["put back", putBackByHand(changed)]];
    for (const [after, file] of files) {
      assert.deepEqual(await shownAmounts(file), ["TOTAL: 1000 USD"], `${what}, ${after}: pdf.js shows the signed amount again`);
      const answer = await told(file);
      assert.deepEqual(answer.answer, INVALID, `${what}, ${after}: ${answer.line}`);
    }
  }
});

test("version ends, the honest side: an honest file read as before; with a tail the library refuses it stays \"Cannot be verified\" with the data nobody signed, never Invalid and never better", async () => {
  const signed = await appendHandSignature(made.plain, { signer: made.signer, fieldName: "Approval1" });
  const honest = await appendValidationData(signed);
  assert.deepEqual((await told(honest)).answer, ["signatures-only", "valid", "success"]);
  // an honest last version whose writer left the marker out reads as the complete one
  assert.deepEqual((await told(withoutEof(honest))).answer, ["signatures-only", "valid", "success"]);
  // an empty revision in front of it, with and without its marker: data nobody signed, a warning as before
  const empty = appendRaw(signed, (start, facts) => xrefTable(start, facts, []));
  for (const file of [empty, withoutEof(empty)]) {
    const answer = await told(file);
    assert.deepEqual([answer.answer, answer.items], [["signatures-only", "warnings", "warning"], ["?SIGN_CHANGE_UNEXPLAINED_DATA"]], answer.line);
  }
  for (const base of [honest, withoutEof(honest)]) {
    for (const tail of TAILS) {
      const file = plus(base, tail);
      await libraryRefuses(file);
      const answer = await told(file);
      assert.deepEqual([answer.answer, answer.reason], [["unknown", "unknown", "warning"], "load-failed"], `${JSON.stringify(tail)}: ${answer.line}`);
      assert.ok(answer.items.includes("?SIGN_CHANGE_UNEXPLAINED_DATA") && answer.items.every((item) => !item.startsWith("-")), `${JSON.stringify(tail)}: ${answer.line}`);
    }
  }
});
