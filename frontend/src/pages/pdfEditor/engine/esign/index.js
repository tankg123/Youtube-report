// engine/esign: e-signing with a certificate of signing that the application itself makes. Public API.
//
//   sha256Hex(bytes, options?)          64 lower-case hex characters; WebCrypto when it exists, else pure JS
//   ESIGN_MARKER_KEY, DOC_ID_PATTERN, isDocumentId(text), markerFromInfo(pdfjsInfo)
//   readEsignMarker(bytes)              the document ID an e-signed file carries, or null
//   applyEsign(bytes, spec, options)    B0 -> { bytes: B1, report }
//   ESIGN_LABEL_KEYS, ESIGN_LABEL_PLACEHOLDERS   the labels the flow must give (labels.js says what each one is)
//   ESIGN_LIMITS, ESIGN_METHODS         what applyEsign accepts
//   describeUserAgent(ua), formatSigningTime(date, offsetMinutes)   the printed forms of two facts
//   ipScope(ip)                         "loopback" | "private" | "public" | null: a local address is printed with
//                                       the label ipLoopback / ipPrivate after it
//   CODES, ERROR_CODES, WARNING_CODES   every code of the engine (codes.js)
//
// Loaded on first use with a dynamic import() (it brings the PDF library). Library-free parts that the
// interface may import statically: ./ids.js (marker key, ID pattern), ./sha256.js (the public verification
// page hashes with it), ./codes.js, ./labels.js (no library either).
//
// spec of applyEsign (the brief, section 3.1):
//   certificate   the certificate object of the server, as it answered POST /api/pdf-sign/certificates: docId,
//                 createdAt (ISO 8601), ip (null: printed as unknown), signerEmail, emailVerified (only true
//                 prints "verified"), userAgent (or null), method ("draw" | "type" | "upload" | "saved"),
//                 originalSha256 (must be SHA-256 of `bytes`), verifyUrl (or null), previousDocId (or null: the
//                 ID the flow told the server this signing follows; the marker of `bytes` counts as well, and
//                 the two must not differ)
//   signerName    as typed (at most 120 characters)
//   fileName      as shown to the user (at most 255)
//   box           { pageIndex (0-based, of `bytes`), frame: { x, y, w, h, rot } (engine/geometry.js: centre in
//                 user space, size in points), png: Uint8Array (the WHOLE box as the user saw it) }
//   picture       { png: Uint8Array, width, height }: the signature alone (pixels: only the ratio counts)
//   footer        boolean: print the document ID at the foot of every page of the document
//   labels        { [ESIGN_LABEL_KEYS]: string } in the language of the interface
//   appName       the name of the application as the interface shows it
//   utcOffsetMinutes  (optional) minutes EAST of UTC for the local form of the signing time (Viet Nam: 420);
//                 absent: the time zone of the platform at that instant (-createdAt.getTimezoneOffset())
// options: { fonts: (fontKey) => Promise<Uint8Array> (the export engine's loader of bundled faces), signal,
//            onProgress(fraction, stage) with the export stages "load" | "draw" | "save" }
// report: { docId, previousDocId, pagesBefore, pagesAfter, certificatePage (0-based index), footer (printed?),
//           signaturesRemoved, warnings: [{ code, params }], fontsEmbedded, bytes, audit, sweep, timings }
export { sha256Hex, sha256Js, createSha256, bytesToHex } from "./sha256.js";
export { ESIGN_MARKER_KEY, DOC_ID_PATTERN, isDocumentId, markerFromInfo } from "./ids.js";
export { readEsignMarker } from "./marker.js";
export { applyEsign, checkSpec, ESIGN_LIMITS, ESIGN_METHODS } from "./applyEsign.js";
export { ESIGN_LABEL_KEYS, ESIGN_LABEL_PLACEHOLDERS } from "./labels.js";
export { describeUserAgent, formatSigningTime, ipScope } from "./facts.js";
export { CODES, ERROR_CODES, WARNING_CODES } from "./codes.js";
export { CERTIFICATE_PAGE_SIZE, CERTIFICATE_MARGINS } from "./certificatePage.js";
