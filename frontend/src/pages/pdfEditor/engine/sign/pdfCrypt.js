// The standard security handler of PDF, for READING ONLY: the key of an encrypted file from a password, and what
// a string or a stream of an object says once it is decrypted. Browser + Node, no dependency.
//
// Why here (fix round 5, NOTES M28): the comparison of what was signed with what a file is now compares VALUES as
// a reader is shown them. In an encrypted file a value is stored as ciphertext, and AES writes a new random
// initialisation vector whenever a value is written again, so two stored strings with other bytes may say the
// same. The PDF library decrypts only a whole document at once, and blindly: also what no reader decrypts (the
// /Contents of a signature, a cross-reference stream), and bytes that are no ciphertext at all, which it turns
// into an empty string or passes on without their padding. This module decrypts ONE value and says when it
// cannot: a value that is no well-formed ciphertext has no reading that every viewer shares (some show it as
// stored, some show nothing), so it is never "decrypted" on a guess (./pictures.js keeps such a value as stored).
//
//   describeEncryption(dict)                  what the encryption dictionary says, without any key
//   openEncryption(dict, firstId, passwords)  the access to the file, or null when no password opens it
//
// Supported: the standard handler with RC4 (V 1, 2: revisions 2 and 3), crypt filters /V2 and /AESV2 (V 4,
// revision 4) and /AESV3 (V 5: revision 6 of ISO 32000-2 and the revision 5 of Adobe's extension level 3).
// Anything else (a public-key handler, a crypt filter of another method) has no access: the caller then treats
// the file as one whose key is not known. Nothing here keeps a password; the file key lives in the closure of
// the access object and is as public as the password that opens the file.
//
// The hash functions MD5 and RC4 exist here only because old encryption needs them; neither protects anything.

import { pdfLib } from "../lib.js";
import { digestSync } from "./hashSync.js";
import { nameTextOf } from "./pdfScan.js";

// ------------------------------------------------------------------------------------------------
// MD5 (RFC 1321)

const MD5_SHIFTS = Uint8Array.of(7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21);
const MD5_SINES = Int32Array.from({ length: 64 }, (_, index) => Math.floor(Math.abs(Math.sin(index + 1)) * 4294967296) | 0);

/** MD5 of `bytes` -> Uint8Array(16). */
export function md5(bytes) {
  const total = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(total);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(total - 8, (bytes.length * 8) >>> 0, true);
  view.setUint32(total - 4, Math.floor(bytes.length / 0x20000000), true);
  let a0 = 0x67452301;
  let b0 = 0xefcdab89 | 0;
  let c0 = 0x98badcfe | 0;
  let d0 = 0x10325476;
  const words = new Int32Array(16);
  for (let offset = 0; offset < total; offset += 64) {
    for (let i = 0; i < 16; i++) words[i] = view.getInt32(offset + 4 * i, true);
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;
    for (let i = 0; i < 64; i++) {
      let f;
      let g;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      f = (f + a + MD5_SINES[i] + words[g]) | 0;
      a = d;
      d = c;
      c = b;
      b = (b + ((f << MD5_SHIFTS[i]) | (f >>> (32 - MD5_SHIFTS[i])))) | 0;
    }
    a0 = (a0 + a) | 0;
    b0 = (b0 + b) | 0;
    c0 = (c0 + c) | 0;
    d0 = (d0 + d) | 0;
  }
  const out = new Uint8Array(16);
  const result = new DataView(out.buffer);
  result.setInt32(0, a0, true);
  result.setInt32(4, b0, true);
  result.setInt32(8, c0, true);
  result.setInt32(12, d0, true);
  return out;
}

// ------------------------------------------------------------------------------------------------
// RC4

/** RC4: the same function encrypts and decrypts. */
export function rc4(key, data) {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i++) s[i] = i;
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255;
    const swap = s[i];
    s[i] = s[j];
    s[j] = swap;
  }
  const out = new Uint8Array(data.length);
  for (let n = 0, i = 0, j = 0; n < data.length; n++) {
    i = (i + 1) & 255;
    j = (j + s[i]) & 255;
    const swap = s[i];
    s[i] = s[j];
    s[j] = swap;
    out[n] = data[n] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
}

// ------------------------------------------------------------------------------------------------
// AES (FIPS 197), both directions, keys of 128 and 256 bits; CBC

const SBOX = new Uint8Array(256);
const INVERSE_SBOX = new Uint8Array(256);
const MUL2 = new Uint8Array(256);
const MUL3 = new Uint8Array(256);
const MUL9 = new Uint8Array(256);
const MUL11 = new Uint8Array(256);
const MUL13 = new Uint8Array(256);
const MUL14 = new Uint8Array(256);
const xtime = (value) => ((value << 1) ^ (value & 0x80 ? 0x1b : 0)) & 255;
(() => {
  const rotate = (value, count) => ((value << count) | (value >> (8 - count))) & 255;
  let p = 1;
  let q = 1;
  do {
    p = (p ^ (p << 1) ^ (p & 0x80 ? 0x1b : 0)) & 255; // p * 3
    q = (q ^ (q << 1)) & 255; // q / 3
    q = (q ^ (q << 2)) & 255;
    q = (q ^ (q << 4)) & 255;
    if (q & 0x80) q ^= 0x09;
    SBOX[p] = q ^ rotate(q, 1) ^ rotate(q, 2) ^ rotate(q, 3) ^ rotate(q, 4) ^ 0x63;
  } while (p !== 1);
  SBOX[0] = 0x63;
  for (let i = 0; i < 256; i++) {
    INVERSE_SBOX[SBOX[i]] = i;
    const x2 = xtime(i);
    const x4 = xtime(x2);
    const x8 = xtime(x4);
    MUL2[i] = x2;
    MUL3[i] = x2 ^ i;
    MUL9[i] = x8 ^ i;
    MUL11[i] = x8 ^ x2 ^ i;
    MUL13[i] = x8 ^ x4 ^ i;
    MUL14[i] = x8 ^ x4 ^ x2;
  }
})();

/** The round keys of a key of 16 or 32 bytes: { w, rounds }. */
function expandKey(key) {
  const nk = key.length / 4;
  if (nk !== 4 && nk !== 8) throw new RangeError("pdfCrypt: an AES key of 16 or 32 bytes is expected");
  const rounds = nk + 6;
  const w = new Uint8Array(16 * (rounds + 1));
  w.set(key);
  let constant = 1;
  for (let i = nk; i < 4 * (rounds + 1); i++) {
    let t0 = w[4 * i - 4];
    let t1 = w[4 * i - 3];
    let t2 = w[4 * i - 2];
    let t3 = w[4 * i - 1];
    if (i % nk === 0) {
      const first = t0;
      t0 = SBOX[t1] ^ constant;
      t1 = SBOX[t2];
      t2 = SBOX[t3];
      t3 = SBOX[first];
      constant = xtime(constant);
    } else if (nk > 6 && i % nk === 4) {
      t0 = SBOX[t0];
      t1 = SBOX[t1];
      t2 = SBOX[t2];
      t3 = SBOX[t3];
    }
    w[4 * i] = w[4 * (i - nk)] ^ t0;
    w[4 * i + 1] = w[4 * (i - nk) + 1] ^ t1;
    w[4 * i + 2] = w[4 * (i - nk) + 2] ^ t2;
    w[4 * i + 3] = w[4 * (i - nk) + 3] ^ t3;
  }
  return { w, rounds };
}

/** One block: out[outAt .. outAt + 16) = E(in[at .. at + 16)). `s` and `t` are 16 bytes of scratch space. */
function encryptBlock({ w, rounds }, input, at, out, outAt, s, t) {
  for (let i = 0; i < 16; i++) s[i] = input[at + i] ^ w[i];
  for (let round = 1; round <= rounds; round++) {
    // SubBytes and ShiftRows: row r moves r columns to the left
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) t[4 * c + r] = SBOX[s[4 * ((c + r) & 3) + r]];
    const k = 16 * round;
    if (round === rounds) {
      for (let i = 0; i < 16; i++) s[i] = t[i] ^ w[k + i];
    } else {
      for (let c = 0; c < 16; c += 4) {
        const a0 = t[c];
        const a1 = t[c + 1];
        const a2 = t[c + 2];
        const a3 = t[c + 3];
        s[c] = MUL2[a0] ^ MUL3[a1] ^ a2 ^ a3 ^ w[k + c];
        s[c + 1] = a0 ^ MUL2[a1] ^ MUL3[a2] ^ a3 ^ w[k + c + 1];
        s[c + 2] = a0 ^ a1 ^ MUL2[a2] ^ MUL3[a3] ^ w[k + c + 2];
        s[c + 3] = MUL3[a0] ^ a1 ^ a2 ^ MUL2[a3] ^ w[k + c + 3];
      }
    }
  }
  for (let i = 0; i < 16; i++) out[outAt + i] = s[i];
}

/** One block: out[outAt .. outAt + 16) = D(in[at .. at + 16)). */
function decryptBlock({ w, rounds }, input, at, out, outAt, s, t) {
  const last = 16 * rounds;
  for (let i = 0; i < 16; i++) s[i] = input[at + i] ^ w[last + i];
  for (let round = rounds - 1; round >= 0; round--) {
    // InvShiftRows and InvSubBytes: row r moves r columns to the right
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) t[4 * c + r] = INVERSE_SBOX[s[4 * ((c - r) & 3) + r]];
    const k = 16 * round;
    if (round === 0) {
      for (let i = 0; i < 16; i++) s[i] = t[i] ^ w[i];
    } else {
      for (let c = 0; c < 16; c += 4) {
        const a0 = t[c] ^ w[k + c];
        const a1 = t[c + 1] ^ w[k + c + 1];
        const a2 = t[c + 2] ^ w[k + c + 2];
        const a3 = t[c + 3] ^ w[k + c + 3];
        s[c] = MUL14[a0] ^ MUL11[a1] ^ MUL13[a2] ^ MUL9[a3];
        s[c + 1] = MUL9[a0] ^ MUL14[a1] ^ MUL11[a2] ^ MUL13[a3];
        s[c + 2] = MUL13[a0] ^ MUL9[a1] ^ MUL14[a2] ^ MUL11[a3];
        s[c + 3] = MUL11[a0] ^ MUL13[a1] ^ MUL9[a2] ^ MUL14[a3];
      }
    }
  }
  for (let i = 0; i < 16; i++) out[outAt + i] = s[i];
}

/**
 * AES-CBC without any padding: `data` must be a whole number of blocks. key: 16 or 32 bytes (or its round keys),
 * iv: 16 bytes. -> Uint8Array of the same length.
 */
export function aesCbc(decrypt, key, iv, data) {
  if (data.length % 16 !== 0 || iv.length !== 16) throw new RangeError("pdfCrypt: whole blocks and an initialisation vector of 16 bytes are expected");
  const schedule = key instanceof Uint8Array ? expandKey(key) : key;
  const out = new Uint8Array(data.length);
  const s = new Uint8Array(16);
  const t = new Uint8Array(16);
  const block = new Uint8Array(16);
  for (let at = 0; at < data.length; at += 16) {
    if (decrypt) {
      decryptBlock(schedule, data, at, out, at, s, t);
      for (let i = 0; i < 16; i++) out[at + i] ^= at === 0 ? iv[i] : data[at - 16 + i];
    } else {
      for (let i = 0; i < 16; i++) block[i] = data[at + i] ^ (at === 0 ? iv[i] : out[at - 16 + i]);
      encryptBlock(schedule, block, 0, out, at, s, t);
    }
  }
  return out;
}

/**
 * What a string or a stream that is stored as AES-CBC ciphertext says (the initialisation vector comes first, the
 * last block is padded as RFC 8018 describes), or null when the bytes are NOT such a ciphertext: fewer than two
 * blocks, no whole number of blocks, or a padding that is none. Viewers disagree about such bytes (pdf.js gives
 * nothing or the blocks as they come, MuPDF the bytes as stored), so there is no value to compare. No bytes at
 * all are an empty value for everybody.
 */
function openAes(schedule, data) {
  if (data.length === 0) return new Uint8Array(0);
  if (data.length < 32 || data.length % 16 !== 0) return null;
  const plain = aesCbc(true, schedule, data.subarray(0, 16), data.subarray(16));
  const padding = plain[plain.length - 1];
  if (padding < 1 || padding > 16) return null;
  for (let i = plain.length - padding; i < plain.length; i++) if (plain[i] !== padding) return null;
  return plain.subarray(0, plain.length - padding);
}

// ------------------------------------------------------------------------------------------------
// the standard security handler

const PADDING = Uint8Array.of(
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
  0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a
);
const SALT = Uint8Array.of(0x73, 0x41, 0x6c, 0x54); // "sAlT"
const NO_METADATA = Uint8Array.of(0xff, 0xff, 0xff, 0xff);

function concat(...parts) {
  let length = 0;
  for (const part of parts) length += part.length;
  const out = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}
const xored = (key, value) => key.map((byte) => byte ^ value);

/** Algorithm 2.B of ISO 32000-2: the hash of revision 6 (password, salt and, for the owner, the 48 bytes of /U). */
function hardenedHash(password, salt, userEntry) {
  let k = digestSync("SHA-256", concat(password, salt, userEntry));
  let last = 0;
  // (64 rounds at least, then until the last byte of the round is small enough; a bound keeps a crafted file from looping)
  for (let round = 0; round < 64 || last > round - 32; round++) {
    if (round > 4096) return null;
    const one = concat(password, k, userEntry);
    const k1 = new Uint8Array(one.length * 64);
    for (let i = 0; i < 64; i++) k1.set(one, i * one.length);
    const e = aesCbc(false, k.subarray(0, 16), k.subarray(16, 32), k1);
    let sum = 0;
    for (let i = 0; i < 16; i++) sum += e[i];
    k = digestSync(["SHA-256", "SHA-384", "SHA-512"][sum % 3], e);
    last = e[e.length - 1];
  }
  return k.subarray(0, 32);
}

const { PDFArray, PDFBool, PDFDict, PDFHexString, PDFName, PDFNumber, PDFString } = pdfLib;
const entry = (dict, key) => {
  try {
    return dict.lookup(PDFName.of(key));
  } catch {
    return undefined;
  }
};
const nameOf = (value) => (value instanceof PDFName ? nameTextOf(value) : null);
const integerOf = (value) => (value instanceof PDFNumber && Number.isInteger(value.asNumber()) ? value.asNumber() : null);
const bytesOf = (value) => (value instanceof PDFString || value instanceof PDFHexString ? value.asBytes() : null);

/**
 * What the encryption dictionary of a file says, without any key.
 * @param {object} dict  the /Encrypt dictionary as the PDF library parsed it (its strings are never encrypted)
 * @returns {{ handler: "standard" | "other", version: number | null, revision: number | null,
 *            strings: "rc4" | "aes128" | "aes256" | "none" | "unknown", streams: (the same),
 *            attachmentsDiffer: boolean, encryptMetadata: boolean, aes: boolean }}
 *   strings / streams: how the strings and the streams of the document are stored. "unknown": a crypt filter of a
 *   method this module does not know, or none where one is named. attachmentsDiffer: embedded files have a crypt
 *   filter of their own (/EFF) that is not the one of the streams: viewers that know /EFF and viewers that do not
 *   decrypt such a stream differently. aes: a value of the document MAY be stored as AES ciphertext (or as
 *   something unknown): two stored values with other bytes may then say the same.
 */
export function describeEncryption(dict) {
  const facts = { handler: "other", version: null, revision: null, strings: "unknown", streams: "unknown", attachmentsDiffer: false, encryptMetadata: true, aes: true };
  if (!(dict instanceof PDFDict)) return facts;
  facts.handler = nameOf(entry(dict, "Filter")) === "Standard" ? "standard" : "other";
  facts.version = integerOf(entry(dict, "V")) ?? 0;
  facts.revision = integerOf(entry(dict, "R"));
  const methodOf = (key) => {
    const named = nameOf(entry(dict, key));
    // (no filter named, or the identity filter: the values are stored as they are)
    if (named === null || named === "Identity") return entry(dict, key) === undefined || named === "Identity" ? "none" : "unknown";
    const filters = entry(dict, "CF");
    const filter = filters instanceof PDFDict ? entry(filters, named) : null;
    const method = filter instanceof PDFDict ? nameOf(entry(filter, "CFM")) : null;
    return method === "V2" ? "rc4" : method === "AESV2" ? "aes128" : method === "AESV3" ? "aes256" : "unknown";
  };
  if (facts.version === 1 || facts.version === 2) {
    facts.strings = "rc4";
    facts.streams = "rc4";
  } else if (facts.version === 4 || facts.version === 5) {
    facts.strings = methodOf("StrF");
    facts.streams = methodOf("StmF");
    facts.attachmentsDiffer = entry(dict, "EFF") !== undefined && nameOf(entry(dict, "EFF")) !== (nameOf(entry(dict, "StmF")) || "Identity");
    facts.encryptMetadata = entry(dict, "EncryptMetadata") !== PDFBool.False;
  }
  facts.aes = [facts.strings, facts.streams].some((method) => method === "aes128" || method === "aes256" || method === "unknown");
  return facts;
}

// The SASLprep of revision 6 as the editor's viewer (pdf.js 6.5, src/core/sasl_prep.js) applies it: non-ASCII
// spaces become a space, the characters "commonly mapped to nothing" go, then NFKC (check 5-1). The key must be
// the one the viewer derives from what the user typed: a password that opens the file in the viewer must open it
// for the inspection too, or an honest file reads "Cannot be verified". pdf.js tries the prepared form first and
// then the password as typed (a writer that did not prepare it); revisions 2 to 5 take the password as typed.
const NON_ASCII_SPACES = new Set([0x00a0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x200b, 0x202f, 0x205f, 0x3000]);
const MAPPED_TO_NOTHING = new Set([0x00ad, 0x034f, 0x1806, 0x180b, 0x180c, 0x180d, 0x200b, 0x200c, 0x200d, 0x2060, 0xfe00, 0xfe01, 0xfe02, 0xfe03, 0xfe04, 0xfe05, 0xfe06, 0xfe07, 0xfe08, 0xfe09, 0xfe0a, 0xfe0b, 0xfe0c, 0xfe0d, 0xfe0e, 0xfe0f, 0xfeff]);
export function saslPrep(password) {
  let mapped = "";
  for (const char of password) {
    const code = char.codePointAt(0);
    if (NON_ASCII_SPACES.has(code)) mapped += " ";
    else if (!MAPPED_TO_NOTHING.has(code)) mapped += char;
  }
  return mapped.normalize("NFKC");
}

/** The forms of a typed password the handler tries, in the viewer's order. */
const passwordForms = (password, revision) => (revision === 6 && password ? [...new Set([saslPrep(password), password])] : [password]);

/** The bytes of a password as the handler takes them: UTF-8 (at most 127 bytes) from revision 5 on, else one byte per character. */
function passwordBytes(password, revision) {
  if (revision >= 5) return new TextEncoder().encode(password).subarray(0, 127);
  const out = new Uint8Array(Math.min(password.length, 32));
  for (let i = 0; i < out.length; i++) out[i] = password.charCodeAt(i) & 255;
  return out;
}

/** The file key that `password` (as the user password, then as the owner password) opens, or null. */
function fileKeyOf(dict, facts, firstId, password) {
  const revision = facts.revision;
  const o = bytesOf(entry(dict, "O"));
  const u = bytesOf(entry(dict, "U"));
  if (!o || !u) return null;
  const typed = passwordBytes(password, revision);
  if (facts.version === 5) {
    if (revision !== 5 && revision !== 6) return null;
    const oe = bytesOf(entry(dict, "OE"));
    const ue = bytesOf(entry(dict, "UE"));
    if (o.length < 48 || u.length < 48 || !oe || !ue || oe.length < 32 || ue.length < 32) return null;
    const none = new Uint8Array(0);
    const hash = (salt, userEntry) => (revision === 6 ? hardenedHash(typed, salt, userEntry) : digestSync("SHA-256", concat(typed, salt, userEntry)));
    const zero = new Uint8Array(16);
    const user = u.subarray(0, 48);
    let check = hash(user.subarray(32, 40), none);
    if (check && sameBytes(check, user.subarray(0, 32))) {
      const wrap = hash(user.subarray(40, 48), none);
      return wrap ? aesCbc(true, wrap, zero, ue.subarray(0, 32)) : null;
    }
    check = hash(o.subarray(32, 40), user);
    if (check && sameBytes(check, o.subarray(0, 32))) {
      const wrap = hash(o.subarray(40, 48), user);
      return wrap ? aesCbc(true, wrap, zero, oe.subarray(0, 32)) : null;
    }
    return null;
  }
  if (revision !== 2 && revision !== 3 && revision !== 4) return null;
  if (o.length < 32 || u.length < 32) return null;
  const permissions = integerOf(entry(dict, "P"));
  if (permissions === null) return null;
  // the length of the key in bytes: 5 for revision 2; else /Length (bits), or what the crypt filter says
  let bits = integerOf(entry(dict, "Length"));
  if (facts.version === 1 || revision === 2) bits = 40;
  else if (bits === null && facts.version === 4) {
    const filters = entry(dict, "CF");
    const filter = filters instanceof PDFDict ? entry(filters, nameOf(entry(dict, "StmF")) || "") : null;
    const own = filter instanceof PDFDict ? integerOf(entry(filter, "Length")) : null;
    bits = own === null ? 128 : own < 40 ? own * 8 : own;
  } else if (bits === null) bits = 40;
  if (bits < 40 || bits > 128 || bits % 8 !== 0) return null;
  const length = bits / 8;
  const owner = o.subarray(0, 32);
  const flags = new Uint8Array(4);
  new DataView(flags.buffer).setInt32(0, permissions | 0, true);
  const padded = (bytes) => concat(bytes, PADDING).subarray(0, 32);
  /** Algorithm 2, then the check of the user password (algorithms 4 and 5). */
  const fromUser = (userPadded) => {
    let hash = md5(concat(userPadded, owner, flags, firstId, revision >= 4 && !facts.encryptMetadata ? NO_METADATA : new Uint8Array(0)));
    if (revision >= 3) for (let i = 0; i < 50; i++) hash = md5(hash.subarray(0, length));
    const key = hash.subarray(0, length);
    if (revision === 2) return sameBytes(rc4(key, PADDING), u.subarray(0, 32)) ? key : null;
    let check = rc4(key, md5(concat(PADDING, firstId)));
    for (let i = 1; i <= 19; i++) check = rc4(xored(key, i), check);
    return sameBytes(check, u.subarray(0, 16)) ? key : null;
  };
  const asUser = fromUser(padded(typed));
  if (asUser) return asUser;
  // as the owner password: it unlocks the user password that /O holds (algorithm 7)
  let hash = md5(padded(typed));
  if (revision >= 3) for (let i = 0; i < 50; i++) hash = md5(hash);
  const ownerKey = hash.subarray(0, length);
  let user = owner;
  if (revision === 2) user = rc4(ownerKey, user);
  else for (let i = 19; i >= 0; i--) user = rc4(xored(ownerKey, i), user);
  return fromUser(user);
}

/**
 * The access to an encrypted file.
 * @param {object} dict             the /Encrypt dictionary as the PDF library parsed it
 * @param {Uint8Array} firstId      the first string of the trailer's /ID (empty when the file has none)
 * @param {string[]} passwords      tried in this order, each as the user password and as the owner password
 * @returns {object | null}  null: not the standard handler, a method this module does not know, or no password
 *   opens the file. Else describeEncryption(dict) and
 *     decryptString(objectNumber, generation, bytes) -> Uint8Array | null
 *     decryptStream(objectNumber, generation, bytes) -> Uint8Array | null
 *   what a string / the data of a stream of that object says. null: the bytes are no ciphertext of the method
 *   (see openAes): there is no value. RC4 always gives one; a method "none" gives the bytes as they are.
 */
export function openEncryption(dict, firstId, passwords) {
  const facts = describeEncryption(dict);
  if (facts.handler !== "standard" || facts.strings === "unknown" || facts.streams === "unknown") return null;
  if (![2, 3, 4, 5, 6].includes(facts.revision)) return null;
  // (a method that does not belong to the algorithm, AES-256 under /V 4 or RC4 under /V 5: viewers are not known to agree)
  const methods = facts.version === 5 ? ["aes256", "none"] : ["rc4", "aes128", "none"];
  if (!methods.includes(facts.strings) || !methods.includes(facts.streams)) return null;
  const id = firstId instanceof Uint8Array ? firstId : new Uint8Array(0);
  let fileKey = null;
  try {
    const typed = [...new Set(passwords.filter((value) => typeof value === "string"))];
    for (const password of [...new Set(typed.flatMap((value) => passwordForms(value, facts.revision)))]) {
      fileKey = fileKeyOf(dict, facts, id, password);
      if (fileKey) break;
    }
  } catch {
    fileKey = null; // an entry of a kind the handler does not have: no access
  }
  if (!fileKey) return null;
  if (facts.version === 5 ? fileKey.length !== 32 : fileKey.length > 16) return null;
  // the key of one object (revisions 2 to 4: from the file key and the number of the object; revision 5 and 6: the file key)
  const whole = facts.version === 5 ? expandKey(fileKey) : null;
  const memo = { id: "", key: null, schedule: null };
  const objectKey = (objectNumber, generation, method) => {
    const id5 = `${objectNumber} ${generation} ${method}`;
    if (memo.id !== id5) {
      const number = Uint8Array.of(objectNumber & 255, (objectNumber >> 8) & 255, (objectNumber >> 16) & 255, generation & 255, (generation >> 8) & 255);
      memo.id = id5;
      memo.key = md5(concat(fileKey, number, method === "aes128" ? SALT : new Uint8Array(0))).subarray(0, Math.min(fileKey.length + 5, 16));
      memo.schedule = method === "aes128" ? expandKey(memo.key) : null;
    }
    return memo;
  };
  const open = (method) => (objectNumber, generation, bytes) => {
    if (method === "none") return bytes;
    if (method === "aes256") return whole ? openAes(whole, bytes) : null;
    const key = objectKey(objectNumber, generation, method);
    return method === "rc4" ? rc4(key.key, bytes) : openAes(key.schedule, bytes);
  };
  return { ...facts, decryptString: open(facts.strings), decryptStream: open(facts.streams) };
}

/** The first string of an /ID array as bytes (empty: no usable /ID). */
export function firstIdOf(id) {
  const first = id instanceof PDFArray && id.size() > 0 ? bytesOf(id.get(0)) : null;
  return first || new Uint8Array(0);
}
