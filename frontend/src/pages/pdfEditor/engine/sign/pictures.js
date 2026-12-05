// The two pictures of a file that the comparison of ./revisionDiff.js works on (fix round 5, NOTES M28):
//   stored   the objects as they stand in the FILE: what the audit of the cross-reference data, the walks through
//            the signed document, stream extents and the search for loose bytes read;
//   values   the objects as a READER IS SHOWN them: what every rule that compares two values reads.
// For a file without encryption the two are the same document. For an encrypted file they differ in every string
// and in the data of every stream: stored is ciphertext, and AES writes a new random initialisation vector whenever
// a value is written again, so that an honest writer that writes an unchanged object again changes every string in
// it as stored. A rule that compares stored bytes then calls an unchanged document changed (a false "Invalid" on a
// real contract); and a rule that compares a decryption it cannot trust calls a changed one unchanged.
//
// WHAT IS DECRYPTED, and what is not. The values picture holds a decrypted value only where every viewer decrypts,
// and where the bytes are a ciphertext (./pdfCrypt.js). Everything else stays AS STORED, in a form that is never
// equal to a decrypted value (StoredText; ShownStream.opaque), because "the same as stored, under the same key" is
// the one thing that is the same for every reader whatever each of them makes of it:
//   - the encryption dictionary and cross-reference streams are never encrypted (some viewers decrypt a stream that
//     calls itself /XRef when it is fetched as an ordinary object, so nothing is assumed about it);
//   - the /Contents of a signature dictionary (a dictionary with a /ByteRange) is read as stored by whoever
//     checks a signature;
//   - with /EncryptMetadata false the XMP packet of the catalog is stored as it is: readable data, compared as
//     such. A stream that is only ONE of "the catalog's /Metadata" and "/Type /Metadata" is decrypted by some
//     viewers and not by others: as stored;
//   - a stream with a /Crypt filter of its own, and an embedded file where the handler names another crypt filter
//     for embedded files (/EFF) than for streams (not every viewer knows /EFF): as stored;
//   - the objects inside an object stream are not encrypted one by one (the stream is, as a whole): their strings
//     are values already;
//   - bytes that are no ciphertext (AES: no whole blocks, fewer than two, no padding): as stored (NOTES M28.5: a
//     value that cannot be decrypted is never equal to one that can).
// Every string of the values picture of an encrypted file is written the same way (as a hexadecimal string of its
// bytes), so that the same text compares equal whether it stood in an object stream or was written encrypted.
// EXCEPT a string that the library and pdf.js read as other bytes from the way it is written (fix round 6,
// ./pdfScan.js ONE TOKEN, TWO READERS: an octal escape above 377, a backslash with CR LF behind it, a hexadecimal
// string with other characters in it): "its bytes" are then the library's alone, and two spellings with the same
// bytes for the library would compare equal while a viewer shows two texts (in a file without encryption a string
// is compared as it is written, so the question does not arise there). Such a string stays AS WRITTEN, equal only
// to the same spelling under the same key.
//
// THE STORED PICTURE NEEDS THE KEY TOO, for one thing: an encrypted object stream. The PDF library cannot read its
// objects without the key, so its picture of such a file lacks every object in a container (the pages, mostly).
// With the key the file is parsed by a parser that opens containers and nothing else; every other object stays as
// stored.
//
// WITHOUT THE KEY (no or wrong password, a handler ./pdfCrypt.js does not know) and with AES, a difference
// between two stored values proves nothing. The values picture is then MASKED: every string is one and the same
// placeholder and the data of every stream counts as equal, so that the rules see the structure of the document
// and nothing else. What they find is real (a page with another /Contents, a field that was added); what they do
// not find is not known, which the comparison says (classification "unknown", reason "encrypted"). RC4 without
// the key stays as stored: the same value has the same bytes there.

import { pdfLib } from "../lib.js";
import { toHex } from "./bytes.js";
import { describeEncryption, firstIdOf, openEncryption } from "./pdfCrypt.js";
import { findLastStartXref, readXrefSectionAt } from "./pdfRaw.js";
import { hexAsViewer, literalAsViewer, nameTextOf } from "./pdfScan.js";
import { signedPicture, viewerObjects } from "./xrefAudit.js";

/** Options that make the library read a file without changing or decrypting anything. */
export const READ_ONLY_LOAD_OPTIONS = Object.freeze({ ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false, parseSpeed: Infinity });

const { PDFArray, PDFContext, PDFDict, PDFDocument, PDFHexString, PDFInvalidObject, PDFName, PDFObject, PDFObjectStreamParser, PDFParser, PDFRawStream, PDFRef, PDFString, PDFXRefStreamParser } = pdfLib;
const name = (text) => PDFName.of(text);
export const refKey = (ref) => `${ref.objectNumber} ${ref.generationNumber}`;
const isText = (value) => value instanceof PDFString || value instanceof PDFHexString;
const isStream = (object) => Boolean(object) && object.dict instanceof PDFDict && typeof object.getContents === "function";
const KW_ENDOBJ = [0x65, 0x6e, 0x64, 0x6f, 0x62, 0x6a];

function equalBytes(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// ------------------------------------------------------------------------------------------------
// values that stay as stored, and streams that are read on demand

/**
 * The bytes of a string that is NOT decrypted: the /Contents of a signature (owner "raw": read as stored by every
 * signature check), or bytes that are no ciphertext (owner: the key they stand under, "12 0", or "*" for the one
 * key of the whole file). It prints unlike any string, so it is equal only to the same bytes under the same key.
 */
class StoredText extends PDFObject {
  constructor(owner, bytes) {
    super();
    this.owner = owner;
    this.bytes = bytes;
    this.text = null;
  }

  toString() {
    if (this.text === null) this.text = `<${toHex(this.bytes)}>!${this.owner}`;
    return this.text;
  }

  clone() {
    return this;
  }

  sizeInBytes() {
    return this.toString().length;
  }

  copyBytesInto(buffer, offset) {
    const text = this.toString();
    for (let i = 0; i < text.length; i++) buffer[offset + i] = text.charCodeAt(i);
    return text.length;
  }
}

/** Every string of a file whose key is not known: one placeholder, equal to itself. */
const MASKED_TEXT = new StoredText("?", new Uint8Array(0));

/**
 * A stream of the values picture. Its dictionary holds values; its data is decrypted when somebody asks for it
 * (most streams of a file are never compared beyond "the same bytes under the same key").
 *   stored   the data as it stands in the file
 *   owner    the key it stands under: "12 0", or "*" when one key serves the whole file or the data is not encrypted
 *   opaque   (after getContents) the data could not be decrypted, or viewers disagree whether it is encrypted:
 *            getContents() then gives it as stored, and it is equal only to the same bytes under the same key
 *   masked   the key of the file is not known: the data says nothing either way
 */
export class ShownStream {
  constructor(dict, stored, owner, open) {
    this.dict = dict;
    this.stored = stored;
    this.owner = owner;
    this.masked = open === undefined;
    this.opaque = open === null;
    this.open = open || null;
    this.plain = this.masked ? new Uint8Array(0) : this.opaque ? stored : null;
  }

  getContents() {
    if (this.plain === null) {
      const plain = this.open(this.stored);
      this.opaque = !plain;
      this.plain = plain || this.stored;
      this.open = null;
    }
    return this.plain;
  }

  /** (pdfLib.decodePDFRawStream reads { dict, contents }) */
  get contents() {
    return this.getContents();
  }

  toString() {
    return `${this.dict.toString()} stream`;
  }
}

/** The length of the data of a stream as it stands in the file (what its /Length is about). */
export const storedLengthOf = (stream) => (stream instanceof ShownStream ? stream.stored.length : stream.getContents().length);
/** True for a stream of a file whose key is not known: its data says nothing either way. */
export const isMasked = (object) => object instanceof ShownStream && object.masked;
/** False for a stream whose data has no reading that every viewer shares (see ShownStream). */
export function hasSharedReading(stream) {
  if (!(stream instanceof ShownStream)) return true;
  if (stream.masked) return false;
  stream.getContents();
  return !stream.opaque;
}

// ------------------------------------------------------------------------------------------------
// two objects: the same?

// One inspection compares the same signed document with every saved version after it, and each version with the
// one before it: how an object prints is kept as long as that object lives.
const PRINTED = new WeakMap();

/** How an object prints (what two objects are compared by), printed once. */
export function printed(object) {
  let text = PRINTED.get(object);
  if (text === undefined) {
    text = object.toString();
    PRINTED.set(object, text);
  }
  return text;
}

/** The bytes an object is written with. */
function writtenBytes(object) {
  const out = new Uint8Array(object.sizeInBytes());
  object.copyBytesInto(out, 0);
  return out;
}

/**
 * Are two objects the same? For objects of the stored picture: as written. For objects of the values picture: as
 * a reader is shown them (see the head of this file). Two objects of different pictures are never the same.
 */
export function sameObject(a, b) {
  if (a === b) return true;
  const aStream = isStream(a);
  const bStream = isStream(b);
  if (aStream !== bStream) return false;
  if (aStream) {
    const aShown = a instanceof ShownStream;
    if (aShown !== (b instanceof ShownStream)) return false;
    if (printed(a.dict) !== printed(b.dict)) return false;
    if (!aShown) return equalBytes(a.getContents(), b.getContents());
    // without the key the data says nothing either way (the comparison then never calls the result "unchanged")
    if (a.masked || b.masked) return a.masked && b.masked;
    // the same bytes under the same key say the same to every reader, whatever each reader makes of them
    if (a.owner === b.owner && equalBytes(a.stored, b.stored)) return true;
    const x = a.getContents();
    const y = b.getContents();
    // (data that could not be decrypted is never equal to a decrypted reading: NOTES M28.5)
    if (a.opaque || b.opaque) return false;
    return equalBytes(x, y);
  }
  // An object the parser could not read prints as its length only: two of them are equal when their bytes are.
  const aUnread = a instanceof PDFInvalidObject;
  const bUnread = b instanceof PDFInvalidObject;
  if (aUnread || bUnread) return aUnread && bUnread && equalBytes(writtenBytes(a), writtenBytes(b));
  if (!a || !b) return false;
  return printed(a) === printed(b);
}

/** The objects of a document by "number generation", and the keys of every object number. */
export function objectsOf(doc) {
  const objects = new Map();
  const byNumber = new Map();
  for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
    const key = refKey(ref);
    objects.set(key, object);
    const keys = byNumber.get(ref.objectNumber);
    if (keys) keys.push(key);
    else byNumber.set(ref.objectNumber, [key]);
  }
  return { objects, byNumber };
}

// ------------------------------------------------------------------------------------------------
// how a file is read: its encryption and the key

/**
 * How an encrypted file is read, worked out once per inspection.
 * @param {Uint8Array} bytes
 * @param {object | null} stored      the PDFDocument of `bytes` as the library loads it WITHOUT decryption (null:
 *                                    it does not load; the key is then read from the bytes alone, see below)
 * @param {(string | undefined)[]} passwords   what the caller knows; the empty user password is tried by itself
 * @returns {Promise<{ encrypted: false } | { encrypted: true, access: object | null, facts: object, encryptKey: string | null }>}
 *   access: ./pdfCrypt.js openEncryption (null: the key is not known); facts: describeEncryption; encryptKey: the
 *   encryption dictionary when it is an object of its own ("14 0").
 * The key must be the one a VIEWER derives: the encryption dictionary and the first /ID are taken from the
 * trailer a viewer uses (the newest cross-reference section), and a dictionary that is an object of its own must
 * be the definition that section names, not a later one behind it that only a parser in file order sees.
 * THE KEY IS A FACT OF THE FILE, not of what the library makes of it (fix round 5b): where the library gives no
 * picture (`stored` null: a few bytes appended by anybody make it refuse a file as a whole), everything is read
 * from the bytes as a viewer reads it, through the cross-reference data (./xrefAudit.js viewerObjects). Round 5
 * answered "key not known" there, and every saved version of the file was then compared without it.
 */
export async function readingOf(bytes, stored, passwords = []) {
  let trailer = null;
  try {
    trailer = readXrefSectionAt(bytes, findLastStartXref(bytes).xrefOffset).dict;
  } catch {
    /* no cross-reference data a viewer could follow: it rebuilds the file object by object, as the library does */
  }
  const info = stored ? stored.context.trailerInfo : {};
  const entry = trailer ? trailer.get(name("Encrypt")) : info.Encrypt;
  if (!entry) return { encrypted: false };
  const unknown = { encrypted: true, access: null, facts: describeEncryption(null), encryptKey: null };
  /** Without a picture of the library: the object a viewer has for a reference, when every reader reads it one way. */
  const viewer = stored ? null : viewerObjects(bytes);
  const fromBytes = (ref) => {
    const found = viewer ? viewer(ref.objectNumber) : null;
    return found && found.plain && found.key === refKey(ref) ? found.object : null;
  };
  let dict = entry;
  let encryptKey = null;
  if (entry instanceof PDFRef) {
    encryptKey = refKey(entry);
    if (!stored) dict = fromBytes(entry);
    else {
      dict = stored.context.lookup(entry);
      if (trailer) {
        const picture = signedPicture(bytes, objectsOf(stored).objects, sameObject);
        const answer = picture ? await picture.confirm(entry.objectNumber) : null;
        if (!answer || !answer.ok || answer.key !== encryptKey) return { ...unknown, encryptKey };
      }
    }
  }
  if (!(dict instanceof PDFDict)) return { ...unknown, encryptKey };
  // (what the dictionary refers to, a crypt filter written as an object of its own: found the same way)
  if (!stored) bindReferences(dict, fromBytes, { left: 64 });
  const facts = describeEncryption(dict);
  let id = trailer ? trailer.get(name("ID")) : info.ID;
  if (id instanceof PDFRef) id = stored ? stored.context.lookup(id) : fromBytes(id);
  const access = openEncryption(dict, firstIdOf(id), [...passwords, ""]);
  return { encrypted: true, access, facts, encryptKey };
}

/**
 * An object that was read from the bytes alone knows nothing of the objects it refers to. This gives every
 * reference in it (and in what those refer to; `budget.left` of them at most) its object from `resolve`, in the
 * context of the object that holds the reference, so that the lookups of the library find it.
 */
function bindReferences(holder, resolve, budget) {
  if (!(holder instanceof PDFDict) && !(holder instanceof PDFArray)) return;
  const open = [holder];
  while (open.length) {
    const value = open.pop();
    const items = value instanceof PDFDict ? value.values() : value instanceof PDFArray ? value.asArray() : [];
    for (const item of items) {
      if (!(item instanceof PDFRef)) open.push(item);
      else if (budget.left > 0 && holder.context.lookup(item) === undefined) {
        budget.left -= 1;
        const target = resolve(item);
        if (!target) continue;
        holder.context.assign(item, target);
        bindReferences(target, resolve, budget);
      }
    }
  }
}

/**
 * What the newest cross-reference section of `bytes` says about how the file opens: its /Encrypt and the first
 * part of its /ID (the part the key is derived from; writers renew the second one with every save), as written
 * ("" for an entry it does not give), or null when no section a viewer could follow is there (check 5-2). Two
 * saved versions of a file with the same answer are opened with the same key; a version with another answer is
 * read, by a viewer of that version, in its own way (see readingOf).
 */
export function encryptionEntriesOf(bytes) {
  try {
    const trailer = readXrefSectionAt(bytes, findLastStartXref(bytes).xrefOffset).dict;
    const encrypt = trailer.get(name("Encrypt"));
    const id = trailer.get(name("ID"));
    const first = id instanceof PDFArray ? (id.size() ? String(id.get(0)) : "[]") : id === undefined ? "" : String(id);
    return `${encrypt === undefined ? "" : String(encrypt)}|${first}`;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------------------------------------
// the stored picture of an encrypted file whose key is known: containers opened

/** An object-stream parser that says which objects it holds. */
class ContainerParser extends PDFObjectStreamParser {
  parseOffsetsAndObjectNumbers() {
    const list = super.parseOffsetsAndObjectNumbers();
    this.held = list.map((item) => item.objectNumber);
    return list;
  }
}

/**
 * The library's parser with ONE difference: the data of an object stream is decrypted before its objects are
 * read. Every object it registers is as stored (the container too); `inside` lists the objects ("12 0") whose
 * definition in use stands inside a container.
 */
class OpeningParser extends PDFParser {
  constructor(bytes, access) {
    super(bytes, Infinity, false, false, false, undefined, false);
    this.access = access;
    this.inside = new Set();
  }

  async parseIndirectObject() {
    const ref = this.parseIndirectObjectHeader();
    this.skipWhitespaceAndComments();
    const object = this.parseObject(ref);
    this.skipWhitespaceAndComments();
    this.matchKeyword(KW_ENDOBJ);
    const type = object instanceof PDFRawStream ? object.dict.lookup(name("Type")) : null;
    if (type === name("ObjStm")) {
      const plain = this.access.decryptStream(ref.objectNumber, ref.generationNumber, object.contents);
      // (a container that cannot be opened is an object the library could not read, as without the key)
      if (!plain) throw new Error("container");
      const parser = new ContainerParser(PDFRawStream.of(object.dict, plain), this.shouldWaitForTick);
      try {
        await parser.parseIntoContext();
      } finally {
        for (const number of parser.held || []) this.inside.add(`${number} 0`);
      }
    } else if (type === name("XRef")) {
      PDFXRefStreamParser.forStream(object).parseIntoContext();
    }
    this.context.assign(ref, object);
    this.inside.delete(refKey(ref));
    return ref;
  }
}

// ------------------------------------------------------------------------------------------------
// the values picture

/** Do the library and pdf.js read the same bytes from a string as it is written (./pdfScan.js: ONE TOKEN, TWO READERS)? */
function readsOneWay(value) {
  const seen = value instanceof PDFString ? literalAsViewer(value.value) : hexAsViewer(value.value);
  const kept = value.asBytes();
  if (seen.length !== kept.length) return false;
  for (let i = 0; i < kept.length; i++) if (seen.charCodeAt(i) !== kept[i]) return false;
  return true;
}

/**
 * A value with every string in it replaced by text(bytes); the /Contents of a signature dictionary stays as stored.
 * asWritten (null: the picture is masked, strings say nothing either way): what a string becomes that the two
 * readers read as other bytes (see the head of this file).
 */
function shownValue(value, context, text, asWritten) {
  if (isText(value)) return asWritten && !readsOneWay(value) ? asWritten(value) : text(value.asBytes());
  if (value instanceof PDFArray) {
    const out = PDFArray.withContext(context);
    for (const item of value.asArray()) out.array.push(shownValue(item, context, text, asWritten));
    return out;
  }
  if (value instanceof PDFDict) {
    const signature = value.has(name("ByteRange"));
    const map = new Map();
    for (const [key, item] of value.entries()) map.set(key, signature && key === name("Contents") && isText(item) ? new StoredText("raw", item.asBytes()) : shownValue(item, context, text, asWritten));
    return value.constructor.fromMapWithContext(map, context);
  }
  return value;
}

/** The names a /Filter entry gives (resolved), or null when it is anything but a name or an array of names. */
function filterNames(dict) {
  let filter;
  try {
    filter = dict.lookup(name("Filter"));
  } catch {
    return null;
  }
  if (filter === undefined || filter === null) return [];
  const list = filter instanceof PDFArray ? filter.asArray().map((item) => (item instanceof PDFRef ? dict.context.lookup(item) : item)) : [filter];
  return list.every((item) => item instanceof PDFName) ? list.map((item) => nameTextOf(item)) : null;
}

/**
 * The values picture of a stored document: a document-like { context, catalog, getPages() } with the same objects
 * under the same numbers.
 * @param {object} stored    PDFDocument, as stored (containers opened when the key is known)
 * @param {object} reading   readingOf(...) of the file, encrypted: true
 * @param {Set<string>} inside   the objects whose definition stands inside an object stream
 */
function shownPicture(stored, reading, inside) {
  const { access, facts, encryptKey } = reading;
  const context = PDFContext.create();
  context.trailerInfo = stored.context.trailerInfo;
  const oneKey = Boolean(access) && facts.version === 5;
  const masks = (method) => !access && (method === "aes128" || method === "aes256" || method === "unknown");
  let packetKey = null;
  try {
    const packet = stored.catalog instanceof PDFDict ? stored.catalog.get(name("Metadata")) : null;
    if (packet instanceof PDFRef) packetKey = refKey(packet);
  } catch {
    /* no catalog: no packet */
  }
  const plainText = (bytes) => PDFHexString.of(toHex(bytes));
  for (const [ref, object] of stored.context.enumerateIndirectObjects()) {
    const key = refKey(ref);
    let shown = object;
    const stream = isStream(object);
    let type = null;
    try {
      type = stream ? object.dict.lookup(name("Type")) : null;
    } catch {
      /* a /Type that leads nowhere */
    }
    // never encrypted, or nothing that can be read at all: as stored
    const asStored = key === encryptKey || object instanceof PDFInvalidObject || type === name("XRef");
    if (!asStored) {
      const owner = oneKey ? "*" : key;
      let text;
      if (inside.has(key)) text = plainText;
      else if (!access) text = masks(facts.strings) ? () => MASKED_TEXT : (bytes) => new StoredText(owner, bytes);
      else if (facts.strings === "none") text = plainText;
      else {
        text = (bytes) => {
          const plain = access.decryptString(ref.objectNumber, ref.generationNumber, bytes);
          return plain ? plainText(plain) : new StoredText(owner, bytes);
        };
      }
      // (a string with two readings: as it is written, under the key it stands under; nothing where strings are masked)
      const asWritten = !inside.has(key) && !access && masks(facts.strings) ? null : (value) => new StoredText(owner + " as written", writtenBytes(value));
      if (!stream) shown = shownValue(object, context, text, asWritten);
      else {
        const dict = shownValue(object.dict, context, text, asWritten);
        const data = object.getContents();
        const filters = filterNames(object.dict);
        const isPacket = key === packetKey;
        const saysMetadata = type === name("Metadata");
        if (!access) shown = masks(facts.streams) ? new ShownStream(dict, data, owner, undefined) : new ShownStream(dict, data, owner, null);
        else if (filters === null || filters.includes("Crypt") || (facts.attachmentsDiffer && type === name("EmbeddedFile"))) shown = new ShownStream(dict, data, owner, null);
        else if (facts.streams === "none" || (!facts.encryptMetadata && isPacket && saysMetadata)) shown = new ShownStream(dict, data, "*", (bytes) => bytes);
        else if (!facts.encryptMetadata && (isPacket || saysMetadata)) shown = new ShownStream(dict, data, owner, null);
        else shown = new ShownStream(dict, data, owner, (bytes) => access.decryptStream(ref.objectNumber, ref.generationNumber, bytes));
      }
    }
    context.assign(ref, shown);
  }
  return {
    context,
    get catalog() {
      return context.lookup(context.trailerInfo.Root);
    },
    /** The pages of the stored document (the same tree: decryption changes no reference), each with its node as shown. */
    getPages: () => stored.getPages().map((page) => ({ ref: page.ref, node: context.lookup(page.ref) }))
  };
}

// ------------------------------------------------------------------------------------------------
// both pictures of a file, or of its first bytes

/**
 * @param {Uint8Array} bytes   a file, or the part of one that a signature covers
 * @param {object | null} reading   readingOf(...) of the WHOLE file (null or encrypted: false: no encryption)
 * @param {object | null} [loaded]  the PDFDocument of `bytes` when the caller already loaded it without decryption
 * @returns {Promise<{ stored: object, values: object, undetermined: "encrypted" | null,
 *                     openContainer: ((objectNumber: number, generation: number, data: Uint8Array) => Uint8Array | null) | null }>}
 *   stored: PDFDocument; values: the same document, or a document-like of the values picture; undetermined:
 *   "encrypted" when the values are masked (the key is not known and values may be AES ciphertext): what two
 *   such pictures do not show as changed is not known to be unchanged; openContainer: how whoever reads the
 *   file itself opens an object stream (null: containers are stored as they are).
 * @throws when the library cannot read the bytes at all
 */
export async function loadPictures(bytes, reading = null, loaded = null) {
  if (!reading || !reading.encrypted) {
    const doc = loaded || await PDFDocument.load(bytes, READ_ONLY_LOAD_OPTIONS);
    return { stored: doc, values: doc, undetermined: null, openContainer: null };
  }
  if (!reading.access) {
    const doc = loaded || await PDFDocument.load(bytes, READ_ONLY_LOAD_OPTIONS);
    // RC4 without the key: the same value has the same bytes, so what is stored compares as it always did
    if (!reading.facts.aes) return { stored: doc, values: doc, undetermined: null, openContainer: null };
    return { stored: doc, values: shownPicture(doc, reading, new Set()), undetermined: "encrypted", openContainer: null };
  }
  const parser = new OpeningParser(bytes, reading.access);
  const doc = new PDFDocument(await parser.parseDocument(), true, false);
  return { stored: doc, values: shownPicture(doc, reading, parser.inside), undetermined: null, openContainer: reading.access.decryptStream };
}

/** Pictures of a document that was loaded by somebody else without decryption (a file without encryption). */
export const samePictures = (doc) => ({ stored: doc, values: doc, undetermined: null, openContainer: null });
