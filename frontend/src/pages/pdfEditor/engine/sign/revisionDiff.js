// "What happened to the document after this signature?" - a HEURISTIC for the signature panel.
//
// The document as signed is the file prefix [0, signedEnd). Both that prefix and a later state of the file
// are parsed with the PDF library and compared object by object (in an encrypted file: as a reader is shown them,
// see the third question below). Every difference becomes an item of one of three kinds:
//   - explained (allowed: true): a later signature THAT VERIFIES (its field, its widget, the appearance of that
//     widget, a previously empty field that it fills), a later document timestamp (one that verifies, or one
//     that could not be checked here: that is a fact of its own card) AS LONG AS ITS FIELD CANNOT SHOW ANYTHING
//     ON A PAGE and carries no action, validation data (/DSS), what every save refreshes in the document
//     properties ("housekeeping": /ModDate, /Producer and their mirrors in the XMP packet), and what a later
//     SIGNATURE that verifies covers (options.covered): other document properties, /Perms, /Extensions, /Version;
//   - harmless for what the pages show, but explained by nothing (allowed: true, warning: true): an empty
//     signature field that cannot draw, a signature in a new field that could not be checked or does not
//     verify (and cannot draw), document properties or a document setting changed where no later signature
//     covers the change, data that changes nothing;
//   - not allowed (allowed: false): page content, annotations and their order, form values, resources,
//     structure ... and a signature field that CAN DRAW (it has an appearance, whatever its /Rect) or CAN ACT
//     (/A, /AA) without a later signature that verifies filling it, a field that points at a signature made
//     earlier, an existing signature field that is altered without being signed, and the field of a later
//     DOCUMENT TIMESTAMP that can show on a page.
//
// Two questions stand behind every rule that explains a change (fix round 4, NOTES at its top):
//   WHO stands behind the change? Only a later SIGNATURE that verifies stands behind anything (options.covered,
//   given only when its signer is verified too, and the field of that signature). A document timestamp, validation data, white space and "it is only
//   metadata" have nobody behind them: they are harmless by what they ARE, never by who added them. So a
//   timestamp covers nothing: document properties are judged by what changed (housekeeping against the rest),
//   and /Perms by whether a signature covers the change.
//   WHAT ELSE is this object? An exception for a role (the document information, the XMP packet, everything under
//   the /DSS, the form dictionary, its /Fields list, its /DR and the categories of /DR written as objects of their
//   own (they may only gain entries), the /Annots list of a page) holds only for an object that
//   has no other use in the signed document, and only for the part of it the role needs. An object with such a
//   role that a page, the form or any other entry of the catalog also uses is judged as if it had no role.
//   "No other use" is a statement about what a VIEWER follows, and the comparison only has what the library
//   parsed (fix round 4b). So the walk that answers it gives up, and every exception with it, where the two can
//   differ: an object on the way that the library could not read, or of which the signed part holds another
//   definition than the one its cross-reference data names (./xrefAudit.js signedPicture); a reference whose
//   generation names no object while another generation of that number exists is followed to it (viewers differ);
//   the other value of a key that a dictionary gives twice is followed too. What the document information and
//   the dictionary of the XMP stream refer to is a use like any other (a title written as an object of its own
//   is compared as the title it is; anything else there is a part of the document).
//   A walk that gives up answers NOTHING (fix round 5, NOTES M29): the exception is withheld, but the object is
//   not thereby known to be a part of the document. It is judged by every other rule (a page is a page), and
//   when none of them knows it, nothing is recorded for it and the answer is classification "unknown", reason
//   "unreadable": the editor says that it does not know. It never passes on a guess and never condemns on one.
//   What is withheld is the EXCEPTION, not the rule (fix round 5b): the rule of a role still runs, and what it
//   REFUSES (a text annotation in the /Annots list, /XFA in the form) is a change that is not allowed in both
//   worlds, the one in which the object is only that list and the one in which something else uses it too. Only
//   what the rule would explain is "not known" (refusedWithoutWalk).
//   AND A USE THAT EVERY READER SEES IS A USE IN BOTH WORLDS (fix round 6, attack 6c). A walk that cannot be
//   confirmed as a whole is still confirmed in part: where a path from the catalog to the object runs only through
//   objects that the library and a viewer read the same way, "something else uses this object" is a fact, whatever
//   an unreadable object elsewhere holds. The exception then does not apply in either world and the object is
//   judged as one without a role (signedWalks: sure). Until round 6 the answer was "not known" for the exception
//   as a whole, and an XObject that a page draws through readable objects and that is also listed under /DSS could
//   be redrawn in a document with one unrelated unreadable object: "Cannot be verified" where it is Invalid.
//
// A third question came with fix round 5 (NOTES at its top):
//   WHAT DOES A READER SEE? A rule that compares two states compares what a reader is shown, not what the bytes
//   or the library say.
//   - The XMP packet (M26): a packet that a viewer does not read says nothing to its reader, whatever statements
//     it holds. Silent housekeeping exists only between two PLAIN packets, ones every reader reads (packetOf),
//     that say the same; a packet that is not plain on either side is a change of the document properties.
//   - Encrypted files (M28): a value is stored as ciphertext, and AES writes a new random initialisation vector
//     whenever a value is written again, so two stored strings with other bytes may say the same. Every rule
//     below compares the VALUES picture of both states (./pictures.js: decrypted where every viewer decrypts
//     and the bytes are a ciphertext; as stored, and never equal to a decrypted value, everywhere else). What
//     reads the FILE keeps the picture as stored: the audit of the cross-reference data, the picture a viewer
//     has of the signed document and the walks confirmed against it, stream extents, keys given twice, loose
//     bytes, references somebody may follow. Without the key (and with AES) the values picture is masked: the
//     rules see the structure of the document and nothing else, what they find is real, and the answer is
//     "unknown", reason "encrypted", unless one of them finds a change that is not allowed.
//   - The entry that marks a certification (M27) is a signer's own declaration: /Perms /DocMDP. Whose marker a
//     change took away is told to the caller (markers), who breaks that certification whoever signs later.
//
// A document timestamp says WHEN, never who: whoever composes the revision chooses what the widget of its field
// paints, and a time-stamp service stamps the hash it is sent, for everybody. So a timestamp (one that verifies
// or one that could not be checked here; one that does NOT verify explains nothing, not even its own field)
// never explains something a page can show: a widget of its field with
// room on a page (/Rect) and something to paint (/AP or /MK) is SIGN_CHANGE_TIMESTAMP_DRAWS. A widget without an
// area is what honest writers produce, with or without an (empty) appearance stream, and stays explained. Nor
// does anything but a signature that verifies stand for what a field DOES: a new field that carries an action
// (/A, /AA) and that no such signature fills is reported as the form field it is (SIGN_CHANGE_ANNOTATION_ADDED /
// SIGN_CHANGE_FIELD_ADDED).
// The widgets of a field are the field itself, its /Kids without a name, and every widget in the /Annots of a
// page that names the field as its /Parent (a viewer paints what a page lists, whatever /Kids says).
// A list of the signed document (the /Annots of a page, the /Fields of the form) may only GROW AT ITS END: the
// order of the annotations decides what lies on top, so a moved or repeated entry is a change of the page.
// Which signature dictionaries verify, which of them are timestamps and whose signer is verified is the
// caller's knowledge (options.signatureState, options.isTimestamp, options.isTrustedSigner); whether a later
// signature that verifies covers the compared state is options.covered. ./inspectSignatures.js walks the
// signatures from the last to the first, so that every stretch of the file is judged once.
//
// The parser reads every object in file order and ignores the cross-reference tables, which a viewer does
// not; ./xrefAudit.js therefore checks the cross-reference data written after the signature against this
// picture (objects freed, re-pointed or defined twice; a definition that readers read in two ways, because a
// stream ends elsewhere for a reader that resolves its /Length, or because a dictionary gives a key twice), and
// references of the signed document to objects that were supplied only later are reported too (also a
// reference inside an object the parser could not read, one that names another generation, and one that stands
// under a key the library does not keep because it takes a later key for the same one: ./pdfScan.js
// nameAsLibrary, ./xrefAudit.js shadowed). It remains a heuristic, not a proof: the hard facts are the byte-level
// ones (digest, coverage).
//
// Every finding is a code of ./codes.js (SIGN_CHANGE_...) with parameters; pages are numbered from 1 in the
// parameters because they go into sentences.

import { pdfLib } from "../lib.js";
import { asciiBytes, hexAsViewer, literalAsViewer, looseReferenceNumbers, nameTextOf, readUnsigned, scanRevisions, skipWhiteSpace, startsWithAt, textAsViewer } from "./pdfScan.js";
import { READ_ONLY_LOAD_OPTIONS, hasSharedReading, isMasked, loadPictures, objectsOf, printed, readingOf, refKey, sameObject, samePictures, storedLengthOf } from "./pictures.js";
import { MAX_PACKET_BYTES, readPlainXmpStatements, sameXmpStatements } from "./xmpStatements.js";
import { auditLaterXref, signedPicture } from "./xrefAudit.js";

const ALLOWED_CATALOG_KEYS = new Set(["AcroForm", "DSS", "Perms", "Extensions", "Version", "Metadata"]);
/** Catalog entries that say nothing a reader is shown: validation data and later signatures bring them along. */
const VALIDATION_DATA_CATALOG_KEYS = new Set(["Extensions", "Version"]);
const ALLOWED_ACROFORM_KEYS = new Set(["Fields", "SigFlags", "DR", "DA"]);
const ALLOWED_SIG_FIELD_KEYS = new Set(["V", "AP", "AS", "F", "M", "P", "Rect", "MK", "DA", "Lock", "Type", "Subtype"]);
/** Entries of the document information that every save refreshes (their mirrors in the XMP packet: ./xmpStatements.js). */
const INFO_HOUSEKEEPING_KEYS = new Set(["ModDate", "Producer"]);
/**
 * The one filter a PLAIN XMP packet may name, once (fix round 6, NOTES M33.1). Until then every filter the library
 * decodes was fine, alone or in a chain: "every reader reads the same" then rested on five decoders of the library
 * agreeing with those of every viewer for every input. Real packets are stored as they are or deflated; a packet
 * behind ASCIIHex, ASCII85, LZW, RunLength or a chain of filters has no plain reading, so that writing it again
 * reads as a change of the document properties (a warning), never as nothing.
 */
const PLAIN_PACKET_FILTER = "FlateDecode";
/** The decoded XMP data one inspection reads at most (a packet is read once, whichever look meets it): beyond that a packet has no plain reading. */
const MAX_PACKET_WORK = 4 * MAX_PACKET_BYTES;
/** The packets that are remembered per inspection (more of them are read again, within the work above). */
const MAX_PACKETS_KEPT = 64;
/** Entries of a stream dictionary that make its data something else for some readers: filter parameters, an external file. */
const PACKET_DETOURS = ["DecodeParms", "F", "FFilter", "FDecodeParms"];
/** Widgets looked at per field; a field with more of them counts as one that can paint (no honest field has that many). */
const MAX_WIDGETS = 1024;
const VALIDATION_DATA = "SIGN_CHANGE_VALIDATION_DATA";
const CATALOG_ENTRY = "SIGN_CHANGE_CATALOG_ENTRY";
const METADATA = "SIGN_CHANGE_METADATA";
const KW_OBJ = asciiBytes("obj");
const KW_XREF = asciiBytes("xref");
const KW_STARTXREF = asciiBytes("startxref");

export { READ_ONLY_LOAD_OPTIONS };
const UNDETERMINED = "SIGN_CHANGE_UNDETERMINED";

const numberOfKey = (key) => Number(key.slice(0, key.indexOf(" ")));

// One inspection compares the same signed document with every saved version after it, and each version with the
// one before it: what was worked out about a document is kept as long as that document lives.
const SIGNED = new WeakMap(); // PDFDocument of a signed part (as stored) -> { objects, byNumber, ... } (see signedFacts)
const PACKETS = new WeakMap(); // XMP stream -> its statements

/**
 * What is known about the document of a signed part, worked out once: its objects AS STORED (and the keys of every
 * object number), its objects as a reader is shown them (values: the same map for a file without encryption), and
 * what the comparison adds.
 */
function signedFacts(pictures) {
  let facts = SIGNED.get(pictures.stored);
  if (!facts) {
    facts = { ...objectsOf(pictures.stored), values: null, picture: undefined, walks: new Map(), held: null, unread: false, packets: { read: [], work: 0 } };
    facts.values = pictures.values === pictures.stored ? facts.objects : objectsOf(pictures.values).objects;
    SIGNED.set(pictures.stored, facts);
  }
  return facts;
}

/** Only validation data was added: at least one such item, and nothing but what it brings along. */
function isOnlyValidationData(classification, items) {
  return classification === "signatures-only"
    && items.some((item) => item.code === VALIDATION_DATA)
    && items.every((item) => item.code === VALIDATION_DATA
      || (item.code === CATALOG_ENTRY && item.allowed && !item.warning && VALIDATION_DATA_CATALOG_KEYS.has(item.params.key))
      || (item.code === METADATA && item.allowed && !item.warning && item.params.housekeeping === true));
}

/**
 * Something follows the signed part, or one of the saved versions after it, that does not begin like a saved
 * version (an object, a cross-reference table, "startxref"): bytes that belong to nothing, whatever is appended
 * behind them later. White space is nothing.
 */
/**
 * True when bytes that are not white space follow the end of the last saved version (or the signed part, when no
 * version ends after it): they belong to no saved version, however they begin. Asked only where the PDF library
 * gives up on the file as a whole, which is when nothing else can say that they changed nothing (check round
 * 4-2: an unfinished cross-reference section followed by "startxref x" otherwise read "Cannot be verified" after
 * a no-changes certification that the same section alone breaks).
 */
function hasUnfinishedTail(bytes, signedEnd) {
  let last = signedEnd;
  for (const revision of scanRevisions(bytes)) if (revision.end > last) last = revision.end;
  return skipWhiteSpace(bytes, last) < bytes.length;
}

function hasLooseBytes(bytes, signedEnd) {
  const starts = [signedEnd, ...scanRevisions(bytes).map((revision) => revision.end).filter((end) => end > signedEnd)];
  for (const start of starts) {
    const at = skipWhiteSpace(bytes, start);
    if (at >= bytes.length || startsWithAt(bytes, KW_XREF, at) || startsWithAt(bytes, KW_STARTXREF, at)) continue;
    const number = readUnsigned(bytes, at);
    const generationAt = number ? skipWhiteSpace(bytes, number.end) : -1;
    const generation = number && generationAt > number.end ? readUnsigned(bytes, generationAt) : null;
    if (!generation || !startsWithAt(bytes, KW_OBJ, skipWhiteSpace(bytes, generation.end))) return true;
  }
  return false;
}

/**
 * Two stretches of the file one after the other (signature -> a later signature that verifies -> what came
 * after that one), or the same stretch looked at where each saved version in it ends: the worse classification
 * wins, every item is kept once.
 */
export function joinChanges(first, second) {
  const items = [...first.items];
  for (const item of second.items) {
    if (!items.some((known) => known.code === item.code && JSON.stringify(known.params) === JSON.stringify(item.params))) items.push(item);
  }
  const kinds = [first.classification, second.classification];
  const classification = kinds.includes("other") ? "other" : kinds.includes("unknown") ? "unknown" : "signatures-only";
  return {
    classification,
    reason: classification === "unknown" ? (first.classification === "unknown" ? first.reason : second.reason) : null,
    items,
    unchanged: first.unchanged && second.unchanged,
    onlyValidationData: isOnlyValidationData(classification, items),
    // (the signed document of the FIRST stretch is the one the joined answer is about)
    certification: first.certification || null,
    markers: [...new Set([...(first.markers || []), ...(second.markers || [])])]
  };
}

/**
 * @param {Uint8Array} bytes      the file up to the state that is compared (the whole file, or the part a later
 *                                signature covers)
 * @param {number} signedEnd      end of the signed range (ByteRange c + d)
 * @param {object} [finalDoc]     `bytes` when already loaded: its pictures (./pictures.js loadPictures), or, for a
 *                                file without encryption, its PDFDocument loaded WITHOUT decryption
 * @param {object} [options]
 *   reading: how the WHOLE file is read (./pictures.js readingOf: its encryption and, when known, the key). A
 *       caller that brings no documents may leave it out: it is worked out from `bytes`, with options.password
 *       and the empty user password
 *   password: the document password the caller knows (only looked at when `reading` is not given)
 *   signatureState: (objectKey: "12 0") => "verified" | "unchecked" | "failed" | "earlier" | null
 *       what the caller knows about a signature dictionary: a signature made after signedEnd that verifies /
 *       could not be checked / does not verify, a signature of the signed part, or no signature at all.
 *       Without it no signature field is ever explained.
 *   isTimestamp: (objectKey: "12 0") => boolean
 *       true when that signature dictionary is a document timestamp (a dictionary that calls itself one,
 *       /SubFilter /ETSI.RFC3161 or /Type /DocTimeStamp, is treated as one whatever the caller says)
 *   isTrustedSigner: (objectKey: "12 0") => boolean
 *       true when the signer of that signature is verified (its certificate leads to one the user trusts)
 *   covered: true when a later SIGNATURE that verifies and whose signer is verified (never a document
 *       timestamp, never a signer the user does not trust) covers everything this comparison sees: its signed
 *       range includes `bytes`
 *   signedDoc: the signed prefix when already loaded (pictures, or a PDFDocument as for finalDoc)
 *   earlierVersion: the file up to where the saved version BEFORE the last one of `bytes` ends (pictures or a
 *       PDFDocument), when several versions follow the signed part: the objects it holds are not reported again
 *       as unused data
 *   packets: { read: [], work: 0 } of the caller, the same object for every comparison of one inspection: the
 *       XMP packets that were read (each once, whichever comparison meets it) and the decoded data read so far
 * @returns {Promise<{ classification: "signatures-only" | "other" | "unknown", reason: string | null,
 *                     items: { code: string, params: object, allowed: boolean, warning?: true }[],
 *                     unchanged: boolean, onlyValidationData: boolean,
 *                     certification: string | null, markers: string[] }>}
 *          classification "signatures-only": nothing that is not allowed (items with warning: true may be
 *          among them); reason (classification "unknown"): "load-failed" | "page-tree" (with "load-failed" the
 *          items may hold SIGN_CHANGE_UNEXPLAINED_DATA: bytes that begin no saved version are that, read or
 *          not) | "encrypted" (the file is encrypted and its key is not known: with AES a difference between two
 *          stored values proves nothing, NOTES M28) | "unreadable" (a walk through the signed document that an
 *          exception rests on could not be confirmed, and an object with such a role changed: neither explained
 *          nor known to be a change, NOTES M29) | "failed" (the comparison stumbled over the document: fix round
 *          6). Every "unknown" answer comes with the item SIGN_CHANGE_UNDETERMINED { reason } (fix round 6: the
 *          first two came without it, and the card named no reason), and with whatever else was found: a change
 *          that is not allowed found by another rule makes the answer "other" as always;
 *          unchanged: no object of the document differs or was added (trailing bytes that are not a revision)
 *          certification: the signature dictionary ("12 0") that the catalog of the SIGNED document names as the
 *          certification of the document (/Perms /DocMDP), or null. markers: that dictionary when the compared
 *          state no longer names it there (the entry is gone, /Perms is gone, another object or another generation
 *          is named), else []. The item SIGN_CHANGE_CATALOG_ENTRY { key: "Perms" } of such a change carries the
 *          parameter certification: "12 0" for the caller, who turns it into marker: true on the card of that
 *          certification and drops it everywhere else (fix round 5, NOTES M27).
 */
export async function classifyChangesAfter(bytes, signedEnd, finalDoc = null, options = {}) {
  // A COMPARISON THAT STUMBLES DOES NOT KNOW, AND SAYS WHAT IT KNEW (fix round 6, attack 6c). The rules below read
  // a document somebody prepared, and something in it may throw where nobody expected it (a name of 125,000 bytes
  // made the library's own decoding of names throw, in whatever dictionary a later version wrote it). Until round 6
  // that left this function as an exception, and the caller threw away every look of the stretch with it. Now the
  // answer is "unknown", reason "failed", for this comparison alone, and it still carries what was read before
  // the rules started: the certification the signed document names, and whether the later state still names it.
  const known = { certification: null, markers: [] };
  try {
    return await compareStates(bytes, signedEnd, finalDoc, options, known);
  } catch {
    return { classification: "unknown", reason: "failed", items: [{ code: UNDETERMINED, params: { reason: "failed" }, allowed: true }], unchanged: false, onlyValidationData: false, certification: known.certification, markers: known.markers };
  }
}

/** The comparison itself (see classifyChangesAfter). known: receives the certification facts as soon as they are read. */
async function compareStates(bytes, signedEnd, finalDoc, options, known) {
  const { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFNumber, PDFNull, PDFString, PDFHexString } = pdfLib;
  const signatureState = typeof options.signatureState === "function" ? options.signatureState : () => null;
  const isTimestamp = typeof options.isTimestamp === "function" ? options.isTimestamp : () => false;
  const isTrustedSigner = typeof options.isTrustedSigner === "function" ? options.isTrustedSigner : () => false;
  const covered = options.covered === true;
  // ---- the two pictures of both states (./pictures.js) ---------------------------------------------------------
  const asPictures = (given) => (given && given.stored ? given : given ? samePictures(given) : null);
  let reading = options.reading || null;
  let first = asPictures(options.signedDoc);
  let second = asPictures(finalDoc);
  if (!options.reading && (!first || !second)) {
    // (a caller that brings no documents: how the file is read is worked out here)
    let whole = null;
    try {
      whole = await PDFDocument.load(bytes, READ_ONLY_LOAD_OPTIONS);
    } catch {
      /* judged below, where the state is loaded */
    }
    reading = await readingOf(bytes, whole, [options.password]);
    if (!second && whole && !reading.encrypted) second = samePictures(whole);
  }
  /** The file is encrypted and its key is not known: what cannot be read is not read BECAUSE of that. */
  const blind = Boolean(reading && reading.encrypted && !reading.access);
  // The entry that marks a certification (fix round 5, NOTES M27): the catalog names the certifying signature under
  // /Perms /DocMDP. That is a signer's own declaration, not a setting that signing may update: who took it away, or
  // pointed it at another signature (or at another generation of the number), is told to the caller with the
  // answer, whoever signs later and wherever /Perms is written.
  // WHICH signature the signed document names is a fact of the signed document, and EVERY answer carries it, also
  // one that could not read the later state (fix round 5b, review 5: the answer "the pages of this version cannot
  // be read" came without it, and the caller takes the certification of a stretch from the first look at it; one
  // such version in front of the one that removes the marker made the violation disappear).
  /** The signature a state names as the certification ("12 0"); null: none; undefined: the state has no catalog that can be read. */
  const markerOf = (pictures) => {
    let catalog;
    try {
      catalog = pictures.values.catalog;
    } catch {
      return undefined;
    }
    if (!(catalog instanceof PDFDict)) return undefined;
    const entry = catalog.get(PDFName.of("Perms"));
    const perms = entry instanceof PDFRef ? pictures.values.context.lookup(entry) : entry;
    const value = perms instanceof PDFDict ? perms.get(PDFName.of("DocMDP")) : null;
    return value instanceof PDFRef ? refKey(value) : null;
  };
  let signedMarker = null;
  let markerGone = false;
  /** Nothing could be compared (reason), or not everything (see the end of this function). */
  const unknown = (reason) => {
    const why = blind ? "encrypted" : reason;
    // (every answer that does not know says why: fix round 6)
    const items = [{ code: UNDETERMINED, params: { reason: why }, allowed: true }];
    return { classification: "unknown", reason: why, items, unchanged: false, onlyValidationData: false, certification: signedMarker, markers: markerGone ? [signedMarker] : [] };
  };
  try {
    if (!first) first = await loadPictures(bytes.subarray(0, signedEnd), reading);
  } catch {
    return unknown("load-failed");
  }
  signedMarker = markerOf(first) || null;
  known.certification = signedMarker;
  try {
    if (!second) second = await loadPictures(bytes, reading);
  } catch {
    // The library gives up on the file as it is now (a few bytes appended by anybody can make it do so). What the
    // bytes themselves say is still said: data that begins no saved version belongs to nothing, whatever follows.
    // (and so is what follows the last saved version, whatever it begins like: check round 4-2)
    const loose = !covered && (hasLooseBytes(bytes, signedEnd) || hasUnfinishedTail(bytes, signedEnd)) ? [{ code: "SIGN_CHANGE_UNEXPLAINED_DATA", params: {}, allowed: true, warning: true }] : [];
    const answer = unknown("load-failed");
    return { ...answer, items: [...answer.items, ...loose] };
  }
  // (a later state whose catalog cannot be read says nothing about the marker: not known, not gone)
  const laterMarker = markerOf(second);
  markerGone = signedMarker !== null && laterMarker !== undefined && laterMarker !== signedMarker;
  if (markerGone) known.markers = [signedMarker];
  // WHAT A READER IS SHOWN is what every rule below compares: `before` and `after` are the VALUES pictures (for a
  // file without encryption: the documents themselves). What reads the FILE takes the pictures as stored: the audit
  // of the cross-reference data, the walks that are confirmed against it, the search for references somebody may
  // follow. (Decryption changes strings and the data of streams only: both pictures hold the same objects under the
  // same numbers, with the same references.)
  const before = first.values;
  const after = second.values;
  /** Not everything two states say can be read: "encrypted" (values masked: the key is not known and they may be AES ciphertext). */
  let undetermined = first.undetermined || second.undetermined || null;
  /** An object with a role changed while the walk its exception rests on could not be confirmed (NOTES M29). */
  let unreadable = false;
  const name = (text) => PDFName.of(text);
  const lookupIn = (doc, object) => (object instanceof PDFRef ? doc.context.lookup(object) : object);
  const dictKeys = (dict) => dict.entries().map(([key]) => nameTextOf(key));
  const nameValue = (object) => (object instanceof PDFName ? nameTextOf(object) : null);
  const isNothing = (object) => object === undefined || object === null || object === PDFNull;
  const isStream = (object) => Boolean(object && object.dict instanceof PDFDict && typeof object.getContents === "function");

  const signed = signedFacts(first);
  const beforeObjects = signed.values;
  const storedBeforeObjects = signed.objects;
  const { objects: afterObjects, byNumber: afterByNumber } = objectsOf(after);
  const storedAfterObjects = second.values === second.stored ? afterObjects : objectsOf(second.stored).objects;

  const added = new Set();
  const changed = [];
  for (const [key, object] of afterObjects) {
    if (!beforeObjects.has(key)) added.add(key);
    else if (!sameObject(beforeObjects.get(key), object)) changed.push(key);
  }
  const removed = [...beforeObjects.keys()].filter((key) => !afterObjects.has(key));

  const items = [];
  const other = (code, params = {}) => items.push({ code, params, allowed: false });
  const fine = (code, params = {}) => items.push({ code, params, allowed: true });
  const unexplained = (code, params = {}) => items.push({ code, params, allowed: true, warning: true });
  /** A change that is explained only when a later signature that verifies covers it (nobody else stands behind it). */
  const maintenance = (code, params) => (covered ? fine : unexplained)(code, { ...params, covered });
  /** A later signature or document timestamp that verifies is explained by this comparison (its field is judged below). */
  let laterVerified = false;

  // what the cross-reference data after the signature does to the objects a viewer resolves (its findings are
  // added behind those of the comparison)
  const audit = await auditLaterXref(bytes, signedEnd, storedBeforeObjects, storedAfterObjects, sameObject, {
    openContainer: second.openContainer,
    // (the key of revisions 2 to 4 is made from the first /ID: another one in a later trailer is another key)
    firstIdMatters: Boolean(reading && reading.encrypted && reading.facts.version !== 5),
    blind
  });
  if (audit.undetermined) undetermined = undetermined || "encrypted";

  // roles in the signed document. The document information is the one the trailer names that a VIEWER uses (the
  // audit knows it); where no cross-reference data follows the signed part, that is the one the parser read.
  const rootRef = before.context.trailerInfo.Root;
  const infoRef = audit.info ? audit.info.before : before.context.trailerInfo.Info;
  const rootKey = rootRef instanceof PDFRef ? refKey(rootRef) : null;
  const infoKey = infoRef instanceof PDFRef ? refKey(infoRef) : null;
  const afterRootRef = after.context.trailerInfo.Root;
  const afterInfoRef = audit.info ? audit.info.after : after.context.trailerInfo.Info;
  if (rootKey && afterRootRef instanceof PDFRef && refKey(afterRootRef) !== rootKey) other("SIGN_CHANGE_CATALOG_REPLACED");

  let beforePages;
  let afterPages;
  let beforeCatalog;
  let afterCatalog;
  try {
    beforePages = before.getPages();
    afterPages = after.getPages();
    beforeCatalog = before.catalog;
    afterCatalog = after.catalog;
  } catch {
    return unknown("page-tree");
  }
  if (!(beforeCatalog instanceof PDFDict) || !(afterCatalog instanceof PDFDict)) return unknown("page-tree");
  const pageIndexByKey = new Map(beforePages.map((page, index) => [refKey(page.ref), index]));
  if (afterPages.length !== beforePages.length) other("SIGN_CHANGE_PAGE_COUNT", { before: beforePages.length, after: afterPages.length });
  else {
    afterPages.forEach((page, index) => {
      if (refKey(page.ref) !== refKey(beforePages[index].ref)) other("SIGN_CHANGE_PAGE_REPLACED", { page: index + 1 });
    });
  }

  // (the entry that marks a certification, /Perms /DocMDP: read where the two states were loaded, see signedMarker)

  const acroFormEntry = beforeCatalog.get(name("AcroForm"));
  const beforeAcroFormKey = acroFormEntry instanceof PDFRef ? refKey(acroFormEntry) : null;
  const metadataRef = beforeCatalog.get(name("Metadata"));
  const metadataKey = metadataRef instanceof PDFRef ? refKey(metadataRef) : null;

  // ---- what else an object is: the uses of the objects of a document -------------------------------------------
  /**
   * The objects (keys "12 0") that can be reached from `roots` (values, dictionaries, arrays, streams) in a picture
   * of a document (`objects`, with the keys of every object number in `byNumber`): every reference is followed,
   * every object visited once, with no limit of depth and no recursion. A reference is followed to EVERY generation
   * of its object number (some viewers ignore the generation, so "12 1 R" may be object "12 0" for them).
   * counts: a Map that receives, per object number, how many references to it were met. Without a picture no
   * reference is followed: the result is what the roots themselves refer to.
   */
  const reach = (objects, byNumber, roots, counts = null) => {
    const seen = new Set();
    const stack = [...roots];
    while (stack.length) {
      const value = stack.pop();
      if (value instanceof PDFRef) {
        if (counts) counts.set(value.objectNumber, (counts.get(value.objectNumber) || 0) + 1);
        const key = refKey(value);
        if (!seen.has(key)) {
          seen.add(key);
          if (objects && objects.has(key)) stack.push(objects.get(key));
        }
        const others = byNumber ? byNumber.get(value.objectNumber) : null;
        if (others && (others.length > 1 || others[0] !== key)) {
          for (const other of others) {
            if (seen.has(other)) continue;
            seen.add(other);
            stack.push(objects.get(other));
          }
        }
      } else if (value instanceof PDFDict) {
        for (const [, entry] of value.entries()) stack.push(entry);
      } else if (value instanceof PDFArray) {
        for (let i = 0; i < value.size(); i++) stack.push(value.get(i));
      } else if (isStream(value)) {
        stack.push(value.dict);
      }
    }
    return seen;
  };
  const catalogEntriesWithout = (...left) => beforeCatalog.entries().filter(([key]) => !left.includes(nameTextOf(key))).map(([, value]) => value);
  /** Text in the document information written as an object of its own ("12 0"): compared as the text it is. */
  const infoTexts = new Set();
  /** What else the document information and the dictionary of the XMP stream refer to: uses like any other. */
  const propertyUses = [];
  const signedInfo = lookupIn(before, infoRef);
  if (signedInfo instanceof PDFDict) {
    for (const [, value] of signedInfo.entries()) {
      const target = lookupIn(before, value);
      if (value instanceof PDFRef && (target instanceof PDFString || target instanceof PDFHexString)) infoTexts.add(refKey(value));
      else propertyUses.push(value);
    }
  }
  const signedPacket = lookupIn(before, metadataRef);
  if (isStream(signedPacket)) propertyUses.push(signedPacket.dict);
  /**
   * The walks through the signed document that the role exceptions rest on, each confirmed against the picture a
   * VIEWER has of that document (see the head of this file): null when a walk cannot be trusted.
   *   elsewhere    what something other than the /DSS and the XMP packet uses: whatever can be reached from the
   *                catalog when its /DSS and /Metadata entries are left out, the catalog itself, what the trailer
   *                needs to read the file (/Encrypt), and what the document information and the dictionary of the
   *                XMP stream refer to
   *   besideForm   what can be reached by a path that does not go through the catalog's /AcroForm entry
   *   referrers    per object number, how many references the signed document holds
   */
  const signedWalks = async () => {
    const id = `${infoKey} ${metadataKey}`;
    if (!signed.walks.has(id)) {
      const picture = viewerPicture();
      const trailer = before.context.trailerInfo;
      const viewerRoot = picture ? picture.trailer.get(name("Root")) : null;
      // (a viewer that starts at another catalog than the library has another document)
      const usable = Boolean(picture) && Boolean(rootKey) && viewerRoot instanceof PDFRef && refKey(viewerRoot) === rootKey;
      // the objects the roots are read from: the catalog, the document information, the XMP stream
      const starts = [rootKey, infoKey, metadataKey].filter(Boolean);
      const confirmed = async (roots, counts = null) => {
        if (!usable) return null;
        const extra = [];
        const known = new Set();
        for (let round = 0; round < 16; round++) {
          if (counts) counts.clear();
          const seen = reach(storedBeforeObjects, signed.byNumber, [...roots, ...extra], counts);
          let grew = false;
          for (const key of [...starts, ...seen]) {
            const answer = await picture.confirm(numberOfKey(key));
            if (!answer.ok) return null;
            for (const more of answer.more) {
              if (seen.has(more) || known.has(more)) continue;
              known.add(more);
              extra.push(refOf(more));
              grew = true;
            }
          }
          if (!grew) return seen;
        }
        return null;
      };
      /**
       * The lower bound of a walk that could not be confirmed as a whole (fix round 6): the objects ("12 0") that
       * the roots refer to through objects EVERY reader reads the same way. An object a viewer does not have in the
       * definition the library kept, or in one that says two things, is a dead end here, not the end of the walk:
       * what it refers to is not known, what led to it is. counts: per object number, the references met on the way.
       * Nothing is certain without a picture of the viewer, or when the catalog itself is no such object.
       */
      const surely = async (roots, counts = null) => {
        const referred = new Set();
        if (!usable) return referred;
        const start = await picture.confirm(numberOfKey(rootKey));
        if (!start.ok || start.key !== rootKey || !start.plain) return referred;
        const entered = new Set();
        const stack = [...roots];
        while (stack.length) {
          const value = stack.pop();
          if (value instanceof PDFRef) {
            if (counts) counts.set(value.objectNumber, (counts.get(value.objectNumber) || 0) + 1);
            const key = refKey(value);
            referred.add(key);
            if (entered.has(key)) continue;
            entered.add(key);
            const answer = await picture.confirm(value.objectNumber);
            if (answer.ok && answer.key === key && answer.plain && storedBeforeObjects.has(key)) stack.push(storedBeforeObjects.get(key));
          } else if (value instanceof PDFDict) {
            for (const [, entry] of value.entries()) stack.push(entry);
          } else if (value instanceof PDFArray) {
            for (let i = 0; i < value.size(); i++) stack.push(value.get(i));
          } else if (isStream(value)) {
            stack.push(value.dict);
          }
        }
        return referred;
      };
      const encryption = [trailer.Encrypt, picture ? picture.trailer.get(name("Encrypt")) : null];
      const referrers = new Map();
      const walks = {
        elsewhere: await confirmed([...catalogEntriesWithout("DSS", "Metadata"), ...encryption, ...propertyUses]),
        besideForm: await confirmed([...catalogEntriesWithout("AcroForm"), ...encryption, infoRef]),
        referrers: (await confirmed([beforeCatalog, ...encryption, infoRef], referrers)) ? referrers : null,
        sure: { elsewhere: new Set(), besideForm: new Set(), referrers: new Map() }
      };
      if (walks.elsewhere && rootKey) walks.elsewhere.add(rootKey);
      // (asked only for a walk that is not known as a whole)
      if (!walks.elsewhere) {
        walks.sure.elsewhere = await surely(catalogEntriesWithout("DSS", "Metadata"));
        if (walks.sure.elsewhere.size && rootKey) walks.sure.elsewhere.add(rootKey);
      }
      if (!walks.besideForm) walks.sure.besideForm = await surely([...catalogEntriesWithout("AcroForm"), infoRef]);
      if (!walks.referrers) await surely([beforeCatalog, infoRef], walks.sure.referrers);
      signed.walks.set(id, walks);
    }
    return signed.walks.get(id);
  };
  /** The picture a viewer has of the signed document (./xrefAudit.js signedPicture; null: none that can be read). */
  const viewerPicture = () => {
    if (signed.picture === undefined) signed.picture = signedPicture(bytes.subarray(0, signedEnd), storedBeforeObjects, sameObject, { openContainer: first.openContainer });
    return signed.picture;
  };
  /**
   * Set before the changed objects are judged, when one of them has a role (signedWalks). A walk that is null could
   * not be confirmed; sure then holds the part of it that is certain for every reader (see surely).
   */
  let walks = { elsewhere: null, besideForm: null, referrers: null, sure: { elsewhere: new Set(), besideForm: new Set(), referrers: new Map() } };
  let underDss = null;
  /** Everything under the /DSS of the signed document (validation data may grow). */
  const isUnderDss = (key) => {
    if (!underDss) underDss = reach(beforeObjects, signed.byNumber, [beforeCatalog.get(name("DSS"))]);
    return underDss.has(key);
  };
  /** How many references to the object the signed document holds (asked only where that walk is confirmed). */
  const referenceCount = (key) => walks.referrers.get(numberOfKey(key)) || 0;

  // ---- without the key: what a viewer has and this comparison cannot read --------------------------------------
  // The objects inside the object streams of an encrypted file cannot be read here without its key, but a viewer
  // has them. So an object that "appears" after the signed part under the number of such an object was not ADDED
  // (and nothing was supplied to a reference that led nowhere): it was written again, and whether it says what it
  // said is not known. The same for a document information that sits in a container.
  let infoHidden = false;
  if (blind) {
    const picture = viewerPicture();
    /** The signed document holds an object of this number for a viewer, and it could not be read here. */
    const hidden = async (key) => !picture || !(await picture.confirm(numberOfKey(key))).ok;
    for (const key of [...added]) {
      if (!(await hidden(key))) continue;
      added.delete(key);
      undetermined = undetermined || "encrypted";
    }
    infoHidden = Boolean(infoKey) && !beforeObjects.has(infoKey) && await hidden(infoKey);
    if (infoHidden) undetermined = undetermined || "encrypted";
  }

  // ---- document properties: judged by WHAT changed, whoever wrote it -------------------------------------------
  /**
   * An entry of the document information as a reader sees it: its text, however the string is written.
   * TWO READERS (fix round 6): "the same text" is the same text FOR THE VIEWER AS WELL. The library and pdf.js read
   * a string differently in places (an octal escape above \377, "\" with CR LF behind it, the PDFDocEncoding table,
   * a UTF-8 byte order mark, a language tag between two ESC characters): until round 6 the library's decoding alone
   * decided, and a title that pdf.js shows as another one read "housekeeping". The answer holds both readings, so
   * two entries are the same only when both readers call them the same; nothing is the same that was not before.
   */
  const infoText = (doc, value) => {
    const object = lookupIn(doc, value);
    if (isNothing(object)) return null;
    if (object instanceof PDFString || object instanceof PDFHexString) {
      try {
        const shown = textAsViewer(object instanceof PDFString ? literalAsViewer(object.value) : hexAsViewer(object.value));
        return `text:${object.decodeText()}\u0000viewer:${shown}`;
      } catch {
        /* not a text string: compared as written */
      }
    }
    return `raw:${object.toString()}`;
  };
  /**
   * "same" | "housekeeping" (only what every save refreshes differs: /ModDate, /Producer, the way a text is
   * written) | "changed" (anything else: another title, author ..., a key that appears or disappears)
   */
  const infoChange = () => {
    // (a document information that cannot be read without the key: nothing is said about it; see above)
    if (infoHidden) return "same";
    const was = lookupIn(before, infoRef);
    const now = lookupIn(after, afterInfoRef);
    const noneBefore = isNothing(was);
    const noneAfter = isNothing(now);
    if (noneBefore && noneAfter) return "same";
    if ((!noneBefore && !(was instanceof PDFDict)) || (!noneAfter && !(now instanceof PDFDict))) return noneBefore || noneAfter || !sameObject(was, now) ? "changed" : "same";
    // Every entry is compared as the text a reader is shown: an entry that is an object of its own ("/Title 15 0 R")
    // can change without the dictionary changing, so two dictionaries that print the same are not yet the same.
    const keys = new Set([...(noneBefore ? [] : dictKeys(was)), ...(noneAfter ? [] : dictKeys(now))]);
    let refreshed = false;
    for (const key of keys) {
      const x = noneBefore ? null : infoText(before, was.get(name(key)));
      const y = noneAfter ? null : infoText(after, now.get(name(key)));
      if (x === y) continue;
      if (!INFO_HOUSEKEEPING_KEYS.has(key)) return "changed";
      refreshed = true;
    }
    if (refreshed || noneBefore || noneAfter) return "housekeeping";
    return sameObject(was, now) ? "same" : "housekeeping";
  };
  // ONE PACKET IS READ ONCE (fix round 6, review 6). Every look at a saved version parses the file again, so the
  // same packet is another object in every look, and it was read again in every look: a packet of 16 KB that
  // inflates to 8 MB, in a file with 47 empty versions behind it, kept one inspection busy for minutes. What was
  // read is remembered by what the stream IS (its dictionary and its data as stored), for the whole inspection
  // (options.packets, shared by the caller) or else for the signed document; and the decoded data read in all is
  // bounded: beyond that a packet has no plain reading (it then counts as changed, which is the safe direction).
  const packetStore = options.packets && Array.isArray(options.packets.read) ? options.packets : signed.packets;
  const sameData = (a, b) => {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  };
  /** The statements of the data of an XMP stream in the reading every viewer shares (null: it has no such reading). */
  const plainStatements = (object) => {
    if (!PACKETS.has(object)) {
      let found = null;
      try {
        const stored = object.getContents();
        const dict = printed(object.dict);
        const known = packetStore.read.find((entry) => entry.dict === dict && sameData(entry.stored, stored));
        if (known) found = known.statements;
        else if (packetStore.work <= MAX_PACKET_WORK) {
          // (a packet longer than the reader takes is not even decoded further: a few bytes can inflate to gigabytes)
          const data = pdfLib.decodePDFRawStream(object).getBytes(MAX_PACKET_BYTES + 1);
          packetStore.work += data.length;
          if (data.length <= MAX_PACKET_BYTES) found = readPlainXmpStatements(data);
          if (packetStore.read.length < MAX_PACKETS_KEPT) packetStore.read.push({ dict, stored, statements: found });
        }
      } catch {
        /* not readable */
      }
      PACKETS.set(object, found);
    }
    return PACKETS.get(object);
  };
  /**
   * Does a viewer of the signed document have exactly this object ("12 0"), in a definition that every reader reads
   * the same way? (The library keeps the last definition of a number, scans to the first "endstream" and keeps the
   * last value of a key given twice; a viewer follows the cross-reference data and resolves /Length.)
   */
  const viewerReads = async (key) => {
    const picture = viewerPicture();
    // (no picture of the signed document at all: nothing about it can be confirmed, which is not known, not "no")
    if (!picture) return null;
    const answer = await picture.confirm(numberOfKey(key));
    return answer.ok && answer.plain && answer.key === key;
  };
  /**
   * The XMP packet of a state of the document: { object, plain, statements }.
   * WHAT DOES A READER SEE (fix round 5, NOTES M26)? A packet says something to a reader only when that reader
   * reads it, and viewers differ in what they read: pdf.js wants /Type /Metadata and /Subtype /XML, applies every
   * filter with its parameters and takes the result for UTF-8. So a packet is PLAIN only in the form every reader
   * reads: the catalog names it by a reference; it is a stream whose dictionary says /Type /Metadata and /Subtype
   * /XML (as names, resolved when they are objects of their own); no /DecodeParms, no external file (/F, /FFilter,
   * /FDecodeParms); no /Filter, or /FlateDecode once (a name, or an array with that one name: NOTES M33.1; any
   * other filter and every chain of filters is one more decoder that every reader would have to share); a /Length that says where the
   * data the library read ends; data that is strict UTF-8 and well formed for the statement reader; in an encrypted
   * file, data that every viewer decrypts, or that none does (./pictures.js hasSharedReading). For an object
   * of the signed part, the definition a viewer resolves must be the one the library kept, read in one way (what
   * is written after the signed part is checked by ./xrefAudit.js). No packet at all is a plain packet without
   * statements.
   */
  const packetOf = async (doc, catalog) => {
    const entry = catalog.get(name("Metadata"));
    const object = lookupIn(doc, entry);
    if (isNothing(object)) return { object: null, plain: true, statements: [] };
    const packet = { object, plain: false, statements: null };
    if (!(entry instanceof PDFRef) || !isStream(object)) return packet;
    const resolved = (key) => lookupIn(doc, object.dict.get(name(key)));
    if (nameValue(resolved("Type")) !== "Metadata" || nameValue(resolved("Subtype")) !== "XML") return packet;
    if (PACKET_DETOURS.some((key) => !isNothing(resolved(key)))) return packet;
    const filter = resolved("Filter");
    const filters = isNothing(filter) ? [] : filter instanceof PDFArray ? filter.asArray().map((item) => lookupIn(doc, item)) : [filter];
    if (filters.length > 1 || (filters.length === 1 && nameValue(filters[0]) !== PLAIN_PACKET_FILTER)) return packet;
    const length = resolved("Length");
    if (!(length instanceof PDFNumber) || length.asNumber() !== storedLengthOf(object) || !hasSharedReading(object)) return packet;
    // (a definition of the signed part: the signed packet, or an object of the signed part that is the packet now)
    const key = refKey(entry);
    if (doc === before || (beforeObjects.has(key) && !changed.includes(key))) {
      const read = await viewerReads(key);
      if (read === null) packet.unconfirmed = true;
      if (!read) return packet;
    }
    packet.statements = plainStatements(object);
    packet.plain = packet.statements !== null;
    return packet;
  };
  /**
   * The same three answers for the XMP packet of the catalog. "housekeeping" only between two PLAIN packets that say
   * the same (their statements are compared, not their text): a packet that some reader does not read says nothing
   * to that reader, whatever statements it holds, so writing "the same packet" in another form can change the
   * title a reader is shown. "same": no packet on both sides, or the same object unchanged and read the same way.
   */
  const xmpChange = async () => {
    const was = await packetOf(before, beforeCatalog);
    const now = await packetOf(after, afterCatalog);
    if (!was.object && !now.object) return "same";
    const saysTheSame = was.plain && now.plain && sameXmpStatements(was.statements, now.statements);
    if (was.object && now.object && sameObject(was.object, now.object) && (saysTheSame || (!was.plain && !now.plain))) return "same";
    // Without the key of an AES file the data of a packet says nothing either way (the values picture is masked):
    // whether anything differs is not known, which is said once, for the whole answer. (RC4 without the key stays
    // the comparison as stored: other bytes are another packet there, and it reads as the change it may be.)
    if ([was.object, now.object].some(isMasked)) {
      undetermined = undetermined || "encrypted";
      return "same";
    }
    // The signed part has no cross-reference data that can be read, so which definition of the packet a viewer has
    // could not be confirmed: not known either (NOTES M29: the editor says so, and neither passes nor condemns)
    if (was.unconfirmed || now.unconfirmed) {
      unreadable = true;
      return "same";
    }
    return saysTheSame ? "housekeeping" : "changed";
  };
  for (const [what, change] of [["info", infoChange()], ["xmp", await xmpChange()]]) {
    // housekeeping is explained whoever wrote it (no warning, nothing said); anything else needs a signature behind it
    if (change === "housekeeping") fine(METADATA, { what, covered, housekeeping: true });
    else if (change === "changed") maintenance(METADATA, { what });
  }

  const isSignatureField = (doc, dict) => {
    let current = dict;
    for (let i = 0; i < 8 && current instanceof PDFDict; i++) {
      const type = nameValue(lookupIn(doc, current.get(name("FT"))));
      if (type) return type === "Sig";
      current = lookupIn(doc, current.get(name("Parent")));
    }
    return false;
  };
  const isSignatureWidget = (doc, ref) => {
    const dict = lookupIn(doc, ref);
    if (!(dict instanceof PDFDict)) return false;
    return nameValue(lookupIn(doc, dict.get(name("Subtype")))) === "Widget" && isSignatureField(doc, dict);
  };
  const refList = (doc, value) => {
    const array = lookupIn(doc, value);
    if (!(array instanceof PDFArray)) return [];
    const out = [];
    for (let i = 0; i < array.size(); i++) {
      const item = array.get(i);
      out.push(item instanceof PDFRef ? refKey(item) : `direct:${item.toString()}`);
    }
    return out;
  };
  const refOf = (key) => {
    const [objectNumber, generation] = key.split(" ").map(Number);
    return PDFRef.of(objectNumber, generation);
  };

  /** Compares two dictionaries key by key; returns the names of the keys whose value differs. */
  const differingKeys = (a, b) => {
    const keys = new Set([...dictKeys(a), ...dictKeys(b)]);
    const out = [];
    for (const key of keys) {
      const x = a.get(name(key));
      const y = b.get(name(key));
      if ((x === undefined) !== (y === undefined) || (x && y && x.toString() !== y.toString())) out.push(key);
    }
    return out;
  };

  // ---- signature fields: who fills them, and whether they can paint -------------------------------------------
  /** The key of the field a dictionary belongs to: its own, or (a widget without a name) the one of its /Parent. */
  const fieldKeyOf = (doc, key) => {
    let current = key;
    for (let i = 0; i < 8; i++) {
      const dict = doc.context.lookup(refOf(current));
      if (!(dict instanceof PDFDict) || dict.get(name("T"))) return current;
      const parent = dict.get(name("Parent"));
      if (!(parent instanceof PDFRef) || !(doc.context.lookup(parent) instanceof PDFDict)) return current;
      current = refKey(parent);
    }
    return current;
  };
  let adopted = null;
  /**
   * The widgets in the /Annots of the pages of the compared state that belong to a field through their /Parent:
   * a viewer paints every annotation a page lists, whether or not the field names it among its /Kids.
   */
  const adoptedBy = (fieldKey) => {
    if (!adopted) {
      adopted = new Map();
      for (const page of afterPages) {
        for (const key of refList(after, page.node.get(name("Annots")))) {
          if (key.startsWith("direct:")) continue;
          const dict = after.context.lookup(refOf(key));
          if (!(dict instanceof PDFDict) || dict.get(name("T")) || !(dict.get(name("Parent")) instanceof PDFRef)) continue;
          const owner = fieldKeyOf(after, key);
          if (owner === key) continue;
          if (!adopted.has(owner)) adopted.set(owner, []);
          adopted.get(owner).push(key);
        }
      }
    }
    return adopted.get(fieldKey) || [];
  };
  /**
   * The dictionaries that carry /Rect, /AP and /MK for a field of the compared state: the field itself, its
   * /Kids without a name, and the widgets on the pages that name it as their /Parent. complete: false when there
   * are more of them than are looked at.
   */
  const widgetsOf = (fieldKey, field) => {
    const list = [{ key: fieldKey, dict: field }];
    const known = new Set([fieldKey]);
    let complete = true;
    const add = (key, dict) => {
      if (key !== null && known.has(key)) return;
      if (list.length >= MAX_WIDGETS) complete = false;
      else {
        if (key !== null) known.add(key);
        list.push({ key, dict });
      }
    };
    const kids = lookupIn(after, field.get(name("Kids")));
    if (kids instanceof PDFArray) {
      for (let i = 0; i < kids.size() && complete; i++) {
        const kid = lookupIn(after, kids.get(i));
        if (kid instanceof PDFDict && !kid.get(name("T"))) add(kids.get(i) instanceof PDFRef ? refKey(kids.get(i)) : null, kid);
      }
    }
    for (const key of adoptedBy(fieldKey)) {
      if (!complete) break;
      add(key, after.context.lookup(refOf(key)));
    }
    return { list, complete };
  };
  /** An entry that holds something: not missing, not null, not an empty dictionary. */
  const hasEntry = (doc, dict, key) => {
    const value = lookupIn(doc, dict.get(name(key)));
    if (isNothing(value)) return false;
    return !(value instanceof PDFDict) || value.entries().length > 0;
  };
  /** An appearance of any kind: what a viewer paints for the widget, whatever its /Rect says. */
  const hasAppearance = (doc, dict) => hasEntry(doc, dict, "AP");
  /** The four numbers of a /Rect, or null when it is anything but an array of four numbers. */
  const rectOf = (doc, dict) => {
    const rect = lookupIn(doc, dict.get(name("Rect")));
    if (!(rect instanceof PDFArray) || rect.size() !== 4) return null;
    const numbers = [0, 1, 2, 3].map((i) => {
      const value = lookupIn(doc, rect.get(i));
      return value instanceof PDFNumber ? value.asNumber() : NaN;
    });
    return numbers.some(Number.isNaN) ? null : numbers;
  };
  const areaOf = (numbers) => Math.abs(numbers[2] - numbers[0]) * Math.abs(numbers[3] - numbers[1]);
  /** A rectangle with an area: what strict validators call a visible field. */
  const hasArea = (doc, dict) => {
    const numbers = rectOf(doc, dict);
    return Boolean(numbers) && areaOf(numbers) > 0;
  };
  /**
   * Can a viewer give the widget room on a page? Not without a /Rect, and not with four numbers that span no
   * area. A /Rect that is anything else is read differently by different viewers (some take the first four of
   * five numbers), so it counts as room.
   */
  const mayHaveArea = (doc, dict) => {
    if (isNothing(lookupIn(doc, dict.get(name("Rect"))))) return false;
    const numbers = rectOf(doc, dict);
    return !numbers || areaOf(numbers) > 0;
  };
  /** Room on a page AND something to paint there: an appearance (/AP) or appearance characteristics (/MK). */
  const canShow = (doc, dict) => mayHaveArea(doc, dict) && (hasAppearance(doc, dict) || hasEntry(doc, dict, "MK"));
  /** What fills a signature field of the compared state: "none" | "verified" | "unchecked" | "failed" | "earlier" | "other". */
  const valueState = (field) => {
    const value = field.get(name("V"));
    if (isNothing(value) || isNothing(lookupIn(after, value))) return "none";
    if (!(value instanceof PDFRef)) return "other";
    const state = signatureState(refKey(value));
    return state === "verified" || state === "unchecked" || state === "failed" || state === "earlier" ? state : "other";
  };
  /** Is the signature dictionary that fills a field of the compared state a document timestamp? */
  const isTimestampValue = (field) => {
    const value = field.get(name("V"));
    if (!(value instanceof PDFRef)) return false;
    if (isTimestamp(refKey(value)) === true) return true;
    const dict = lookupIn(after, value);
    if (!(dict instanceof PDFDict)) return false;
    return nameValue(lookupIn(after, dict.get(name("SubFilter")))) === "ETSI.RFC3161" || nameValue(lookupIn(after, dict.get(name("Type")))) === "DocTimeStamp";
  };
  let annotationPages = null;
  /**
   * Page number (from 1) on which an annotation of the compared state sits, or null: the page whose /Annots lists
   * it (where a viewer paints it); its own /P entry is only a claim and counts for a widget that no page lists.
   */
  const pageOfWidget = (widget) => {
    if (widget.key) {
      if (!annotationPages) {
        annotationPages = new Map();
        afterPages.forEach((page, index) => {
          for (const key of refList(after, page.node.get(name("Annots")))) if (!annotationPages.has(key)) annotationPages.set(key, index + 1);
        });
      }
      if (annotationPages.has(widget.key)) return annotationPages.get(widget.key);
    }
    const direct = widget.dict.get(name("P"));
    if (direct instanceof PDFRef) {
      const index = afterPages.findIndex((page) => refKey(page.ref) === refKey(direct));
      if (index >= 0) return index + 1;
    }
    return null;
  };

  const looks = new Map();
  /**
   * What the widgets of a field of the compared state can do on a page, looked at once per field:
   *   draws    one of them has an appearance, whatever its /Rect
   *   shows    one of them has room on a page and something to paint there (showsOnPage: where, or null)
   *   acts     the field or one of them carries an action (/A, /AA): something a viewer may run
   *   visible  one of them has a rectangle with an area; page: where the field sits (null: on no page)
   * A field with more widgets than are looked at counts as one that draws, shows and acts.
   */
  const lookOf = (fieldKey, field) => {
    if (looks.has(fieldKey)) return looks.get(fieldKey);
    const { list, complete } = widgetsOf(fieldKey, field);
    const showing = list.filter((widget) => canShow(after, widget.dict));
    const look = {
      draws: !complete || list.some((widget) => hasAppearance(after, widget.dict)),
      shows: !complete || showing.length > 0,
      showsOnPage: showing.map(pageOfWidget).find((number) => number !== null) || null,
      acts: !complete || list.some((widget) => hasEntry(after, widget.dict, "A") || hasEntry(after, widget.dict, "AA")),
      visible: list.some((widget) => hasArea(after, widget.dict)),
      page: list.map(pageOfWidget).find((number) => number !== null) || null
    };
    looks.set(fieldKey, look);
    return look;
  };

  const judged = new Map();
  /** Fields that a document timestamp fills: nothing is ever said to have been placed or signed there. */
  const stamped = new Set();
  /**
   * For the items that say where a later signature shows: the signature dictionary that fills the field, and
   * whether its signer is verified (the card of the earlier signature says so). Nothing for a timestamp.
   */
  const signerOf = (fieldKey) => {
    const field = afterObjects.get(fieldKey);
    const value = field instanceof PDFDict ? field.get(name("V")) : null;
    if (stamped.has(fieldKey) || !(value instanceof PDFRef)) return {};
    return { signature: refKey(value), signerVerified: isTrustedSigner(refKey(value)) === true };
  };
  /**
   * A signature field that the signed document did not have, judged once:
   *   explained  a later signature that verifies fills it, or a later document timestamp (one that verifies or
   *              one that could not be checked here: round 3, M11.1) whose field cannot show anything on a page
   *              and carries no action. Whether a timestamp could be checked is a fact of its own card: it
   *              covers nothing either way (M16), so it says nothing about the document ("unchecked": a
   *              SIGNATURE that could not be checked here)
   *   quiet      nothing fills it and nothing can be painted or run through it: harmless, but explained by nothing
   *   refused    it can paint or act and no signature that verifies fills it, it points at an earlier signature,
   *              or a document timestamp fills it and it can show on a page
   */
  const judgeNewField = (fieldKey) => {
    if (judged.has(fieldKey)) return judged.get(fieldKey);
    const field = after.context.lookup(refOf(fieldKey));
    const look = lookOf(fieldKey, field);
    const state = valueState(field);
    const { draws, page } = look;
    const isStamp = isTimestampValue(field);
    // a timestamp that verifies or could not be checked; one that does not verify explains nothing at all
    const stamp = isStamp && (state === "verified" || state === "unchecked");
    // nothing fills the field, or what fills it does not verify
    const unsigned = state !== "verified" && state !== "unchecked";
    if (isStamp) stamped.add(fieldKey);
    let outcome = "explained";
    if (state === "earlier") {
      outcome = "refused";
      other("SIGN_CHANGE_SIGNATURE_FIELD_REUSED", { page, object: fieldKey });
    } else if (stamp && look.shows) {
      // a timestamp says when, never who: nobody stands behind what its field shows
      outcome = "refused";
      other("SIGN_CHANGE_TIMESTAMP_DRAWS", { page: look.showsOnPage, object: fieldKey });
    } else if (unsigned && draws) {
      outcome = "refused";
      other("SIGN_CHANGE_SIGNATURE_FIELD_UNSIGNED", { page, object: fieldKey });
    } else if ((stamp || state !== "verified") && look.acts) {
      // ... nor behind what it does when a viewer runs its action: only a signature that verifies stands behind
      // that. With an action it is a form field like any other that nobody signed (a field for the next signer,
      // and the field of an honest timestamp, carry none).
      outcome = "refused";
      if (page !== null) other("SIGN_CHANGE_ANNOTATION_ADDED", { page });
      else other("SIGN_CHANGE_FIELD_ADDED");
    } else if (state === "unchecked" && !stamp) {
      outcome = "unchecked";
      unexplained("SIGN_CHANGE_SIGNATURE_UNVERIFIED", { page, object: fieldKey, reason: "unchecked" });
    } else if (unsigned) {
      outcome = "quiet";
      if (state === "none") unexplained("SIGN_CHANGE_SIGNATURE_FIELD_EMPTY", { page, object: fieldKey });
      else unexplained("SIGN_CHANGE_SIGNATURE_UNVERIFIED", { page, object: fieldKey, reason: isStamp ? "timestamp-failed" : "failed" });
    } else {
      laterVerified = true;
    }
    judged.set(fieldKey, outcome);
    return outcome;
  };
  /** A field of the signed document that was empty and is now filled by a later signature (verified or unchecked). */
  const filledLater = (fieldKey) => {
    const was = beforeObjects.get(fieldKey);
    const now = afterObjects.get(fieldKey);
    if (!(was instanceof PDFDict) || !(now instanceof PDFDict) || !isNothing(was.get(name("V")))) return null;
    const state = valueState(now);
    return state === "none" ? null : state;
  };
  /**
   * A field of the signed document that a document timestamp fills: true when it can show something on a page,
   * or carries an action. That is a change that is not allowed, reported once per field.
   */
  const stampRefused = (fieldKey) => {
    const field = afterObjects.get(fieldKey);
    if (!(field instanceof PDFDict) || !isTimestampValue(field)) return false;
    stamped.add(fieldKey);
    const look = lookOf(fieldKey, field);
    if (!look.shows && !look.acts) return false;
    if (judged.get(fieldKey) !== "refused") {
      judged.set(fieldKey, "refused");
      if (look.shows) other("SIGN_CHANGE_TIMESTAMP_DRAWS", { page: look.showsOnPage, object: fieldKey });
      else other("SIGN_CHANGE_SIGNATURE_FIELD_ALTERED", { keys: ["AA"] });
    }
    return true;
  };

  /**
   * How a list of the signed document (the /Annots of a page, the /Fields of the form) looks afterwards. It may
   * only grow at its end:
   *   removed   an entry of the signed list is gone
   *   kept      the signed entries are where they were, in the same order
   *   repeated  behind them an entry of the signed list comes again, or a new one comes twice
   *   fresh     the entries the signed list did not have, each once
   */
  const listGrowth = (beforeList, afterList) => {
    const signed = new Set(beforeList);
    const kept = beforeList.every((key, index) => afterList[index] === key);
    const tail = kept ? afterList.slice(beforeList.length) : afterList.filter((key) => !signed.has(key));
    return {
      removed: beforeList.some((key) => !afterList.includes(key)),
      kept,
      repeated: tail.some((key) => signed.has(key)) || new Set(tail).size !== tail.length,
      fresh: [...new Set(tail.filter((key) => !signed.has(key)))]
    };
  };
  /**
   * The fields BELOW a field of the compared state: its /Kids that have a name, and theirs (a kid without a name
   * is a widget and is looked at with its field). null stands for one that is no object of its own, or for more
   * of them than are looked at.
   */
  const childFieldsOf = (fieldKey) => {
    const out = [];
    const seen = new Set([fieldKey]);
    const open = [fieldKey];
    while (open.length) {
      const dict = after.context.lookup(refOf(open.pop()));
      const kids = dict instanceof PDFDict ? lookupIn(after, dict.get(name("Kids"))) : null;
      if (!(kids instanceof PDFArray)) continue;
      for (let i = 0; i < kids.size(); i++) {
        const kid = kids.get(i);
        const kidDict = lookupIn(after, kid);
        if (!(kidDict instanceof PDFDict) || !kidDict.get(name("T"))) continue;
        if (!(kid instanceof PDFRef) || out.length >= MAX_WIDGETS) return [...out, null];
        if (seen.has(refKey(kid))) continue;
        seen.add(refKey(kid));
        out.push(refKey(kid));
        open.push(refKey(kid));
      }
    }
    return out;
  };
  /** An entry that is new in the list of fields, or a field below one: it must be a signature field, and is judged as one. */
  const checkNewField = (key, listed) => {
    if (key === null || key.startsWith("direct:") || !isSignatureField(after, lookupIn(after, refOf(key)))) other("SIGN_CHANGE_FIELD_ADDED");
    else if (beforeObjects.has(key)) {
      // an object of the signed document that was not listed as a field: fine only while it is being signed
      if (!["verified", "unchecked"].includes(filledLater(key))) other("SIGN_CHANGE_FIELD_ADDED");
    } else if (["explained", "unchecked"].includes(judgeNewField(key)) && listed) fine("SIGN_CHANGE_SIGNATURE_FIELD_ADDED", { object: key });
  };
  const checkFieldList = (beforeList, afterList) => {
    // existing entries must stay, in order; new entries must be signature fields, each listed once
    const growth = listGrowth(beforeList, afterList);
    if (!growth.kept) {
      other("SIGN_CHANGE_FIELD_REMOVED");
      return;
    }
    if (growth.repeated) other("SIGN_CHANGE_FIELD_ADDED");
    for (const key of growth.fresh) {
      checkNewField(key, true);
      // what hangs below a new signature field is a part of the form too: a text field there is a form field
      // that was added, whoever fills the field above it
      if (!key.startsWith("direct:")) for (const child of childFieldsOf(key)) checkNewField(child, false);
    }
  };
  /**
   * /DR of the form (what viewers draw fields with that have no appearance of their own) may only gain entries:
   * every entry of the signed /DR, in each of its categories, is still there with the same value.
   */
  const resourcesOnlyGrew = (beforeValue, afterValue) => {
    const was = lookupIn(before, beforeValue);
    if (isNothing(was)) return true;
    const now = lookupIn(after, afterValue);
    if (!(was instanceof PDFDict) || !(now instanceof PDFDict)) return false;
    for (const [categoryName, categoryValue] of was.entries()) {
      const x = lookupIn(before, categoryValue);
      const y = lookupIn(after, now.get(categoryName));
      if (isNothing(x)) continue;
      if (isNothing(y)) return false;
      if (x instanceof PDFDict && y instanceof PDFDict) {
        for (const [entryName, value] of x.entries()) {
          const kept = y.get(entryName);
          if (!kept || kept.toString() !== value.toString()) return false;
        }
      } else if (x.toString() !== y.toString()) return false;
    }
    return true;
  };
  const checkAcroForm = (beforeDict, afterDict) => {
    for (const key of differingKeys(beforeDict, afterDict)) {
      if (!ALLOWED_ACROFORM_KEYS.has(key)) other("SIGN_CHANGE_FORM_ENTRY", { key });
      else if (key === "Fields") checkFieldList(refList(before, beforeDict.get(name("Fields"))), refList(after, afterDict.get(name("Fields"))));
      // The defaults of the form decide how viewers draw fields without an appearance of their own: an existing
      // /DA may not change or disappear (a form that had none may get one), /DR may only gain entries.
      else if (key === "DA" && !isNothing(lookupIn(before, beforeDict.get(name("DA"))))) other("SIGN_CHANGE_FORM_ENTRY", { key });
      else if (key === "DR" && !resourcesOnlyGrew(beforeDict.get(name("DR")), afterDict.get(name("DR")))) other("SIGN_CHANGE_FORM_ENTRY", { key });
    }
  };
  const checkAnnots = (page, beforeValue, afterValue) => {
    const growth = listGrowth(refList(before, beforeValue), refList(after, afterValue));
    if (growth.removed) {
      other("SIGN_CHANGE_ANNOTATION_REMOVED", { page });
      return;
    }
    // the order of the list is the order in which a viewer paints: what comes later lies on top
    if (!growth.kept || growth.repeated) other("SIGN_CHANGE_ANNOTATION_ORDER", { page });
    for (const key of growth.fresh) {
      if (key.startsWith("direct:") || !isSignatureWidget(after, refOf(key))) {
        other("SIGN_CHANGE_ANNOTATION_ADDED", { page });
        continue;
      }
      const fieldKey = fieldKeyOf(after, key);
      // (the widget of a timestamp is never "visible": one that can show is refused, and nothing is said about the rest)
      const placed = () => fine("SIGN_CHANGE_SIGNATURE_WIDGET_ADDED", { page, object: key, visible: !stamped.has(fieldKey) && hasArea(after, lookupIn(after, refOf(key))), ...signerOf(fieldKey) });
      if (beforeObjects.has(fieldKey)) {
        // a field the signed document had is put on a page: fine only while that field is being signed
        const state = filledLater(fieldKey);
        if (state !== "verified" && state !== "unchecked") other("SIGN_CHANGE_ANNOTATION_ADDED", { page });
        // (a signature that could not be checked here stands behind no action either)
        else if (state === "unchecked" && lookOf(fieldKey, afterObjects.get(fieldKey)).acts) other("SIGN_CHANGE_ANNOTATION_ADDED", { page });
        else if (!stampRefused(fieldKey)) placed();
      } else if (["explained", "unchecked"].includes(judgeNewField(fieldKey))) {
        placed();
      }
    }
  };

  // indirect /Annots arrays and the form's /Fields array of the signed document
  const annotsArrayOwner = new Map();
  beforePages.forEach((page, index) => {
    const annots = page.node.get(name("Annots"));
    if (annots instanceof PDFRef) annotsArrayOwner.set(refKey(annots), index);
  });
  const beforeAcroForm = lookupIn(before, acroFormEntry);
  const fieldsArrayKey = beforeAcroForm instanceof PDFDict && beforeAcroForm.get(name("Fields")) instanceof PDFRef ? refKey(beforeAcroForm.get(name("Fields"))) : null;
  // The /DR of the form, or a category of it (/Font ...), written as an object of its own (check round 4-1, open
  // issue of the fixer): it may only gain entries, as when it sits inside the form dictionary (M18), but only
  // while nothing else uses it (the rule at the top: a page's /Resources that is also the form's /DR is a part of
  // that page). drRoles: object key -> "DR" | "category".
  const drRoles = new Map();
  const signedDr = beforeAcroForm instanceof PDFDict ? beforeAcroForm.get(name("DR")) : null;
  if (signedDr instanceof PDFRef) drRoles.set(refKey(signedDr), "DR");
  const signedDrDict = lookupIn(before, signedDr);
  if (signedDrDict instanceof PDFDict) for (const value of signedDrDict.values()) if (value instanceof PDFRef && !drRoles.has(refKey(value))) drRoles.set(refKey(value), "category");
  /** Every entry of the signed object is still there with the same value (a category of /DR may only gain). */
  const entriesKept = (was, now) => was instanceof PDFDict && now instanceof PDFDict && was.entries().every(([entryName, value]) => {
    const kept = now.get(entryName);
    return Boolean(kept) && kept.toString() === value.toString();
  });

  // The exceptions for what an object IS need to know what ELSE uses it in the signed document: asked once, and
  // only when a changed object has such a role (the walk reads the signed part a second time, as a viewer does).
  const hasRole = (key) => key === infoKey || key === metadataKey || infoTexts.has(key) || key === beforeAcroFormKey || key === fieldsArrayKey || drRoles.has(key) || annotsArrayOwner.has(key) || isUnderDss(key);
  if (changed.some(hasRole)) walks = await signedWalks();
  const isText = (object) => object instanceof PDFString || object instanceof PDFHexString;

  for (const key of changed) {
    const was = beforeObjects.get(key);
    const now = afterObjects.get(key);
    // WHAT THE EDITOR CANNOT READ (fix round 5, NOTES M29). Every exception for a role rests on a walk through the
    // signed document ("nothing else uses this object"), and a walk that could not be confirmed against what a
    // viewer follows answers nothing (null). The exception is then withheld, as in round 4b; but the object is not
    // thereby KNOWN to be a part of the document either. So it is judged by every other rule below (a page is a
    // page, a signature field a field, whatever else it is), and when none of them knows it, nothing is recorded
    // for it: the comparison answers "unknown", reason "unreadable", never a change on a guess.
    let withheld = false;
    /**
     * Does the exception for a role apply? yes: nothing else uses the object; no: something does, or (withheld) it
     * is not known. sure: the part of a walk that is not known as a whole which is certain for every reader; a use
     * found there is a use in both worlds, so the answer is a plain "no" and the object is judged without its role
     * (fix round 6).
     */
    const onlyThat = (walk, sure) => {
      if (walk) return !walk.has(key);
      if (!sure.has(key)) withheld = true;
      return false;
    };
    /** Is the object used beside the form? true / false where that is known for every reader, null where it is not. */
    const besideForm = () => (walks.besideForm ? walks.besideForm.has(key) : walks.sure.besideForm.has(key) ? true : null);
    /** Does anything but ONE reference lead to the object? true / false where that is known, null where it is not. */
    const shared = () => (walks.referrers ? referenceCount(key) !== 1 : (walks.sure.referrers.get(numberOfKey(key)) || 0) > 1 ? true : null);
    // WHAT A RULE REFUSES DOES NOT REST ON THE WALK (fix round 5b, review 5). The rule of a role (the form, its
    // /Fields, its /DR, the /Annots of a page) gives two kinds of answers. It EXPLAINS a change (the field of a later
    // signer was added to the list): only for an object that is nothing but that list, which the walk says. And it
    // REFUSES a change (a text annotation was added, /XFA was set): that holds in both worlds, because an object
    // that something else uses as well may not change at all. So where the walk is not known the rule still runs:
    // what it refuses is a change that is not allowed (true: the object is done); what it would explain is not
    // known, and of that only the warnings are kept, which are the least that is true (an empty signature field
    // in the list is at least an empty signature field). Round 5 withheld the whole rule with its exception, and a
    // visible annotation appended through an indirect /Annots array of such a document read "Cannot be verified".
    const refusedWithoutWalk = (rule) => {
      const mark = items.length;
      rule();
      const found = items.splice(mark);
      const refuses = found.some((item) => !item.allowed);
      items.push(...(refuses ? found : found.filter((item) => item.warning)));
      withheld = true;
      return refuses;
    };
    // An object that is ONLY the document information, the XMP packet or validation data may change: the first
    // two were compared above for what they say (also when the trailer or the catalog names another object now),
    // and validation data shows nothing. One that the document also uses elsewhere is judged by what follows.
    if ((key === infoKey || key === metadataKey) && onlyThat(walks.elsewhere, walks.sure.elsewhere)) continue;
    // (a text of the document information written as an object of its own: compared above as the entry it is)
    if (infoTexts.has(key) && isText(was) && isText(now) && onlyThat(walks.elsewhere, walks.sure.elsewhere)) continue;
    if (isUnderDss(key) && onlyThat(walks.elsewhere, walks.sure.elsewhere)) {
      fine(VALIDATION_DATA, { object: key });
      continue;
    }
    if (key === rootKey && was instanceof PDFDict && now instanceof PDFDict) {
      for (const entry of differingKeys(was, now)) {
        if (!ALLOWED_CATALOG_KEYS.has(entry)) other("SIGN_CHANGE_CATALOG_OTHER_ENTRY", { key: entry });
        else if (entry === "AcroForm") {
          const a = lookupIn(before, was.get(name("AcroForm")));
          const b = lookupIn(after, now.get(name("AcroForm")));
          if (a instanceof PDFDict && b instanceof PDFDict) checkAcroForm(a, b);
          // a form the signed document did not have is judged like a changed one: entry by entry
          else if (!a && b instanceof PDFDict) checkAcroForm(before.context.obj({}), b);
          else other("SIGN_CHANGE_FORM_REPLACED");
        } else if (entry === "DSS") {
          // Validation data may be added and may grow, also as another dictionary. An entry that is TAKEN AWAY is
          // no validation data that was added: nobody stands behind it and no honest writer does it (M31.1).
          if (isNothing(lookupIn(after, now.get(name("DSS")))) && !isNothing(lookupIn(before, was.get(name("DSS"))))) unexplained("SIGN_CHANGE_VALIDATION_DATA_REMOVED");
          else fine(VALIDATION_DATA, { object: key });
        }
        // (another object as the XMP packet: compared above for what it says)
        // /Perms holds the certification marker other viewers read: only a signature stands behind a change of it
        // (and for the certification itself nobody does: the caller is told whose marker went, M27).
        // /Extensions and /Version say nothing a reader is shown: see the end of this function.
        else if (entry === "Perms" && markerGone) maintenance(CATALOG_ENTRY, { key: entry, certification: signedMarker });
        else if (entry !== "Metadata") maintenance(CATALOG_ENTRY, { key: entry });
      }
      continue;
    }
    // The form dictionary and its /Fields list are judged entry by entry because of their role: only while
    // nothing but the catalog's /AcroForm entry leads to them. (Where that is not known: see refusedWithoutWalk.
    // Where something else is KNOWN to use them, also from the certain part of a walk alone: no role.)
    if (key === beforeAcroFormKey && was instanceof PDFDict && now instanceof PDFDict) {
      const rule = () => checkAcroForm(was, now);
      const beside = besideForm();
      if (beside === null) {
        if (refusedWithoutWalk(rule)) continue;
      } else if (!beside) {
        rule();
        continue;
      }
    }
    if (key === fieldsArrayKey) {
      const rule = () => checkFieldList(refList(before, was), refList(after, now));
      const beside = besideForm();
      if (beside === null) {
        if (refusedWithoutWalk(rule)) continue;
      } else if (!beside) {
        rule();
        continue;
      }
    }
    if (drRoles.has(key)) {
      const rule = () => {
        const kept = drRoles.get(key) === "DR" ? resourcesOnlyGrew(refOf(key), refOf(key)) : entriesKept(was, now);
        if (!kept) other("SIGN_CHANGE_FORM_ENTRY", { key: "DR" });
      };
      const beside = besideForm();
      const more = shared();
      // (used beside the form, or from more than one place, for every reader: no role, whatever else is not known)
      if (beside !== true && more !== true) {
        if (beside === null || more === null) {
          if (refusedWithoutWalk(rule)) continue;
        } else {
          rule();
          continue;
        }
      }
    }
    if (pageIndexByKey.has(key) && was instanceof PDFDict && now instanceof PDFDict) {
      const page = pageIndexByKey.get(key) + 1;
      for (const entry of differingKeys(was, now)) {
        if (entry === "Annots") checkAnnots(page, was.get(name("Annots")), now.get(name("Annots")));
        else if (entry === "Contents") other("SIGN_CHANGE_PAGE_CONTENT", { page });
        else other("SIGN_CHANGE_PAGE_ENTRY", { page, key: entry });
      }
      continue;
    }
    // (an /Annots array that something else refers to as well is more than the list of one page)
    if (annotsArrayOwner.has(key)) {
      const rule = () => checkAnnots(annotsArrayOwner.get(key) + 1, was, now);
      const more = shared();
      if (more === null) {
        if (refusedWithoutWalk(rule)) continue;
      } else if (!more) {
        rule();
        continue;
      }
    }
    if (was instanceof PDFDict && now instanceof PDFDict && isSignatureField(before, was)) {
      // a signature field of the signed document, or one of its widgets: it may change only by being signed
      const fieldKey = fieldKeyOf(before, key);
      const state = filledLater(fieldKey);
      const differing = differingKeys(was, now);
      const bad = differing.filter((entry) => !ALLOWED_SIG_FIELD_KEYS.has(entry));
      if (state === "earlier") {
        other("SIGN_CHANGE_SIGNATURE_FIELD_REUSED", { page: null, object: fieldKey });
      } else if (state === null || bad.length) {
        other("SIGN_CHANGE_SIGNATURE_FIELD_ALTERED", { keys: state === null ? differing : bad });
      } else if (state === "verified" || state === "unchecked") {
        // (a document timestamp that fills the field and can show on a page or carries an action: reported there)
        if (!stampRefused(fieldKey)) {
          // (a timestamp that could not be checked here explains its own field like one that verifies: see judgeNewField)
          if (state === "verified" || stamped.has(fieldKey)) laterVerified = true;
          if (key === fieldKey) {
            // where the signature now shows (a field that was empty drew nothing of a signer before)
            const look = lookOf(fieldKey, now);
            fine("SIGN_CHANGE_SIGNATURE_FIELD_FILLED", { object: key, page: look.page, visible: !stamped.has(fieldKey) && look.visible, ...signerOf(fieldKey) });
          }
          if (state === "unchecked" && !stamped.has(fieldKey) && !judged.has(fieldKey)) {
            judged.set(fieldKey, "unchecked");
            unexplained("SIGN_CHANGE_SIGNATURE_UNVERIFIED", { page: null, object: fieldKey, reason: "unchecked" });
          }
        }
      } else if (lookOf(fieldKey, afterObjects.get(fieldKey)).draws) {
        // its value is not a signature that verifies, and it can paint
        other("SIGN_CHANGE_SIGNATURE_FIELD_ALTERED", { keys: differing });
      } else if (!judged.has(fieldKey)) {
        judged.set(fieldKey, "quiet");
        // (a timestamp is never called a signature, also one that does not verify)
        unexplained("SIGN_CHANGE_SIGNATURE_UNVERIFIED", { page: null, object: fieldKey, reason: isTimestampValue(afterObjects.get(fieldKey)) ? "timestamp-failed" : "failed" });
      }
      continue;
    }
    // (an object with a role whose exception could not be decided: neither explained nor known to be a change)
    if (withheld) {
      unreadable = true;
      continue;
    }
    // anything else: say what kind of object it was
    let objectType = "object";
    if (was instanceof PDFDict) {
      const type = nameValue(lookupIn(before, was.get(name("Type")))) || nameValue(lookupIn(before, was.get(name("Subtype"))));
      if (type) objectType = type;
      if (was.get(name("FT")) || was.get(name("Parent"))) objectType = "field-or-annotation";
    } else if (was && was.dict) {
      objectType = "stream";
    }
    other("SIGN_CHANGE_OBJECT", { object: key, objectType });
  }
  for (const key of removed) other("SIGN_CHANGE_OBJECT_REMOVED", { object: key });

  // what the audit of the cross-reference data found
  for (const item of audit.items) {
    if (!items.some((known) => known.code === item.code && JSON.stringify(known.params) === JSON.stringify(item.params))) items.push(item);
  }

  // A signed object may point at an object that did not exist (a viewer shows nothing for it). Supplying that
  // object later puts new content into the signed page although no object of the signed document changed.
  // (By object number: a viewer that ignores the generation finds "99 0" behind "99 1 R". And where the library
  // could not read an object of the signed document, a viewer may: every reference-shaped token of the signed
  // part then counts as a reference somebody may follow.)
  // (Without the key of an encrypted file an object that could not be read is, as a rule, an object stream, and
  // the bytes of the signed part are ciphertext: tokens found in them are no references, and what the objects in
  // the container refer to is not known. That is said as what it is: not determined.)
  const supplied = new Set([...added, ...audit.defined]);
  if (supplied.size) {
    if (!signed.held) {
      signed.held = new Set(); // the number of every object the signed objects refer to, however deep
      signed.unread = [...storedBeforeObjects.values()].some((object) => object instanceof pdfLib.PDFInvalidObject);
      for (const key of reach(null, null, [...storedBeforeObjects.values()])) signed.held.add(numberOfKey(key));
      // ... and what a viewer may follow that the library's objects do not show (fix round 5b): of a key that a
      // dictionary gives twice the library keeps ONE value, and "twice" may be so for the library alone (it decodes
      // the escapes of a name twice: "/X1" and "/X#2331" are one key for it and two for pdf.js). The other value is
      // a reference all the same. Where not every object could be looked at, every token shaped like one counts.
      const picture = viewerPicture();
      const shadow = picture ? await picture.shadowed(blind) : { numbers: [], complete: false };
      for (const number of shadow.numbers) signed.held.add(number);
      if ((signed.unread || !shadow.complete) && !blind) for (const number of looseReferenceNumbers(bytes, 0, signedEnd)) signed.held.add(number);
    }
    if (signed.unread && blind) undetermined = undetermined || "encrypted";
    for (const key of supplied) if (signed.held.has(numberOfKey(key))) other("SIGN_CHANGE_DANGLING_REFERENCE", { object: key });
  }

  // (a file whose signed part ends in the middle of the last revision would show no object change at all)
  const unchanged = items.length === 0 && added.size === 0;
  if (!covered) {
    // /Extensions and /Version: explained (and not named) next to validation data, a later signature or a later
    // document timestamp that this comparison explains; alone they stay a change nobody signed
    const broughtAlong = laterVerified || items.some((item) => item.code === VALIDATION_DATA);
    for (const item of items) {
      if (item.code === CATALOG_ENTRY && item.warning && broughtAlong && VALIDATION_DATA_CATALOG_KEYS.has(item.params.key)) {
        delete item.warning;
        item.params.covered = true;
      }
    }
    // Data nobody signed that changes nothing: a revision in which nothing is named (housekeeping names nothing),
    // bytes that belong to no saved version, objects the document does not use. Each is told whatever else was
    // added, so that nothing appended later makes it disappear. (Next to a change that is not allowed it adds nothing.)
    if (!items.some((item) => !item.allowed)) {
      const named = items.some((item) => item.params.housekeeping !== true);
      const unusedAdded = () => {
        if (!added.size) return false;
        const used = reach(afterObjects, afterByNumber, [afterRootRef, afterInfoRef, after.context.trailerInfo.Encrypt]);
        const structure = new Set(audit.structure);
        // (what an earlier version of the stretch held was looked at where that version ends: an honest later
        // version may leave it behind, for example when it writes the /DSS dictionary as a new object)
        const settled = new Set();
        const earlier = options.earlierVersion ? options.earlierVersion.stored || options.earlierVersion : null;
        if (earlier) for (const [ref] of earlier.context.enumerateIndirectObjects()) settled.add(refKey(ref));
        for (const key of added) if (!used.has(key) && !structure.has(key) && !settled.has(key)) return true;
        return false;
      };
      // (where not everything could be read, "nothing is named" is not known: only what the bytes and the
      // references themselves show is told)
      const nothingNamed = !named && !undetermined && !unreadable;
      if (nothingNamed || hasLooseBytes(bytes, signedEnd) || unusedAdded()) unexplained("SIGN_CHANGE_UNEXPLAINED_DATA");
    }
  }
  // What could not be read is not known, and is said so: never "nothing but signatures was added" on a guess, and
  // never a change on a guess (NOTES M28.4, M29). A change that is not allowed found by any rule stays one.
  let classification = items.some((item) => !item.allowed) ? "other" : "signatures-only";
  let reason = null;
  if (classification !== "other" && (undetermined || unreadable)) {
    classification = "unknown";
    reason = undetermined || (blind ? "encrypted" : "unreadable");
    items.push({ code: UNDETERMINED, params: { reason }, allowed: true });
  }
  return {
    classification,
    reason,
    items,
    unchanged: classification === "unknown" ? false : unchanged,
    onlyValidationData: isOnlyValidationData(classification, items),
    certification: signedMarker,
    markers: markerGone ? [signedMarker] : []
  };
}
