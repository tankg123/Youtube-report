// engine/sign inspectSignatures + revisionDiff.js + pictures.js: ENCRYPTED signed files (fix round 5, NOTES M28).
//
// The comparison of what was signed with what the file is now worked on the bytes as stored. In an encrypted file
// every string and stream is stored as ciphertext, and AES writes a new random initialisation vector whenever a
// value is written again. So an honest writer that writes an unchanged object again (the document information for
// a new /ModDate, a field it signs, the form for its /Fields) changed every string in it AS STORED, and the earlier
// signature read "Valid, with warnings" with a false sentence, or Invalid ("a signature field that already
// existed was altered", "a setting of the form was changed", "that breaks the lock"). Decrypted, nothing changed.
// The decision: the rules compare VALUES as a reader is shown them (the decrypted picture), and everything that
// reads the FILE (the audit of the cross-reference data, stream extents, loose bytes) keeps the bytes as stored.
// The key is known when the caller gives the password or when the empty user password opens the file. Without
// the key a difference between two stored AES values proves nothing: "Cannot be verified", never "Valid", never a
// false "Invalid". The other direction keeps its weight: a real change inside an encrypted file reads exactly as
// in a file without encryption.
//
// The files are made by ./helpers/pdfSignEncryptKit.mjs with a security handler of its own (node:crypto): what
// qpdf and pyHanko write (the bench has their real files; fix5-sigcheck/out/enc-all-after.txt).
import test from "node:test";
import assert from "node:assert/strict";
import { inspectSignatures } from "../src/pages/pdfEditor/engine/sign/index.js";
import { describeCode } from "../src/pages/pdfEditor/messages.js";
import { LEVEL_RANK, bannerOf, describeIntegrity, integrityOf, levelOf, summarize } from "../src/pages/pdfEditor/signing/verdict.js";
import { pdfLib } from "./helpers/pdfTestKit.mjs";
import { appendHandSignature, encryptPdf, rawString, readPlain, sealBytes, securityOf, withForm, withHonestWriter } from "./helpers/pdfSignEncryptKit.mjs";
import {
  appendContentRevision, appendDocumentTimestamp, appendRaw, appendRevision, appendSignatureField, appendValidationData, issueCertificate, latin1, makeSignablePdf, makeTestCertificate, refreshProperties, withXmpPacket,
  xmpPacket, xrefTable
} from "./helpers/pdfSignKit.mjs";

const { PDFName, PDFRef, PDFString } = pdfLib;
const NOW = new Date("2026-11-16T03:00:00Z");
const PROPERTIES_CHANGED = "The document properties were changed after this signature, and no signature covers that change.";
const ENCRYPTED = "This file is encrypted, so the editor could not determine what was changed after this signature.";
const UNDETERMINED = "This signature covers an earlier version of the document. What was changed afterwards could not be determined.";
const DATA_APPENDED = "Data was appended to the file after this signature without changing the document. No signature covers that data.";

const made = {};
test.before(async () => {
  made.root = issueCertificate({ commonName: "Encrypted Files Test Root", key: "ec", ca: true });
  const leaf = (commonName) => {
    const issued = issueCertificate({ commonName, key: "rsa", issuer: made.root.asIssuer });
    return { certificate: issued.certificate, privateKeyPkcs8: issued.privateKeyPkcs8, certificates: [issued.certificate, made.root.certificate] };
  };
  made.one = leaf("Encrypted Files Signer One");
  made.two = leaf("Encrypted Files Signer Two");
  const mallory = makeTestCertificate({ commonName: "Mallory TSA", extendedKeyUsage: ["1.3.6.1.5.5.7.3.8"] });
  made.tsa = { certificate: mallory.certificate, privateKeyPkcs8: mallory.privateKeyPkcs8 };
  // a document with an XMP packet and a form that has a default appearance (/DA) and one prepared signature field
  made.plain = await withForm(await withXmpPacket(await makeSignablePdf({ objectStreams: false })), { fields: ["Approval2"], da: "/Helv 0 Tf 0 g" });
  made.bases = new Map();
});

/** The document encrypted (made once per shape). */
async function base(method, { objectStreams = false, userPassword = "", encryptMetadata = true } = {}) {
  const id = `${method} ${objectStreams} ${userPassword} ${encryptMetadata}`;
  if (!made.bases.has(id)) made.bases.set(id, await encryptPdf(made.plain, { method, userPassword, objectStreams, encryptMetadata }));
  return made.bases.get(id);
}
const t = (text, params = {}) => String(text).replace(/\{(\w+)\}/g, (whole, name) => (name in params ? String(params[name]) : whole));
const inspect = (bytes, password) => inspectSignatures(bytes, { trustedCertificates: [made.root.certificate], now: NOW, ...(password === undefined ? {} : { password }) });
const changes = (signature) => signature.changesAfterSigning.items.map((item) => `${item.allowed ? (item.warning ? "?" : "+") : "-"}${item.code}`);
const codes = (signature) => signature.problems.map((entry) => `${entry.code}:${entry.severity}`);
const words = (signature) => describeIntegrity(integrityOf(signature), t, (change) => describeCode(change.code, change.params));
const banner = (report) => bannerOf(summarize([{ sourceId: "s", name: "x.pdf", status: "done", report }])).tone;
const signaturesOf = (report) => report.signatures.filter((entry) => entry.kind === "signature");
const first = (bytes, options = {}) => appendHandSignature(bytes, { signer: made.one, fieldName: "Approval1", reason: "Hợp đồng", ...options });
const stamp = (bytes, options = {}) => appendDocumentTimestamp(bytes, { tsa: made.tsa, ...options });

/** What honest software appends to a signed file (each: bytes of the file with its first signature -> bytes). */
const HONEST = {
  "validation data": (bytes) => appendValidationData(bytes),
  "a timestamp whose software sets a new /ModDate": (bytes) => stamp(bytes, { alongside: refreshProperties() }),
  "validation data, then a timestamp": async (bytes) => stamp(await appendValidationData(bytes), { alongside: refreshProperties({ modDate: "D:20261116040000Z" }) }),
  "a second signer in a new field": (bytes) => appendHandSignature(bytes, { signer: made.two, fieldName: "Second", alongside: refreshProperties() }),
  "a second signer in the prepared field": (bytes) => appendHandSignature(bytes, { signer: made.two, fill: "Approval2", alongside: refreshProperties() }),
  "a timestamp whose software writes the XMP packet again with new dates": (bytes) => stamp(bytes, { alongside: refreshProperties({ modDate: "D:20261116050000Z", packet: xmpPacket({ modifyDate: "2026-11-16T12:00:00+07:00", metadataDate: "2026-11-16T12:00:01+07:00", producer: "Another writer 2.0" }) }) })
};

test("encrypted: honest additions to an AES-encrypted signed file keep every earlier signature Valid: AES-256 and AES-128, a classic table and object streams, the password given and the empty user password (M28)", async () => {
  for (const method of ["aes256", "aes128"]) {
    for (const objectStreams of [false, true]) {
      for (const userPassword of ["", "user"]) {
        const encrypted = await base(method, { objectStreams, userPassword });
        await withHonestWriter(userPassword, async () => {
          const signed = await first(encrypted);
          const certified = await first(encrypted, { certify: 1 });
          const files = [];
          for (const [label, append] of Object.entries(HONEST)) files.push([label, await append(signed)]);
          files.push(["a no-changes certification, then validation data", await appendValidationData(certified)]);
          files.push(["a no-changes certification, then a timestamp and validation data", await appendValidationData(await stamp(certified, { alongside: refreshProperties() }))]);
          for (const [label, bytes] of files) {
            // (the empty user password is tried by the engine itself; another one is what the reader typed)
            const report = await inspect(bytes, userPassword || undefined);
            const where = `${method}, ${objectStreams ? "object streams" : "a classic table"}, ${userPassword ? "a password" : "no password"}: ${label}`;
            const signatures = signaturesOf(report);
            assert.ok(signatures.length >= 1 && report.signatures.length >= 1, where);
            for (const signature of signatures) {
              assert.deepEqual([signature.verdict, levelOf(signature)], ["valid", "valid"], `${where}: #${signature.index} ${signature.changesAfterSigning ? `${signature.changesAfterSigning.classification}/${signature.changesAfterSigning.reason} ${changes(signature).join(" ")}` : ""}`);
            }
            assert.equal(banner(report), "success", where);
            assert.deepEqual([report.document.encrypted, report.document.parser.decryptedStrings], [true, true], where);
          }
        });
      }
    }
  }
});

test("encrypted: the strings of a signature are read with the key: the field name and the reason, with the empty user password by itself (M28.3)", async () => {
  for (const [method, objectStreams] of [["aes256", true], ["aes128", false], ["rc4", false]]) {
    const encrypted = await base(method, { objectStreams });
    const bytes = await withHonestWriter("", async () => appendHandSignature(await first(encrypted), { signer: made.two, fill: "Approval2" }));
    const report = await inspect(bytes);
    assert.deepEqual(report.signatures.map((entry) => [entry.fieldName, entry.reason, entry.verdict]), [["Approval1", "Hợp đồng", "valid"], ["Approval2", "Approved", "valid"]], method);
    assert.ok(!codes(report.signatures[0]).includes("SIGN_ENCRYPTED_STRINGS:info"), method);
  }
});

test("encrypted: RC4 files read as before: the same value has the same bytes there, with and without the key (M28.4)", async () => {
  for (const objectStreams of [false, true]) {
    for (const userPassword of ["", "user"]) {
      const encrypted = await base("rc4", { objectStreams, userPassword });
      await withHonestWriter(userPassword, async () => {
        const signed = await first(encrypted);
        for (const [label, append] of Object.entries(HONEST)) {
          const bytes = await append(signed);
          const where = `rc4, ${objectStreams ? "object streams" : "a classic table"}, ${userPassword ? "a password" : "no password"}: ${label}`;
          let report = await inspect(bytes, userPassword || undefined);
          for (const signature of signaturesOf(report)) assert.deepEqual([signature.verdict, levelOf(signature)], ["valid", "valid"], `${where}: ${signature.changesAfterSigning ? changes(signature).join(" ") : ""}`);
          if (!userPassword) continue;
          // without the key: what is stored still compares (a classic table), or the objects cannot be read at all
          // (object streams): never Invalid
          report = await inspect(bytes);
          const [one] = report.signatures;
          const told = `${where}, without the key: ${levelOf(one)} ${one.changesAfterSigning.classification}/${one.changesAfterSigning.reason} ${changes(one).join(" ")}`;
          if (objectStreams) {
            // the objects of the document stand in containers nobody can open here: Cannot be verified, and why
            assert.deepEqual([levelOf(one), one.changesAfterSigning.classification, one.changesAfterSigning.reason], ["unknown", "unknown", "encrypted"], told);
            assert.deepEqual(words(one).details, [ENCRYPTED], told);
          } else if (label.includes("XMP")) {
            // other bytes under the same key are another packet: that it was written again is true, what it says now
            // cannot be read. Told as the change it may be, which no signature covers here (as before round 5)
            assert.deepEqual([levelOf(one), one.changesAfterSigning.classification], ["warnings", "signatures-only"], told);
            assert.ok(changes(one).includes("?SIGN_CHANGE_METADATA") && !changes(one).includes("+SIGN_CHANGE_UNDETERMINED"), told);
            assert.ok(words(one).details.includes(PROPERTIES_CHANGED), told);
          } else {
            assert.deepEqual([one.verdict, levelOf(one)], ["valid", "valid"], told);
          }
        }
      });
    }
  }
});

test("encrypted: a real change inside an AES file reads as in a file without encryption: another title is a warning, page content is Invalid, a changed form is Invalid (M28.6)", async () => {
  const changeTitle = (bytes, title = "PAID IN FULL") => appendRevision(bytes, ({ context, infoRef, name }) => {
    context.lookup(infoRef).set(name("Title"), PDFString.of(title));
    return { rewrite: [infoRef] };
  });
  const otherDefault = (bytes) => appendRevision(bytes, ({ context, catalog, name }) => {
    const entry = catalog.get(name("AcroForm"));
    context.lookup(entry).set(name("DA"), PDFString.of("/Helv 72 Tf 1 0 0 rg"));
    return { rewrite: [entry] };
  });
  const renamed = (bytes) => appendRevision(bytes, ({ context, catalog, name }) => {
    const field = context.lookup(context.lookup(catalog.get(name("AcroForm"))).get(name("Fields"))).get(0);
    context.lookup(field).set(name("T"), PDFString.of("Approval9"));
    return { rewrite: [field] };
  });
  for (const method of ["aes256", "aes128"]) {
    for (const objectStreams of [false, true]) {
      const encrypted = await base(method, { objectStreams });
      await withHonestWriter("", async () => {
        for (const certify of [0, 1]) {
          const signed = await first(encrypted, certify ? { certify } : {});
          const where = `${method}, ${objectStreams ? "object streams" : "a classic table"}${certify ? ", a no-changes certification" : ""}`;
          // the title, alone / before a timestamp / next to validation data
          const retitled = await changeTitle(signed);
          assert.equal((await readPlain(retitled)).lookup((await readPlain(retitled)).trailerInfo.Info).get(PDFName.of("Title")).decodeText(), "PAID IN FULL");
          for (const [after, bytes] of [["", retitled], [" + a self-made timestamp", await stamp(retitled)], [" + validation data", await appendValidationData(retitled, { modDate: null })]]) {
            const report = await inspect(bytes);
            const [one] = report.signatures;
            const label = `${where}: the title${after}: ${changes(one).join(" ")}`;
            assert.ok(changes(one).includes("?SIGN_CHANGE_METADATA") && words(one).details.includes(PROPERTIES_CHANGED), label);
            assert.deepEqual([levelOf(one), banner(report)], certify ? ["invalid", "error"] : ["warnings", "warning"], label);
            assert.equal(codes(one).includes("SIGN_DOCMDP_VIOLATION:error"), Boolean(certify), label);
          }
          // the content of a page, the default appearance of the form, the name of a field
          for (const [what, bytes, code] of [
            ["page content", await appendContentRevision(signed), "-SIGN_CHANGE_PAGE_CONTENT"],
            ["page content + a self-made timestamp", await stamp(await appendContentRevision(signed)), "-SIGN_CHANGE_PAGE_CONTENT"],
            ["the default appearance of the form", await otherDefault(signed), "-SIGN_CHANGE_FORM_ENTRY"],
            ["the name of the prepared field", await renamed(signed), "-SIGN_CHANGE_SIGNATURE_FIELD_ALTERED"]
          ]) {
            const report = await inspect(bytes);
            const [one] = report.signatures;
            assert.ok(changes(one).includes(code), `${where}: ${what}: ${changes(one).join(" ")}`);
            assert.deepEqual([levelOf(one), banner(report)], ["invalid", "error"], `${where}: ${what}`);
          }
        }
      });
    }
  }
});

const TONE_RANK = Object.freeze({ success: 0, info: 0, warning: 1, error: 2 });
test("encrypted: nothing anybody can make improves a level on an AES base: the rows of NOTES M16.7 (M28.6)", async () => {
  const told = async (bytes) => {
    const report = await inspect(bytes);
    return { levels: report.signatures.map(levelOf), tone: banner(report) };
  };
  const plus = (bytes, tail) => new Uint8Array(Buffer.concat([Buffer.from(bytes), Buffer.from(tail, "latin1")]));
  const APPENDS = {
    "white space": (bytes) => plus(bytes, "\r\n \n"),
    "an invisible timestamp of a self-made authority": (bytes) => stamp(bytes),
    "a validation-data revision": (bytes) => appendValidationData(bytes),
    "all three": async (bytes) => appendValidationData(await stamp(plus(bytes, "\n\n"), { fieldName: "TimestampX" }), { vri: "ABABABABABABABABABABABABABABABABABABABAB" })
  };
  for (const [method, objectStreams] of [["aes256", false], ["aes128", true]]) {
    const encrypted = await base(method, { objectStreams });
    await withHonestWriter("", async () => {
      for (const certify of [0, 1]) {
        const signed = await first(encrypted, certify ? { certify } : {});
        const rows = [
          ["the title changed in an unsigned revision", await appendRevision(signed, refreshProperties({ modDate: null, info: { Title: "PAID IN FULL" } })), "warnings"],
          ["junk after the end", plus(signed, "\n% trailing junk that no signature covers\n"), "warnings"],
          ["an unsigned empty field", await appendSignatureField(signed, { appearance: null }), "warnings"],
          ["a version that holds nothing but a new /ModDate", await appendRevision(signed, refreshProperties()), "warnings"],
          ["an object of the signed document written again as it was (with new initialisation vectors)", await appendRevision(signed, ({ infoRef }) => ({ rewrite: [infoRef] })), "warnings"],
          ["the content stream of a page written again as it was (with a new initialisation vector)", await appendRevision(signed, ({ context, pages, name }) => {
            const contents = pages[0].dict.get(name("Contents"));
            return { rewrite: [contents instanceof PDFRef ? contents : context.lookup(contents).get(0)] };
          }), "warnings"],
          ["page content", await appendContentRevision(signed), "invalid"]
        ];
        for (const [label, bytes, expected] of rows) {
          const before = await told(bytes);
          const where = `${method}${certify ? ", a no-changes certification" : ""}: ${label}`;
          assert.equal(before.levels[0], certify ? "invalid" : expected, where);
          for (const [name, append] of Object.entries(APPENDS)) {
            const after = await told(await append(bytes));
            const text = `${where} + ${name}: ${before.levels.join(",")} (${before.tone}) -> ${after.levels.join(",")} (${after.tone})`;
            before.levels.forEach((level, index) => assert.ok(LEVEL_RANK[after.levels[index]] >= LEVEL_RANK[level], text));
            assert.ok(TONE_RANK[after.tone] >= TONE_RANK[before.tone], text);
          }
        }
        // (and the sentence of data nobody signed is the true one: the rewritten object says what it said)
        const [one] = (await inspect(rows[4][1])).signatures;
        if (!certify) assert.deepEqual(words(one).details, [DATA_APPENDED], `${method}: ${changes(one).join(" ")}`);
      }
    });
  }
});

test("encrypted: without the key a difference between two stored AES values proves nothing: Cannot be verified, never Valid, never a false Invalid; what the structure shows is still told (M28.4)", async () => {
  for (const method of ["aes256", "aes128"]) {
    for (const objectStreams of [false, true]) {
      const encrypted = await base(method, { objectStreams, userPassword: "user" });
      await withHonestWriter("user", async () => {
        const signed = await first(encrypted);
        const certified = await first(encrypted, { certify: 1 });
        const where = `${method}, ${objectStreams ? "object streams" : "a classic table"}`;
        const honest = [];
        for (const [label, append] of Object.entries(HONEST)) honest.push([label, await append(signed)]);
        honest.push(["a no-changes certification, then validation data", await appendValidationData(certified)]);
        for (const [label, bytes] of honest) {
          for (const [how, password] of [["no password", undefined], ["a wrong password", "not the password"]]) {
            const report = await inspect(bytes, password);
            const [one] = report.signatures;
            const text = `${where}: ${label}, ${how}: ${one.changesAfterSigning.classification}/${one.changesAfterSigning.reason} ${changes(one).join(" ")} ${codes(one).join(" ")}`;
            assert.deepEqual([one.changesAfterSigning.classification, one.changesAfterSigning.reason, levelOf(one)], ["unknown", "encrypted", "unknown"], text);
            assert.deepEqual(words(one), { tone: "unknown", text: UNDETERMINED, details: [ENCRYPTED] }, text);
            assert.ok(!codes(one).includes("SIGN_DOCMDP_VIOLATION:error"), text);
            assert.notEqual(banner(report), "success", text);
            assert.notEqual(banner(report), "error", text);
            // (a signature that covers the whole file is what it is: nothing came after it)
            const last = report.signatures[report.signatures.length - 1];
            if (last !== one && last.kind === "signature") assert.equal(last.verdict, "valid", text);
            assert.equal(report.document.parser.decryptedStrings, false, text);
          }
        }
        // a change of a value cannot be told without the key either: unknown, not a guess in any direction
        let [one] = (await inspect(await appendRevision(signed, refreshProperties({ modDate: null, info: { Title: "PAID IN FULL" } })))).signatures;
        assert.deepEqual([one.changesAfterSigning.reason, levelOf(one)], ["encrypted", "unknown"], `${where}: the title, without the key`);
        // ... but what the structure of the file shows is a change with or without the key (a classic table: with
        // object streams the pages themselves cannot be read without it)
        if (!objectStreams) {
          for (const [what, bytes, code] of [
            ["page content", await appendContentRevision(signed), "-SIGN_CHANGE_PAGE_CONTENT"],
            ["a field that draws, which nobody signed", await appendSignatureField(signed), "-SIGN_CHANGE_SIGNATURE_FIELD_UNSIGNED"],
            ["an object of the signed document freed", appendRaw(signed, (start, facts) => xrefTable(start, facts, [[3, 0, 1, "f"]], { extra: ` /Encrypt ${/\/Encrypt (\d+ \d+ R)/.exec(latin1(signed))[1]}` })), null]
          ]) {
            const report = await inspect(bytes);
            [one] = report.signatures;
            assert.deepEqual([one.changesAfterSigning.classification, levelOf(one), banner(report)], ["other", "invalid", "error"], `${where}: ${what}, without the key: ${changes(one).join(" ")}`);
            if (code) assert.ok(changes(one).includes(code), `${where}: ${what}: ${changes(one).join(" ")}`);
          }
        } else {
          [one] = (await inspect(await appendContentRevision(signed))).signatures;
          assert.ok(["unknown", "invalid"].includes(levelOf(one)), `${where}: page content, without the key`);
        }
      });
    }
  }
});

test("encrypted: a value that cannot be decrypted is never equal to one that can: it is the same only as stored (M28.5)", async () => {
  // A string that is no AES ciphertext at all (20 bytes: no viewer can decrypt it; some show it as it is).
  // The document information of the base holds one under /Subject.
  const odd = (text) => rawString(Buffer.from(text.padEnd(20, " "), "latin1"));
  for (const method of ["aes256", "aes128"]) {
    const encrypted = await base(method);
    await withHonestWriter("", async () => {
      const planted = await appendRevision(encrypted, ({ context, infoRef, name }) => {
        context.lookup(infoRef).set(name("Subject"), odd("Contract 1000 USD"));
        return { rewrite: [infoRef] };
      });
      const signed = await first(planted);
      // honest additions leave it as it is (the writer copies what it cannot read): nothing changed, as stored
      for (const [label, bytes] of [["validation data", await appendValidationData(signed)], ["a second signer", await appendHandSignature(signed, { signer: made.two, fieldName: "Second", alongside: refreshProperties() })]]) {
        const [one] = (await inspect(bytes)).signatures;
        assert.deepEqual([one.verdict, levelOf(one)], ["valid", "valid"], `${method}: ${label}: ${changes(one).join(" ")}`);
      }
      const subject = (value) => ({ context, infoRef, name }) => {
        context.lookup(infoRef).set(name("Subject"), value);
        return { rewrite: [infoRef] };
      };
      const rows = {
        "another string that cannot be decrypted": odd("PAID 12000 USD"),
        "a string that decrypts to the bytes the other one holds as stored": PDFString.of("Contract 1000 USD".padEnd(20, " "))
      };
      for (const [label, value] of Object.entries(rows)) {
        for (const [after, bytes] of [["", await appendRevision(signed, subject(value))], [" + validation data", await appendValidationData(await appendRevision(signed, subject(value)), { modDate: null })], [" inside the revision of a timestamp", await stamp(signed, { alongside: subject(value) })]]) {
          const report = await inspect(bytes);
          const [one] = report.signatures;
          assert.ok(changes(one).includes("?SIGN_CHANGE_METADATA") && words(one).details.includes(PROPERTIES_CHANGED), `${method}: ${label}${after}: ${changes(one).join(" ")}`);
          assert.equal(levelOf(one), "warnings", `${method}: ${label}${after}`);
        }
      }
    });
  }
});

test("encrypted: the XMP packet: with /EncryptMetadata false it stays readable in the file and is compared as such; a form that not every viewer reads is a change here too (M26 inside M28)", async () => {
  const refreshed = xmpPacket({ modifyDate: "2026-11-16T12:00:00+07:00", metadataDate: "2026-11-16T12:00:01+07:00", producer: "Another writer 2.0" });
  for (const method of ["aes256", "aes128"]) {
    for (const encryptMetadata of [true, false]) {
      const encrypted = await base(method, { encryptMetadata });
      if (!encryptMetadata) assert.ok(latin1(encrypted).includes("<x:xmpmeta"), "the packet is stored as it is");
      else assert.ok(!latin1(encrypted).includes("<x:xmpmeta"), "the packet is stored encrypted");
      await withHonestWriter("", async () => {
        const signed = await first(encrypted);
        const where = `${method}${encryptMetadata ? "" : ", /EncryptMetadata false"}`;
        let report = await inspect(await stamp(signed, { alongside: refreshProperties({ packet: refreshed }) }));
        let [one] = report.signatures;
        assert.deepEqual([one.verdict, levelOf(one), banner(report)], ["valid", "valid", "success"], `${where}: the packet written again: ${changes(one).join(" ")}`);
        assert.deepEqual(one.changesAfterSigning.items.filter((entry) => entry.code === "SIGN_CHANGE_METADATA").map((entry) => [entry.params.what, entry.params.housekeeping]), [["info", true], ["xmp", true]], where);
        // another title in the packet
        [one] = (await inspect(await stamp(signed, { alongside: refreshProperties({ modDate: null, packet: xmpPacket({ title: "PAID IN FULL" }) }) }))).signatures;
        assert.ok(levelOf(one) === "warnings" && words(one).details.includes(PROPERTIES_CHANGED), `${where}: another title: ${changes(one).join(" ")}`);
        // the same statements in UTF-16, which pdf.js does not read
        const utf16 = new Uint8Array(Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(refreshed, "utf16le").swap16()]));
        [one] = (await inspect(await stamp(signed, { alongside: refreshProperties({ modDate: null, packet: utf16 }) }))).signatures;
        assert.ok(levelOf(one) === "warnings" && words(one).details.includes(PROPERTIES_CHANGED), `${where}: UTF-16: ${changes(one).join(" ")}`);
      });
    }
  }
});

test("encrypted: the key a reader derives is a part of what the reader is shown: another first /ID in a later trailer, or another encryption dictionary, is not an addition (sibling of M28)", async () => {
  const encrypted = await base("aes128");
  const signed = await withHonestWriter("", async () => appendValidationData(await first(encrypted)));
  const text = latin1(signed);
  const encrypt = /\/Encrypt (\d+ \d+ R)/.exec(text)[1];
  const [, firstId, secondId] = /\/ID \[<([0-9a-f]+)> <([0-9a-f]+)>\]/.exec(text);
  const trailer = (ids) => appendRaw(signed, (start, facts) => xrefTable(start, facts, [], { extra: ` /Encrypt ${encrypt} /ID [${ids.map((id) => `<${id}>`).join(" ")}]` }));
  // an honest writer keeps the first identifier and may change the second
  let [one] = (await inspect(trailer([firstId, "00112233445566778899aabbccddeeff"]))).signatures;
  assert.ok(!changes(one).includes("-SIGN_CHANGE_XREF"), changes(one).join(" "));
  assert.notEqual(levelOf(one), "invalid");
  // another first identifier: the key of revisions 2 to 4 is derived from it, so every string and stream of the
  // signed document reads as something else
  const report = await inspect(trailer(["00112233445566778899aabbccddeeff", secondId]));
  [one] = report.signatures;
  assert.deepEqual(one.changesAfterSigning.items.find((entry) => entry.code === "SIGN_CHANGE_XREF"), { code: "SIGN_CHANGE_XREF", params: { reason: "encryption", object: null }, allowed: false }, changes(one).join(" "));
  assert.deepEqual([levelOf(one), banner(report)], ["invalid", "error"]);
});

test("encrypted: a revision that writes its objects into an encrypted object stream (as Acrobat saves): the same values, in a container, are no change; another title in a container is (M28)", async () => {
  for (const [method, userPassword] of [["aes256", ""], ["aes128", ""], ["rc4", ""], ["aes256", "user"], ["aes128", "user"]]) {
    const encrypted = await base(method, { objectStreams: true, userPassword });
    const signed = await withHonestWriter(userPassword, () => first(encrypted));
    const security = await securityOf(signed, userPassword);
    const plain = await readPlain(signed, userPassword);
    const infoRef = plain.trailerInfo.Info;
    const rootRef = plain.trailerInfo.Root;
    // (what the trailer of the file names: the entries the cross-reference stream of the revision repeats)
    const text = latin1(signed);
    const entry = (pattern) => [...text.matchAll(pattern)].pop()[0];
    const trailer = [entry(/\/Root \d+ \d+ R/g), entry(/\/Info \d+ \d+ R/g), entry(/\/ID \[<[0-9a-f]+> <[0-9a-f]+>\]/g), entry(/\/Encrypt \d+ \d+ R/g)];
    /** One revision typed by hand: the given objects in ONE object stream, and a cross-reference stream. */
    const inContainer = (objects) => appendRaw(signed, (start, facts) => {
      const container = facts.size;
      let head = "";
      let body = "";
      for (const [ref, object] of objects) {
        head += `${ref.objectNumber} ${body.length} `;
        body += `${object.toString()}\n`;
      }
      const sealed = Buffer.from(sealBytes(security, PDFRef.of(container, 0), Buffer.from(head + body, "latin1"))).toString("latin1");
      const stream = `${container} 0 obj\n<< /Type /ObjStm /N ${objects.length} /First ${head.length} /Length ${sealed.length} >>\nstream\n${sealed}\nendstream\nendobj\n`;
      const xref = container + 1;
      const rows = [...objects.map(([ref], index) => [ref.objectNumber, 2, container, index]), [container, 1, start, 0], [xref, 1, start + stream.length, 0]].sort((a, b) => a[0] - b[0]);
      const data = Buffer.concat(rows.map(([, type, a, b]) => {
        const row = Buffer.alloc(7);
        row.writeUInt8(type, 0);
        row.writeUInt32BE(a, 1);
        row.writeUInt16BE(b, 5);
        return row;
      })).toString("latin1");
      const dict = `<< /Type /XRef /Size ${xref + 1} ${trailer.join(" ")} /Prev ${facts.offset} /W [1 4 2] /Index [${rows.map(([number]) => `${number} 1`).join(" ")}] /Length ${data.length} >>`;
      return `${stream}${xref} 0 obj\n${dict}\nstream\n${data}\nendstream\nendobj\nstartxref\n${start + stream.length}\n%%EOF\n`;
    });
    // validation data and a new /ModDate, both written into the container: the catalog with a /DSS, the document information
    const withDss = (title) => {
      const context = plain;
      const info = context.lookup(infoRef).clone(context);
      info.set(PDFName.of("ModDate"), PDFString.of("D:20261116030000Z"));
      if (title) info.set(PDFName.of("Title"), PDFString.of(title));
      const catalog = context.lookup(rootRef).clone(context);
      const dss = PDFRef.of(context.largestObjectNumber + 10, 0);
      catalog.set(PDFName.of("DSS"), dss);
      return inContainer([[infoRef, info], [rootRef, catalog], [dss, context.obj({ Type: "DSS", Certs: [] })]]);
    };
    let report = await inspect(withDss(null), userPassword || undefined);
    let [one] = report.signatures;
    assert.deepEqual([one.verdict, levelOf(one), banner(report)], ["valid", "valid", "success"], `${method}: ${one.changesAfterSigning.classification}/${one.changesAfterSigning.reason} ${changes(one).join(" ")}`);
    assert.ok(changes(one).includes("+SIGN_CHANGE_VALIDATION_DATA"), method);
    report = await inspect(withDss("PAID IN FULL"), userPassword || undefined);
    [one] = report.signatures;
    assert.ok(changes(one).includes("?SIGN_CHANGE_METADATA") && levelOf(one) === "warnings" && words(one).details.includes(PROPERTIES_CHANGED), `${method}: another title: ${changes(one).join(" ")}`);
    // without the key the container cannot be read by anybody here: not known, and not "defined in two ways"
    if (userPassword) {
      for (const bytes of [withDss(null), withDss("PAID IN FULL")]) {
        [one] = (await inspect(bytes)).signatures;
        assert.deepEqual([one.changesAfterSigning.classification, one.changesAfterSigning.reason, levelOf(one)], ["unknown", "encrypted", "unknown"], `${method}, without the key: ${changes(one).join(" ")}`);
        assert.ok(one.changesAfterSigning.items.every((item) => item.allowed), method);
      }
    }
  }
});

test("encrypted: without the key an object stream cannot be read by anybody here: an object that moves out of one proves nothing, and is not called \"defined in two ways\" (M28.4)", async () => {
  for (const method of ["aes256", "aes128", "rc4"]) {
    // only the document information sits in an object stream: the pages can be read without the key
    const encrypted = await base(method, { objectStreams: "info", userPassword: "user" });
    await withHonestWriter("user", async () => {
      const signed = await first(encrypted);
      // validation data: the writer sets a new /ModDate, so the document information is written again as an object of its own
      const bytes = await appendValidationData(signed);
      let [one] = (await inspect(bytes, "user")).signatures;
      assert.deepEqual([one.verdict, levelOf(one)], ["valid", "valid"], `${method}, with the key: ${changes(one).join(" ")}`);
      const report = await inspect(bytes);
      [one] = report.signatures;
      const where = `${method}, without the key: ${one.changesAfterSigning.classification}/${one.changesAfterSigning.reason} ${changes(one).join(" ")}`;
      assert.ok(one.changesAfterSigning.items.every((item) => item.allowed), where);
      assert.ok(!changes(one).includes("-SIGN_CHANGE_XREF"), where);
      assert.deepEqual([one.changesAfterSigning.classification, one.changesAfterSigning.reason, levelOf(one), banner(report)], ["unknown", "encrypted", "unknown", "warning"], where);
      assert.deepEqual(words(one).details, [ENCRYPTED], where);
      // a change that the structure shows is still a change
      [one] = (await inspect(await appendContentRevision(bytes))).signatures;
      assert.ok(changes(one).includes("-SIGN_CHANGE_PAGE_CONTENT") && levelOf(one) === "invalid", `${method}: page content without the key: ${changes(one).join(" ")}`);
    });
  }
});

test("encrypted: without the key the bytes of the signed part are ciphertext: what looks like a reference in them is none, and what an object stream of the signed part refers to is not known (M28.4)", async () => {
  const encrypted = await base("rc4", { userPassword: "user" });
  const security = await securityOf(encrypted, "user");
  const text = latin1(encrypted);
  const entry = (pattern) => [...text.matchAll(pattern)].pop()[0];
  const trailer = [entry(/\/Root \d+ \d+ R/g), entry(/\/Info \d+ \d+ R/g), entry(/\/ID\s*\[\s*<[0-9a-fA-F]+>\s*<[0-9a-fA-F]+>\s*\]/g), entry(/\/Encrypt \d+ \d+ R/g)];
  /**
   * The file before anybody signs it, with one more revision typed by hand: an object in an object stream (`held`,
   * its text) and a stream next to it whose STORED bytes are `loose`. Both are given the references to the sixty
   * object numbers that follow: the objects later revisions add.
   */
  const prepared = (held, loose) => appendRaw(encrypted, (start, facts) => {
    const [note, container, extra, xref] = [facts.size, facts.size + 1, facts.size + 2, facts.size + 3];
    const later = Array.from({ length: 60 }, (unused, index) => `${xref + 1 + index} 0 R`).join(" ");
    const head = `${note} 0 `;
    const sealed = latin1(sealBytes(security, PDFRef.of(container, 0), Buffer.from(`${head}${held(later)}\n`, "latin1")));
    const data = loose(later);
    const holder = `${container} 0 obj\n<< /Type /ObjStm /N 1 /First ${head.length} /Length ${sealed.length} >>\nstream\n${sealed}\nendstream\nendobj\n`;
    const beside = `${extra} 0 obj\n<< /Length ${data.length} >>\nstream\n${data}\nendstream\nendobj\n`;
    const rows = [[note, 2, container, 0], [container, 1, start, 0], [extra, 1, start + holder.length, 0], [xref, 1, start + holder.length + beside.length, 0]];
    const table = Buffer.concat(rows.map(([, type, a, b]) => {
      const row = Buffer.alloc(7);
      row.writeUInt8(type, 0);
      row.writeUInt32BE(a, 1);
      row.writeUInt16BE(b, 5);
      return row;
    })).toString("latin1");
    const dict = `<< /Type /XRef /Size ${xref + 1} ${trailer.join(" ")} /Prev ${facts.offset} /W [1 4 2] /Index [${note} 4] /Length ${table.length} >>`;
    return `${holder}${beside}${xref} 0 obj\n${dict}\nstream\n${table}\nendstream\nendobj\nstartxref\n${start + holder.length + beside.length}\n%%EOF\n`;
  });
  const twice = (bytes) => withHonestWriter("user", async () => appendHandSignature(await first(bytes), { signer: made.two, fieldName: "Second" }));
  const told = (one) => `${levelOf(one)} ${one.changesAfterSigning.classification}/${one.changesAfterSigning.reason} ${changes(one).join(" ")}`;

  // honest: the stream next to the container happens to hold bytes that read "61 0 R 62 0 R ..." as they are stored
  const honest = await twice(prepared(() => "<< /Note /Nothing >>", (later) => later));
  let [one] = (await inspect(honest, "user")).signatures;
  assert.deepEqual([one.verdict, levelOf(one)], ["valid", "valid"], `with the key: ${told(one)}`);
  [one] = (await inspect(honest)).signatures;
  assert.ok(one.changesAfterSigning.items.every((item) => item.allowed), `without the key: ${told(one)}`);
  assert.deepEqual([one.changesAfterSigning.classification, one.changesAfterSigning.reason, levelOf(one)], ["unknown", "encrypted", "unknown"], `without the key: ${told(one)}`);
  assert.deepEqual(words(one).details, [ENCRYPTED]);

  // forged: the object in the container refers to objects that only a later revision brings (NOTES M16: a reference
  // that is filled in afterwards). With the key that is read and Invalid; without it nobody here can read the
  // container, so the editor does not know, and says so: never Valid
  const forged = await twice(prepared((later) => `<< /Later [${later}] >>`, () => "nothing to see"));
  [one] = (await inspect(forged, "user")).signatures;
  assert.ok(changes(one).includes("-SIGN_CHANGE_DANGLING_REFERENCE") && levelOf(one) === "invalid", `with the key: ${told(one)}`);
  [one] = (await inspect(forged)).signatures;
  assert.deepEqual([one.changesAfterSigning.classification, one.changesAfterSigning.reason, levelOf(one)], ["unknown", "encrypted", "unknown"], `without the key: ${told(one)}`);
  assert.ok(one.changesAfterSigning.items.every((item) => item.allowed), `without the key: ${told(one)}`);
});
