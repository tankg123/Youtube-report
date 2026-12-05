// Cross-reference data written AFTER a signature, checked against the object-by-object comparison of
// ./revisionDiff.js. Browser + Node.
//
// Why: the PDF library reads every object in file order ("the last definition wins") and ignores the
// cross-reference sections; a viewer does the opposite. A revision appended after a signature can therefore
// change what a viewer shows without adding or changing a single object:
//   - an entry that marks an object of the signed document as free (a page's content stream disappears);
//   - an entry that points an object number at OTHER bytes of the signed part (an older or a hidden
//     definition), or at one of two definitions in the appended part;
//   - a chain of sections that no longer reaches a revision of the signed document (/Prev missing or
//     pointing at an older section, a last startxref that points back): its objects drop out;
//   - a trailer that names another catalog, or switches encryption on or off.
// The audit builds the two pictures a viewer has (every object number -> where its definition is), one for
// the signed document and one for the file as it is now, and compares them: an object may only keep its
// place, or be defined anew after the signed part, and in that case the old and the new definition must be
// the two the comparison looked at. Whatever it cannot confirm is reported as a change that is not allowed:
// nothing is passed on a guess.
//
// Two objects that the library READS as the same are not always the same for a viewer (fix round 4b). The library
// decides where the data of a stream ends by scanning for "endstream" when /Length is an object of its own (and a
// viewer by resolving that /Length), and of a key that a dictionary gives twice it keeps the last (other readers
// the first). A definition written after the signed part with the same dictionary and the same bytes up to a
// decoy "endstream" compares equal and shows other content. So every definition a viewer resolves that was
// written after the signed part, and the signed definition it replaces, must be one that every reader reads the
// same way: a stream whose /Length (resolved) ends where the scan ends, and no dictionary that says two things
// under one key. Anything else is "defined in two ways" (SIGN_CHANGE_XREF, reason "ambiguous").
//
// The same question for the signed document itself (signedPicture): the comparison judges some changes by what
// ELSE uses an object in the signed document, as the library parsed it. That picture is the one a viewer has only
// where the definition the signed cross-reference data names is the one the library kept (the party that prepares
// a document can hide a second definition behind the end of the file, or write an object the library cannot read
// and a viewer can). signedPicture() confirms that, object by object, for whoever asks.
//
// TWO PARSERS, ONE OBJECT (fix round 5b). Everything below reads an object twice: the scanner of ./pdfScan.js says
// where it ends, whether a dictionary in it gives a key twice with two values, and what else it refers to; the
// PDF library builds the object from those bytes, so that it compares with what the library read from the file.
// That is sound only while both read the same object, and they do not always: the library decodes the escapes of
// a name twice ("/X1" and "/X#2331" are ONE key for it and two for a viewer, so the walks followed only the value
// the library kept, and an XObject a page draws for pdf.js counted as validation data), and "1.2.3" is one token
// for the scanner and two numbers for the library. So: a key that is given twice for ANY reader is a key given
// twice (pdfScan.js); and an object the two parsers read differently in any other way is no object anybody here
// speaks for (sameReading: readObjectAt answers null, the walks give up, the audit says "defined in two ways").
//
// AND THE THIRD READER IS THE ONE THAT COUNTS (fix round 6, NOTES M34.4): LIBRARY-EQUAL IS NOT VIEWER-EQUAL. The
// rule "a later definition with the same content records nothing" compares two definitions as the library reads
// them, and pdf.js reads some tokens another way: a number in a long spelling ("/F 3.000...0" with 23 zeros is 3
// for the library and no integer for pdf.js), a name that is another name for the library (as a key or as a
// value), a name whose escape is cut short. An object can then be written again "unchanged", in a clean spelling,
// and show something else. The scanner knows both readings of every such token (./pdfScan.js ONE TOKEN, TWO
// READERS) and marks the object like one that gives a key twice (conflict): a signed definition with such a token
// is not plain, a later one is "defined in two ways", and neither is ever "the same" on the library's word alone.
//
// ENCRYPTED FILES (fix round 5, NOTES M28). Everything here reads the FILE: the objects it is given are the ones as
// stored (ciphertext strings and stream data), what it reads from the bytes itself is as stored too, and the two
// are compared as stored. One thing cannot be read as stored by anybody: the objects inside an encrypted object
// stream. The caller that knows the key passes options.openContainer, which decrypts the data of a container;
// the objects in it are then what they are for every reader (they are not encrypted one by one). Without it an
// encrypted container gives no objects, and what refers to it is "defined in two ways" or cannot be confirmed.
// And the KEY a viewer derives is a part of what it reads: for the handlers whose key is made from the first
// /ID of the trailer (revisions 2 to 4), a later trailer with another first /ID is a change of the encryption.

import { pdfLib } from "../lib.js";
import { findLastStartXref, readXrefSectionAt } from "./pdfRaw.js";
import { asciiBytes, indexOfBytes, looseReferenceNumbers, nameTextOf, parseObject as scanDirectObject, readUnsigned, skipWhiteSpace, startsWithAt } from "./pdfScan.js";

const KW_OBJ = asciiBytes("obj");
const KW_XREF = asciiBytes("xref");
const KW_TRAILER = asciiBytes("trailer");
const KW_STREAM = asciiBytes("stream");
const KW_ENDSTREAM = asciiBytes("endstream");

const FREE = 0;
const IN_USE = 1;
const COMPRESSED = 2;

// a hostile file must not keep the page busy: beyond these the answer is "unreadable"
const MAX_SECTIONS = 4096;
const MAX_ENTRIES = 1000000; // entries looked at per picture (ISO 32000 allows 8 388 607 objects; real files stay far below)
const MAX_ITEMS = 64; // findings reported (the first ones)

const name = (text) => pdfLib.PDFName.of(text);
const numberOf = (value) => (value instanceof pdfLib.PDFNumber ? value.asNumber() : null);
const numbersOf = (value) => (value instanceof pdfLib.PDFArray ? value.asArray().map(numberOf) : null);
const isStream = (object) => Boolean(object && object.dict && typeof object.getContents === "function");

/** /DecodeParms of the (last) filter, when it is a dictionary. */
function decodeParms(dict) {
  const parms = dict.get(name("DecodeParms"));
  if (parms instanceof pdfLib.PDFDict) return parms;
  if (parms instanceof pdfLib.PDFArray) {
    for (let i = parms.size() - 1; i >= 0; i--) if (parms.get(i) instanceof pdfLib.PDFDict) return parms.get(i);
  }
  return null;
}

/** Undoes the row predictor of a decoded stream (the library inflates, but leaves the prediction in place). */
function undoPredictor(data, parms) {
  const setting = (key, fallback) => {
    const value = parms ? numberOf(parms.get(name(key))) : null;
    return value === null ? fallback : value;
  };
  const predictor = setting("Predictor", 1);
  if (predictor === 1) return data;
  const colors = setting("Colors", 1);
  const bits = setting("BitsPerComponent", 8);
  const pixel = Math.max(1, Math.ceil((colors * bits) / 8));
  const rowLength = Math.ceil((setting("Columns", 1) * colors * bits) / 8);
  if (!(rowLength > 0) || rowLength > 65536) throw new Error("predictor");
  if (predictor === 2) {
    if (bits !== 8) throw new Error("predictor");
    const out = Uint8Array.from(data);
    for (let row = 0; row + rowLength <= out.length; row += rowLength) {
      for (let i = pixel; i < rowLength; i++) out[row + i] = (out[row + i] + out[row + i - pixel]) & 255;
    }
    return out;
  }
  if (predictor < 10 || predictor > 15) throw new Error("predictor");
  // PNG filters: every row starts with the number of its filter
  const stride = rowLength + 1;
  const rows = Math.floor(data.length / stride);
  const out = new Uint8Array(rows * rowLength);
  for (let row = 0; row < rows; row++) {
    const filter = data[row * stride];
    const source = row * stride + 1;
    const target = row * rowLength;
    for (let i = 0; i < rowLength; i++) {
      const left = i >= pixel ? out[target + i - pixel] : 0;
      const up = row > 0 ? out[target - rowLength + i] : 0;
      const upLeft = row > 0 && i >= pixel ? out[target - rowLength + i - pixel] : 0;
      let predicted;
      if (filter === 0) predicted = 0;
      else if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) {
        const estimate = left + up - upLeft;
        const byLeft = Math.abs(estimate - left);
        const byUp = Math.abs(estimate - up);
        const byUpLeft = Math.abs(estimate - upLeft);
        predicted = byLeft <= byUp && byLeft <= byUpLeft ? left : (byUp <= byUpLeft ? up : upLeft);
      } else throw new Error("predictor");
      out[target + i] = (data[source + i] + predicted) & 255;
    }
  }
  return out;
}

/**
 * Calls visit(number, type, a, b) for every entry of the cross-reference section at `offset`:
 *   FREE        b = generation
 *   IN_USE      a = byte offset, b = generation
 *   COMPRESSED  a = number of the object stream, b = index in it
 * An entry type a cross-reference stream may not use counts as FREE (ISO 32000: "a reference to the null
 * object"). -> { dict, prev: number | null, xrefStm: number | null, conflict: boolean }. conflict: the dictionary
 * of the section (the trailer) gives a key twice with different values, or cannot be read by the scanner: readers
 * may take another /Root, /Prev ... than the library does. Throws when the section cannot be read.
 */
function visitSection(bytes, offset, visit) {
  const section = readXrefSectionAt(bytes, offset);
  const dict = section.dict;
  const facts = { dict, prev: numberOf(dict.get(name("Prev"))), xrefStm: null, conflict: true };
  try {
    // where the dictionary of the section starts: behind "trailer", or behind "N G obj"
    let at = skipWhiteSpace(bytes, offset);
    if (section.type === "table") at = indexOfBytes(bytes, KW_TRAILER, at) + KW_TRAILER.length;
    else at = indexOfBytes(bytes, KW_OBJ, at) + KW_OBJ.length;
    const node = scanDirectObject(bytes, at);
    // (two values under one key, or a dictionary the scanner and the library read differently: not one reading)
    facts.conflict = node.conflict === true || !sameReading(node, dict);
  } catch {
    /* not readable by the scanner: stays a conflict */
  }
  if (section.type === "table") {
    facts.xrefStm = numberOf(dict.get(name("XRefStm")));
    let p = skipWhiteSpace(bytes, skipWhiteSpace(bytes, offset) + KW_XREF.length);
    while (!startsWithAt(bytes, KW_TRAILER, p)) {
      const first = readUnsigned(bytes, p);
      const count = first && readUnsigned(bytes, skipWhiteSpace(bytes, first.end));
      if (!count) throw new Error("subsection");
      p = skipWhiteSpace(bytes, count.end);
      for (let i = 0; i < count.value; i++) {
        const a = readUnsigned(bytes, p);
        const b = a && readUnsigned(bytes, skipWhiteSpace(bytes, a.end));
        const keyword = b ? skipWhiteSpace(bytes, b.end) : -1;
        if (!b || (bytes[keyword] !== 0x6e && bytes[keyword] !== 0x66)) throw new Error("entry"); // n | f
        visit(first.value + i, bytes[keyword] === 0x6e ? IN_USE : FREE, a.value, b.value);
        p = skipWhiteSpace(bytes, keyword + 1);
      }
    }
    return facts;
  }

  if (!isStream(section.stream)) throw new Error("stream");
  const widths = numbersOf(dict.get(name("W")));
  if (!widths || widths.length < 3 || widths.some((width) => !Number.isInteger(width) || width < 0 || width > 8)) throw new Error("widths");
  const index = numbersOf(dict.get(name("Index"))) || [0, numberOf(dict.get(name("Size")))];
  if (index.length % 2 || index.some((value) => !Number.isInteger(value) || value < 0)) throw new Error("index");
  const data = undoPredictor(pdfLib.decodePDFRawStream(section.stream).decode(), decodeParms(dict));
  const [typeWidth, firstWidth, secondWidth] = widths;
  const rowLength = typeWidth + firstWidth + secondWidth;
  if (!rowLength) throw new Error("widths");
  let at = 0;
  const field = (width, fallback) => {
    if (!width) return fallback;
    let value = 0;
    for (let i = 0; i < width; i++) value = value * 256 + data[at++];
    return value;
  };
  for (let s = 0; s < index.length; s += 2) {
    for (let i = 0; i < index[s + 1]; i++) {
      if (at + rowLength > data.length) throw new Error("rows");
      const type = field(typeWidth, IN_USE);
      const a = field(firstWidth, 0);
      const b = field(secondWidth, 0);
      visit(index[s] + i, type === IN_USE || type === COMPRESSED ? type : FREE, a, b);
    }
  }
  return facts;
}

/**
 * The picture a viewer has when it follows the cross-reference sections from `head`: for every object number
 * the entry of the newest section that mentions it (in a hybrid file the cross-reference stream of a section
 * supplies what its table lists as free or not at all). A section that cannot be read ends the chain, as it
 * does in a viewer (a tool that writes "/Prev 0" exists); when the FIRST one cannot be read, or the file asks
 * for more entries than MAX_ENTRIES, there is no picture (null).
 * -> { entries: Map<number, { type, a, b }>, trailer: PDFDict of the newest section, sections: Set<offset>,
 *      structure: Set<"12 0">, conflicts: Set<offset> } | null
 *    structure: the objects the cross-reference data itself is made of (the sections that are streams, and the
 *    object streams that an entry of any section names as a container); conflicts: the sections whose dictionary
 *    says two things under one key (see visitSection)
 */
function xrefView(bytes, head) {
  const entries = new Map();
  const seen = new Set();
  const structure = new Set();
  const conflicts = new Set();
  /** A section that is a stream is an object: "N G obj" at its offset. */
  const noteStream = (at) => {
    const number = readUnsigned(bytes, skipWhiteSpace(bytes, at));
    const generation = number && readUnsigned(bytes, skipWhiteSpace(bytes, number.end));
    if (generation && startsWithAt(bytes, KW_OBJ, skipWhiteSpace(bytes, generation.end))) structure.add(`${number.value} ${generation.value}`);
  };
  let trailer = null;
  let visits = 0;
  let offset = head;
  while (offset !== null && !seen.has(offset) && seen.size < MAX_SECTIONS) {
    seen.add(offset);
    const local = new Map();
    const collect = (hidden) => (number, type, a, b) => {
      if (++visits > MAX_ENTRIES) throw new RangeError("entries");
      if (type === COMPRESSED) structure.add(`${a} 0`);
      if (entries.has(number)) return;
      const known = local.get(number);
      if (!known || (hidden && known.type === FREE && type !== FREE)) local.set(number, { type, a, b });
    };
    let section;
    try {
      section = visitSection(bytes, offset, collect(false));
      noteStream(offset);
      if (section.conflict) conflicts.add(offset);
      if (section.xrefStm !== null) {
        if (visitSection(bytes, section.xrefStm, collect(true)).conflict) conflicts.add(section.xrefStm);
        noteStream(section.xrefStm);
      }
    } catch (error) {
      if (error instanceof RangeError || !trailer) return null;
      break; // an older section that cannot be read: what only it defined is gone for a viewer too
    }
    for (const [number, entry] of local) entries.set(number, entry);
    if (!trailer) trailer = section.dict;
    offset = section.prev;
  }
  return { entries, trailer, sections: seen, structure, conflicts };
}

/**
 * Where the data of a stream ends, decided as the PDF library decides it: at /Length when "endstream" follows
 * there, else before the "endstream" that closes it (a "stream" keyword inside the data opens another level,
 * and one end-of-line before "endstream" is not data). Plain searches, so that a stream without a usable /Length
 * costs a scan at memory speed and not the library's byte-by-byte search.
 * -> { end, keyword: where the closing "endstream" stands } | null (no end)
 */
function streamDataEnd(bytes, dataStart, lengthNode) {
  if (lengthNode && lengthNode.type === "number" && Number.isInteger(lengthNode.value) && lengthNode.value >= 0) {
    const end = dataStart + lengthNode.value;
    const keyword = skipWhiteSpace(bytes, end);
    if (end <= bytes.length && startsWithAt(bytes, KW_ENDSTREAM, keyword)) return { end, keyword };
  }
  let nesting = 1;
  let from = dataStart;
  for (;;) {
    const at = indexOfBytes(bytes, KW_STREAM, from);
    if (at < 0) return null;
    const closes = at - 3 >= from && bytes[at - 3] === 0x65 && bytes[at - 2] === 0x6e && bytes[at - 1] === 0x64; // "end"
    if (!closes) nesting++;
    else if (--nesting === 0) {
      const keyword = at - 3;
      if (keyword - 2 >= from && bytes[keyword - 2] === 13 && bytes[keyword - 1] === 10) return { end: keyword - 2, keyword };
      if (keyword - 1 >= from && (bytes[keyword - 1] === 13 || bytes[keyword - 1] === 10)) return { end: keyword - 1, keyword };
      return { end: keyword, keyword };
    }
    from = at + KW_STREAM.length;
  }
}

/**
 * Does every reader take the same bytes as the data of a stream? The library scanned to an "endstream"; a viewer
 * reads /Length bytes (resolved through `lengthOf` when it is an object of its own). Both agree when that many
 * bytes end where the scan found the keyword (white space between them is no data).
 * stream: { dataStart, keyword, length: the /Length entry as the scanner read it }
 */
function extentAgreed(bytes, stream, lengthOf) {
  const node = stream.length;
  let value = null;
  if (node && node.type === "number") value = node.value;
  else if (node && node.type === "ref") value = lengthOf(`${node.num} ${node.gen}`);
  if (!Number.isInteger(value) || value < 0) return false;
  const end = stream.dataStart + value;
  return end <= bytes.length && skipWhiteSpace(bytes, end) === stream.keyword;
}

/** The /Length an object of its own gives in a picture of the document ("12 0" -> the number, or null). */
const lengthIn = (objects) => (key) => numberOf(objects.get(key));

/** Every reference a scanned object holds, also inside the values a dictionary gives a second time: ["12 0", ...]. */
function referencesIn(node) {
  const out = [];
  const open = [node];
  while (open.length) {
    const at = open.pop();
    if (!at) continue;
    if (at.type === "ref") out.push(`${at.num} ${at.gen}`);
    else if (at.type === "array") for (const item of at.items) open.push(item);
    else if (at.type === "dict") {
      for (const value of at.entries.values()) open.push(value);
      if (at.others) for (const value of at.others) open.push(value);
    }
  }
  return out;
}

/**
 * Do the scanner and the PDF library read THE SAME OBJECT from the same bytes (fix round 5b)? Everything here takes
 * from the scanner where an object ends, whether a dictionary says two things under one key and what else it refers
 * to, and from the library the object itself. That is sound only while the two agree, so it is asked, not assumed:
 * the same kind of value at every place, the same keys and names (as the library names them: the scanner keeps
 * that name next to the one pdf.js reads, ./pdfScan.js), the same references and numbers (as the library reads
 * them: a number that pdf.js reads another way is flagged by the scanner, not here). (Of a key that is given twice
 * the library keeps one value and the scanner flags the dictionary: those values are not compared. The text of a
 * string is not compared either: a string is compared as it is written wherever two definitions are compared.)
 */
function sameReading(node, object) {
  const { PDFArray, PDFBool, PDFDict, PDFHexString, PDFName, PDFNull, PDFNumber, PDFRef, PDFString } = pdfLib;
  const open = [[node, object]];
  while (open.length) {
    const [scanned, built] = open.pop();
    if (scanned.type === "ref") {
      if (!(built instanceof PDFRef) || built.objectNumber !== scanned.num || built.generationNumber !== scanned.gen) return false;
    } else if (scanned.type === "dict") {
      if (!(built instanceof PDFDict)) return false;
      const kept = new Map(built.entries().map(([key, value]) => [nameTextOf(key), value]));
      // (the scanner keys a dictionary by the names as pdf.js reads them, and knows which of them the library reads
      // as another name: fix round 6)
      const asLibrary = (key) => (scanned.renamed && scanned.renamed.has(key) ? scanned.renamed.get(key) : key);
      const times = new Map();
      for (const key of scanned.entries.keys()) times.set(asLibrary(key), (times.get(asLibrary(key)) || 0) + 1);
      if (times.size !== kept.size) return false;
      const repeated = Boolean(scanned.others && scanned.others.length);
      for (const [key, value] of scanned.entries) {
        const known = asLibrary(key);
        if (!kept.has(known)) return false;
        if (!repeated && times.get(known) === 1) open.push([value, kept.get(known)]);
      }
    } else if (scanned.type === "array") {
      if (!(built instanceof PDFArray) || built.size() !== scanned.items.length) return false;
      for (let i = 0; i < scanned.items.length; i++) open.push([scanned.items[i], built.get(i)]);
    } else if (scanned.type === "name") {
      if (!(built instanceof PDFName) || nameTextOf(built) !== (scanned.library === undefined ? scanned.value : scanned.library)) return false;
    } else if (scanned.type === "number") {
      if (!(built instanceof PDFNumber) || built.asNumber() !== scanned.value) return false;
    } else if (scanned.type === "string") {
      if (!(built instanceof PDFString) && !(built instanceof PDFHexString)) return false;
    } else if (scanned.type === "bool") {
      if (built !== (scanned.value ? PDFBool.True : PDFBool.False)) return false;
    } else if (scanned.type !== "null" || built !== PDFNull) return false;
  }
  return true;
}

/** The object the library builds from the bytes the scanner took for one object; null when the two read them differently. */
function builtAsScanned(bytes, node) {
  const parser = pdfLib.PDFObjectParser.forBytes(bytes.subarray(node.start, node.end), pdfLib.PDFContext.create());
  const object = parser.parseObject();
  // (the library must have taken all of the bytes for the object: "1.2.3" is one token here and two numbers there)
  parser.skipWhitespaceAndComments();
  return parser.bytes.done() && sameReading(node, object) ? object : null;
}

/**
 * The object a viewer finds at `offset` when it expects "number generation obj" there, or null.
 * The extent of the object is found with the tokenizer of ./pdfScan.js, the object itself is built by the PDF
 * library from exactly those bytes (so that it compares equal with what the library read from the file).
 * `work` = { used, budget } in bytes looked at: a hostile file could ask for a long search once per entry;
 * beyond the budget the audit stops ("unreadable").
 * `facts` (optional) receives what the bytes say beyond the object the library builds from them:
 *   node      the object as the scanner read it (conflict: a dictionary in it gives a key twice with different values)
 *   stream    { dataStart, keyword, length } of a stream, for extentAgreed()
 */
function readObjectAt(bytes, offset, number, generation, work, facts = null) {
  if (!Number.isInteger(offset) || offset < 0 || offset >= bytes.length) return null;
  const n = readUnsigned(bytes, skipWhiteSpace(bytes, offset));
  const g = n && readUnsigned(bytes, skipWhiteSpace(bytes, n.end));
  const keyword = g ? skipWhiteSpace(bytes, g.end) : -1;
  if (!g || n.value !== number || g.value !== generation || !startsWithAt(bytes, KW_OBJ, keyword)) return null;
  if (work.used > work.budget) throw new Error("budget");
  try {
    const node = scanDirectObject(bytes, keyword + KW_OBJ.length);
    work.used += node.end - offset;
    if (facts) facts.node = node;
    // (an object the scanner and the library read differently is none anybody here can speak for: null)
    if (node.type !== "dict") return builtAsScanned(bytes, node);
    let p = skipWhiteSpace(bytes, node.end);
    if (!startsWithAt(bytes, KW_STREAM, p)) return builtAsScanned(bytes, node);
    // "stream" + ( SP CR LF | CR LF | CR | LF | nothing ), in the order the library tries them
    p += KW_STREAM.length;
    if (bytes[p] === 32 && bytes[p + 1] === 13 && bytes[p + 2] === 10) p += 3;
    else if (bytes[p] === 13 && bytes[p + 1] === 10) p += 2;
    else if (bytes[p] === 13 || bytes[p] === 10) p += 1;
    const data = streamDataEnd(bytes, p, node.entries.get("Length"));
    work.used += data ? data.end - p : bytes.length - p;
    if (!data) return null;
    if (facts) facts.stream = { dataStart: p, keyword: data.keyword, length: node.entries.get("Length") || null };
    const dict = builtAsScanned(bytes, node);
    return dict instanceof pdfLib.PDFDict ? pdfLib.PDFRawStream.of(dict, bytes.subarray(p, data.end)) : null;
  } catch {
    return null;
  }
}

/**
 * The objects inside the object stream `streamNumber` found at `offset`: Map<number, PDFObject>, or null.
 * null also for a container that readers do not all read the same way: one whose data ends elsewhere for a viewer
 * that resolves /Length (`lengthOf`), one that lists an object number twice, or one in which an object is a
 * dictionary that gives a key twice with different values (the library keeps one of them without a word).
 */
async function objectsInStream(bytes, offset, streamNumber, work, lengthOf, open = null) {
  const facts = {};
  let container = readObjectAt(bytes, offset, streamNumber, 0, work, facts);
  if (!isStream(container) || container.dict.get(name("Type")) !== name("ObjStm")) return null;
  if (facts.node.conflict || !extentAgreed(bytes, facts.stream, lengthOf)) return null;
  if (open) {
    // an encrypted file: the data of the container is ciphertext (null: it cannot be decrypted, so nobody reads it)
    const data = open(streamNumber, 0, container.getContents());
    if (!data) return null;
    container = pdfLib.PDFRawStream.of(container.dict, data);
  }
  try {
    await pdfLib.PDFObjectStreamParser.forStream(container).parseIntoContext();
    // the same objects as the scanner reads them: the pairs "number offset", then each object at /First + offset
    const data = pdfLib.decodePDFRawStream(container).decode();
    work.used += data.length;
    const count = numberOf(container.dict.get(name("N")));
    const first = numberOf(container.dict.get(name("First")));
    if (!Number.isInteger(count) || !Number.isInteger(first) || count < 0 || first < 0) return null;
    const numbers = new Set();
    let p = 0;
    for (let i = 0; i < count; i++) {
      const number = readUnsigned(data, skipWhiteSpace(data, p));
      const at = number && readUnsigned(data, skipWhiteSpace(data, number.end));
      if (!at || numbers.has(number.value)) return null;
      numbers.add(number.value);
      p = at.end;
      const node = scanDirectObject(data, first + at.value);
      const built = container.dict.context.lookup(pdfLib.PDFRef.of(number.value, 0));
      if (node.conflict || !built || !sameReading(node, built)) return null;
    }
  } catch {
    return null;
  }
  const objects = new Map();
  for (const [ref, object] of container.dict.context.enumerateIndirectObjects()) objects.set(ref.objectNumber, object);
  return objects;
}

/**
 * @param {Uint8Array} bytes             the whole file
 * @param {number} signedEnd             end of the signed range
 * @param {Map<string, object>} before   objects of the signed prefix as the comparison saw them ("12 0" -> object)
 * @param {Map<string, object>} after    objects of the whole file as the comparison saw them
 * @param {(a: object, b: object) => boolean} sameObject
 * @param {{ openContainer?: Function | null, firstIdMatters?: boolean }} [options]
 *        openContainer(objectNumber, generation, data) -> Uint8Array | null: decrypts the data of an object stream of
 *        an encrypted file; firstIdMatters: the key of the file is derived from the first /ID of the trailer;
 *        blind: the file is encrypted and its key is NOT known: an object stream that cannot be read then proves
 *        nothing about the objects in it (the answer says undetermined: true instead of "defined in two ways")
 * @returns {Promise<{ items: { code: string, params: object, allowed: false }[], defined: string[], structure: string[],
 *                     info: { before: object | null, after: object | null } | null }>}
 *          items: SIGN_CHANGE_XREF { reason, object } | SIGN_CHANGE_OBJECT_REMOVED { object } |
 *          SIGN_CHANGE_CATALOG_REPLACED (at most MAX_ITEMS); defined: objects ("12 0") that did not exist for a
 *          viewer of the signed document and do now; structure: objects that are cross-reference data in use
 *          (a section written as a stream, a container of compressed objects), not parts of the document;
 *          info: the /Info entry of the trailer a viewer uses for the signed document and for the file as it is
 *          now (null: no cross-reference data was written after the signed part, or it could not be read);
 *          undetermined: true when `blind` kept a definition inside an object stream from being compared
 */
export async function auditLaterXref(bytes, signedEnd, before, after, sameObject, options = {}) {
  const open = typeof options.openContainer === "function" ? options.openContainer : null;
  const items = [];
  const result = { items, defined: [], structure: [], info: null, undetermined: false };
  const blind = options.blind === true;
  const push = (code, params) => {
    if (items.length < MAX_ITEMS) items.push({ code, params, allowed: false });
  };
  const flag = (reason, object = null) => push("SIGN_CHANGE_XREF", { reason, object });

  let last;
  try {
    last = findLastStartXref(bytes);
  } catch {
    return result; // no startxref anywhere: a viewer rebuilds such a file object by object, as the comparison does
  }
  if (last.keywordOffset < signedEnd) return result; // loose bytes after the signed part, no cross-reference data
  const prefix = bytes.subarray(0, signedEnd);
  let signedHead;
  try {
    signedHead = findLastStartXref(prefix).xrefOffset;
  } catch {
    flag("unreadable");
    return result;
  }
  if (last.xrefOffset === signedHead) return result; // a repeated "startxref" that points at the signed revision itself

  // 1. the two pictures: what a viewer resolved in the signed document, and what it resolves now
  const now = xrefView(bytes, last.xrefOffset);
  const then = xrefView(prefix, signedHead);
  const rootOf = (dict) => (dict.get(name("Root")) instanceof pdfLib.PDFRef ? dict.get(name("Root")).toString() : null);
  const encryptionOf = (dict) => {
    const entry = dict.get(name("Encrypt"));
    if (!entry) return null;
    // (the first /ID as bytes: a writer may spell the same identifier as a literal or as a hexadecimal string)
    const id = dict.get(name("ID"));
    const first = options.firstIdMatters && id instanceof pdfLib.PDFArray && id.size() > 0 && typeof id.get(0).asBytes === "function" ? Array.from(id.get(0).asBytes()).join(",") : "";
    return `${entry.toString()} ${first}`;
  };
  if (!now || !then || !rootOf(now.trailer)) {
    flag("unreadable");
    return result;
  }
  result.structure = [...now.structure];
  // the document information a viewer reads is the one its newest trailer names (a parser in file order takes the
  // last trailer of the file, which a second trailer behind the used one can turn into another)
  result.info = { before: then.trailer.get(name("Info")) || null, after: now.trailer.get(name("Info")) || null };
  if (rootOf(now.trailer) !== rootOf(then.trailer)) push("SIGN_CHANGE_CATALOG_REPLACED", {});
  if (encryptionOf(now.trailer) !== encryptionOf(then.trailer)) flag("encryption");
  // a trailer written after the signed part, or the one of the signed document that it takes the place of, that
  // gives a key twice with different values: a reader that keeps the other /Root or /Prev has another document
  if ([...now.conflicts].some((offset) => offset >= signedEnd) || then.conflicts.has(signedHead)) flag("ambiguous");

  // 2. object by object. An entry for bytes of the signed part is harmless only when it says what the signed
  //    revision said (a later section may repeat the whole table); an object that the signed picture had and
  //    the present one lacks is gone (a free entry, or a chain that no longer reaches its section).
  const keyOf = (number, entry) => `${number} ${entry.type === IN_USE ? entry.b : 0}`;
  const isNewContainer = (streamNumber) => {
    const container = now.entries.get(streamNumber);
    return Boolean(container && container.type === IN_USE && container.a >= signedEnd);
  };
  const redefined = [];
  const lost = []; // [code, params] of objects that are gone or re-pointed
  for (const [number, entry] of now.entries) {
    if (number === 0) continue;
    const was = then.entries.get(number) || null;
    const existed = Boolean(was && was.type !== FREE);
    if (entry.type === FREE) {
      if (existed) lost.push(["SIGN_CHANGE_OBJECT_REMOVED", { object: keyOf(number, was) }]);
      continue;
    }
    const pointsBack = entry.type === IN_USE ? entry.a < signedEnd : !isNewContainer(entry.a);
    if (pointsBack) {
      if (!was || was.type !== entry.type || was.a !== entry.a || was.b !== entry.b) lost.push(["SIGN_CHANGE_XREF", { reason: "redirected", object: keyOf(number, entry) }]);
      continue;
    }
    redefined.push({ number, entry, was: existed ? was : null });
  }
  for (const [number, was] of then.entries) {
    if (number !== 0 && was.type !== FREE && !now.entries.has(number)) lost.push(["SIGN_CHANGE_OBJECT_REMOVED", { object: keyOf(number, was) }]);
  }
  if (lost.length && !now.sections.has(signedHead)) {
    // the sections after the signature do not lead to the signed revision any more (no /Prev, a /Prev or a
    // last startxref into an older revision): one finding instead of one per object
    flag("chain");
    return result;
  }
  for (const [code, params] of lost) push(code, params);

  // 3. objects defined anew after the signed part: both definitions a viewer sees must be the compared ones
  const work = { used: 0, budget: Math.max(64 * 1024 * 1024, 8 * bytes.length) };
  const cache = new Map();
  const inStream = async (source, tag, streamOffset, streamNumber, number) => {
    const key = `${tag} ${streamOffset}`;
    if (!cache.has(key)) cache.set(key, await objectsInStream(source, streamOffset, streamNumber, work, lengthIn(tag === "after" ? after : before), open));
    const objects = cache.get(key);
    return (objects && objects.get(number)) || null;
  };
  /** A definition that every reader reads the same way: no key with two values, a stream that ends where its /Length says. */
  const plain = (source, facts, objects) => !(facts.node && facts.node.conflict) && (!facts.stream || extentAgreed(source, facts.stream, lengthIn(objects)));
  try {
    for (const { number, entry, was } of redefined) {
      const key = keyOf(number, entry);
      const facts = {};
      const shown = entry.type === IN_USE
        ? readObjectAt(bytes, entry.a, number, entry.b, work, facts)
        : await inStream(bytes, "after", now.entries.get(entry.a).a, entry.a, number);
      // (without the key of an encrypted file nobody here can read a container: not known, not "two ways")
      if (!shown && blind && entry.type === COMPRESSED) {
        result.undetermined = true;
        continue;
      }
      // (a definition that readers read in two ways is no definition the comparison can speak for)
      if (!shown || !plain(bytes, facts, after)) {
        flag("ambiguous", key);
        continue;
      }
      const type = isStream(shown) ? shown.dict.get(name("Type")) : null;
      if ((type === name("XRef") || type === name("ObjStm")) && !was && !before.has(key)) {
        result.defined.push(key); // the section itself, a new container: no part of the document
        continue;
      }
      const compared = after.get(key);
      if (!compared || !sameObject(shown, compared)) {
        flag("ambiguous", key);
        continue;
      }
      if (!was) {
        // the signed part may hold a definition that its own cross-reference data did not use
        if (before.has(key)) flag("ambiguous", key);
        else result.defined.push(key);
        continue;
      }
      const wasKey = keyOf(number, was);
      if (wasKey !== key) {
        // the number now belongs to another generation: references to the old one find nothing
        push("SIGN_CHANGE_OBJECT_REMOVED", { object: wasKey });
        continue;
      }
      let base = null;
      const baseFacts = {};
      if (was.type === IN_USE) base = readObjectAt(prefix, was.a, number, was.b, work, baseFacts);
      else {
        const container = then.entries.get(was.a);
        if (container && container.type === IN_USE) base = await inStream(prefix, "before", container.a, was.a, number);
      }
      if (!base && blind && was.type === COMPRESSED) {
        result.undetermined = true;
        continue;
      }
      const comparedBase = before.get(key);
      if (!base || !comparedBase || !sameObject(base, comparedBase) || !plain(prefix, baseFacts, before)) flag("ambiguous", key);
    }
  } catch {
    flag("unreadable"); // more work than a document of this size can honestly ask for
  }
  return result;
}

/**
 * What a VIEWER resolves for an object number, read from the bytes alone: the cross-reference data from the last
 * "startxref" on, and the object at the offset it names. No picture of the PDF library is asked, so this answers
 * also for a file the library refuses as a whole (fix round 5b: the key of an encrypted file is a fact of the file).
 * @param {Uint8Array} bytes
 * @returns {((objectNumber: number) => { key: string, object: object, plain: boolean } | null) | null}
 *   null: the file has no cross-reference data that can be read. The function answers null for an object a viewer
 *   does not have (free, not listed), that cannot be read at its offset, or that stands inside an object stream
 *   (nobody opens a container of an encrypted file before the key is known). key: "12 0"; plain: the definition has
 *   one reading for every reader (no dictionary in it gives a key twice with two values; a stream is plain only
 *   with a /Length written in it that ends where its data ends).
 */
export function viewerObjects(bytes) {
  let view = null;
  try {
    view = xrefView(bytes, findLastStartXref(bytes).xrefOffset);
  } catch {
    return null;
  }
  if (!view) return null;
  const work = { used: 0, budget: Math.max(64 * 1024 * 1024, 8 * bytes.length) };
  const answers = new Map();
  return (number) => {
    if (!answers.has(number)) {
      let answer = null;
      const entry = view.entries.get(number);
      if (entry && entry.type === IN_USE) {
        const facts = {};
        let object = null;
        try {
          object = readObjectAt(bytes, entry.a, number, entry.b, work, facts);
        } catch {
          /* more work than a file of this size can honestly ask for */
        }
        if (object) answer = { key: `${number} ${entry.b}`, object, plain: !(facts.node && facts.node.conflict) && (!facts.stream || extentAgreed(bytes, facts.stream, () => null)) };
      }
      answers.set(number, answer);
    }
    return answers.get(number);
  };
}

/**
 * The picture a viewer has of the SIGNED document, to confirm what the library kept of it (see the head of this
 * file). Nothing is read before somebody asks, and every object is read at most once.
 *
 * @param {Uint8Array} prefix            the signed part of the file
 * @param {Map<string, object>} before   its objects as the library parsed them ("12 0" -> object)
 * @param {(a: object, b: object) => boolean} sameObject
 * @param {{ openContainer?: Function | null }} [options]  as for auditLaterXref
 * @returns {{ trailer: object, confirm: (objectNumber: number) => Promise<{ ok: boolean, more: string[], key: string | null, plain: boolean }>,
 *             shadowed: (blind?: boolean) => Promise<{ numbers: Set<number>, complete: boolean }> } | null}
 *   null: the signed part has no cross-reference data that can be read, so nothing can be confirmed
 *   shadowed(): the object numbers that the signed document names where the library's objects do not show it: in a
 *     dictionary that gives a key twice with two values for some reader (the library keeps one of them; ./pdfScan.js).
 *     A viewer may follow those references, so an object supplied for one of them later is a change of the document.
 *     complete: false when not every object a viewer has could be scanned (the caller then takes every token of the
 *     signed part that is shaped like a reference). blind: the file is encrypted and its key is not known.
 *   trailer: the trailer dictionary a viewer uses for the signed document
 *   confirm(n): ok when the definition a viewer resolves for object n is the object the library kept, and one that
 *     every reader reads the same way. An object a viewer does not have at all (free, or not listed) is ok: whatever
 *     the library kept under that number, a viewer follows nothing there. more: references ("12 0") the bytes of the
 *     object hold that the library's object does not show (the other value of a key that a dictionary gives twice).
 *     key: the object ("12 0") a viewer has under that number (null: none). plain: that definition has ONE reading
 *     for every reader: no dictionary in it gives a key twice with two values, and its stream data (if it is a
 *     stream) ends where its /Length says (fix round 5, NOTES M26: asked for the XMP packet)
 */
// One inspection asks for the picture of every signed part of the same file (one per signature), and they share
// most of their objects: what was read at an offset is kept per file, with where its bytes end, and used again
// for every part of the file that holds all of those bytes.
const READ_AT = new WeakMap(); // ArrayBuffer -> Map<"offset number generation", { object, conflict, more, end }>

export function signedPicture(prefix, before, sameObject, options = {}) {
  const open = typeof options.openContainer === "function" ? options.openContainer : null;
  let read = READ_AT.get(prefix.buffer);
  if (!read) {
    read = new Map();
    READ_AT.set(prefix.buffer, read);
  }
  /** The object a viewer finds at an in-use entry, read once per file: { object, more } | null. */
  const readOnce = (number, entry, work) => {
    const id = `${prefix.byteOffset} ${entry.a} ${number} ${entry.b}`;
    const known = read.get(id);
    if (known && known.end <= prefix.length) return known;
    const facts = {};
    const used = work.used;
    const object = readObjectAt(prefix, entry.a, number, entry.b, work, facts);
    if (!object) return null;
    const conflict = Boolean(facts.node && facts.node.conflict);
    // (the bytes looked at end no later than this: the work counted for the object, from where it starts)
    // (conflict and stream: what decides whether every reader reads the definition the same way; the /Length of a
    // stream may be an object of its own, which the part of the file that is asked about may or may not hold)
    const found = { object, more: conflict ? referencesIn(facts.node) : [], conflict, stream: facts.stream || null, end: entry.a + (work.used - used) + 64 };
    read.set(id, found);
    return found;
  };
  /** The objects of a container of compressed objects, read once per file like any object (null is asked again). */
  const containerOnce = async (streamNumber, offset, work) => {
    const id = `${prefix.byteOffset} container ${offset} ${streamNumber}`;
    const known = read.get(id);
    if (known && known.end <= prefix.length) return known.objects;
    const used = work.used;
    const objects = await objectsInStream(prefix, offset, streamNumber, work, lengthIn(before), open);
    if (objects) read.set(id, { objects, end: offset + (work.used - used) + 64 });
    return objects;
  };
  let then = null;
  try {
    then = xrefView(prefix, findLastStartXref(prefix).xrefOffset);
  } catch {
    return null;
  }
  if (!then) return null;
  const work = { used: 0, budget: Math.max(64 * 1024 * 1024, 8 * prefix.length) };
  const containers = new Map();
  const answers = new Map();
  const no = { ok: false, more: [], key: null, plain: false };
  const look = async (number) => {
    const entry = then.entries.get(number);
    if (!entry || entry.type === FREE) return { ok: true, more: [], key: null, plain: false };
    if (entry.type === IN_USE) {
      const shown = readOnce(number, entry, work);
      const kept = before.get(`${number} ${entry.b}`);
      if (!shown || !kept || !sameObject(shown.object, kept)) return no;
      // one reading for every reader: no key with two values, and a stream that ends where its /Length says
      const plain = !shown.conflict && (!shown.stream || extentAgreed(prefix, shown.stream, lengthIn(before)));
      return { ok: true, more: shown.more, key: `${number} ${entry.b}`, plain };
    }
    const container = then.entries.get(entry.a);
    if (!container || container.type !== IN_USE) return no;
    if (!containers.has(entry.a)) containers.set(entry.a, await containerOnce(entry.a, container.a, work));
    const objects = containers.get(entry.a);
    const shown = objects ? objects.get(number) : null;
    const kept = before.get(`${number} 0`);
    // (a container that readers do not all read the same way gives no objects at all: see objectsInStream)
    return shown && kept && sameObject(shown, kept) ? { ok: true, more: [], key: `${number} 0`, plain: true } : no;
  };
  const confirm = async (number) => {
    if (!answers.has(number)) {
      let answer = no;
      try {
        answer = await look(number);
      } catch {
        /* more work than a document of this size can honestly ask for: not confirmed */
      }
      answers.set(number, answer);
    }
    return answers.get(number);
  };
  let shadow = null;
  /** See the description of the result above (fix round 5b). Every object a viewer has is scanned once, without building it. */
  const shadowed = async (blind = false) => {
    if (shadow) return shadow;
    shadow = { numbers: new Set(), complete: true };
    const note = (key) => shadow.numbers.add(Number(key.slice(0, key.indexOf(" "))));
    const containersToAsk = new Set();
    for (const [number, entry] of then.entries) {
      if (entry.type === COMPRESSED) containersToAsk.add(entry.a);
      if (entry.type !== IN_USE || number === 0) continue;
      const id = `${prefix.byteOffset} scan ${entry.a} ${number} ${entry.b}`;
      let known = read.get(id);
      if (!known || known.end > prefix.length) {
        known = null;
        if (work.used <= work.budget) {
          try {
            const n = readUnsigned(prefix, skipWhiteSpace(prefix, entry.a));
            const g = n && readUnsigned(prefix, skipWhiteSpace(prefix, n.end));
            const keyword = g ? skipWhiteSpace(prefix, g.end) : -1;
            // (an entry that leads to no such object: a viewer has nothing there, and nothing is followed)
            if (!g || n.value !== number || g.value !== entry.b || !startsWithAt(prefix, KW_OBJ, keyword)) known = { more: [], end: entry.a };
            else {
              const node = scanDirectObject(prefix, keyword + KW_OBJ.length);
              work.used += node.end - entry.a;
              known = { more: node.conflict ? referencesIn(node) : [], end: node.end };
            }
            read.set(id, known);
          } catch {
            /* an object the scanner cannot read: what a viewer follows from it is not known */
          }
        }
      }
      if (!known) shadow.complete = false;
      else known.more.forEach(note);
    }
    for (const streamNumber of containersToAsk) {
      const container = then.entries.get(streamNumber);
      if (!container || container.type !== IN_USE) continue;
      if (!containers.has(streamNumber)) containers.set(streamNumber, await containerOnce(streamNumber, container.a, work).catch(() => null));
      // (a container that gives its objects holds no dictionary that says two things: see objectsInStream)
      if (containers.get(streamNumber)) continue;
      // (without the key of an encrypted file nobody here can open a container: that is said elsewhere)
      if (blind) continue;
      // ... one that does not: every token in it that is shaped like a reference counts as one somebody may follow
      try {
        let stream = readObjectAt(prefix, container.a, streamNumber, 0, work);
        if (stream && open) {
          const data = open(streamNumber, 0, stream.getContents());
          stream = data ? pdfLib.PDFRawStream.of(stream.dict, data) : null;
        }
        if (!isStream(stream)) shadow.complete = false;
        else for (const number of looseReferenceNumbers(pdfLib.decodePDFRawStream(stream).decode())) shadow.numbers.add(number);
      } catch {
        shadow.complete = false;
      }
    }
    return shadow;
  };
  return { trailer: then.trailer, confirm, shadowed };
}
