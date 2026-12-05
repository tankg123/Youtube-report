// applyEsign(): B0 (the document as the editor's "Download" writes it) -> B1, the e-signed file:
//   1. checks the spec (nothing is done with a spec that is not usable)
//   2. SHA-256 of B0 must be certificate.originalSha256 (the server's record was made for THIS document)
//   3. loads B0 with the export engine's loadForEdit() (the writer reads it as the viewer shows it)
//   4. draws, through the export engine's painter: the foot line on every page (option `footer`, unless the
//      file already carried a document ID), the signature box on its page, and the certificate page appended
//      as the last page (A4, upright)
//   5. writes the marker (/ESignDocumentId of the document information), flushes once, sweeps, audits, saves
//   6. reopens its own output: one page more, the marker reads back, the writer opens it again
// The input is never changed; the engine keeps no state between calls and holds no text for the user (every
// word comes from spec.labels).
//
// What a second e-signing of an e-signed file gives: the marker of B0 (or certificate.previousDocId) is the ID
// the new certificate follows: no second foot line, "Follows certificate: <first ID>" on the new certificate
// page, which comes after the first one. The marker then names the new ID.
//
// Digital signatures of B0 are not kept (the file is rewritten; a signature left in would read as broken):
// their fields are removed and report.warnings carries EXPORT_SOURCE_SIGNED { source: null, signatures }.
import { fontkit, pdfLib } from "../lib.js";
import { PdfEditorError, isPdfEditorError, throwIfAborted, warning } from "../errors.js";
import { describeAcroForm, removeSignedSignatures } from "../export/acroform.js";
import { detachPageContainers } from "../export/copyPages.js";
import { createPacer, finishDocument } from "../export/export.js";
import { sniffImage } from "../export/imageInfo.js";
import { createPainter } from "../export/painter.js";
import { pageGeometry } from "../export/pageGeometry.js";
import { N } from "../export/pdfUtil.js";
import { loadForEdit } from "../export/robust.js";
import { ASSET_BOX, ASSET_PICTURE, CERTIFICATE_PAGE_SIZE, FACES, buildCertificatePage, buildFooter } from "./certificatePage.js";
import { describeUserAgent, formatSigningTime, ipScope, isUtcOffset, platformOffset } from "./facts.js";
import { isDocumentId } from "./ids.js";
import { checkLabels, fillLabel } from "./labels.js";
import { markerOf, writeMarker } from "./marker.js";
import { sha256Hex } from "./sha256.js";
import { faceChain, createTextKit } from "./textLayout.js";

const { PDFNumber } = pdfLib;

/** Limits of the values that are printed (code points after NFC): within them the certificate fits one page. */
export const ESIGN_LIMITS = Object.freeze({
  signerName: 120,
  fileName: 255,
  signerEmail: 254,
  ip: 64,
  appName: 80,
  verifyUrl: 256,
  userAgent: 4096
});

export const ESIGN_METHODS = Object.freeze(["draw", "type", "upload", "saved"]);
const METHOD_LABELS = Object.freeze({ draw: "methodDraw", type: "methodType", upload: "methodUpload", saved: "methodSaved" });
const SHA256_HEX = /^[0-9a-f]{64}$/;
const MAX_FRAME = 14400; // points: the largest page ISO 32000 allows

const clock = () => (typeof performance !== "undefined" && performance.now ? performance.now() : Date.now());
const invalid = (field, detail) => new PdfEditorError("ESIGN_SPEC_INVALID", { field }, { detail: detail || `spec.${field} is not usable` });
const codePoints = (text) => [...text].length;
const isObject = (value) => Boolean(value) && typeof value === "object";
const finite = (value) => typeof value === "number" && Number.isFinite(value);

/** A printed string: NFC, trimmed, not empty, within its limit. */
function printable(value, field, limit) {
  if (typeof value !== "string") throw invalid(field);
  const text = value.normalize("NFC").trim();
  if (!text || codePoints(text) > limit) throw invalid(field, `spec.${field} is empty or longer than ${limit} characters`);
  return text;
}

function checkPicture(value, field) {
  if (!(value instanceof Uint8Array) || value.length === 0 || !sniffImage(value)) throw invalid(field, `spec.${field} is not a PNG or JPEG`);
  return value;
}

/** The spec, checked and normalised. Throws ESIGN_SPEC_INVALID / ESIGN_LABEL_MISSING / ESIGN_LABEL_INVALID. */
export function checkSpec(bytes, spec) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) throw invalid("bytes");
  if (!isObject(spec)) throw invalid("spec");
  const certificate = spec.certificate;
  if (!isObject(certificate)) throw invalid("certificate");
  if (!isDocumentId(certificate.docId)) throw invalid("certificate.docId");
  const createdAt = typeof certificate.createdAt === "string" ? new Date(certificate.createdAt) : null;
  if (!createdAt || Number.isNaN(createdAt.getTime())) throw invalid("certificate.createdAt");
  // the server answers null when it could not tell the address: the page then says "unknown"
  const ip = certificate.ip === null || certificate.ip === undefined || certificate.ip === "" ? null : printable(certificate.ip, "certificate.ip", ESIGN_LIMITS.ip);
  const email = printable(certificate.signerEmail, "certificate.signerEmail", ESIGN_LIMITS.signerEmail);
  if (!ESIGN_METHODS.includes(certificate.method)) throw invalid("certificate.method");
  const originalSha256 = typeof certificate.originalSha256 === "string" ? certificate.originalSha256.toLowerCase() : "";
  if (!SHA256_HEX.test(originalSha256)) throw invalid("certificate.originalSha256");
  if (certificate.userAgent !== undefined && certificate.userAgent !== null && typeof certificate.userAgent !== "string") throw invalid("certificate.userAgent");
  let verifyUrl = null;
  if (certificate.verifyUrl !== undefined && certificate.verifyUrl !== null && certificate.verifyUrl !== "") {
    verifyUrl = printable(certificate.verifyUrl, "certificate.verifyUrl", ESIGN_LIMITS.verifyUrl);
  }
  const previousDocId = certificate.previousDocId ?? null;
  if (previousDocId !== null && !isDocumentId(previousDocId)) throw invalid("certificate.previousDocId");

  const signerName = printable(spec.signerName, "signerName", ESIGN_LIMITS.signerName);
  const fileName = printable(spec.fileName, "fileName", ESIGN_LIMITS.fileName);
  const appName = printable(spec.appName, "appName", ESIGN_LIMITS.appName);
  if (typeof spec.footer !== "boolean") throw invalid("footer");

  const box = spec.box;
  if (!isObject(box)) throw invalid("box");
  if (!Number.isInteger(box.pageIndex) || box.pageIndex < 0) throw invalid("box.pageIndex");
  const frame = box.frame;
  if (!isObject(frame) || ![frame.x, frame.y, frame.w, frame.h, frame.rot].every(finite) || !(frame.w > 0) || !(frame.h > 0) || frame.w > MAX_FRAME || frame.h > MAX_FRAME) {
    throw invalid("box.frame");
  }
  checkPicture(box.png, "box.png");
  const picture = spec.picture;
  if (!isObject(picture)) throw invalid("picture");
  checkPicture(picture.png, "picture.png");
  if (!finite(picture.width) || !finite(picture.height) || !(picture.width > 0) || !(picture.height > 0)) throw invalid("picture.width");

  let offset = spec.utcOffsetMinutes;
  if (offset === undefined || offset === null) offset = platformOffset(createdAt);
  else if (!isUtcOffset(offset)) throw invalid("utcOffsetMinutes");

  const labels = checkLabels(spec.labels);
  return {
    certificate: {
      docId: certificate.docId,
      createdAt,
      ip,
      email,
      // only a plain true is "verified" (a missing flag never makes an email verified)
      emailVerified: certificate.emailVerified === true,
      method: certificate.method,
      originalSha256,
      userAgent: typeof certificate.userAgent === "string" ? certificate.userAgent.slice(0, ESIGN_LIMITS.userAgent) : null,
      verifyUrl,
      previousDocId
    },
    signerName,
    fileName,
    appName,
    footer: spec.footer,
    box: { pageIndex: box.pageIndex, frame: { x: frame.x, y: frame.y, w: frame.w, h: frame.h, rot: frame.rot }, png: box.png },
    picture: { png: picture.png, width: picture.width, height: picture.height },
    offset,
    labels
  };
}

/**
 * True when a frame (engine/geometry.js: centre in user space, size in points) can overlap the visible box of
 * its page: the square around the circle through its corners, whatever its angle, meets `view`.
 */
function frameTouchesPage(frame, geometry) {
  const [x0, y0, x1, y1] = geometry.view;
  const k = 1 / (geometry.userUnit > 0 ? geometry.userUnit : 1);
  const reach = (Math.hypot(frame.w, frame.h) / 2) * k;
  return frame.x + reach > x0 && frame.x - reach < x1 && frame.y + reach > y0 && frame.y - reach < y1;
}

/** options.fonts, each face asked for once (the painter and the measuring share the bytes). */
function fontLoader(fonts) {
  const cache = new Map();
  return (fontKey) => {
    if (!cache.has(fontKey)) {
      cache.set(fontKey, (async () => {
        if (typeof fonts !== "function") throw new PdfEditorError("EXPORT_FONT_UNAVAILABLE", { fontKey }, { detail: "options.fonts is missing" });
        let value;
        try {
          value = await fonts(fontKey);
        } catch (cause) {
          throw new PdfEditorError("EXPORT_FONT_UNAVAILABLE", { fontKey }, { cause, detail: "the font loader failed" });
        }
        const bytes = value instanceof Uint8Array ? value : value instanceof ArrayBuffer ? new Uint8Array(value) : null;
        if (!bytes || !bytes.length) throw new PdfEditorError("EXPORT_FONT_UNAVAILABLE", { fontKey }, { detail: "the font loader returned no bytes" });
        return bytes;
      })());
    }
    return cache.get(fontKey);
  };
}

/** Parsed font programs of every face the drawing can use (each face and its fallback). */
async function parseFaces(load, tick) {
  const keys = [...new Set(FACES.flatMap((key) => faceChain(key)))];
  const parsed = new Map();
  for (const key of keys) {
    await tick();
    const bytes = await load(key);
    try {
      parsed.set(key, fontkit.create(bytes));
    } catch (cause) {
      throw new PdfEditorError("EXPORT_FONT_UNAVAILABLE", { fontKey: key }, { cause, detail: "the bytes are not a font" });
    }
  }
  return parsed;
}

/** What is printed after the IP address: the scope of a loopback or LAN address, nothing after a public one. */
function ipNoteOf(ip, labels) {
  const scope = ipScope(ip);
  return scope === "loopback" ? labels.ipLoopback : scope === "private" ? labels.ipPrivate : null;
}

/** Characters of several substitution reports merged per field (warnings ESIGN_TEXT_SUBSTITUTED). */
function substitutionWarnings(entries) {
  const byField = new Map();
  for (const { field, characters } of entries) {
    if (!byField.has(field)) byField.set(field, new Set());
    for (const char of characters) byField.get(field).add(char);
  }
  return [...byField].map(([field, chars]) => warning("ESIGN_TEXT_SUBSTITUTED", { field, characters: [...chars].join("") }));
}

/**
 * Applies the e-signature to a document.
 *
 * @param {Uint8Array} bytes  B0: the document as the editor's export wrote it (only read)
 * @param {object} spec  see index.js and the brief: { certificate, signerName, fileName, box, picture, footer, labels,
 *        appName, utcOffsetMinutes? }
 * @param {{ fonts?: (fontKey: string) => Promise<Uint8Array>, signal?: AbortSignal,
 *           onProgress?: (fraction: number, stage: string) => void }} [options]
 * @returns {Promise<{ bytes: Uint8Array, report: object }>}
 */
export async function applyEsign(bytes, spec, options = {}) {
  const started = clock();
  const checked = checkSpec(bytes, spec);
  const tick = createPacer(options);
  const { certificate, labels } = checked;
  const report = {
    docId: certificate.docId,
    previousDocId: null,
    pagesBefore: 0,
    pagesAfter: 0,
    certificatePage: -1,
    footer: false,
    signaturesRemoved: 0,
    warnings: [],
    fontsEmbedded: [],
    bytes: 0,
    timings: {}
  };
  let stage = "hash";
  try {
    // 2. the record of the server is about THIS document
    await tick(0, "load");
    const fingerprint = await sha256Hex(bytes, { signal: options.signal });
    if (fingerprint !== certificate.originalSha256) {
      throw new PdfEditorError("ESIGN_FINGERPRINT_MISMATCH", {}, { detail: "SHA-256 of the document is not the originalSha256 of the certificate" });
    }
    report.timings.hash = Math.round(clock() - started);

    // 3. load
    stage = "load";
    await tick(0.1, "load");
    let loaded;
    try {
      loaded = await loadForEdit(bytes, {});
    } catch (cause) {
      if (isPdfEditorError(cause) && cause.code === "CANCELLED") throw cause;
      throw new PdfEditorError("ESIGN_DOCUMENT_UNREADABLE", {}, { cause, detail: "the document cannot be opened for writing" });
    }
    if (loaded.facts.encrypted) throw new PdfEditorError("ESIGN_DOCUMENT_UNREADABLE", {}, { detail: "the document is encrypted" });
    const doc = loaded.doc;
    const pages = doc.getPages();
    const pagesBefore = pages.length;
    if (checked.box.pageIndex >= pagesBefore) throw invalid("box.pageIndex", "the signature box is on a page the document does not have");
    // a box nobody can see would still be named on the certificate page ("Signature box: page 1"): it must at
    // least touch the visible page (its circumscribed square against the view; known only after loading)
    if (!frameTouchesPage(checked.box.frame, pageGeometry(pages[checked.box.pageIndex]))) {
      throw invalid("box.frame", "the signature box lies outside its page");
    }
    report.pagesBefore = pagesBefore;

    // the ID this signing follows: the file's own marker, or the one the flow told the server about
    const marker = markerOf(doc);
    if (marker && certificate.previousDocId && marker !== certificate.previousDocId) {
      throw invalid("certificate.previousDocId", "the file carries another document ID than the certificate follows");
    }
    const previousDocId = marker || certificate.previousDocId || null;
    report.previousDocId = previousDocId;

    const signatures = Math.max(loaded.facts.signatures.count, describeAcroForm(doc).signedFields);
    if (signatures) {
      removeSignedSignatures(doc);
      report.signaturesRemoved = signatures;
      report.warnings.push(warning("EXPORT_SOURCE_SIGNED", { source: null, signatures }));
    }
    report.timings.load = Math.round(clock() - started) - report.timings.hash;

    // 4. what is drawn
    stage = "draw";
    const drawStarted = clock();
    const load = fontLoader(options.fonts);
    const kit = createTextKit(await parseFaces(load, () => tick(0.3, "draw")));
    const substitutions = [];
    const objectsPerPage = Array.from({ length: pagesBefore + 1 }, () => []);

    report.footer = checked.footer && !previousDocId;
    if (report.footer) {
      const line = fillLabel(labels, "footer", { docId: certificate.docId, appName: checked.appName });
      for (let index = 0; index < pagesBefore; index += 1) {
        const built = buildFooter(kit, line, pageGeometry(pages[index]), `page${index}`);
        objectsPerPage[index].push(built.object);
        substitutions.push(...built.substitutions);
      }
    }
    // the box last on its page: above the foot line
    objectsPerPage[checked.box.pageIndex].push({ id: "esign-box", type: "image", pageId: `page${checked.box.pageIndex}`, frame: checked.box.frame, assetId: ASSET_BOX, role: "signature", opacity: 1 });

    // the certificate page: A4, upright, nothing inherited from the page tree that could turn or crop it
    const certificatePage = doc.addPage([CERTIFICATE_PAGE_SIZE[0], CERTIFICATE_PAGE_SIZE[1]]);
    certificatePage.node.set(N("Rotate"), PDFNumber.of(0));
    certificatePage.node.set(N("CropBox"), doc.context.obj([0, 0, CERTIFICATE_PAGE_SIZE[0], CERTIFICATE_PAGE_SIZE[1]]));
    const signedAt = formatSigningTime(certificate.createdAt, checked.offset);
    const agent = describeUserAgent(certificate.userAgent);
    const browser = agent.browser && agent.system
      ? fillLabel(labels, "browserOn", { browser: agent.browser, system: agent.system, docId: certificate.docId, appName: checked.appName })
      : agent.browser || agent.system || labels.unknown;
    const page = buildCertificatePage(kit, labels, {
      appName: checked.appName,
      docId: certificate.docId,
      fileName: checked.fileName,
      pages: pagesBefore,
      fingerprint: certificate.originalSha256,
      previousDocId,
      signerName: checked.signerName,
      email: certificate.email,
      emailVerified: certificate.emailVerified,
      ip: certificate.ip,
      ipNote: ipNoteOf(certificate.ip, labels),
      unknown: labels.unknown,
      signedAt,
      browser,
      method: labels[METHOD_LABELS[certificate.method]],
      boxPage: fillLabel(labels, "boxPageValue", { page: checked.box.pageIndex + 1, pages: pagesBefore, docId: certificate.docId, appName: checked.appName }),
      verifyUrl: certificate.verifyUrl,
      picture: checked.picture
    }, pageGeometry(certificatePage));
    objectsPerPage[pagesBefore] = page.objects;
    substitutions.push(...page.substitutions);
    // 1 and 92 for every ordinary certificate; less when long values had to make room
    report.layout = { density: page.density, pictureHeight: page.pictureHeight };
    report.warnings.push(...substitutionWarnings(substitutions));

    const painter = createPainter(doc, {
      fonts: load,
      assets: { [ASSET_BOX]: { bytes: checked.box.png, mime: "image/png" }, [ASSET_PICTURE]: { bytes: checked.picture.png, mime: "image/png" } },
      warnings: report.warnings
    });
    await painter.prepare(objectsPerPage);
    const allPages = doc.getPages();
    for (let index = 0; index < allPages.length; index += 1) {
      if (!objectsPerPage[index].length) continue;
      await tick(0.35 + (0.35 * index) / allPages.length, "draw");
      // a loaded page may share its /Contents array or /Resources dictionary with another page
      if (index < pagesBefore) detachPageContainers(allPages[index]);
      painter.drawPage(allPages[index], index, objectsPerPage[index]);
    }
    report.fontsEmbedded = painter.fontsEmbedded;
    report.timings.draw = Math.round(clock() - drawStarted);

    // 5. marker, one flush, sweep, audit, save
    stage = "save";
    await tick(0.75, "save");
    const saveStarted = clock();
    writeMarker(doc, certificate.docId);
    const finished = await finishDocument(doc, { allowStructTree: true });
    report.timings.save = Math.round(clock() - saveStarted);

    // 6. the engine's own check of what it wrote
    stage = "check";
    await tick(0.9, "save");
    let reopened;
    try {
      reopened = await loadForEdit(finished.bytes, {});
    } catch (cause) {
      throw new PdfEditorError("ESIGN_SELF_CHECK_FAILED", { check: "load" }, { cause, detail: "the signed file does not open again" });
    }
    if (reopened.facts.pages !== pagesBefore + 1) throw new PdfEditorError("ESIGN_SELF_CHECK_FAILED", { check: "pages" }, { detail: `${reopened.facts.pages} pages, expected ${pagesBefore + 1}` });
    if (markerOf(reopened.doc) !== certificate.docId) throw new PdfEditorError("ESIGN_SELF_CHECK_FAILED", { check: "marker" }, { detail: "the document ID does not read back" });

    report.pagesAfter = pagesBefore + 1;
    report.certificatePage = pagesBefore;
    report.bytes = finished.bytes.length;
    report.audit = finished.audit;
    report.sweep = finished.sweep;
    report.timings.total = Math.round(clock() - started);
    await tick(1, "save");
    throwIfAborted(options.signal);
    return { bytes: finished.bytes, report };
  } catch (cause) {
    if (isPdfEditorError(cause)) throw cause;
    throw new PdfEditorError("ESIGN_FAILED", { stage }, { cause, detail: `unexpected ${cause instanceof Error ? cause.name : typeof cause} in stage "${stage}"` });
  }
}
