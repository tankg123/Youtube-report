// The document ID of an e-signed file and the marker that carries it. Library-free: the user interface and the
// public verification page import this file statically (the rest of engine/esign needs the PDF library).
//
// A document ID is made by the server: "<PREFIX>-XXXXX-XXXXX-XXXXX-XXXXX", PREFIX 2 to 6 capital letters,
// twenty characters of Crockford base 32 (digits and capital letters without I, L, O, U).
// The signed file carries it as the text entry /ESignDocumentId of its document information. The marker
// proves nothing by itself (anybody can write it); the record on the server does.

/** The key of the document information entry that carries the document ID. */
export const ESIGN_MARKER_KEY = "ESignDocumentId";

/** A document ID as the server makes it. */
export const DOC_ID_PATTERN = /^[A-Z]{2,6}(-[0-9A-HJKMNP-TV-Z]{5}){4}$/;

/** True for a string that is a well-formed document ID (nothing around it, no lower case, no space). */
export function isDocumentId(text) {
  return typeof text === "string" && text.length <= 30 && DOC_ID_PATTERN.test(text);
}

/**
 * The document ID of a file from the document information as pdf.js reads it (pdfDocument.getMetadata()
 * resolves to { info, metadata }; pdf.js puts entries it does not know under info.Custom: a Map in pdf.js 6.5,
 * a plain object in older versions). Cheaper than readEsignMarker(bytes), which loads the whole file with the
 * PDF library.
 * @param {object} info  the `info` of getMetadata(), or the whole result
 * @returns {string | null}
 */
export function markerFromInfo(info) {
  const source = info && typeof info === "object" && info.info && typeof info.info === "object" ? info.info : info;
  const custom = source && typeof source === "object" ? source.Custom : undefined;
  let value;
  if (custom instanceof Map) value = custom.get(ESIGN_MARKER_KEY);
  else if (custom && typeof custom === "object") value = custom[ESIGN_MARKER_KEY];
  return isDocumentId(value) ? value : null;
}
