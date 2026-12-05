// Every code the e-sign engine (engine/esign) reports, with the names of its parameters. Library-free:
// messages.js and the user interface may import this file statically.
//
//   thrown    new PdfEditorError(code, params) by applyEsign(): nothing is returned then
//   warning   { code, params } in report.warnings
//
// What the engines below it throw passes through unchanged: EXPORT_FONT_UNAVAILABLE (a bundled font could not
// be loaded), EXPORT_IMAGE_INVALID (a signature picture that is neither a PNG nor a JPEG the library can
// embed), EXPORT_AUDIT_FAILED, and the shared CANCELLED of ../errors.js. The warnings of the export engine's
// painter (EXPORT_OBJECT_BELOW_ANNOTATION: the signature box lies under a form field or a comment, which every
// viewer paints above the page) and EXPORT_SOURCE_SIGNED (source null: the digital signatures of the input are
// not kept) arrive in report.warnings as well.

export const ERROR_CODES = Object.freeze({
  /**
   * The spec of applyEsign() is not usable: a programming error of the caller, found before any work starts.
   *   field  the property at fault, as a path: "certificate.docId", "certificate.createdAt", "signerName",
   *          "box.frame", "box.pageIndex", "picture.png", "utcOffsetMinutes", "labels", "bytes" ...
   */
  ESIGN_SPEC_INVALID: Object.freeze(["field"]),
  /** spec.labels lacks a label of ESIGN_LABEL_KEYS (or holds an empty one). key: the label key. */
  ESIGN_LABEL_MISSING: Object.freeze(["key"]),
  /**
   * A label names a placeholder the engine does not fill there, or lacks one it must hold (the foot line without
   * {docId}). key: the label key; placeholder: the name between the braces.
   */
  ESIGN_LABEL_INVALID: Object.freeze(["key", "placeholder"]),
  /**
   * The document cannot be opened for writing (damaged, encrypted, or read differently by the viewer and the
   * writer). The editor only e-signs what its own export wrote, so this means the file changed under the flow.
   */
  ESIGN_DOCUMENT_UNREADABLE: Object.freeze([]),
  /**
   * SHA-256 of the bytes given to applyEsign() is not certificate.originalSha256: the server's record was made
   * for another document. Nothing is returned (a certificate that names another document must not be printed).
   */
  ESIGN_FINGERPRINT_MISMATCH: Object.freeze([]),
  /** The content of the certificate page does not fit on one page (cannot happen within the documented limits). */
  ESIGN_LAYOUT_OVERFLOW: Object.freeze([]),
  /**
   * The signed file did not pass the engine's own check (it reopens what it wrote). check: "load" (the writer
   * cannot open it again) | "pages" (not one page more than the input) | "marker" (the document ID does not read
   * back). Nothing is returned.
   */
  ESIGN_SELF_CHECK_FAILED: Object.freeze(["check"]),
  /** Anything unexpected. stage: "hash" | "load" | "draw" | "save" | "check"; the original error is `cause`. */
  ESIGN_FAILED: Object.freeze(["stage"])
});

export const WARNING_CODES = Object.freeze({
  /**
   * Characters of a value that no bundled font can write (Chinese, emoji, a combining mark ...) were printed as
   * U+FFFD on the certificate page or in the foot line. field: "signerName" | "fileName" | "signerEmail" |
   * "appName" | "verifyUrl" | "label" ...; characters: the distinct characters as one string.
   */
  ESIGN_TEXT_SUBSTITUTED: Object.freeze(["field", "characters"])
});

export const CODES = Object.freeze({ ...ERROR_CODES, ...WARNING_CODES });
