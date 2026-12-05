// Helpers for the tests of ENCRYPTED signed files (tests/pdfSignEncrypted.test.mjs; fix round 5, NOTES M28).
//
// What they make is what other products write, not what the editor writes (it does not sign encrypted files):
//   encryptPdf()            a copy of a document under the standard security handler: RC4-128 (V2 R3), AES-128
//                           (V4 R4, also with /EncryptMetadata false) or AES-256 (V5 R6); classic cross-reference
//                           table, or object streams with a cross-reference stream (what qpdf and Acrobat write)
//   withHonestWriter()      while it runs, appendRevision() of ./pdfSignKit.mjs and everything built on it
//                           (appendValidationData, appendDocumentTimestamp, appendTypedSignatureField ...) writes
//                           as software that knows the key does: every object it writes is encrypted again, each
//                           string and stream with a NEW random initialisation vector, so that an unchanged value
//                           has other bytes in the file (the reason the comparison must not look at stored bytes)
//   appendHandSignature()   a signature typed by hand with a container signed through node:crypto (handMadeCms), in
//                           a new field or in an empty one, also as a certification
//   readPlain()             the objects of a file decrypted: the truth a test compares with
// The security handler below is written with node:crypto and shares no code with src/pages/pdfEditor/engine/sign:
// if the product's reader were wrong, a file made here would not open in it.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { readLastXrefSection } from "../../src/pages/pdfEditor/engine/sign/pdfRaw.js";
import { pdfLib } from "./pdfTestKit.mjs";
import { appendTypedSignatureField, fromLatin1, handMadeCms, hex, latin1, setRevisionCipher } from "./pdfSignKit.mjs";

const { PDFArray, PDFContext, PDFDict, PDFHexString, PDFInvalidObject, PDFName, PDFNumber, PDFObjectParser, PDFObjectStreamParser, PDFParser, PDFRawStream, PDFRef, PDFString } = pdfLib;
const name = (text) => PDFName.of(text);
const isText = (value) => value instanceof PDFString || value instanceof PDFHexString;
const isStream = (value) => Boolean(value) && value.dict instanceof PDFDict && typeof value.getContents === "function";

// ---------------------------------------------------------------------------------------------
// the standard security handler (ISO 32000-1 7.6.3, ISO 32000-2 7.6.4), with node:crypto
// ---------------------------------------------------------------------------------------------

const PAD = Buffer.from("28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a", "hex");
const md5 = (...parts) => crypto.createHash("md5").update(Buffer.concat(parts.map((part) => Buffer.from(part)))).digest();
const le32 = (value) => {
  const out = Buffer.alloc(4);
  out.writeInt32LE(value);
  return out;
};
const padded = (password) => Buffer.concat([Buffer.from(password, "latin1"), PAD]).subarray(0, 32);
const xored = (key, value) => Buffer.from(key.map((byte) => byte ^ value));

/** RC4 (node:crypto no longer has it without the legacy provider). */
export function rc4(key, data) {
  const s = Uint8Array.from({ length: 256 }, (_, index) => index);
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
  }
  const out = Buffer.alloc(data.length);
  for (let n = 0, i = 0, j = 0; n < data.length; n++) {
    i = (i + 1) & 255;
    j = (j + s[i]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
    out[n] = data[n] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
}

/** Algorithm 2: the file key of revisions 3 and 4 from the padded user password. */
function legacyFileKey(userPadded, o, p, id0, bytes, revision, encryptMetadata) {
  let key = md5(userPadded, o, le32(p), id0, revision >= 4 && !encryptMetadata ? Buffer.from("ffffffff", "hex") : Buffer.alloc(0));
  for (let i = 0; i < 50; i++) key = md5(key.subarray(0, bytes));
  return key.subarray(0, bytes);
}
/** Algorithm 5: the /U entry of revisions 3 and 4 (16 bytes that count, 16 that do not). */
function legacyUserEntry(key, id0) {
  let out = md5(PAD, id0);
  for (let i = 0; i < 20; i++) out = rc4(xored(key, i), out);
  return Buffer.concat([out, Buffer.alloc(16)]);
}
function legacyOwnerKey(ownerPassword, bytes) {
  let key = md5(padded(ownerPassword));
  for (let i = 0; i < 50; i++) key = md5(key.subarray(0, bytes));
  return key.subarray(0, bytes);
}
/** Algorithm 2.B: the hash of revision 6. */
function hardenedHash(password, salt, userEntry = Buffer.alloc(0)) {
  let k = crypto.createHash("sha256").update(Buffer.concat([password, salt, userEntry])).digest();
  let e = null;
  let round = 0;
  while (round < 64 || e[e.length - 1] > round - 32) {
    const k1 = Buffer.concat(Array.from({ length: 64 }, () => Buffer.concat([password, k, userEntry])));
    const cipher = crypto.createCipheriv("aes-128-cbc", k.subarray(0, 16), k.subarray(16, 32)).setAutoPadding(false);
    e = Buffer.concat([cipher.update(k1), cipher.final()]);
    const remainder = e.subarray(0, 16).reduce((sum, byte) => sum + byte, 0) % 3;
    k = crypto.createHash(["sha256", "sha384", "sha512"][remainder]).update(e).digest();
    round += 1;
  }
  return k.subarray(0, 32);
}
const aes256Raw = (decrypt, key, data, mode = "aes-256-cbc") => {
  const cipher = (decrypt ? crypto.createDecipheriv : crypto.createCipheriv)(mode, key, mode.endsWith("ecb") ? null : Buffer.alloc(16)).setAutoPadding(false);
  return Buffer.concat([cipher.update(data), cipher.final()]);
};

/**
 * A new encryption: -> { method, key, encryptMetadata, dictionary: the text of the encryption dictionary }.
 * method: "rc4" (V2 R3, 128 bits) | "aes128" (V4 R4) | "aes256" (V5 R6; revision: 5 = the form of Adobe's
 * extension level 3, whose hash is a plain SHA-256)
 */
function newSecurity({ method, userPassword, ownerPassword, id0, encryptMetadata, permissions = -1028, revision = 6 }) {
  if (method === "aes256") {
    const key = crypto.randomBytes(32);
    const user = Buffer.from(userPassword, "utf8").subarray(0, 127);
    const owner = Buffer.from(ownerPassword, "utf8").subarray(0, 127);
    const salts = crypto.randomBytes(32);
    const hash = revision === 5 ? (password, salt, userEntry = Buffer.alloc(0)) => crypto.createHash("sha256").update(Buffer.concat([password, salt, userEntry])).digest() : hardenedHash;
    const u = Buffer.concat([hash(user, salts.subarray(0, 8)), salts.subarray(0, 16)]);
    const ue = aes256Raw(false, hash(user, salts.subarray(8, 16)), key);
    const o = Buffer.concat([hash(owner, salts.subarray(16, 24), u), salts.subarray(16, 32)]);
    const oe = aes256Raw(false, hash(owner, salts.subarray(24, 32), u), key);
    const perms = aes256Raw(false, key, Buffer.concat([le32(permissions), Buffer.from("ffffffff", "hex"), Buffer.from(encryptMetadata ? "Tadb" : "Fadb", "latin1"), crypto.randomBytes(4)]), "aes-256-ecb");
    const dictionary = `<< /Filter /Standard /V 5 /R ${revision} /Length 256 /P ${permissions} /CF << /StdCF << /AuthEvent /DocOpen /CFM /AESV3 /Length 32 >> >> /StmF /StdCF /StrF /StdCF${encryptMetadata ? "" : " /EncryptMetadata false"} /O <${hex(o)}> /U <${hex(u)}> /OE <${hex(oe)}> /UE <${hex(ue)}> /Perms <${hex(perms)}> >>`;
    return { method, key, encryptMetadata, dictionary };
  }
  const legacy = method === "aes128" ? 4 : 3;
  const ownerKey = legacyOwnerKey(ownerPassword || userPassword, 16);
  let o = padded(userPassword);
  for (let i = 0; i < 20; i++) o = rc4(xored(ownerKey, i), o);
  const key = legacyFileKey(padded(userPassword), o, permissions, id0, 16, legacy, encryptMetadata);
  const u = legacyUserEntry(key, id0);
  const filters = method === "aes128" ? ` /CF << /StdCF << /AuthEvent /DocOpen /CFM /AESV2 /Length 16 >> >> /StmF /StdCF /StrF /StdCF${encryptMetadata ? "" : " /EncryptMetadata false"}` : "";
  const dictionary = `<< /Filter /Standard /V ${method === "aes128" ? 4 : 2} /R ${legacy} /Length 128 /P ${permissions}${filters} /O <${hex(o)}> /U <${hex(u)}> >>`;
  return { method, key, encryptMetadata, dictionary };
}

/** The encryption of a file from its dictionary and a password (user or owner): -> { method, key, encryptMetadata }. */
function readSecurity(dict, id0, password) {
  const number = (key) => dict.lookup(name(key), PDFNumber).asNumber();
  const bytes = (key) => Buffer.from(dict.lookup(name(key)).asBytes());
  const version = number("V");
  const revision = number("R");
  const flag = dict.lookup(name("EncryptMetadata"));
  const encryptMetadata = !(flag && flag.toString() === "false");
  if (version === 5) {
    const pw = Buffer.from(password, "utf8").subarray(0, 127);
    const u = bytes("U").subarray(0, 48);
    const o = bytes("O").subarray(0, 48);
    const hash = revision === 5 ? (text, salt, userEntry = Buffer.alloc(0)) => crypto.createHash("sha256").update(Buffer.concat([text, salt, userEntry])).digest() : hardenedHash;
    if (hash(pw, u.subarray(32, 40)).equals(u.subarray(0, 32))) return { method: "aes256", key: aes256Raw(true, hash(pw, u.subarray(40, 48)), bytes("UE").subarray(0, 32)), encryptMetadata };
    if (hash(pw, o.subarray(32, 40), u).equals(o.subarray(0, 32))) return { method: "aes256", key: aes256Raw(true, hash(pw, o.subarray(40, 48), u), bytes("OE").subarray(0, 32)), encryptMetadata };
    throw new Error("pdfSignEncryptKit: wrong password");
  }
  const length = (dict.lookup(name("Length")) ? number("Length") : 40) / 8;
  const method = version === 4 ? "aes128" : "rc4";
  const o = bytes("O").subarray(0, 32);
  const u = bytes("U").subarray(0, 32);
  const tryUser = (userPadded) => {
    const key = legacyFileKey(userPadded, o, number("P"), id0, length, revision, encryptMetadata);
    return legacyUserEntry(key, id0).subarray(0, 16).equals(u.subarray(0, 16)) ? key : null;
  };
  let key = tryUser(padded(password));
  if (!key) {
    const ownerKey = legacyOwnerKey(password, length);
    let user = o;
    for (let i = 19; i >= 0; i--) user = rc4(xored(ownerKey, i), user);
    key = tryUser(user);
  }
  if (!key) throw new Error("pdfSignEncryptKit: wrong password");
  return { method, key, encryptMetadata };
}

const objectKey = (security, ref) => {
  if (security.method === "aes256") return security.key;
  const id = Buffer.from([ref.objectNumber & 255, (ref.objectNumber >> 8) & 255, (ref.objectNumber >> 16) & 255, ref.generationNumber & 255, (ref.generationNumber >> 8) & 255]);
  return md5(security.key, id, security.method === "aes128" ? Buffer.from("sAlT", "latin1") : Buffer.alloc(0)).subarray(0, Math.min(security.key.length + 5, 16));
};
/** Encrypts the bytes of one string or stream of object `ref`: AES with a NEW random initialisation vector. */
export function sealBytes(security, ref, data) {
  const key = objectKey(security, ref);
  if (security.method === "rc4") return rc4(key, data);
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv(security.method === "aes256" ? "aes-256-cbc" : "aes-128-cbc", key, iv);
  return Buffer.concat([iv, cipher.update(data), cipher.final()]);
}
function openBytes(security, ref, data) {
  const key = objectKey(security, ref);
  if (security.method === "rc4") return rc4(key, data);
  if (data.length === 0) return Buffer.alloc(0);
  const cipher = crypto.createDecipheriv(security.method === "aes256" ? "aes-256-cbc" : "aes-128-cbc", key, Buffer.from(data.subarray(0, 16)));
  return Buffer.concat([cipher.update(data.subarray(16)), cipher.final()]);
}

// ---------------------------------------------------------------------------------------------
// objects as text, with their strings and stream data encrypted (or decrypted)
// ---------------------------------------------------------------------------------------------

const BYTE_RANGE_SLOT = "[0 0000000000 0000000000 0000000000]";
const RAW = new WeakSet();
/**
 * A string that the honest writer puts into the file AS IT IS, without encrypting it: what no viewer can decrypt (for
 * AES: bytes that are no ciphertext at all). The writer also keeps such a string of a file it reads as it is.
 */
export function rawString(bytes) {
  const value = PDFHexString.of(hex(bytes));
  RAW.add(value);
  return value;
}

/**
 * A value as PDF text. seal(bytes) encrypts a string (null: as it is). The /Contents of a signature dictionary is
 * never encrypted, and a /ByteRange that is still to be filled in keeps its room.
 */
function print(value, seal) {
  if (isText(value)) return `<${hex(seal && !RAW.has(value) ? seal(Buffer.from(value.asBytes())) : value.asBytes())}>`;
  if (value instanceof PDFArray) return `[ ${value.asArray().map((item) => print(item, seal)).join(" ")} ]`;
  if (value instanceof PDFDict) {
    const signature = value.has(name("ByteRange"));
    const parts = value.entries().map(([key, item]) => {
      if (signature && key === name("Contents") && isText(item)) return `${key.toString()} <${hex(item.asBytes())}>`;
      if (signature && key === name("ByteRange") && item instanceof PDFArray && item.asArray().every((entry) => entry instanceof PDFNumber && entry.asNumber() === 0)) return `${key.toString()} ${BYTE_RANGE_SLOT}`;
      return `${key.toString()} ${print(item, seal)}`;
    });
    return `<< ${parts.join(" ")} >>`;
  }
  return value.toString();
}
/** What goes between "obj" and "endobj" for an object (a library object, or its text), encrypted for `ref`. */
function sealedBody(security, ref, objectOrText, plain = false) {
  const object = typeof objectOrText === "string" ? PDFObjectParser.forBytes(fromLatin1(objectOrText), PDFContext.create()).parseObject() : objectOrText;
  const seal = plain ? null : (bytes) => sealBytes(security, ref, bytes);
  if (!isStream(object)) return Buffer.from(print(object, seal), "latin1");
  // (an /XRef stream is never encrypted; the metadata stream is not when the handler says so)
  const type = object.dict.get(name("Type"));
  const clear = plain || type === name("XRef") || (type === name("Metadata") && !security.encryptMetadata);
  const data = clear ? Buffer.from(object.getContents()) : sealBytes(security, ref, Buffer.from(object.getContents()));
  const dict = PDFDict.withContext(object.dict.context);
  for (const [key, item] of object.dict.entries()) dict.set(key, item);
  dict.set(name("Length"), PDFNumber.of(data.length));
  return Buffer.concat([Buffer.from(`${print(dict, clear ? null : seal)}\nstream\n`, "latin1"), data, Buffer.from("\nendstream", "latin1")]);
}

/** The same value with its strings decrypted (as hexadecimal strings), in `context`. */
function opened(value, open, context) {
  if (isText(value)) {
    try {
      return PDFHexString.of(hex(open(Buffer.from(value.asBytes()))));
    } catch {
      return rawString(value.asBytes()); // (no ciphertext: it stays what it is, also when the object is written again)
    }
  }
  if (value instanceof PDFArray) {
    const out = PDFArray.withContext(context);
    for (const item of value.asArray()) out.push(opened(item, open, context));
    return out;
  }
  if (value instanceof PDFDict) {
    const signature = value.has(name("ByteRange"));
    const out = value.constructor.fromMapWithContext(new Map(), context);
    for (const [key, item] of value.entries()) out.set(key, signature && key === name("Contents") ? item : opened(item, open, context));
    return out;
  }
  return value;
}
function adopt(value, context) {
  if (value instanceof PDFDict || value instanceof PDFArray) {
    value.context = context;
    for (const item of value instanceof PDFDict ? value.values() : value.asArray()) adopt(item, context);
  } else if (isStream(value)) adopt(value.dict, context);
}

/**
 * Turns the objects of a context that was parsed WITHOUT the key into what the document says: strings and stream
 * data decrypted, the objects of encrypted object streams added (where no later definition stands for them).
 * -> { security, encryptRef }
 */
function openContext(context, password) {
  const encryptRef = context.trailerInfo.Encrypt;
  assert.ok(encryptRef instanceof PDFRef, "the file is encrypted, with its encryption dictionary as an object of its own");
  const id0 = Buffer.from(context.lookup(context.trailerInfo.ID, PDFArray).get(0).asBytes());
  const security = readSecurity(context.lookup(encryptRef, PDFDict), id0, password);
  const known = new Set(context.enumerateIndirectObjects().map(([ref]) => `${ref.objectNumber} ${ref.generationNumber}`));
  for (const [ref, object] of context.enumerateIndirectObjects()) {
    if (ref === encryptRef) continue;
    if (object instanceof PDFInvalidObject) {
      // an object stream: as stored its data is no list of objects
      const scratch = PDFContext.create();
      let container;
      try {
        container = PDFObjectParser.forBytes(object.data, scratch).parseObject();
      } catch {
        continue;
      }
      if (!isStream(container) || container.dict.get(name("Type")) !== name("ObjStm")) continue;
      PDFObjectStreamParser.forStream(PDFRawStream.of(container.dict, openBytes(security, ref, Buffer.from(container.getContents())))).parseIntoContext();
      for (const [inner, value] of scratch.enumerateIndirectObjects()) {
        if (known.has(`${inner.objectNumber} ${inner.generationNumber}`)) continue;
        adopt(value, context);
        context.assign(inner, value);
      }
      continue;
    }
    const open = (bytes) => openBytes(security, ref, bytes);
    if (!isStream(object)) {
      context.assign(ref, opened(object, open, context));
      continue;
    }
    const type = object.dict.get(name("Type"));
    if (type === name("XRef")) continue;
    const clear = type === name("Metadata") && !security.encryptMetadata;
    context.assign(ref, PDFRawStream.of(opened(object.dict, open, context), clear ? object.getContents() : new Uint8Array(open(Buffer.from(object.getContents())))));
  }
  return { security, encryptRef };
}

/** The encryption of a file as this kit reads it: -> { method, key, encryptMetadata } (for sealBytes). */
export async function securityOf(pdfBytes, password = "") {
  const context = await PDFParser.forBytesWithOptions(pdfBytes, Infinity, false).parseDocument();
  const id0 = Buffer.from(context.lookup(context.trailerInfo.ID, PDFArray).get(0).asBytes());
  return readSecurity(context.lookup(context.trailerInfo.Encrypt, PDFDict), id0, password);
}

/** The objects of an encrypted file as the document says them: -> PDFContext (library objects, decrypted). */
export async function readPlain(pdfBytes, password = "") {
  const context = await PDFParser.forBytesWithOptions(pdfBytes, Infinity, false).parseDocument();
  openContext(context, password);
  return context;
}

// ---------------------------------------------------------------------------------------------
// an encrypted copy of a document
// ---------------------------------------------------------------------------------------------

/**
 * The same document with a form (not an incremental save): what a document needs before a signer of this kit can
 * add a field to it, and what form tools prepare for the signers of a contract.
 *   fields     names of EMPTY signature fields (field and widget in one object, on the first page, without an area)
 *   da         the default appearance of the form (/DA), or null for a form without one
 *   indirect   true: the form dictionary is an object of its own; false: it sits in the catalog
 */
export async function withForm(pdfBytes, { fields = [], da = null, indirect = true } = {}) {
  const doc = await pdfLib.PDFDocument.load(pdfBytes, { updateMetadata: false });
  const context = doc.context;
  const page = doc.getPages()[0];
  const refs = fields.map((field) => context.register(context.obj({ Type: "Annot", Subtype: "Widget", FT: "Sig", T: PDFString.of(field), Rect: [0, 0, 0, 0], F: 132, P: page.ref })));
  if (refs.length) page.node.set(name("Annots"), context.obj(refs));
  const form = context.obj({ Fields: refs, SigFlags: 3 });
  if (da !== null) form.set(name("DA"), PDFString.of(da));
  doc.catalog.set(name("AcroForm"), indirect ? context.register(form) : form);
  return doc.save({ useObjectStreams: false, updateFieldAppearances: false });
}

/**
 * The same document, encrypted, written from scratch (not an incremental save).
 *   method           "aes256" (V5 R6) | "aes128" (V4 R4) | "rc4" (V2 R3)
 *   userPassword     "" opens without a prompt (most protected contracts: an owner password only)
 *   objectStreams    true: every object that is no stream goes into ONE object stream, with a cross-reference
 *                    stream (what qpdf and Acrobat write); false: a classic table; "info": only the document
 *                    information goes into the object stream (the pages stay readable without the key)
 *   encryptMetadata  false: /EncryptMetadata false, the XMP stream stays as it is (AES only)
 *   revision         (aes256) 6, or 5 for the older form with a plain SHA-256
 */
export async function encryptPdf(pdfBytes, { method = "aes256", userPassword = "", ownerPassword = "owner", objectStreams = false, encryptMetadata = true, revision = 6 } = {}) {
  const context = await PDFParser.forBytesWithOptions(pdfBytes, Infinity, false).parseDocument();
  const objects = context.enumerateIndirectObjects();
  const encryptRef = PDFRef.of(Math.max(...objects.map(([ref]) => ref.objectNumber)) + 1, 0);
  const id0 = crypto.createHash("md5").update(pdfBytes).digest();
  const security = newSecurity({ method, userPassword, ownerPassword, id0, encryptMetadata, revision });
  // (the comment of four bytes above 127 that tells transfer programs the file is binary)
  const chunks = [Buffer.from(`%PDF-1.7
%${String.fromCharCode(0xe2, 0xe3, 0xcf, 0xd3)}
`, "latin1")];
  let length = chunks[0].length;
  const offsets = new Map(); // object number -> offset, or { container, index }
  const write = (ref, body) => {
    offsets.set(ref.objectNumber, length);
    const chunk = Buffer.concat([Buffer.from(`${ref.objectNumber} ${ref.generationNumber} obj\n`, "latin1"), body, Buffer.from("\nendobj\n", "latin1")]);
    chunks.push(chunk);
    length += chunk.length;
  };
  const trailer = `/Root ${context.trailerInfo.Root} ${context.trailerInfo.Info ? `/Info ${context.trailerInfo.Info} ` : ""}/ID [<${hex(id0)}> <${hex(id0)}>] /Encrypt ${encryptRef}`;
  const packed = objectStreams ? objects.filter(([ref, object]) => !isStream(object) && ref.generationNumber === 0 && (objectStreams !== "info" || ref === context.trailerInfo.Info)) : [];
  for (const [ref, object] of objects) if (!packed.some(([inner]) => inner === ref)) write(ref, sealedBody(security, ref, object));
  write(encryptRef, Buffer.from(security.dictionary, "latin1"));
  let last = encryptRef.objectNumber;
  if (packed.length) {
    // the objects inside an object stream are not encrypted one by one: the stream is, as a whole
    const containerRef = PDFRef.of(++last, 0);
    let head = "";
    let body = "";
    packed.forEach(([ref, object], index) => {
      head += `${ref.objectNumber} ${body.length} `;
      body += `${print(object, null)}\n`;
      offsets.set(ref.objectNumber, { container: containerRef.objectNumber, index });
    });
    const data = zlib.deflateSync(Buffer.from(head + body, "latin1"));
    const sealed = sealBytes(security, containerRef, data);
    write(containerRef, Buffer.concat([Buffer.from(`<< /Type /ObjStm /N ${packed.length} /First ${head.length} /Filter /FlateDecode /Length ${sealed.length} >>\nstream\n`, "latin1"), sealed, Buffer.from("\nendstream", "latin1")]));
    const xrefRef = PDFRef.of(++last, 0);
    const start = length;
    offsets.set(xrefRef.objectNumber, start);
    const rows = Buffer.alloc((last + 1) * 7);
    for (let number = 1; number <= last; number++) {
      const entry = offsets.get(number);
      if (entry === undefined) continue; // (a free entry: seven zero bytes)
      rows.writeUInt8(typeof entry === "number" ? 1 : 2, number * 7);
      rows.writeUInt32BE(typeof entry === "number" ? entry : entry.container, number * 7 + 1);
      rows.writeUInt16BE(typeof entry === "number" ? 0 : entry.index, number * 7 + 5);
    }
    rows.writeUInt16BE(65535, 5);
    chunks.push(Buffer.concat([Buffer.from(`${xrefRef.objectNumber} 0 obj\n<< /Type /XRef /Size ${last + 1} ${trailer} /W [1 4 2] /Length ${rows.length} >>\nstream\n`, "latin1"), rows, Buffer.from(`\nendstream\nendobj\nstartxref\n${start}\n%%EOF\n`, "latin1")]));
  } else {
    const start = length;
    let table = "xref\n0 1\n0000000000 65535 f \n";
    const numbers = [...offsets.keys()].sort((a, b) => a - b);
    for (let i = 0; i < numbers.length;) {
      let run = 1;
      while (i + run < numbers.length && numbers[i + run] === numbers[i] + run) run++;
      table += `${numbers[i]} ${run}\n`;
      for (let k = 0; k < run; k++) table += `${String(offsets.get(numbers[i + k])).padStart(10, "0")} 00000 n \n`;
      i += run;
    }
    chunks.push(Buffer.from(`${table}trailer\n<< /Size ${last + 1} ${trailer} >>\nstartxref\n${start}\n%%EOF\n`, "latin1"));
  }
  return new Uint8Array(Buffer.concat(chunks));
}

// ---------------------------------------------------------------------------------------------
// revisions written by software that knows the key
// ---------------------------------------------------------------------------------------------

/**
 * The writer for setRevisionCipher() of ./pdfSignKit.mjs: reads the file decrypted, writes every object encrypted
 * again and names the encryption dictionary in the trailer of the revision.
 */
export function honestWriter(password = "") {
  let state = null;
  return {
    open(context) {
      state = openContext(context, password);
    },
    seal(ref, objectOrText) {
      return new Uint8Array(sealedBody(state.security, ref, objectOrText, ref === state.encryptRef));
    },
    finish(bytes, originalLength) {
      // the trailer of the revision (or the dictionary of its cross-reference stream) names the encryption too
      const section = readLastXrefSection(bytes);
      assert.ok(section.offset >= originalLength, "the last cross-reference section is the one just written");
      const text = latin1(bytes);
      const at = text.indexOf("<<", section.type === "table" ? text.indexOf("trailer", section.offset) : section.offset) + 2;
      const entry = ` /Encrypt ${state.encryptRef.objectNumber} ${state.encryptRef.generationNumber} R`;
      return new Uint8Array(Buffer.concat([Buffer.from(bytes.subarray(0, at)), Buffer.from(entry, "latin1"), Buffer.from(bytes.subarray(at))]));
    }
  };
}

/** Runs `fn` while appendRevision() and everything built on it write as software that knows the key of the file. */
export async function withHonestWriter(password, fn) {
  const before = setRevisionCipher(honestWriter(password));
  try {
    return await fn();
  } finally {
    setRevisionCipher(before);
  }
}

// ---------------------------------------------------------------------------------------------
// a signature typed by hand
// ---------------------------------------------------------------------------------------------

/** The number the next new object of a file gets from appendRevision(). */
async function nextObjectNumber(pdfBytes) {
  const context = await PDFParser.forBytesWithOptions(pdfBytes, Infinity, false).parseDocument();
  return Math.max(readLastXrefSection(pdfBytes).size - 1, ...context.enumerateIndirectObjects().map(([ref]) => ref.objectNumber)) + 1;
}

/**
 * Appends one revision with a signature (adbe.pkcs7.detached) whose dictionary, field and container are made by
 * hand: the options of appendTypedSignatureField() for the field (fieldName, fill, rect, appearance, alongside ...).
 *   signer    { certificate, privateKeyPkcs8, certificates? } (RSA; certificates: what travels in the container)
 *   reason    the /Reason of the signature (a string of the document: encrypted in an encrypted file)
 *   certify   0 | 1 | 2 | 3: a certification (the dictionary declares DocMDP and the catalog names it under /Perms)
 * Inside withHonestWriter() the revision is written encrypted, as a signer that knows the key writes it.
 */
export async function appendHandSignature(pdfBytes, { signer, reason = "Approved", signedAt = "D:20261116010000Z", certify = 0, contentsBytes = 8192, alongside = null, ...field } = {}) {
  const signature = await nextObjectNumber(pdfBytes);
  const reference = certify ? ` /Reference [ << /Type /SigRef /TransformMethod /DocMDP /TransformParams << /Type /TransformParams /P ${certify} /V /1.2 >> >> ]` : "";
  const marked = (tools) => {
    const more = alongside ? alongside(tools) || {} : {};
    if (!certify) return more;
    tools.catalog.set(tools.name("Perms"), tools.context.obj({ DocMDP: PDFRef.of(signature, 0) }));
    return { ...more, rewrite: [...(more.rewrite || []), tools.catalogRef] };
  };
  const bytes = await appendTypedSignatureField(pdfBytes, {
    fieldName: "Signature1",
    ...field,
    alongside: marked,
    dictionary: `<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /M (${signedAt}) /Reason ${PDFHexString.fromText(reason)} /ByteRange ${BYTE_RANGE_SLOT} /Contents <${"0".repeat(contentsBytes * 2)}>${reference} >>`
  });
  const text = latin1(bytes);
  const rangeAt = text.lastIndexOf("/ByteRange [");
  const rangeEnd = text.indexOf("]", rangeAt);
  const contentsStart = text.indexOf("<", text.indexOf("/Contents", rangeEnd));
  const contentsEnd = text.indexOf(">", contentsStart) + 1;
  assert.ok(rangeAt > pdfBytes.length && contentsEnd - contentsStart === contentsBytes * 2 + 2, "the appended revision holds the two placeholders");
  assert.ok(text.slice(text.lastIndexOf(" obj", rangeAt) - 12, rangeAt).includes(`${signature} 0 obj`), "the signature dictionary got the number that /Perms names");
  const byteRange = [0, contentsStart, contentsEnd, bytes.length - contentsEnd];
  bytes.set(fromLatin1(`/ByteRange [${byteRange.join(" ")}`.padEnd(rangeEnd - rangeAt, " ")), rangeAt);
  const signed = Buffer.concat([Buffer.from(bytes.subarray(0, contentsStart)), Buffer.from(bytes.subarray(contentsEnd))]);
  const container = handMadeCms(new Uint8Array(signed), { certificate: signer.certificate, privateKeyPkcs8: signer.privateKeyPkcs8, certificates: signer.certificates || [signer.certificate] });
  assert.ok(container.length <= contentsBytes, `the container (${container.length} bytes) fits the placeholder`);
  bytes.set(fromLatin1(hex(container)), contentsStart + 1);
  return bytes;
}
