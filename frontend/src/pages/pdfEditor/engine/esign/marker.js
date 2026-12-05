// The marker of an e-signed file: its document ID as the text entry /ESignDocumentId of the document
// information (ids.js). Reading goes through the export engine's loadForEdit(): a file the writer reads
// differently from the viewer (EXPORT_SOURCE_INCONSISTENT), a damaged or an encrypted one has no marker for
// the editor.
import { pdfLib } from "../lib.js";
import { loadForEdit } from "../export/robust.js";
import { N, dictOf, textOf } from "../export/pdfUtil.js";
import { ESIGN_MARKER_KEY, isDocumentId } from "./ids.js";

const { PDFString } = pdfLib;

/** The document ID a loaded PDFDocument carries, or null (none, not a text string, or malformed). */
export function markerOf(pdfDoc) {
  const { context } = pdfDoc;
  const info = dictOf(context, context.trailerInfo.Info);
  if (!info) return null;
  const value = textOf(context, info.get(N(ESIGN_MARKER_KEY)));
  return isDocumentId(value) ? value : null;
}

/** Writes the document ID into the document information of a loaded PDFDocument (creates one when it has none). */
export function writeMarker(pdfDoc, docId) {
  if (!isDocumentId(docId)) throw new TypeError("writeMarker: not a document ID");
  const { context } = pdfDoc;
  let info = dictOf(context, context.trailerInfo.Info);
  if (!info) {
    info = context.obj({});
    context.trailerInfo.Info = context.register(info);
  }
  // a literal string: the ID is ASCII letters, digits and hyphens, read alike by every reader
  info.set(N(ESIGN_MARKER_KEY), PDFString.of(docId));
}

/**
 * The document ID an e-signed file carries, or null: a file without one, with a malformed one, or one the
 * editor cannot open for writing (damaged, encrypted, read differently by the viewer). Never throws for a
 * file; the bytes are only read.
 * @param {Uint8Array} bytes
 * @returns {Promise<string | null>}
 */
export async function readEsignMarker(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) return null;
  try {
    const { doc, facts } = await loadForEdit(bytes, {});
    if (facts.encrypted) return null;
    return markerOf(doc);
  } catch {
    return null;
  }
}
