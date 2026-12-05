// Encrypted signed files: the streams that viewers decrypt in different ways are compared AS STORED (fix round 5,
// NOTES M28; check 5-1, the branches of engine/sign/pictures.js that had no test on a file):
//   - an embedded file when the security handler names another crypt filter for embedded files (/EFF) than for
//     streams (/StmF): a viewer that knows /EFF reads the stored bytes another way than one that does not;
//   - a stream with a /Crypt filter of its own (here the Identity filter: a viewer that honours it shows the stored
//     bytes, one that does not decrypts them with the key of the file).
// For such a stream "the same once decrypted" is a guess: a later revision that writes it again with other stored
// bytes (an honest writer encrypts it again with a new initialisation vector) is a change of what some readers see.
// The controls: the same files without /EFF and without the /Crypt filter, where the decrypted comparison is right.
import test from "node:test";
import assert from "node:assert/strict";
import { inspectSignatures } from "../src/pages/pdfEditor/engine/sign/index.js";
import { levelOf } from "../src/pages/pdfEditor/signing/verdict.js";
import { pdfLib } from "./helpers/pdfTestKit.mjs";
import { appendHandSignature, encryptPdf, withForm, withHonestWriter } from "./helpers/pdfSignEncryptKit.mjs";
import { appendRevision, appendValidationData, issueCertificate, latin1, makeSignablePdf } from "./helpers/pdfSignKit.mjs";

const { PDFDocument, PDFName, PDFRef } = pdfLib;
const NOW = new Date("2026-11-16T03:00:00Z");
const made = {};
test.before(async () => {
  made.root = issueCertificate({ commonName: "Stored Streams Test Root", key: "ec", ca: true });
  const issued = issueCertificate({ commonName: "Stored Streams Signer", key: "rsa", issuer: made.root.asIssuer });
  made.signer = { certificate: issued.certificate, privateKeyPkcs8: issued.privateKeyPkcs8, certificates: [issued.certificate, made.root.certificate] };
});

const inspect = (bytes) => inspectSignatures(bytes, { trustedCertificates: [made.root.certificate], now: NOW });
const told = (report) => {
  const [one] = report.signatures;
  return `${levelOf(one)} ${one.changesAfterSigning ? `${one.changesAfterSigning.classification} ${one.changesAfterSigning.items.map((item) => `${item.allowed ? (item.warning ? "?" : "+") : "-"}${item.code}`).join(" ")}` : "-"}`;
};

/** A signable document with an attached file (pdf-lib's attach: /Names /EmbeddedFiles, a file specification, an /EmbeddedFile stream). */
async function withAttachment() {
  const doc = await PDFDocument.load(await makeSignablePdf({ objectStreams: false }), { updateMetadata: false });
  await doc.attach(new Uint8Array(Buffer.from("Contract annex: 1000 USD\n", "latin1")), "annex.txt", { mimeType: "text/plain", creationDate: new Date("2026-11-01T00:00:00Z"), modificationDate: new Date("2026-11-01T00:00:00Z") });
  return withForm(await doc.save({ useObjectStreams: false, updateFieldAppearances: false }));
}

/** The same document whose first page draws a content stream that carries a /Crypt filter (Identity: no /DecodeParms). */
async function withCryptFilter() {
  const doc = await PDFDocument.load(await makeSignablePdf({ objectStreams: false }), { updateMetadata: false });
  const page = doc.getPages()[0];
  const stream = doc.context.register(doc.context.stream("BT /F1 18 Tf 72 500 Td (TOTAL: 1000 USD) Tj ET", { Filter: "Crypt" }));
  page.node.set(PDFName.of("Contents"), doc.context.obj([page.node.get(PDFName.of("Contents")), stream]));
  return { bytes: await withForm(await doc.save({ useObjectStreams: false, updateFieldAppearances: false })), stream };
}

/**
 * The AES-128 handler of the kit with /EFF /Identity for embedded files, written in place (the key of revision 4
 * does not depend on the crypt filters; the dictionary keeps its length, so every offset stays right).
 */
function withOwnFilterForAttachments(bytes) {
  const from = "/CF << /StdCF << /AuthEvent /DocOpen /CFM /AESV2 /Length 16 >> >> /StmF /StdCF";
  const to = "/CF << /StdCF << /CFM /AESV2 /Length 16 >> >> /StmF /StdCF /EFF /Identity";
  const text = latin1(bytes);
  const at = text.indexOf(from);
  assert.ok(at > 0 && text.indexOf(from, at + 1) < 0, "the kit's AES-128 dictionary, once");
  const out = new Uint8Array(bytes);
  out.set(Buffer.from(to.padEnd(from.length, " "), "latin1"), at);
  return out;
}

/** An unsigned revision that writes objects again as they are (the honest writer encrypts them with new initialisation vectors). */
const writeAgain = (bytes, pick) => appendRevision(bytes, (tools) => ({ rewrite: pick(tools) }));
const embeddedFile = ({ context }) => context.enumerateIndirectObjects().filter(([, object]) => object.dict?.get?.(PDFName.of("Type")) === PDFName.of("EmbeddedFile")).map(([ref]) => ref);

test("check 5-1 (own-6): an embedded file under its own crypt filter (/EFF differs from /StmF) that a later revision writes again is a change; without /EFF the same rewrite is not", async () => {
  const plain = await withAttachment();
  const ordinary = await encryptPdf(plain, { method: "aes128" });
  const ownFilter = withOwnFilterForAttachments(ordinary);
  await withHonestWriter("", async () => {
    for (const [label, encrypted, expected] of [["/EFF like /StmF", ordinary, "warnings"], ["/EFF /Identity", ownFilter, "invalid"]]) {
      const signed = await appendHandSignature(encrypted, { signer: made.signer, fieldName: "Approval1" });
      assert.equal(told(await inspect(signed)), "valid -", `${label}: signed`);
      // validation data leaves the attachment alone: Valid either way
      assert.match(told(await inspect(await appendValidationData(signed))), /^valid /, `${label}: validation data`);
      // the attachment written again: the same text once decrypted, other bytes as stored
      const rewritten = await writeAgain(signed, embeddedFile);
      assert.ok(latin1(rewritten).length > signed.length, `${label}: a revision was written`);
      const level = told(await inspect(rewritten));
      // (without /EFF: nothing a reader is shown changed; an unsigned revision that holds only unchanged objects is
      // data nobody signed, a warning. With /EFF: a viewer that knows /EFF shows other bytes: not known to be the same)
      assert.equal(level.split(" ")[0], expected, `${label}: the attachment written again: ${level}`);
    }
  });
});

test("check 5-1 (own-6): a stream with a /Crypt filter of its own that a later revision writes again is a change of the page; without the filter the same rewrite is not", async () => {
  const { bytes: cryptDoc, stream } = await withCryptFilter();
  const plainDoc = await withForm(await makeSignablePdf({ objectStreams: false }));
  for (const method of ["aes128", "aes256"]) {
    await withHonestWriter("", async () => {
      // with the filter: the second content stream of page 1
      const signedCrypt = await appendHandSignature(await encryptPdf(cryptDoc, { method }), { signer: made.signer, fieldName: "Approval1" });
      assert.equal(told(await inspect(signedCrypt)), "valid -", `${method}: signed (with a /Crypt stream)`);
      assert.match(told(await inspect(await appendValidationData(signedCrypt))), /^valid /, `${method}: validation data leaves the /Crypt stream alone`);
      const cryptAgain = await writeAgain(signedCrypt, () => [PDFRef.of(stream.objectNumber, stream.generationNumber)]);
      const cryptTold = told(await inspect(cryptAgain));
      // (the page's content can no longer be compared as the page: the stream is a changed object nothing explains)
      assert.ok(/^invalid other .*-SIGN_CHANGE_(PAGE_CONTENT|OBJECT)/.test(cryptTold), `${method}: the /Crypt stream written again: ${cryptTold}`);
      // without the filter: the content stream of page 1 written again is the same page once decrypted
      const signedPlain = await appendHandSignature(await encryptPdf(plainDoc, { method }), { signer: made.signer, fieldName: "Approval1" });
      const plainAgain = await writeAgain(signedPlain, ({ context, pages, name }) => {
        const contents = pages[0].dict.get(name("Contents"));
        return [contents instanceof PDFRef ? contents : context.lookup(contents).get(0)];
      });
      const plainTold = told(await inspect(plainAgain));
      assert.ok(plainTold.startsWith("warnings ") && !plainTold.includes("SIGN_CHANGE_PAGE_CONTENT"), `${method}: the ordinary stream written again: ${plainTold}`);
    });
  }
});
