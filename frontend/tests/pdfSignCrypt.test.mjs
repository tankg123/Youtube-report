// engine/sign pdfCrypt.js + pictures.js: reading an encrypted file (fix round 5, NOTES M28).
//
// pdfCrypt.js derives the key of a file from a password and says what ONE string or stream of an object holds once
// it is decrypted; pictures.js builds from that the picture of a file as a reader is shown it. Both are compared
// here with node:crypto and with files made by a security handler that shares no code with them
// (./helpers/pdfSignEncryptKit.mjs; the bench checked those files with qpdf, pdf.js and pyHanko).
// What matters most is what they REFUSE: bytes that are no ciphertext have no reading that every viewer shares,
// so they are never "decrypted" on a guess, and what no viewer decrypts stays as stored.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { aesCbc, describeEncryption, firstIdOf, md5, openEncryption, rc4 } from "../src/pages/pdfEditor/engine/sign/pdfCrypt.js";
import { ShownStream, hasSharedReading, loadPictures, objectsOf, readingOf, sameObject } from "../src/pages/pdfEditor/engine/sign/pictures.js";
import { pdfLib } from "./helpers/pdfTestKit.mjs";
import { appendHandSignature, encryptPdf, rawString, readPlain, rc4 as kitRc4, sealBytes, securityOf, withForm, withHonestWriter } from "./helpers/pdfSignEncryptKit.mjs";
import { appendRevision, issueCertificate, makeSignablePdf, withXmpPacket } from "./helpers/pdfSignKit.mjs";

const { PDFDict, PDFDocument, PDFHexString, PDFName, PDFObjectParser, PDFContext, PDFRef } = pdfLib;
const bytesOf = (text) => new Uint8Array(Buffer.from(text, "latin1"));
const hexOf = (bytes) => Buffer.from(bytes).toString("hex");
const stored = (bytes) => PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false, parseSpeed: Infinity });
const dictOf = (text) => PDFObjectParser.forBytes(bytesOf(text), PDFContext.create()).parseObject();

const made = {};
test.before(async () => {
  const root = issueCertificate({ commonName: "Crypt Test Root", key: "ec", ca: true });
  const leaf = issueCertificate({ commonName: "Crypt Test Signer", key: "rsa", issuer: root.asIssuer });
  made.signer = { certificate: leaf.certificate, privateKeyPkcs8: leaf.privateKeyPkcs8, certificates: [leaf.certificate, root.certificate] };
  made.plain = await withForm(await withXmpPacket(await makeSignablePdf({ objectStreams: false })), { fields: ["Approval2"], da: "/Helv 0 Tf 0 g" });
});

test("crypt: MD5, RC4 and AES-CBC give what node:crypto gives", () => {
  for (const length of [0, 1, 55, 56, 57, 63, 64, 65, 119, 120, 121, 1000, 4096]) {
    const data = crypto.randomBytes(length);
    assert.equal(hexOf(md5(data)), crypto.createHash("md5").update(data).digest("hex"), `md5 of ${length} bytes`);
  }
  assert.equal(hexOf(md5(bytesOf("abc"))), "900150983cd24fb0d6963f7d28e17f72");
  // RFC 6229 is long; the classic vectors
  assert.equal(hexOf(rc4(bytesOf("Key"), bytesOf("Plaintext"))), "bbf316e8d940af0ad3");
  assert.equal(hexOf(rc4(bytesOf("Wiki"), bytesOf("pedia"))), "1021bf0420");
  for (const keyLength of [5, 10, 16]) {
    const key = crypto.randomBytes(keyLength);
    const data = crypto.randomBytes(777);
    assert.equal(hexOf(rc4(key, data)), hexOf(kitRc4(key, data)), `rc4 with ${keyLength} key bytes`);
    assert.equal(hexOf(rc4(key, rc4(key, data))), hexOf(data));
  }
  for (const [bits, name] of [[128, "aes-128-cbc"], [256, "aes-256-cbc"]]) {
    for (const blocks of [1, 2, 7, 64]) {
      const key = crypto.randomBytes(bits / 8);
      const iv = crypto.randomBytes(16);
      const data = crypto.randomBytes(16 * blocks);
      const cipher = crypto.createCipheriv(name, key, iv).setAutoPadding(false);
      const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
      assert.equal(hexOf(aesCbc(false, new Uint8Array(key), new Uint8Array(iv), new Uint8Array(data))), encrypted.toString("hex"), `${name} encrypts ${blocks} block(s)`);
      assert.equal(hexOf(aesCbc(true, new Uint8Array(key), new Uint8Array(iv), new Uint8Array(encrypted))), data.toString("hex"), `${name} decrypts ${blocks} block(s)`);
    }
  }
  // FIPS 197, appendix C.1 and C.3 (one block, a zero vector)
  const block = Buffer.from("00112233445566778899aabbccddeeff", "hex");
  const zero = new Uint8Array(16);
  assert.equal(hexOf(aesCbc(false, new Uint8Array(Buffer.from("000102030405060708090a0b0c0d0e0f", "hex")), zero, new Uint8Array(block))), "69c4e0d86a7b0430d8cdb78070b4c55a");
  assert.equal(hexOf(aesCbc(false, new Uint8Array(Buffer.from("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f", "hex")), zero, new Uint8Array(block))), "8ea2b7ca516745bfeafc49904b496089");
  assert.throws(() => aesCbc(true, new Uint8Array(16), zero, new Uint8Array(15)), RangeError);
  assert.throws(() => aesCbc(true, new Uint8Array(24), zero, new Uint8Array(16)), RangeError);
});

test("crypt: the key of a file from the user password or the owner password; no key for a wrong password or a handler it does not know", async () => {
  const shapes = [
    ["rc4", {}, { handler: "standard", version: 2, revision: 3, strings: "rc4", streams: "rc4", attachmentsDiffer: false, encryptMetadata: true, aes: false }],
    ["aes128", {}, { handler: "standard", version: 4, revision: 4, strings: "aes128", streams: "aes128", attachmentsDiffer: false, encryptMetadata: true, aes: true }],
    ["aes128", { encryptMetadata: false }, { handler: "standard", version: 4, revision: 4, strings: "aes128", streams: "aes128", attachmentsDiffer: false, encryptMetadata: false, aes: true }],
    ["aes256", {}, { handler: "standard", version: 5, revision: 6, strings: "aes256", streams: "aes256", attachmentsDiffer: false, encryptMetadata: true, aes: true }],
    ["aes256", { revision: 5 }, { handler: "standard", version: 5, revision: 5, strings: "aes256", streams: "aes256", attachmentsDiffer: false, encryptMetadata: true, aes: true }]
  ];
  for (const [method, options, facts] of shapes) {
    for (const userPassword of ["", "mật khẩu"]) {
      const label = `${method} ${JSON.stringify(options)} ${userPassword ? "with a user password" : "empty user password"}`;
      const encrypted = await encryptPdf(made.plain, { method, userPassword: method === "aes256" ? userPassword : userPassword && "secret", ownerPassword: "owner", ...options });
      const password = method === "aes256" ? userPassword : userPassword && "secret";
      const doc = await stored(encrypted);
      const dict = doc.context.lookup(doc.context.trailerInfo.Encrypt);
      const id = firstIdOf(doc.context.lookup(doc.context.trailerInfo.ID));
      assert.deepEqual(describeEncryption(dict), facts, label);
      const info = doc.context.lookup(doc.context.trailerInfo.Info);
      const infoRef = doc.context.trailerInfo.Info;
      const title = info.get(PDFName.of("Title")).asBytes();
      for (const [how, passwords] of [["the user password", [password]], ["the owner password", ["owner"]], ["a wrong one first", ["nope", password]]]) {
        const access = openEncryption(dict, id, passwords);
        assert.ok(access, `${label}: ${how}`);
        assert.equal(PDFHexString.of(hexOf(access.decryptString(infoRef.objectNumber, infoRef.generationNumber, title))).decodeText(), "pdfSign test", `${label}: ${how}`);
      }
      assert.equal(openEncryption(dict, id, ["nope", "Owner"]), null, `${label}: wrong passwords`);
      if (password) assert.equal(openEncryption(dict, id, [""]), null, `${label}: the empty password does not open it`);
      // revisions 2 to 4 make the key from the first /ID: another one opens nothing
      if (method !== "aes256") assert.equal(openEncryption(dict, new Uint8Array(16), [password, "owner"]), null, `${label}: another /ID`);
    }
  }
  // what the module does not know has no access, and says that its values may be anything
  const unknown = {
    "a public-key handler": "<< /Filter /Adobe.PubSec /V 4 /R 4 /CF << /DefaultCryptFilter << /CFM /AESV2 /Length 16 >> >> /StmF /DefaultCryptFilter /StrF /DefaultCryptFilter >>",
    "an unpublished algorithm": "<< /Filter /Standard /V 3 /R 3 /Length 128 /P -1 /O <00> /U <00> >>",
    "a crypt filter of another method": "<< /Filter /Standard /V 4 /R 4 /Length 128 /P -1 /CF << /X << /CFM /Other >> >> /StmF /X /StrF /X /O <00> /U <00> >>",
    "a crypt filter that is named and not defined": "<< /Filter /Standard /V 4 /R 4 /Length 128 /P -1 /StmF /X /StrF /X /O <00> /U <00> >>",
    "entries of another kind": "<< /Filter /Standard /V 2 /R 3 /Length 128 /P (x) /O 5 /U [1] >>"
  };
  for (const [label, text] of Object.entries(unknown)) assert.equal(openEncryption(dictOf(text), new Uint8Array(16), ["", "x"]), null, label);
  assert.deepEqual([describeEncryption(dictOf(unknown["a public-key handler"])).handler, describeEncryption(dictOf(unknown["a crypt filter of another method"])).aes, describeEncryption(dictOf(unknown["an unpublished algorithm"])).aes], ["other", true, true]);
  assert.equal(describeEncryption(null).aes, true, "no dictionary at all: anything is possible");
  // the identity filter: values are stored as they are
  const identity = describeEncryption(dictOf("<< /Filter /Standard /V 4 /R 4 /Length 128 /CF << /S << /CFM /AESV2 >> >> /StmF /S /StrF /Identity >>"));
  assert.deepEqual([identity.strings, identity.streams], ["none", "aes128"]);
  // embedded files with a crypt filter of their own (/EFF): not every viewer knows it
  const filters = "/CF << /S << /CFM /AESV2 >> /E << /CFM /AESV2 >> >>";
  assert.equal(describeEncryption(dictOf(`<< /Filter /Standard /V 4 /R 4 /Length 128 ${filters} /StmF /S /StrF /S /EFF /E >>`)).attachmentsDiffer, true);
  assert.equal(describeEncryption(dictOf(`<< /Filter /Standard /V 4 /R 4 /Length 128 ${filters} /StmF /S /StrF /S /EFF /S >>`)).attachmentsDiffer, false);
  assert.equal(describeEncryption(dictOf(`<< /Filter /Standard /V 4 /R 4 /Length 128 ${filters} /StrF /S /EFF /E >>`)).attachmentsDiffer, true, "only attachments are encrypted");
  // a method that does not belong to the algorithm (AES-256 under /V 4, AES-128 under /V 5): no access
  const encrypted = await encryptPdf(made.plain, { method: "aes256" });
  const doc = await stored(encrypted);
  const dict = doc.context.lookup(doc.context.trailerInfo.Encrypt);
  const id = firstIdOf(doc.context.lookup(doc.context.trailerInfo.ID));
  assert.ok(openEncryption(dict, id, [""]));
  doc.context.lookup(dict.get(PDFName.of("CF"))).get(PDFName.of("StdCF")).set(PDFName.of("CFM"), PDFName.of("AESV2"));
  assert.deepEqual([describeEncryption(dict).strings, openEncryption(dict, id, [""])], ["aes128", null]);
});

test("crypt: revision 2 (RC4, 40 bits) as the PDF library writes it", async () => {
  const doc = await PDFDocument.load(await makeSignablePdf({ objectStreams: false }), { updateMetadata: false });
  doc.encrypt({ userPassword: "u", ownerPassword: "o", algorithm: "RC4-40", allowWeakCryptography: true });
  const bytes = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
  const read = await stored(bytes);
  const dict = read.context.lookup(read.context.trailerInfo.Encrypt);
  const facts = describeEncryption(dict);
  assert.deepEqual([facts.version, facts.revision, facts.strings], [1, 2, "rc4"]);
  const id = firstIdOf(read.context.lookup(read.context.trailerInfo.ID));
  for (const password of ["u", "o"]) {
    const access = openEncryption(dict, id, [password]);
    assert.ok(access, password);
    // (the library's writer encrypts streams only: the content of the first page)
    const page = read.getPages()[0];
    const contents = page.node.get(PDFName.of("Contents"));
    const ref = contents instanceof PDFRef ? contents : read.context.lookup(contents).get(0);
    const stream = read.context.lookup(ref);
    const plain = access.decryptStream(ref.objectNumber, ref.generationNumber, stream.getContents());
    const text = Buffer.from(pdfLib.decodePDFRawStream(pdfLib.PDFRawStream.of(stream.dict, plain)).decode()).toString("latin1");
    assert.match(text, /BT[\s\S]*Tf[\s\S]*ET/, password);
  }
  assert.equal(openEncryption(dict, id, ["", "x"]), null);
});

test("crypt: bytes that are no ciphertext are not decrypted on a guess (AES); RC4 always gives a value; no bytes are an empty value", async () => {
  for (const method of ["aes256", "aes128"]) {
    const encrypted = await encryptPdf(made.plain, { method });
    const doc = await stored(encrypted);
    const dict = doc.context.lookup(doc.context.trailerInfo.Encrypt);
    const access = openEncryption(dict, firstIdOf(doc.context.lookup(doc.context.trailerInfo.ID)), [""]);
    const security = await securityOf(encrypted, "");
    const ref = PDFRef.of(7, 0);
    const good = new Uint8Array(sealBytes(security, ref, Buffer.from("Contract 1000 USD", "latin1")));
    assert.equal(Buffer.from(access.decryptString(7, 0, good)).toString("latin1"), "Contract 1000 USD", method);
    assert.equal(Buffer.from(access.decryptStream(7, 0, good)).toString("latin1"), "Contract 1000 USD", method);
    assert.deepEqual(Array.from(access.decryptString(7, 0, new Uint8Array(0))), [], `${method}: no bytes`);
    // (Fix round 5b: the last two cases took it for granted that bytes which are no ciphertext do not end in a
    // padding once they are decrypted. Under a key that is new in every run one in 256 of them does, and the test
    // failed about once in a hundred runs. Which bytes do not is now asked of node:crypto, with the key of the
    // object worked out here; the engine is still asked for exactly what it was asked before.)
    const objectKey = method === "aes256" ? security.key : crypto.createHash("md5").update(Buffer.concat([security.key, Buffer.from([7, 0, 0, 0, 0]), Buffer.from("sAlT", "latin1")])).digest().subarray(0, 16);
    const endsInPadding = (bytes) => {
      const decipher = crypto.createDecipheriv(method === "aes256" ? "aes-256-cbc" : "aes-128-cbc", objectKey, bytes.subarray(0, 16)).setAutoPadding(false);
      const plain = Buffer.concat([decipher.update(bytes.subarray(16)), decipher.final()]);
      const length = plain[plain.length - 1];
      return length >= 1 && length <= 16 && plain.subarray(plain.length - length).every((byte) => byte === length);
    };
    assert.equal(endsInPadding(good), true, `${method}: the key of the object, worked out independently`);
    const damaged = [0x55, 0x33, 0x0f, 0xa5, 0x5a, 0x3c, 0xc3, 0x99].map((mask) => Uint8Array.from(good, (byte, index) => (index === good.length - 1 ? byte ^ mask : byte))).find((bytes) => !endsInPadding(bytes));
    const neverEncrypted = [..."fghijklm"].map((last) => bytesOf(`0123456789abcdef0123456789abcde${last}`)).find((bytes) => !endsInPadding(bytes));
    assert.ok(damaged && neverEncrypted, method);
    const cases = {
      "fewer than two blocks": good.subarray(0, 16),
      "no whole number of blocks": good.subarray(0, good.length - 3),
      "text that was never encrypted": bytesOf("Contract 1000 USD   "),
      "a last block that is no padding": damaged,
      "32 bytes of text": neverEncrypted
    };
    for (const [label, bytes] of Object.entries(cases)) {
      assert.equal(access.decryptString(7, 0, bytes), null, `${method}: ${label}`);
      assert.equal(access.decryptStream(7, 0, bytes), null, `${method}: ${label} (a stream)`);
    }
    // under the key of another object the same bytes are no ciphertext either (AES-128: one key per object)
    // (an object whose key node:crypto says gives no padding for these bytes: one in 256 other keys does)
    if (method === "aes128") {
      const keyOf = (number) => crypto.createHash("md5").update(Buffer.concat([security.key, Buffer.from([number, 0, 0, 0, 0]), Buffer.from("sAlT", "latin1")])).digest().subarray(0, 16);
      const other = [8, 9, 10, 11, 12, 13].find((number) => {
        const decipher = crypto.createDecipheriv("aes-128-cbc", keyOf(number), good.subarray(0, 16)).setAutoPadding(false);
        const plain = Buffer.concat([decipher.update(good.subarray(16)), decipher.final()]);
        const length = plain[plain.length - 1];
        return !(length >= 1 && length <= 16 && plain.subarray(plain.length - length).every((byte) => byte === length));
      });
      assert.equal(access.decryptString(other, 0, good), null, "the key of another object");
    }
    // a last byte that looks like a padding length while the bytes before it are no padding: pdf.js then keeps the
    // whole block, MuPDF cuts three bytes off. No reading that every viewer shares (AES-256: the file key itself)
    if (method === "aes256") {
      const block = Buffer.concat([Buffer.from("0123456789abc", "latin1"), Buffer.from([9, 3, 3])]);
      const iv = crypto.randomBytes(16);
      const raw = (plain) => {
        const cipher = crypto.createCipheriv("aes-256-cbc", security.key, iv).setAutoPadding(false);
        return new Uint8Array(Buffer.concat([iv, cipher.update(plain), cipher.final()]));
      };
      assert.equal(access.decryptString(7, 0, raw(block)), null, "a padding that is none");
      assert.equal(access.decryptString(7, 0, raw(Buffer.concat([block.subarray(0, 13), Buffer.from([0, 0, 0])]))), null, "a padding length of zero");
      assert.equal(Buffer.from(access.decryptString(7, 0, raw(Buffer.concat([block.subarray(0, 13), Buffer.from([3, 3, 3])])))).toString("latin1"), "0123456789abc", "a real padding");
    }
  }
  const encrypted = await encryptPdf(made.plain, { method: "rc4" });
  const doc = await stored(encrypted);
  const access = openEncryption(doc.context.lookup(doc.context.trailerInfo.Encrypt), firstIdOf(doc.context.lookup(doc.context.trailerInfo.ID)), [""]);
  assert.equal(access.decryptString(7, 0, bytesOf("anything")).length, 8);
});

test("pictures: the values picture of an encrypted file: strings and stream data as a reader is shown them, the same objects under the same numbers", async () => {
  for (const method of ["aes256", "aes128", "rc4"]) {
    for (const objectStreams of [false, true]) {
      const label = `${method}, ${objectStreams ? "object streams" : "a classic table"}`;
      const encrypted = await encryptPdf(made.plain, { method, objectStreams });
      const signed = await withHonestWriter("", () => appendHandSignature(encrypted, { signer: made.signer, fieldName: "First", reason: "Because" }));
      const plain = await stored(signed).catch(() => null);
      const reading = await readingOf(signed, plain, []);
      assert.deepEqual([reading.encrypted, Boolean(reading.access), reading.facts.aes], [true, true, method !== "rc4"], label);
      const pictures = await loadPictures(signed, reading);
      const truth = await readPlain(signed, "");
      const values = objectsOf(pictures.values).objects;
      const kept = objectsOf(pictures.stored).objects;
      assert.deepEqual([...values.keys()].sort(), [...kept.keys()].sort(), `${label}: the same objects`);
      // the document information: what the kit's own reader finds
      const info = pictures.values.context.lookup(pictures.values.context.trailerInfo.Info);
      const truthInfo = truth.lookup(truth.trailerInfo.Info);
      for (const key of ["Title", "Producer", "CreationDate"]) assert.equal(info.get(PDFName.of(key)).decodeText(), truthInfo.get(PDFName.of(key)).decodeText(), `${label}: /${key}`);
      assert.equal(info.get(PDFName.of("Title")).decodeText(), "pdfSign test", label);
      // every string of the values picture is written one way
      assert.ok(info.get(PDFName.of("Title")) instanceof PDFHexString, label);
      // the pages are found (with object streams the stored picture needs the key for that), and their content reads
      const pages = pictures.values.getPages();
      assert.equal(pages.length, 2, label);
      const contents = pages[0].node.get(PDFName.of("Contents"));
      const stream = pictures.values.context.lookup(contents instanceof PDFRef ? contents : pictures.values.context.lookup(contents).get(0));
      assert.ok(stream instanceof ShownStream && hasSharedReading(stream), label);
      assert.match(Buffer.from(pdfLib.decodePDFRawStream(stream).decode()).toString("latin1"), /BT[\s\S]*ET/, label);
      // the XMP packet
      const packet = pictures.values.context.lookup(pictures.values.catalog.get(PDFName.of("Metadata")));
      assert.match(Buffer.from(packet.getContents()).toString("utf8"), /<dc:title>.*pdfSign test/, label);
      // the signature dictionary: /Reason is a value, /Contents stays what is stored (it is never encrypted)
      const signatureKey = [...values.keys()].find((key) => values.get(key) instanceof PDFDict && values.get(key).has(PDFName.of("ByteRange")));
      const signature = values.get(signatureKey);
      assert.equal(signature.get(PDFName.of("Reason")).decodeText(), "Because", label);
      const contentsEntry = signature.get(PDFName.of("Contents"));
      assert.ok(!(contentsEntry instanceof PDFHexString) && contentsEntry.toString().startsWith("<30"), `${label}: ${contentsEntry.toString().slice(0, 20)}`);
      assert.ok(contentsEntry.toString().endsWith(">!raw"), label);
      // the encryption dictionary is as stored in both pictures
      assert.equal(values.get(reading.encryptKey), kept.get(reading.encryptKey), label);
      // as stored, the same object of both pictures differs wherever it holds a string (AES and RC4 alike)
      const storedInfo = kept.get(`${pictures.stored.context.trailerInfo.Info.objectNumber} 0`);
      if (!objectStreams) assert.notEqual(storedInfo.get(PDFName.of("Title")).decodeText(), "pdfSign test", label);
      assert.equal(sameObject(storedInfo, info), objectStreams, `${label}: an object inside an object stream is a value already`);
    }
  }
});

test("pictures: without the key every string of an AES file is one placeholder and stream data says nothing; RC4 stays as stored; an unreadable value is never equal to a readable one", async () => {
  const encrypted = await encryptPdf(made.plain, { method: "aes256", userPassword: "user" });
  const [first, second] = await withHonestWriter("user", async () => {
    const rewrite = ({ infoRef }) => ({ rewrite: [infoRef] });
    return [await appendRevision(encrypted, rewrite), await appendRevision(encrypted, ({ context, infoRef, name }) => {
      context.lookup(infoRef).set(name("Title"), pdfLib.PDFString.of("PAID IN FULL"));
      return { rewrite: [infoRef] };
    })];
  });
  const infoOf = async (bytes, passwords) => {
    const reading = await readingOf(bytes, await stored(bytes), passwords);
    const pictures = await loadPictures(bytes, reading);
    return { pictures, reading, info: pictures.values.context.lookup(pictures.values.context.trailerInfo.Info), raw: pictures.stored.context.lookup(pictures.stored.context.trailerInfo.Info) };
  };
  // with the key: the same title is the same, another title is not; as stored both differ from each other
  const a = await infoOf(first, ["user"]);
  const b = await infoOf(second, ["user"]);
  const base = await infoOf(encrypted, ["user"]);
  assert.deepEqual([sameObject(base.info, a.info), sameObject(base.info, b.info), sameObject(base.raw, a.raw)], [true, false, false]);
  assert.equal(a.pictures.undetermined, null);
  // without it: both read the same (nothing is known), and the pictures say that they are masked
  const blindA = await infoOf(first, []);
  const blindB = await infoOf(second, ["wrong"]);
  assert.deepEqual([blindA.reading.access, blindA.pictures.undetermined, blindB.pictures.undetermined], [null, "encrypted", "encrypted"]);
  assert.equal(sameObject(blindA.info, blindB.info), true);
  assert.equal(blindA.info.get(PDFName.of("Title")).toString(), "<>!?");
  const page = blindA.pictures.values.getPages()[0];
  const contents = page.node.get(PDFName.of("Contents"));
  const stream = blindA.pictures.values.context.lookup(contents instanceof PDFRef ? contents : blindA.pictures.values.context.lookup(contents).get(0));
  assert.deepEqual([stream instanceof ShownStream, stream.masked, hasSharedReading(stream)], [true, true, false]);
  // RC4 without the key: the pictures are the stored document itself
  const rc4File = await encryptPdf(made.plain, { method: "rc4", userPassword: "user" });
  const reading = await readingOf(rc4File, await stored(rc4File), []);
  const pictures = await loadPictures(rc4File, reading);
  assert.deepEqual([reading.access, pictures.values === pictures.stored, pictures.undetermined], [null, true, null]);
  // a value that cannot be decrypted (NOTES M28.5): equal to the same bytes under the same key, to nothing else
  const odd = (text) => rawString(Buffer.from(text.padEnd(20, " "), "latin1"));
  const withOdd = (value) => withHonestWriter("user", () => appendRevision(encrypted, ({ context, infoRef, name }) => {
    context.lookup(infoRef).set(name("Subject"), value);
    return { rewrite: [infoRef] };
  }));
  const one = await infoOf(await withOdd(odd("Contract")), ["user"]);
  const again = await infoOf(await withOdd(odd("Contract")), ["user"]);
  const other = await infoOf(await withOdd(odd("PAID")), ["user"]);
  const readable = await infoOf(await withOdd(pdfLib.PDFString.of("Contract".padEnd(20, " "))), ["user"]);
  const subject = (entry) => entry.info.get(PDFName.of("Subject"));
  assert.match(subject(one).toString(), /^<436f6e7472616374(20)+>!\*$/);
  assert.equal(subject(readable).decodeText(), "Contract".padEnd(20, " "));
  assert.deepEqual([subject(one).toString() === subject(again).toString(), subject(one).toString() === subject(other).toString(), subject(one).toString() === subject(readable).toString()], [true, false, false]);
  // the same for the data of a stream: one that cannot be decrypted is the same only as stored, under the same key
  const dict = () => base.pictures.values.context.obj({ Type: "XObject" });
  const text = bytesOf("q 1 0 0 1 0 0 cm Q");
  const sealed = Uint8Array.from(text, (byte) => byte ^ 0x5a);
  const decrypting = (owner = "7 0") => new ShownStream(dict(), sealed, owner, (data) => Uint8Array.from(data, (byte) => byte ^ 0x5a));
  const unreadable = (data = text, owner = "7 0") => new ShownStream(dict(), data, owner, () => null);
  assert.deepEqual([sameObject(decrypting(), decrypting()), sameObject(decrypting(), decrypting("8 0"))], [true, true], "the same data, whatever the key it stands under");
  assert.equal(sameObject(unreadable(), decrypting()), false, "data as stored is never equal to a decrypted reading of the same bytes");
  assert.deepEqual([sameObject(unreadable(), unreadable()), sameObject(unreadable(), unreadable(text, "8 0")), sameObject(unreadable(), unreadable(bytesOf("q Q")))], [true, false, false]);
  const masked = () => new ShownStream(dict(), sealed, "7 0", undefined);
  assert.deepEqual([sameObject(masked(), masked()), sameObject(masked(), decrypting()), hasSharedReading(unreadable()), hasSharedReading(decrypting())], [true, false, false, true]);
  // and never across the two pictures: an object as stored is not an object as shown
  assert.equal(sameObject(pdfLib.PDFRawStream.of(dict(), text), unreadable()), false);
});
