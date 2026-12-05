// The document ID of a certificate of signing, as the verification needs it BEFORE anything is sent: the
// pattern of the brief (BRIEF-ESIGN 3.1 DOC_ID_PATTERN, 4 "The document ID") and the reading of a typed ID;
// and the look at the bytes of a file for the ID it carries, without the PDF library (BRIEF-ROUND2 D8).
//
// The pattern and isDocumentId are the engine's own (engine/esign/ids.js), imported from its library-free
// module: the public page /verify-signature checks an ID without loading engine/esign/index.js, which pulls in
// the PDF library. tests/pdfEsignVerifyDocId.test.mjs pins this module to the engine's entry.
//
// <PREFIX>-XXXXX-XXXXX-XXXXX-XXXXX: PREFIX 2 to 6 capital letters, then four groups of five characters of
// Crockford base 32 (0-9 and A-Z without I, L, O, U).
import { DOC_ID_PATTERN, isDocumentId } from "../../../engine/esign/ids.js";
import { yieldToBrowser } from "./sha256.js";

export { DOC_ID_PATTERN, isDocumentId };
/** The longest text that can still be a document ID (6 + 4 * 6): longer input is not read further. */
export const DOC_ID_MAX_LENGTH = 30;

// Crockford base 32 reads the look-alike letters as the digits they resemble; only inside the four groups
// (the prefix is letters and may hold an O or an I, as in "DOC")
const LOOK_ALIKES = { O: "0", I: "1", L: "1" };
// hyphen, non-breaking hyphen, figure dash, en dash, em dash, minus sign
const DASHES = new Set([0x2010, 0x2011, 0x2012, 0x2013, 0x2014, 0x2212]);
// zero-width space / non-joiner / joiner, word joiner, byte order mark, soft hyphen
const INVISIBLE = new Set([0x200b, 0x200c, 0x200d, 0x2060, 0xfeff, 0x00ad]);

/**
 * What a person typed or pasted, read as a document ID: spaces and the invisible characters of a copy are
 * dropped, letters become capitals, the dashes of other scripts become "-", and inside the groups O reads as
 * 0 and I / L as 1 (Crockford). Returns the ID, or null when the text is not one.
 * @param {unknown} text
 * @returns {string | null}
 */
export function readDocumentId(text) {
  if (typeof text !== "string") return null;
  // a pasted ID can come with a line, a zero-width space or a soft hyphen around it; anything longer than
  // a few IDs is not one
  if (text.length > 200) return null;
  let compact = "";
  for (const char of text) {
    const code = char.charCodeAt(0);
    if (INVISIBLE.has(code) || /\s/.test(char)) continue;
    compact += DASHES.has(code) ? "-" : char;
  }
  compact = compact.toUpperCase();
  const parts = compact.split("-");
  if (parts.length !== 5) return null;
  const [prefix, ...groups] = parts;
  const read = [prefix, ...groups.map((group) => group.replace(/[OIL]/g, (letter) => LOOK_ALIKES[letter]))].join("-");
  return isDocumentId(read) ? read : null;
}

/** The document ID in the last segment of a path such as /verify-signature/DOC-..., or null. */
export function documentIdFromPath(segment) {
  if (typeof segment !== "string" || !segment) return null;
  try {
    return readDocumentId(decodeURIComponent(segment));
  } catch {
    return null;
  }
}

// --- the document ID a file carries, read without the PDF library -----------------------------------------------
//
// The marker is the entry /ESignDocumentId of the document information (engine/esign/marker.js). The look finds
// it in the bytes: first anywhere in clear (a file written without object streams, an object stream without a
// filter), then inside every object stream with the Flate filter, which is where the editor's own engine writes
// the document information. It proves nothing (anybody can write a marker, or leave it out): the public page uses
// it to fill in an empty ID and to say that a file names another ID than the one checked; the editor's check and
// the e-sign flow load the engine (and with it the PDF library) only for a file in which the look found a
// candidate, and the engine's readEsignMarker decides (it reads the file as the writer does).
//
// It never freezes the page and never runs away (BRIEF-ROUND2 D8):
//   - it searches BYTES with the native indexOf of one byte of the word; no text is made of a stream (only of a
//     stream's dictionary, at most a few kilobytes, and of a value of at most a few dozen characters);
//   - an object stream is inflated in pieces (INPUT_PIECE of compressed input at a time, so that one piece can
//     never inflate to more than a few megabytes) and searched piece by piece, never put together;
//   - it pauses (yieldToBrowser: a turn of the event loop) whenever a piece of work has used its slice
//     (sliceMillis), and checks the signal there; every search that can run to the end of the file (a word in the
//     whole file, the "endstream" of an object stream whose length is indirect) goes one REGION at a time, and the
//     searches around a "/ObjStm" (the "<<" before it, "stream" and "endstream" after it) remember what they saw,
//     so a file of dictionaries without an "endstream" after them, or of "/ObjStm" written over and over, costs one
//     pass over the bytes, not one per dictionary (review of round 2);
//   - its budget for everything together: maxInflatedBytes (all object streams), maxStreamBytes (one object
//     stream: what follows is not inflated), maxMillis (its OWN working time) and maxElapsedMillis (the elapsed
//     time, pauses included: a generous bound so that a look never stays open for ever). When the budget is spent
//     it stops quietly and answers with what it found.
//   - its own working time (BRIEF-ROUND3 E2) is the sum of the stretches in which the look itself runs: from where it
//     goes on until where it waits. It waits at its pauses and for the answers of the decompressor; meanwhile the
//     rest of the page runs (while the editor opens a document of thousands of pages, its own long tasks of several
//     seconds), and that time is not the look's: counted, it ate the whole budget and the look answered "nothing
//     found" for a marker late in the file. The look's synchronous stretches (searching, reading values, the turns of
//     its own promises) count.
//   - the decompressor is fed by a part of the look, the feeder (inflateAndSearch), one INPUT_PIECE at a time, and the
//     feeder paces like the look: its pauses, the signal, the working time and the elapsed bound (review of round 3).
//     In Chrome the decompressor inflates on the main thread, in two places. A piece that gives output is inflated
//     when the look asks for its next answer: that is the decompressor's answer (a wait, not counted), at most one
//     piece of compressed input at a time, its output counted by the bytes budgets, and the look paces after every
//     answer. A piece that gives NO output is inflated inside the feeder's own write (nothing is enqueued, so nothing
//     pushes back and the next write follows at once): that is the feeder's work and counts as the look's working
//     time. Unpaced, an object stream of empty deflate blocks (it inflates to nothing) was inflated whole in one long
//     task, about 5 ms per MB of the stream on the reviewer's machine, counted by no budget; now it is inflated in
//     slices, within maxMillis and maxElapsedMillis.
// What it cannot see, by design (it counts as "no marker", as round 1's cheap check did): a name written with
// #-escapes (/ESign#44ocumentId), an object stream with another filter than Flate alone (LZW, ASCIIHex + Flate,
// a predictor), an encrypted file's object streams, a value that is neither a literal of plain characters nor a
// hex string (an indirect reference, a UTF-16 string: the name is still seen, findEsignMarkers `named`), and
// whatever lies beyond the budget.

/** The budgets of one look, the same for the editor, the e-sign flow and the public page. */
export const SCAN_BUDGET = Object.freeze({
  /** All inflated bytes together (the object streams of a 25 MB file with 10 000 pages: about 26 MB). */
  maxInflatedBytes: 64 * 1024 * 1024,
  /** One object stream: what it inflates to beyond this is not read. */
  maxStreamBytes: 16 * 1024 * 1024,
  /** The look's own working time, its feeder's included (not the time it waits): then it answers with what it has (stoppedBy "time"). */
  maxMillis: 8000,
  /** Elapsed time, pauses and waits included: then it answers with what it has (stoppedBy "elapsed"). */
  maxElapsedMillis: 120000,
  /** The longest piece of work before the look gives the browser a turn. */
  sliceMillis: 12
});

const asciiOf = (word) => Uint8Array.from(word, (char) => char.charCodeAt(0));
const NAME = asciiOf("/ESignDocumentId");
const OBJECT_STREAM = asciiOf("/ObjStm");
const STREAM = asciiOf("stream");
const END_STREAM = asciiOf("endstream");
const DICTIONARY_OPEN = asciiOf("<<");
/** Bytes after the name that can hold its value: "(", spaces, 20 to 40 characters, ")"; or the same in hex. */
const VALUE_ROOM = 200;
/** How far before "/ObjStm" its dictionary may start, and how far after it the keyword "stream" may stand. */
const DICTIONARY_ROOM = 4096;
/**
 * The bytes searched before the clock is looked at. On bytes made of the anchor byte of a word (the letter n for
 * "endstream") the search is a loop per byte, about 10 to 35 ns each: a region stays a few milliseconds.
 */
const REGION = 256 * 1024;
/** Compressed input given to the decompressor at once (at most about a thousand times as much comes out). */
const INPUT_PIECE = 8 * 1024;
/** More IDs than this in one file are not collected (a real file carries one; a crafted one any number). */
const MAX_IDS = 64;

const isWhite = (byte) => byte === 0x20 || byte === 0x0a || byte === 0x0d || byte === 0x09 || byte === 0x0c || byte === 0x00;
// ( ) < > [ ] { } / %
const DELIMITERS = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]);
/** Does a name end here (whitespace, a delimiter, or the end of the bytes)? */
const endsName = (byte) => byte === undefined || isWhite(byte) || DELIMITERS.has(byte);
const isIdByte = (byte) => (byte >= 0x30 && byte <= 0x39) || (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a) || byte === 0x2d;
const hexValue = (byte) => (byte >= 0x30 && byte <= 0x39 ? byte - 0x30 : byte >= 0x41 && byte <= 0x46 ? byte - 0x37 : byte >= 0x61 && byte <= 0x66 ? byte - 0x57 : -1);

/** Text of a few bytes (a dictionary, a value): never of a stream. */
function asciiText(bytes, start, end) {
  let text = "";
  for (let index = start; index < end; index += 4096) text += String.fromCharCode.apply(null, bytes.subarray(index, Math.min(end, index + 4096)));
  return text;
}

/**
 * The first index in [from, to - word.length] at which `word` starts, or -1. The native search runs over one
 * byte of the word (its second: "/" begins every name) inside a view of the range, so it never reads past `to`.
 */
function indexOfBytes(bytes, word, from = 0, to = bytes.length) {
  const end = Math.min(to, bytes.length);
  if (from < 0) from = 0;
  if (end - from < word.length) return -1;
  const view = bytes.subarray(from, end);
  const anchor = word.length > 1 ? 1 : 0;
  const last = view.length - word.length;
  for (let at = view.indexOf(word[anchor], anchor); at !== -1 && at - anchor <= last; at = view.indexOf(word[anchor], at + 1)) {
    const start = at - anchor;
    let index = 0;
    while (index < word.length && view[start + index] === word[index]) index += 1;
    if (index === word.length) return from + start;
  }
  return -1;
}

/** The last index in [from, before] at which `word` starts, or -1. */
function lastIndexOfBytes(bytes, word, before, from) {
  const start = Math.max(0, from);
  const end = Math.min(bytes.length, before + word.length);
  if (end - start < word.length) return -1;
  const view = bytes.subarray(start, end);
  for (let at = view.lastIndexOf(word[0], view.length - word.length); at !== -1; at = at > 0 ? view.lastIndexOf(word[0], at - 1) : -1) {
    let index = 1;
    while (index < word.length && view[at + index] === word[index]) index += 1;
    if (index === word.length) return start + at;
  }
  return -1;
}

function skipWhite(bytes, index, end) {
  while (index < end && isWhite(bytes[index])) index += 1;
  return index;
}

/** The text of a UTF-16BE string without its byte order mark. */
function utf16(text) {
  let out = "";
  for (let index = 0; index + 1 < text.length; index += 2) out += String.fromCharCode((text.charCodeAt(index) << 8) | text.charCodeAt(index + 1));
  return out;
}

/**
 * The value after the name, read as a document ID: a literal string of plain characters "(DOC-...)" (as the
 * engine writes it) or a hex string "<444F43...>" (as other writers may rewrite it). null for anything else.
 */
function valueAfter(bytes, index, limit) {
  // never further than VALUE_ROOM: a crafted file cannot make the look read on
  const end = Math.min(limit, index + VALUE_ROOM);
  let at = skipWhite(bytes, index, end);
  if (bytes[at] === 0x28) {
    at = skipWhite(bytes, at + 1, end);
    const start = at;
    while (at < end && at - start <= 40 && isIdByte(bytes[at])) at += 1;
    const length = at - start;
    at = skipWhite(bytes, at, end);
    if (at >= end || bytes[at] !== 0x29 || length < 20 || length > 40) return null;
    return readDocumentId(asciiText(bytes, start, start + length));
  }
  if (bytes[at] === 0x3c && bytes[at + 1] !== 0x3c) {
    let text = "";
    let high = -1;
    for (at += 1; at < end && bytes[at] !== 0x3e; at += 1) {
      if (isWhite(bytes[at])) continue;
      const digit = hexValue(bytes[at]);
      if (digit === -1 || text.length > 100) return null;
      if (high === -1) high = digit;
      else {
        text += String.fromCharCode(high * 16 + digit);
        high = -1;
      }
    }
    if (at >= end) return null;
    if (high !== -1) text += String.fromCharCode(high * 16);
    if (text.charCodeAt(0) === 0xfe && text.charCodeAt(1) === 0xff) text = utf16(text.slice(2));
    return readDocumentId(text);
  }
  return null;
}

/** The filter of a stream from the text of its dictionary: "none", "flate" (Flate alone, no predictor) or "other". */
function filterOf(dictionary) {
  const match = /\/Filter\s*(?:\[([^\]]*)\]|(\/[^\s/<>[\]()]+))/.exec(dictionary);
  if (!match) return "none";
  const names = (match[1] !== undefined ? match[1] : match[2]).match(/\/[^\s/<>[\]()]+/g) || [];
  if (!names.length) return "none";
  if (names.length !== 1 || (names[0] !== "/FlateDecode" && names[0] !== "/Fl")) return "other";
  const predictor = /\/Predictor\s+(\d+)/.exec(dictionary);
  return predictor && Number(predictor[1]) > 1 ? "other" : "flate";
}

/**
 * The heads of the object streams of one look: head(at) for the dictionary that names /ObjStm at `at` gives where its
 * data starts, where it ends when the dictionary gives a direct length (else -1: the keyword "endstream" ends the
 * data, found by the caller in pieces), and its filter; or null. It looks at most DICTIONARY_ROOM bytes before `at`
 * (for "<<") and after it (for "stream"), and remembers what it saw at the previous `at`: a later one searches only the
 * bytes the previous search did not cover, so a file that writes "/ObjStm" over and over costs one pass over its
 * bytes, not DICTIONARY_ROOM bytes for each (review of round 2). The positions given must not go backwards; if they
 * do, it searches afresh.
 */
function createHeadFinder(bytes) {
  // the last "<<" starting in [before - DICTIONARY_ROOM, before - 1] is `at` (-1: none)
  let opened = null;
  // the first "stream" starting in [from, limit - STREAM.length] is `at` (-1: none)
  let keyword = null;
  const openBefore = (at) => {
    const lowest = at - DICTIONARY_ROOM;
    let found;
    if (opened && at >= opened.before && lowest <= opened.before) {
      found = lastIndexOfBytes(bytes, DICTIONARY_OPEN, at - 1, opened.before);
      if (found === -1 && opened.at >= lowest) found = opened.at;
    } else found = lastIndexOfBytes(bytes, DICTIONARY_OPEN, at - 1, lowest);
    opened = { before: at, at: found };
    return found;
  };
  const keywordFrom = (at) => {
    const limit = at + DICTIONARY_ROOM;
    let found;
    if (keyword && at >= keyword.from && keyword.at !== -1 && at <= keyword.at) found = keyword.at;
    else if (keyword && at >= keyword.from && keyword.at === -1 && at <= keyword.limit - STREAM.length + 1) {
      found = indexOfBytes(bytes, STREAM, keyword.limit - STREAM.length + 1, limit);
    } else found = indexOfBytes(bytes, STREAM, at, limit);
    keyword = { from: at, limit, at: found };
    return found;
  };
  return (at) => {
    const open = openBefore(at);
    const keywordAt = keywordFrom(at);
    if (open === -1 || keywordAt === -1) return null;
    return objectStreamHead(bytes, open, keywordAt);
  };
}

/** The head of the object stream whose dictionary runs from `open` ("<<") to `keyword` ("stream"): see createHeadFinder. */
function objectStreamHead(bytes, open, keyword) {
  const dictionary = asciiText(bytes, open, keyword);
  let start = keyword + STREAM.length;
  if (bytes[start] === 0x0d) start += 1;
  if (bytes[start] === 0x0a) start += 1;
  // a direct length (an indirect one, "/Length 12 0 R", is not read: the keyword "endstream" ends the data)
  const length = /\/Length\s+(\d+)(?![\d.]|\s+\d+\s+R)/.exec(dictionary);
  const end = length ? start + Number(length[1]) : -1;
  return { start, end: end > start && end <= bytes.length ? end : -1, filter: filterOf(dictionary) };
}

const abortError = () => {
  const error = new Error("The look at the file was cancelled.");
  error.name = "AbortError";
  return error;
};

const defaultNow = () => (typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now());
const positive = (value, fallback) => (Number.isFinite(value) && value > 0 ? value : fallback);

/**
 * The look at a file for the document IDs it carries as its marker, with what it saw:
 *   { ids, named, complete, stoppedBy, inflatedBytes, objectStreams, pauses, longestSliceMs, workMs }
 *   ids       the document IDs read, in the order found (in clear first, then the object streams in the order of
 *             the file), without duplicates; [] for a file without one
 *   named     the name /ESignDocumentId was seen at all (also where its value could not be read): a candidate for
 *             the engine
 *   complete  false when the budget ran out (stoppedBy "inflated" | "time" (its own working time, maxMillis) |
 *             "elapsed" (maxElapsedMillis)): what was not looked at is unknown
 *   workMs    its own working time (the waits not counted), by the clock `now`
 * Rejects with an Error named "AbortError" when options.signal is aborted.
 * @param {Uint8Array} bytes  only read
 * @param {{ signal?: AbortSignal, maxInflatedBytes?: number, maxStreamBytes?: number, maxMillis?: number,
 *           maxElapsedMillis?: number, sliceMillis?: number, yieldToBrowser?: () => Promise<void>, now?: () => number }} [options]
 */
export async function findEsignMarkers(bytes, options = {}) {
  const settings = options || {};
  const signal = settings.signal || null;
  const budget = {
    maxInflatedBytes: positive(settings.maxInflatedBytes, SCAN_BUDGET.maxInflatedBytes),
    maxStreamBytes: positive(settings.maxStreamBytes, SCAN_BUDGET.maxStreamBytes),
    maxMillis: positive(settings.maxMillis, SCAN_BUDGET.maxMillis),
    maxElapsedMillis: positive(settings.maxElapsedMillis, SCAN_BUDGET.maxElapsedMillis),
    sliceMillis: positive(settings.sliceMillis, SCAN_BUDGET.sliceMillis)
  };
  const pause = typeof settings.yieldToBrowser === "function" ? settings.yieldToBrowser : yieldToBrowser;
  const now = typeof settings.now === "function" ? settings.now : defaultNow;
  const result = { ids: [], named: false, complete: true, stoppedBy: null, inflatedBytes: 0, objectStreams: 0, pauses: 0, longestSliceMs: 0, workMs: 0 };
  if (signal?.aborted) throw abortError();
  if (!(bytes instanceof Uint8Array) || !bytes.length) return result;

  const started = now();
  let sliceStarted = started;
  // The look's own working time: what the stretches that ended added up to, and where the running one began. Two
  // parts of the look can run: the look itself and, while it reads an object stream, the feeder of its decompressor
  // (inflateAndSearch). `running` counts the parts that are not waiting; the time counts while at least one runs.
  let worked = 0;
  let running = 1;
  let runningSince = started;
  const workedAt = (time) => (running > 0 ? worked + (time - runningSince) : worked);
  const rest = (time = now()) => {
    running -= 1;
    if (running === 0) worked += time - runningSince;
  };
  const resume = (time = now()) => {
    if (running === 0) runningSince = time;
    running += 1;
  };
  /** A part of the look waits for `begin()` (a pause, an answer of the decompressor, a write): that time is not work. */
  const waitFor = async (begin, time = now()) => {
    rest(time);
    try {
      return await begin();
    } finally {
      resume();
    }
  };
  /** A pause (a turn of the browser) of the part of the look that calls it; answers when it went on. */
  const takePause = async (time) => {
    rest(time);
    let back;
    try {
      await pause();
    } finally {
      back = now();
      resume(back);
      sliceStarted = back;
    }
    return back;
  };
  const seen = new Set();
  const stop = (reason) => {
    result.complete = false;
    result.stoppedBy = reason;
    return false;
  };
  /**
   * Between two pieces of work: the signal, the budgets of time (its own work, the elapsed time), and a pause when
   * the slice is used (the slice is elapsed time since the last pause: what the browser waited for a turn). false = stop.
   * The look and the feeder of a decompressor both pace here; `live` (the feeder's) says whether its object stream is
   * still being read after the pause: when it is not, the feeder ends without touching the answer.
   */
  const pace = async (live = null) => {
    if (signal?.aborted) throw abortError();
    const time = now();
    if (time - started >= budget.maxElapsedMillis) return stop("elapsed");
    if (workedAt(time) >= budget.maxMillis) return stop("time");
    if (time - sliceStarted < budget.sliceMillis) return true;
    result.longestSliceMs = Math.max(result.longestSliceMs, time - sliceStarted);
    const back = await takePause(time);
    if (live && !live()) return false;
    result.pauses += 1;
    if (signal?.aborted) throw abortError();
    // (only waiting happened since the check above: the working time is where it was)
    return back - started >= budget.maxElapsedMillis ? stop("elapsed") : true;
  };
  /** A name found at `at` in `buffer` (whose meaningful bytes end at `end`). */
  const nameAt = (buffer, at, end) => {
    const after = at + NAME.length;
    if (after < end && !endsName(buffer[after])) return; // a longer name, such as /ESignDocumentIdOld
    result.named = true;
    const id = valueAfter(buffer, after, end);
    if (id && !seen.has(id) && seen.size < MAX_IDS) {
      seen.add(id);
      result.ids.push(id);
    }
  };

  /**
   * The first "endstream" at or after `from` (the end of the data of an object stream whose length is indirect):
   * searched one region at a time with the pauses of the look, so that one search is never one long piece. -1 when
   * there is none; null when the look must stop (its budget). The last answer is remembered: no "endstream" lies in
   * [from, answer), so a later dictionary whose data starts in that range gets the same answer without a search
   * (review of round 2: thousands of dictionaries without an "endstream" after them each searched the rest of the
   * file again, a quadratic freeze; now that costs one pass over the bytes).
   */
  let endSearch = null;
  const endStreamFrom = async (from) => {
    if (endSearch && from >= endSearch.from && (endSearch.at === -1 || from <= endSearch.at)) return endSearch.at;
    for (let cursor = from; cursor < bytes.length; ) {
      const regionEnd = Math.min(bytes.length, cursor + REGION);
      const at = indexOfBytes(bytes, END_STREAM, cursor, Math.min(bytes.length, regionEnd + END_STREAM.length - 1));
      if (at !== -1) {
        endSearch = { from, at };
        return at;
      }
      cursor = regionEnd;
      if (!(await pace())) return null;
    }
    endSearch = { from, at: -1 };
    return -1;
  };

  /** Searches `word` in [0, bytes.length) one region at a time, calling found(at) (async; false = stop). */
  const eachMatch = async (word, found) => {
    let cursor = 0;
    while (cursor < bytes.length) {
      const regionEnd = Math.min(bytes.length, cursor + REGION);
      const at = indexOfBytes(bytes, word, cursor, Math.min(bytes.length, regionEnd + word.length - 1));
      if (at === -1) {
        cursor = regionEnd;
      } else {
        const next = await found(at);
        if (next === false) return false;
        cursor = Math.max(at + 1, next || 0);
      }
      if (!(await pace())) return false;
    }
    return true;
  };

  /**
   * The pieces of one inflated object stream, searched as they come; a name cut by two pieces is kept for the next.
   * The data goes to the decompressor one INPUT_PIECE at a time through a feeder that is a part of the look: in Chrome
   * the decompressor inflates a piece INSIDE the feeder's write, and a piece that inflates to nothing enqueues nothing,
   * so nothing pushes back and the next write follows at once while the look waits for its next read. Unpaced, an
   * object stream that inflates to nothing (a long run of empty deflate blocks) was inflated whole in one chain of
   * microtasks: one long task in proportion to the stream, counted by no budget (review of round 3). So the feeder
   * paces like the look (its pauses, the signal, the working time and the elapsed bound), and its own stretches, the
   * inflating inside its writes included, count as the look's working time. When it must stop, it ends the read.
   */
  const inflateAndSearch = async (data) => {
    if (typeof DecompressionStream !== "function") return true;
    let stream;
    try {
      stream = new DecompressionStream("deflate");
    } catch {
      return true;
    }
    const writer = stream.writable.getWriter();
    const reader = stream.readable.getReader();
    let feeding = true;
    let feederError = null;
    const live = () => feeding;
    (async () => {
      resume();
      try {
        for (let at = 0; at < data.length && feeding; at += INPUT_PIECE) {
          // (in Chrome a piece that gives no output is inflated right here, inside the call: the feeder's own work)
          const writing = writer.write(data.subarray(at, Math.min(data.length, at + INPUT_PIECE)));
          await waitFor(() => writing);
          if (!feeding) return;
          if (!(await pace(live))) {
            if (feeding) reader.cancel().catch(() => {}); // the look stops (its budget): the read ends now
            return;
          }
        }
        if (feeding) {
          const closing = writer.close();
          await waitFor(() => closing);
        }
      } catch (error) {
        if (error?.name === "AbortError" && signal?.aborted && feeding) {
          // cancelled while feeding: the look rejects as it does everywhere else
          feederError = error;
          reader.cancel().catch(() => {});
        }
        // otherwise damaged data, or the reading stopped: the reader ends with what came before
      } finally {
        rest();
      }
    })();
    let carry = null;
    let streamBytes = 0;
    let going = true;
    const search = (buffer, final) => {
      let keepFrom = final ? buffer.length : Math.max(0, buffer.length - (NAME.length - 1));
      for (let at = indexOfBytes(buffer, NAME, 0); at !== -1; at = indexOfBytes(buffer, NAME, at + 1)) {
        if (!final && at + NAME.length + VALUE_ROOM > buffer.length) {
          keepFrom = at; // its value may continue in the next piece
          break;
        }
        nameAt(buffer, at, buffer.length);
      }
      carry = keepFrom < buffer.length ? buffer.slice(keepFrom) : null;
    };
    try {
      for (;;) {
        // (waiting for the decompressor's answer: the page runs meanwhile, which is not the look's work)
        const { done, value } = await waitFor(() => reader.read());
        if (done) break;
        let piece = value;
        const room = Math.min(budget.maxStreamBytes - streamBytes, budget.maxInflatedBytes - result.inflatedBytes);
        if (piece.length > room) piece = piece.subarray(0, Math.max(0, room));
        streamBytes += piece.length;
        result.inflatedBytes += piece.length;
        if (carry) {
          const joined = new Uint8Array(carry.length + piece.length);
          joined.set(carry, 0);
          joined.set(piece, carry.length);
          search(joined, false);
        } else search(piece, false);
        if (result.inflatedBytes >= budget.maxInflatedBytes) {
          going = stop("inflated");
          break;
        }
        if (streamBytes >= budget.maxStreamBytes) break;
        if (!(await pace())) {
          going = false;
          break;
        }
      }
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      // damaged data: what came before the damage was searched
    } finally {
      feeding = false;
      reader.cancel().catch(() => {});
    }
    if (feederError) throw feederError;
    if (carry) search(carry, true);
    // (the feeder may have stopped the look: its budget of time)
    return going && result.complete;
  };

  // 1. the name anywhere in clear
  const clear = await eachMatch(NAME, async (at) => {
    nameAt(bytes, at, bytes.length);
    return at + NAME.length;
  });
  // 2. inside every object stream with the Flate filter (one in clear was read in 1)
  if (clear) {
    const headAt = createHeadFinder(bytes);
    await eachMatch(OBJECT_STREAM, async (at) => {
      if (!endsName(bytes[at + OBJECT_STREAM.length])) return at + OBJECT_STREAM.length;
      const head = headAt(at);
      if (!head) return at + OBJECT_STREAM.length;
      let end = head.end;
      if (end === -1) {
        const keyword = await endStreamFrom(head.start);
        if (keyword === null) return false;
        if (keyword === -1) return at + OBJECT_STREAM.length;
        // the end of line before the keyword is not data
        end = keyword;
        while (end > head.start && (bytes[end - 1] === 0x0a || bytes[end - 1] === 0x0d)) end -= 1;
      }
      result.objectStreams += 1;
      if (head.filter === "flate" && end > head.start) {
        if (!(await inflateAndSearch(bytes.subarray(head.start, end)))) return false;
      }
      return end;
    });
  }
  const ended = now();
  result.longestSliceMs = Math.max(result.longestSliceMs, ended - sliceStarted);
  result.workMs = workedAt(ended);
  return result;
}

/**
 * The document IDs a PDF file carries as its marker (findEsignMarkers above): in the order found, no duplicates,
 * [] for a file without one or when the look found none within its budget. Rejects with an Error named
 * "AbortError" when options.signal is aborted.
 * @param {Uint8Array} bytes
 * @param {{ signal?: AbortSignal, maxInflatedBytes?: number, maxStreamBytes?: number, maxMillis?: number, maxElapsedMillis?: number, sliceMillis?: number }} [options]
 * @returns {Promise<string[]>}
 */
export async function scanEsignMarkers(bytes, options) {
  return (await findEsignMarkers(bytes, options)).ids;
}
