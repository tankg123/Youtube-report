// Byte-level PDF helpers for signature inspection: revisions, /ByteRange search, a small tokenizer for
// direct objects (enough for signature dictionaries), text-string and date decoding.
// Browser + Node, no dependency. It works on the raw file, independently of any cross-reference table, so it
// also finds signature dictionaries that the current revision no longer references, and it cannot be fooled
// by a parser that resolves objects differently than the signer saw them.

import { PdfEditorError } from "../errors.js";
import { fromHex, latin1Decode, utf16beDecode, utf16leDecode, utf8Decode } from "./bytes.js";

const WS = new Uint8Array(256);
for (const code of [0, 9, 10, 12, 13, 32]) WS[code] = 1;
const DELIMITER = new Uint8Array(256);
for (const char of "()<>[]{}/%") DELIMITER[char.charCodeAt(0)] = 1;
const isDigit = (code) => code >= 0x30 && code <= 0x39;

export const isPdfWhiteSpace = (code) => WS[code] === 1;

/** ASCII text -> bytes (search patterns, keywords). */
export const asciiBytes = (text) => Uint8Array.from(text, (char) => char.charCodeAt(0));

/** First offset >= from where `pattern` (Uint8Array) occurs before `to`, or -1. */
export function indexOfBytes(bytes, pattern, from = 0, to = bytes.length) {
  const first = pattern[0];
  const last = to - pattern.length;
  let i = from;
  while (i <= last) {
    i = bytes.indexOf(first, i);
    if (i < 0 || i > last) return -1;
    let j = 1;
    while (j < pattern.length && bytes[i + j] === pattern[j]) j++;
    if (j === pattern.length) return i;
    i++;
  }
  return -1;
}

/** Last offset <= from (and >= floor) where `pattern` occurs, or -1. */
export function lastIndexOfBytes(bytes, pattern, from = bytes.length - pattern.length, floor = 0) {
  const first = pattern[0];
  let i = Math.min(from, bytes.length - pattern.length);
  while (i >= floor) {
    i = bytes.lastIndexOf(first, i);
    if (i < floor) return -1;
    let j = 1;
    while (j < pattern.length && bytes[i + j] === pattern[j]) j++;
    if (j === pattern.length) return i;
    i--;
  }
  return -1;
}

/** True when `pattern` sits exactly at offset `at`. */
export function startsWithAt(bytes, pattern, at) {
  if (at < 0 || at + pattern.length > bytes.length) return false;
  for (let i = 0; i < pattern.length; i++) if (bytes[at + i] !== pattern[i]) return false;
  return true;
}

const P_EOF = asciiBytes("%%EOF");
const P_STARTXREF = asciiBytes("startxref");
const P_BYTERANGE = asciiBytes("/ByteRange");
const P_OBJ = asciiBytes("obj");
const P_ENCRYPT = asciiBytes("/Encrypt");
const P_XREF = asciiBytes("xref");

export function skipWhiteSpace(bytes, pos) {
  let p = pos;
  while (p < bytes.length && WS[bytes[p]]) p++;
  return p;
}

/** Unsigned decimal integer at `pos` (at most 16 digits) -> { value, end } or null. */
export function readUnsigned(bytes, pos) {
  let p = pos;
  let value = 0;
  let digits = 0;
  while (p < bytes.length && isDigit(bytes[p]) && digits < 16) {
    value = value * 10 + (bytes[p] - 0x30);
    p++;
    digits++;
  }
  return digits ? { value, end: p } : null;
}

/**
 * Revisions of the file = every "startxref <offset> %%EOF" whose offset points at a cross-reference
 * section ("xref" or the object of an xref stream). A linearized file has one extra entry near the top
 * (its first-page section, "startxref 0"), which is skipped.
 * -> [{ index, startxrefOffset, xrefOffset, eofOffset, end }]  (end = first byte after %%EOF and its EOL)
 */
export function scanRevisions(bytes) {
  const revisions = [];
  let from = 0;
  for (;;) {
    const at = indexOfBytes(bytes, P_STARTXREF, from);
    if (at < 0) break;
    from = at + P_STARTXREF.length;
    let p = skipWhiteSpace(bytes, from);
    const number = readUnsigned(bytes, p);
    if (!number) continue;
    p = skipWhiteSpace(bytes, number.end);
    if (!startsWithAt(bytes, P_EOF, p)) continue;
    const eofOffset = p;
    let end = p + P_EOF.length;
    if (bytes[end] === 13 && bytes[end + 1] === 10) end += 2;
    else if (bytes[end] === 13 || bytes[end] === 10) end += 1;
    // does the offset point at a cross-reference section?
    let looksLikeXref = false;
    if (number.value > 0 && number.value < bytes.length) {
      const target = skipWhiteSpace(bytes, number.value);
      if (startsWithAt(bytes, P_XREF, target)) looksLikeXref = true;
      else {
        const objectNumber = readUnsigned(bytes, target);
        if (objectNumber) {
          const generation = readUnsigned(bytes, skipWhiteSpace(bytes, objectNumber.end));
          if (generation) looksLikeXref = startsWithAt(bytes, P_OBJ, skipWhiteSpace(bytes, generation.end));
        }
      }
    }
    if (!looksLikeXref) continue;
    revisions.push({ index: revisions.length + 1, startxrefOffset: at, xrefOffset: number.value, eofOffset, end });
  }
  return revisions;
}

/**
 * Where the saved versions of a file end AS A VIEWER NEEDS THEM (fix round 6, NOTES M34.1): behind every
 * "startxref <offset>", with or without "%%EOF" behind it, and wherever the offset points. A viewer starts reading
 * at the last "startxref" of the file and asks for nothing else: a version that ends without "%%EOF", or whose offset
 * leads to no cross-reference section (the viewer then rebuilds the file object by object), is the file as it was
 * shown before whatever follows was appended. scanRevisions() above is narrower on purpose (what a signature may
 * end at); the comparison of revisions looks at every place this function names, so that what a version was found
 * to be is still said when something is appended behind it.
 * -> number[] in file order: the first byte behind "%%EOF" and its end of line where the marker follows the offset
 *    (the same place as scanRevisions().end), else the first byte behind the line of the offset
 */
export function scanVersionEnds(bytes) {
  const ends = [];
  let from = 0;
  for (;;) {
    const at = indexOfBytes(bytes, P_STARTXREF, from);
    if (at < 0) return ends;
    from = at + P_STARTXREF.length;
    const number = readUnsigned(bytes, skipWhiteSpace(bytes, from));
    if (!number) continue;
    const marker = skipWhiteSpace(bytes, number.end);
    let end = startsWithAt(bytes, P_EOF, marker) ? marker + P_EOF.length : number.end;
    if (bytes[end] === 13 && bytes[end + 1] === 10) end += 2;
    else if (bytes[end] === 13 || bytes[end] === 10) end += 1;
    ends.push(end);
  }
}

/** True when the file has an /Encrypt entry in a trailer (strings of the document are then encrypted). */
export function looksEncrypted(bytes) {
  // the trailer dictionaries live near "startxref"; a plain search is enough for a yes / no hint
  let from = 0;
  for (;;) {
    const at = indexOfBytes(bytes, P_ENCRYPT, from);
    if (at < 0) return false;
    const next = bytes[at + P_ENCRYPT.length];
    if (WS[next] || isDigit(next) || next === 0x3c) return true; // "/Encrypt 12 0 R" or "/Encrypt <<"
    from = at + 1;
  }
}

// ------------------------------------------------------------------------------------------------
// tokenizer for direct objects

const syntaxError = (reason, offset) => new PdfEditorError("SIGN_PDF_SYNTAX", { reason, offset }, { detail: `${reason} (at byte ${offset})` });

export const isPdfSyntaxError = (error) => Boolean(error) && error.code === "SIGN_PDF_SYNTAX";

function skipWhiteSpaceAndComments(bytes, pos) {
  let p = pos;
  for (;;) {
    while (p < bytes.length && WS[bytes[p]]) p++;
    if (bytes[p] !== 0x25) return p; // %
    while (p < bytes.length && bytes[p] !== 10 && bytes[p] !== 13) p++;
  }
}

function parseLiteralString(bytes, pos) {
  // pos is at "("
  const out = [];
  let depth = 1;
  let p = pos + 1;
  while (p < bytes.length) {
    const code = bytes[p];
    if (code === 0x5c) { // backslash
      const next = bytes[p + 1];
      p += 2;
      if (next === 0x6e) out.push(10);
      else if (next === 0x72) out.push(13);
      else if (next === 0x74) out.push(9);
      else if (next === 0x62) out.push(8);
      else if (next === 0x66) out.push(12);
      else if (next === 13) {
        if (bytes[p] === 10) p++; // line continuation
      } else if (next === 10) {
        /* line continuation */
      } else if (next >= 0x30 && next <= 0x37) {
        let value = next - 0x30;
        let count = 1;
        while (count < 3 && bytes[p] >= 0x30 && bytes[p] <= 0x37) {
          value = value * 8 + (bytes[p] - 0x30);
          p++;
          count++;
        }
        out.push(value & 0xff);
      } else if (next !== undefined) out.push(next);
      continue;
    }
    if (code === 0x28) depth++;
    else if (code === 0x29) {
      depth--;
      if (depth === 0) return { type: "string", hex: false, bytes: Uint8Array.from(out), start: pos, end: p + 1 };
    }
    out.push(code);
    p++;
  }
  throw syntaxError("unterminated-string", pos);
}

const isHexDigit = (code) => (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x46) || (code >= 0x61 && code <= 0x66);
const hexValue = (code) => (code <= 0x39 ? code - 0x30 : (code | 0x20) - 0x57);

// ------------------------------------------------------------------------------------------------
// ONE TOKEN, TWO READERS (fix round 6, NOTES M34.4)
//
// The comparison of ./revisionDiff.js judges what the PDF LIBRARY parsed; what a reader is shown is what the VIEWER
// (pdf.js) parsed. The two read some tokens differently, and then "the library reads the same object" says nothing
// about what the reader sees: an object can be written again, in a clean spelling, exactly as the library read it,
// and show something else. So this scanner knows BOTH readings of every token that has two:
//   - a NAME: pdf.js (Lexer.getName) decodes "#" and two hexadecimal digits once, and takes "#" with one digit or
//     none literally TOGETHER WITH THE CHARACTER BEHIND IT (so in "/X#1#6c" the second "#" starts no escape); the
//     library decodes every "#xx" of the token, and then once more for upper-case digits ("/X#2331" is "X#31" for
//     pdf.js and "X1" for the library);
//   - a NUMBER: the library takes Number(text), correctly rounded; pdf.js (Lexer.getNumber) adds digit by digit and
//     divides once at the end, ignores a minus sign in the middle, skips line ends behind a sign and takes two
//     minus signs for one. "3.00000000000000000000000" (23 zeros) is 3 for the library and 3.0000000000000004 for
//     pdf.js, which is no integer; and where pdf.js wants an integer (the flags of an annotation, a reference, a
//     count, a rotation) it then reads none.
// A token whose two readings differ IN A WAY THAT MATTERS makes its object one that says two things (conflict:
// true, like a key that a dictionary gives twice with two values): a name that is another name for the other
// reader, wherever it stands (as a key or as a value); a number where one reading is an integer and the other is
// not, where both are integers and differ, where one of them is no finite number, where pdf.js takes other bytes
// for the token, or where the two differ by more than one part in 10^9. Two long spellings of a real number that
// differ in the last bits only (a generator that prints 17 digits) are one number: no conflict.
// The text of a STRING has two readings as well (literalAsViewer, hexAsViewer, textAsViewer below); a string is
// compared as it is written everywhere but in the document information, whose rule asks for both readings itself.
// Each port is checked against pdf.js itself in tests/pdfSignTwoReaders.test.mjs.

const NAME_ESCAPE = /#([0-9A-Fa-f]{2})/g;
/** What pdf.js takes for the character behind the end of its data (String.fromCharCode(-1)). */
const BEYOND_END = String.fromCharCode(0xffff);
const charOfHex = (escape, digits) => String.fromCharCode(parseInt(digits, 16));

/**
 * The name the PDF LIBRARY knows a name by, from a name that was decoded ONCE. The library decodes the escapes of a
 * name twice: when it reads the name and again when it makes the name object, the second time for upper-case digits
 * only. So "/X#2331", which is "X#31" for every viewer, is "X1" for the library, and a dictionary with /X1 and
 * /X#2331 gives the library one key twice. Whoever compares what the library parsed with what a viewer follows must
 * know both names. (For a token as it is written: libraryNameOf.)
 */
export function nameAsLibrary(name) {
  return name.includes("#") ? name.replace(/#([0-9A-F]{2})/g, charOfHex) : name;
}

/** The name the PDF library makes of a name token: `raw` = the characters of the token behind its solidus, as written. */
export function libraryNameOf(raw) {
  return raw.includes("#") ? nameAsLibrary(raw.replace(NAME_ESCAPE, charOfHex)) : raw;
}

/**
 * The name pdf.js makes of the same token (a port of Lexer.getName of the pinned pdf.js). atEnd: nothing follows the
 * token in its data (pdf.js then adds the character it reads behind the end, U+FFFF, to an escape that is cut off).
 */
export function viewerNameOf(raw, atEnd = false) {
  if (!raw.includes("#")) return raw;
  const length = raw.length;
  let out = "";
  for (let i = 0; i < length; i++) {
    if (raw.charCodeAt(i) !== 0x23) {
      out += raw[i];
      continue;
    }
    if (i + 1 >= length) return `${out}#${atEnd ? BEYOND_END : ""}`;
    if (!isHexDigit(raw.charCodeAt(i + 1))) {
      out += `#${raw[i + 1]}`; // "#" and a character that is no digit: both as they are (the character may be a "#")
      i += 1;
    } else if (i + 2 >= length) return `${out}#${raw[i + 1]}${atEnd ? BEYOND_END : ""}`;
    else if (!isHexDigit(raw.charCodeAt(i + 2))) {
      out += `#${raw[i + 1]}${raw[i + 2]}`; // one digit: the three characters as they are
      i += 2;
    } else {
      out += String.fromCharCode(hexValue(raw.charCodeAt(i + 1)) * 16 + hexValue(raw.charCodeAt(i + 2)));
      i += 2;
    }
  }
  return out;
}

/** The text of a name object of the PDF library (PDFName.decodeText spreads the bytes over the stack: a long name throws). */
export const nameTextOf = (name) => latin1Decode(name.asBytes());

/**
 * A name as pdf.js reads it (value). A name that the library reads as ANOTHER name carries that one too (library)
 * and conflict: true: see the head of this section.
 * (Until fix round 5b "#" and one digit swallowed the character behind it; until round 6 the model of pdf.js was
 * "#xx or nothing", which is not how pdf.js reads "#" with fewer than two digits behind it.)
 */
function parseName(bytes, pos) {
  let p = pos + 1;
  let raw = "";
  let escaped = false;
  while (p < bytes.length && !WS[bytes[p]] && !DELIMITER[bytes[p]]) {
    if (bytes[p] === 0x23) escaped = true;
    raw += String.fromCharCode(bytes[p]);
    p++;
  }
  if (!escaped) return { type: "name", value: raw, start: pos, end: p };
  const value = viewerNameOf(raw, p >= bytes.length);
  const library = libraryNameOf(raw);
  return library === value ? { type: "name", value, start: pos, end: p } : { type: "name", value, library, conflict: true, start: pos, end: p };
}

/**
 * A number as pdf.js reads it from `pos` (a port of Lexer.getNumber of the pinned pdf.js).
 * -> { value, end } (end: the first byte pdf.js does not take; none: true where pdf.js finds no digit and answers 0),
 *    or null where pdf.js gives the object up ("Invalid number")
 */
export function viewerNumberAt(bytes, pos) {
  let p = pos;
  const at = () => (p < bytes.length ? bytes[p] : -1);
  let ch = at();
  let divideBy = 0;
  let sign = 1;
  if (ch === 0x2d) {
    sign = -1;
    p++;
    ch = at();
    if (ch === 0x2d) { // "--5" is -5
      p++;
      ch = at();
    }
  } else if (ch === 0x2b) {
    p++;
    ch = at();
  }
  while (ch === 0x0a || ch === 0x0d) { // line ends behind a sign are skipped
    p++;
    ch = at();
  }
  if (ch === 0x2e) {
    divideBy = 10;
    p++;
    ch = at();
  }
  if (ch < 0x30 || ch > 0x39) {
    // no digit: 0 in front of white space, "(", "<" and the end of the data; anything else is an error for pdf.js
    return ch === -1 || ch === 0x20 || ch === 0x09 || ch === 0x0d || ch === 0x0a || ch === 0x28 || ch === 0x3c ? { value: 0, end: p, none: true } : null;
  }
  let base = ch - 0x30;
  for (;;) {
    p++;
    ch = at();
    if (ch >= 0x30 && ch <= 0x39) {
      if (divideBy !== 0) divideBy *= 10;
      base = base * 10 + (ch - 0x30);
    } else if (ch === 0x2e) {
      if (divideBy !== 0) break; // a second point ends the number
      divideBy = 1;
    } else if (ch !== 0x2d) break; // (a minus sign in the middle is ignored)
  }
  if (divideBy !== 0) base /= divideBy;
  return { value: sign * base, end: p };
}

/** Are two readings of one number two numbers, in a way that matters (see the head of this section)? */
export function numbersDisagree(a, b) {
  // (no finite number is no number the two could agree on: the library refuses such a token, pdf.js reads Infinity)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return true;
  if (a === b) return false;
  // an integer against no integer, or two integers that differ
  if (Number.isInteger(a) || Number.isInteger(b)) return true;
  return Math.abs(a - b) > 1e-9 * Math.max(Math.abs(a), Math.abs(b));
}

/**
 * Does pdf.js read another number than the library from the token [start, end), whose value for the library is
 * `value` (Number(text))? Also true where pdf.js takes other bytes for the token, or reads no number at all.
 */
export function numberSaysTwoThings(bytes, start, end, value) {
  // Up to 15 characters with a finite value and no minus sign behind them: both readers work exactly (every digit
  // and every power of ten is exact below 2^53, one division rounds correctly) and stop at the same byte.
  if (end - start <= 15 && Number.isFinite(value) && bytes[end] !== 0x2d) return false;
  const seen = viewerNumberAt(bytes, start);
  return !seen || seen.none === true || seen.end !== end || numbersDisagree(value, seen.value);
}

/**
 * Does a scanned object (parseObject) hold a token that pdf.js and the library read in two ways: a name that is
 * another name, a number that is another number? (conflict says more: also a key given twice with two values,
 * which pdf.js and the library read alike, each keeping the last.)
 */
export function hasTwoReadings(node) {
  const open = [node];
  while (open.length) {
    const at = open.pop();
    if (!at || at.conflict !== true) continue; // (every token with two readings marks what holds it)
    if (at.type === "name" || at.type === "number" || at.type === "ref") return true;
    if (at.type === "array") open.push(...at.items);
    else if (at.type === "dict") {
      if (at.renamed) return true;
      open.push(...at.entries.values(), ...(at.others || []));
    }
  }
  return false;
}

// The text of a string as pdf.js reads it. A literal string: Lexer.getString keeps an octal escape above \377 as
// the character with that code (up to U+01FF; the library keeps its low byte), and drops "\" with CR LF behind it
// as one line continuation (the library drops the CR and keeps the LF). A hexadecimal string: characters that are
// no digits are skipped (the library reads them as part of a pair). Then stringToPDFString: UTF-16 with a byte
// order mark of either kind, UTF-8 with one, else PDFDocEncoding in pdf.js's table (not the library's), and what
// stands between two ESC characters (a language tag) left out.

/** The characters pdf.js reads from a literal string: `raw` = what stands between its parentheses, as written. */
export function literalAsViewer(raw) {
  const length = raw.length;
  let out = "";
  let depth = 1;
  let i = 0;
  while (i < length) {
    const code = raw.charCodeAt(i);
    if (code === 0x5c) {
      i++;
      if (i >= length) break;
      const next = raw.charCodeAt(i);
      if (next === 0x6e) out += "\n";
      else if (next === 0x72) out += "\r";
      else if (next === 0x74) out += "\t";
      else if (next === 0x62) out += "\b";
      else if (next === 0x66) out += "\f";
      else if (next >= 0x30 && next <= 0x37) {
        let value = next & 0x0f;
        for (let more = 0; more < 2 && i + 1 < length && raw.charCodeAt(i + 1) >= 0x30 && raw.charCodeAt(i + 1) <= 0x37; more++) {
          i++;
          value = (value << 3) + (raw.charCodeAt(i) & 0x0f);
        }
        out += String.fromCharCode(value);
      } else if (next === 0x0d) {
        if (i + 1 < length && raw.charCodeAt(i + 1) === 0x0a) i++;
      } else if (next !== 0x0a) out += raw[i]; // "\\", "\(", "\)" and every other character: itself
      i++;
      continue;
    }
    if (code === 0x28) depth++;
    else if (code === 0x29 && --depth === 0) break;
    out += raw[i];
    i++;
  }
  return out;
}

/** The characters pdf.js reads from a hexadecimal string: `raw` = what stands between "<" and ">", as written. */
export function hexAsViewer(raw) {
  let out = "";
  let first = -1;
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (!isHexDigit(code)) continue; // white space, and whatever else stands there
    if (first === -1) first = hexValue(code);
    else {
      out += String.fromCharCode(first * 16 + hexValue(code));
      first = -1;
    }
  }
  return first === -1 ? out : out + String.fromCharCode(first * 16);
}

// (pdf.js PDFStringTranslateTable: 0x18-0x1F and 0x80-0x9E, 0xA0; every other character is itself)
const VIEWER_TEXT_TABLE = new Uint16Array(512);
[0x2d8, 0x2c7, 0x2c6, 0x2d9, 0x2dd, 0x2db, 0x2da, 0x2dc].forEach((code, index) => {
  VIEWER_TEXT_TABLE[0x18 + index] = code;
});
[
  0x2022, 0x2020, 0x2021, 0x2026, 0x2014, 0x2013, 0x192, 0x2044, 0x2039, 0x203a, 0x2212, 0x2030, 0x201e, 0x201c, 0x201d, 0x2018,
  0x2019, 0x201a, 0x2122, 0xfb01, 0xfb02, 0x141, 0x152, 0x160, 0x178, 0x17d, 0x131, 0x142, 0x153, 0x161, 0x17e
].forEach((code, index) => {
  VIEWER_TEXT_TABLE[0x80 + index] = code;
});
VIEWER_TEXT_TABLE[0xa0] = 0x20ac;
const ESC_SPANS = new RegExp(`${String.fromCharCode(0x1b)}[^${String.fromCharCode(0x1b)}]*(?:${String.fromCharCode(0x1b)}|$)`, "g");

/** The text pdf.js shows for the characters of a string (a port of stringToPDFString of the pinned pdf.js). */
export function textAsViewer(chars) {
  let text = chars;
  const first = text.charCodeAt(0);
  if (first >= 0xef) {
    const second = text.charCodeAt(1);
    let encoding = null;
    if ((first === 0xfe && second === 0xff) || (first === 0xff && second === 0xfe)) {
      encoding = first === 0xfe ? "utf-16be" : "utf-16le";
      if (text.length % 2 === 1) text = text.slice(0, -1);
    } else if (first === 0xef && second === 0xbb && text.charCodeAt(2) === 0xbf) encoding = "utf-8";
    if (encoding) {
      try {
        const bytes = new Uint8Array(text.length);
        for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 0xff;
        const decoded = new TextDecoder(encoding, { fatal: true }).decode(bytes);
        return decoded.includes(String.fromCharCode(0x1b)) ? decoded.replace(ESC_SPANS, "") : decoded;
      } catch {
        /* not that encoding after all: read character by character, as pdf.js does */
      }
    }
  }
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x1b) {
      while (++i < text.length && text.charCodeAt(i) !== 0x1b) { /* a language tag: left out */ }
      continue;
    }
    const mapped = code < 512 ? VIEWER_TEXT_TABLE[code] : 0;
    out += mapped ? String.fromCharCode(mapped) : text[i];
  }
  return out;
}

/** True when the bytes [a, aEnd) and [b, bEnd) are the same. */
function sameBytes(bytes, a, aEnd, b, bEnd) {
  if (aEnd - a !== bEnd - b) return false;
  for (let i = 0; i < aEnd - a; i++) if (bytes[a + i] !== bytes[b + i]) return false;
  return true;
}

/**
 * Parses one direct object at `pos`.
 * -> { type: "dict" | "array" | "name" | "string" | "number" | "ref" | "bool" | "null", start, end, ... }
 *    dict: entries = Map(name -> node); string: bytes (decoded) and hex; the offsets are those of the token in
 *    the source (for /Contents: what the byte range is compared with). Throws SIGN_PDF_SYNTAX.
 *    A dictionary that gives a key twice WITH DIFFERENT VALUES says two things: readers disagree about which one
 *    counts (some keep the first, some the last). Such a dictionary, and everything that holds one, carries
 *    conflict: true; the values that entries does not keep are in others (so that nothing they refer to is lost).
 *    "Twice" is meant for ANY reader (fix round 5b): entries is keyed by the names as pdf.js reads them, and a key
 *    that is ANOTHER NAME for the PDF library (fix round 6: any such name, as a key or as a value; and a number
 *    that is another number for pdf.js) makes the object one that says two things as well: see ONE TOKEN, TWO
 *    READERS above. The dictionary then carries renamed: Map(key as pdf.js reads it -> key as the library reads it).
 */
export function parseObject(bytes, pos, depth = 0) {
  if (depth > 40) throw syntaxError("too-deep", pos);
  const p = skipWhiteSpaceAndComments(bytes, pos);
  const code = bytes[p];
  if (code === undefined) throw syntaxError("unexpected-end", p);
  if (code === 0x3c) { // <
    if (bytes[p + 1] === 0x3c) {
      const entries = new Map();
      const others = [];
      let renamed = null;
      let conflict = false;
      let q = p + 2;
      for (;;) {
        q = skipWhiteSpaceAndComments(bytes, q);
        if (bytes[q] === 0x3e && bytes[q + 1] === 0x3e) {
          if (!conflict) return { type: "dict", entries, start: p, end: q + 2 };
          return renamed ? { type: "dict", entries, start: p, end: q + 2, conflict, others, renamed } : { type: "dict", entries, start: p, end: q + 2, conflict, others };
        }
        if (bytes[q] !== 0x2f) throw syntaxError("bad-dictionary-key", q);
        const key = parseName(bytes, q);
        const value = parseObject(bytes, key.end, depth + 1);
        if (value.conflict) conflict = true;
        if (key.conflict) {
          // (the key is another key for the library: whichever reader is asked, the other one has another dictionary)
          conflict = true;
          if (!renamed) renamed = new Map();
          if (!renamed.has(key.value)) renamed.set(key.value, key.library);
        }
        if (!entries.has(key.value)) entries.set(key.value, value); // the first occurrence is the one this scanner reports
        else {
          others.push(value);
          const first = entries.get(key.value);
          if (!sameBytes(bytes, first.start, first.end, value.start, value.end)) conflict = true;
        }
        q = value.end;
      }
    }
    const close = bytes.indexOf(0x3e, p + 1);
    if (close < 0) throw syntaxError("unterminated-hex-string", p);
    return {
      type: "string",
      hex: true,
      start: p,
      end: close + 1,
      get bytes() {
        return fromHex(latin1Decode(bytes.subarray(p + 1, close)));
      }
    };
  }
  if (code === 0x5b) { // [
    const items = [];
    let conflict = false;
    let q = p + 1;
    for (;;) {
      q = skipWhiteSpaceAndComments(bytes, q);
      if (bytes[q] === 0x5d) return conflict ? { type: "array", items, start: p, end: q + 1, conflict } : { type: "array", items, start: p, end: q + 1 };
      const item = parseObject(bytes, q, depth + 1);
      if (item.conflict) conflict = true;
      items.push(item);
      q = item.end;
    }
  }
  if (code === 0x28) return parseLiteralString(bytes, p);
  if (code === 0x2f) return parseName(bytes, p);
  if (isDigit(code) || code === 0x2b || code === 0x2d || code === 0x2e) {
    let q = p;
    if (bytes[q] === 0x2b || bytes[q] === 0x2d) q++;
    while (q < bytes.length && (isDigit(bytes[q]) || bytes[q] === 0x2e)) q++;
    const text = latin1Decode(bytes.subarray(p, q));
    const value = Number(text);
    // (a number that pdf.js reads as another number: the object says two things; see ONE TOKEN, TWO READERS)
    const twice = numberSaysTwoThings(bytes, p, q, value);
    if (/^\d+$/.test(text)) {
      // "N G R" ?
      const g = skipWhiteSpace(bytes, q);
      const generation = readUnsigned(bytes, g);
      if (generation && g > q) {
        const r = skipWhiteSpace(bytes, generation.end);
        if (r > generation.end && bytes[r] === 0x52 && (r + 1 >= bytes.length || WS[bytes[r + 1]] || DELIMITER[bytes[r + 1]])) {
          return twice ? { type: "ref", num: value, gen: generation.value, start: p, end: r + 1, conflict: true } : { type: "ref", num: value, gen: generation.value, start: p, end: r + 1 };
        }
      }
    }
    return twice ? { type: "number", value, start: p, end: q, conflict: true } : { type: "number", value, start: p, end: q };
  }
  // A keyword is the WHOLE word up to white space or a delimiter (fix round 6): pdf.js reads "null15" as one word it
  // does not know, the library a null and then the number 15 (it never looks at what follows a keyword), so
  // "[ 16 0 R null15 0 R ]" is one reference for pdf.js and two for the library. A keyword with something glued to
  // it is no token this scanner reads: the object is then one nobody here speaks for.
  const word = latin1Decode(bytes.subarray(p, Math.min(bytes.length, p + 5)));
  const ends = (at) => at >= bytes.length || WS[bytes[at]] === 1 || DELIMITER[bytes[at]] === 1;
  if (word.startsWith("true") && ends(p + 4)) return { type: "bool", value: true, start: p, end: p + 4 };
  if (word.startsWith("false") && ends(p + 5)) return { type: "bool", value: false, start: p, end: p + 5 };
  if (word.startsWith("null") && ends(p + 4)) return { type: "null", start: p, end: p + 4 };
  throw syntaxError("unexpected-token", p);
}

/**
 * Every object number that the bytes [from, to) name in something shaped like a reference ("12 0 R"), wherever it
 * stands: inside objects the parser could not read, inside strings and streams too. A superset on purpose (it is
 * asked "could a lenient reader follow a reference to object n from here?"): comments between the tokens are
 * skipped, "R" may follow the generation directly, and a number may be written as lenient readers accept it
 * ("012", "12.0", "120e-1").
 * -> Set<number>
 */
export function looseReferenceNumbers(bytes, from = 0, to = bytes.length) {
  const out = new Set();
  const isNumeric = (code) => isDigit(code) || code === 0x2b || code === 0x2d || code === 0x2e || code === 0x65 || code === 0x45; // + - . e E
  let p = from;
  while (p < to) {
    if (!isDigit(bytes[p]) && bytes[p] !== 0x2e && bytes[p] !== 0x2b && bytes[p] !== 0x2d) {
      p++;
      continue;
    }
    let q = p;
    while (q < to && isNumeric(bytes[q]) && q - p < 40) q++;
    const first = Number(latin1Decode(bytes.subarray(p, q)));
    const gap = skipWhiteSpaceAndComments(bytes, q);
    if (Number.isInteger(first) && first >= 0 && gap > q && gap < to && isDigit(bytes[gap])) {
      const generation = readUnsigned(bytes, gap);
      const r = skipWhiteSpaceAndComments(bytes, generation.end);
      if (bytes[r] === 0x52 && (r + 1 >= bytes.length || WS[bytes[r + 1]] || DELIMITER[bytes[r + 1]])) out.add(first);
    }
    // (the next token may be the object number of a reference itself: "1 2 0 R")
    p = Math.max(q, p + 1);
  }
  return out;
}

/**
 * The indirect object header "N G obj" that encloses `offset` (searching backwards at most `maxBack`
 * bytes), or null when `offset` is not inside an object (trailer dictionary, xref area).
 * -> { num, gen, headerOffset, bodyOffset }
 */
export function enclosingObject(bytes, offset, maxBack = 4 * 1024 * 1024) {
  const floor = Math.max(0, offset - maxBack);
  let at = offset;
  for (;;) {
    at = lastIndexOfBytes(bytes, P_OBJ, at - 1, floor);
    if (at < 0) return null;
    // "endobj" before our offset: we are between objects
    if (at >= 3 && bytes[at - 3] === 0x65 && bytes[at - 2] === 0x6e && bytes[at - 1] === 0x64) return null;
    // must be followed by a non-regular character and preceded by "N G "
    const after = bytes[at + 3];
    if (after !== undefined && !WS[after] && !DELIMITER[after]) continue;
    let p = at - 1;
    if (!WS[bytes[p]]) continue;
    while (p >= 0 && WS[bytes[p]]) p--;
    const genEnd = p + 1;
    while (p >= 0 && isDigit(bytes[p])) p--;
    const genStart = p + 1;
    if (genStart === genEnd || !WS[bytes[p]]) continue;
    while (p >= 0 && WS[bytes[p]]) p--;
    const numEnd = p + 1;
    while (p >= 0 && isDigit(bytes[p])) p--;
    const numStart = p + 1;
    if (numStart === numEnd) continue;
    return {
      num: Number(latin1Decode(bytes.subarray(numStart, numEnd))),
      gen: Number(latin1Decode(bytes.subarray(genStart, genEnd))),
      headerOffset: numStart,
      bodyOffset: at + 3
    };
  }
}

/**
 * Latest definition of object `num gen` found by scanning for its header (works only for objects that are
 * not inside an object stream). -> parsed node or null. At most `maxAttempts` definitions are tried.
 */
export function findObjectByScan(bytes, num, gen = 0, maxAttempts = 16) {
  const header = asciiBytes(`${num} ${gen} obj`);
  let at = bytes.length;
  for (let attempt = 0; attempt < maxAttempts;) {
    at = lastIndexOfBytes(bytes, header, at - 1);
    if (at < 0) return null;
    const before = at === 0 ? 10 : bytes[at - 1];
    // a digit before would make it a different object number; "%%EOF12 0 obj" is legitimate
    if (isDigit(before)) continue;
    attempt++;
    try {
      return parseObject(bytes, at + header.length);
    } catch {
      /* a damaged definition: try the one before */
    }
  }
  return null;
}

/**
 * Every "/ByteRange [ ... ]" in the raw bytes.
 * -> [{ keyOffset, values: number[], arrayStart, arrayEnd }]
 */
export function scanByteRanges(bytes) {
  const found = [];
  let from = 0;
  for (;;) {
    const at = indexOfBytes(bytes, P_BYTERANGE, from);
    if (at < 0) break;
    from = at + P_BYTERANGE.length;
    let p = skipWhiteSpace(bytes, from);
    if (bytes[p] !== 0x5b) continue;
    const arrayStart = p;
    p++;
    const values = [];
    let ok = true;
    for (;;) {
      p = skipWhiteSpace(bytes, p);
      if (bytes[p] === 0x5d) {
        p++;
        break;
      }
      const number = readUnsigned(bytes, p);
      if (!number || values.length > 64) {
        ok = false;
        break;
      }
      values.push(number.value);
      p = number.end;
    }
    if (!ok || values.length < 2 || values.length % 2) continue;
    found.push({ keyOffset: at, values, arrayStart, arrayEnd: p });
  }
  return found;
}

// ------------------------------------------------------------------------------------------------
// text strings and dates

// PDFDocEncoding differs from Latin-1 in 0x18-0x1F and 0x80-0xAD (ISO 32000-1 annex D.2)
const PDF_DOC_ENCODING = {
  0x18: 0x02d8, 0x19: 0x02c7, 0x1a: 0x02c6, 0x1b: 0x02d9, 0x1c: 0x02dd, 0x1d: 0x02db, 0x1e: 0x02da, 0x1f: 0x02dc,
  0x80: 0x2022, 0x81: 0x2020, 0x82: 0x2021, 0x83: 0x2026, 0x84: 0x2014, 0x85: 0x2013, 0x86: 0x0192, 0x87: 0x2044,
  0x88: 0x2039, 0x89: 0x203a, 0x8a: 0x2212, 0x8b: 0x2030, 0x8c: 0x201e, 0x8d: 0x201c, 0x8e: 0x201d, 0x8f: 0x2018,
  0x90: 0x2019, 0x91: 0x201a, 0x92: 0x2122, 0x93: 0xfb01, 0x94: 0xfb02, 0x95: 0x0141, 0x96: 0x0152, 0x97: 0x0160,
  0x98: 0x0178, 0x99: 0x017d, 0x9a: 0x0131, 0x9b: 0x0142, 0x9c: 0x0153, 0x9d: 0x0161, 0x9e: 0x017e, 0xa0: 0x20ac
};

/** PDF text string (ISO 32000-1 7.9.2.2) -> JS string: UTF-16BE / UTF-16LE / UTF-8 with BOM, else PDFDocEncoding. */
export function decodeTextString(bytes) {
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return utf16beDecode(bytes.subarray(2));
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return utf16leDecode(bytes.subarray(2));
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return utf8Decode(bytes.subarray(3));
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(PDF_DOC_ENCODING[bytes[i]] || bytes[i]);
  return out;
}

/**
 * PDF date "D:YYYYMMDDHHmmSSOHH'mm'" -> { date: Date | null, text, hasTimeZone }.
 * Missing fields default as the standard says; a missing zone is read as UTC and flagged.
 */
export function parsePdfDate(text) {
  const match = /^\s*(?:D:)?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?\s*([Zz+-])?(\d{2})?'?(\d{2})?'?/.exec(text || "");
  if (!match) return { date: null, text, hasTimeZone: false };
  const [, year, month = "01", day = "01", hour = "00", minute = "00", second = "00", sign, zoneHours = "00", zoneMinutes = "00"] = match;
  let time = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second));
  if (sign === "+" || sign === "-") time -= (sign === "-" ? -1 : 1) * (Number(zoneHours) * 60 + Number(zoneMinutes)) * 60000;
  const date = new Date(time);
  return { date: Number.isNaN(date.getTime()) ? null : date, text, hasTimeZone: Boolean(sign) };
}
