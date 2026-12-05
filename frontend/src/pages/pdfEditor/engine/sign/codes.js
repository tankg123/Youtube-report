// Every code the signing engine reports, with the names of its parameters. messages.js turns a code into a
// translated sentence; the engine itself holds no sentence for the user.
//
// Where a code appears:
//   thrown      new PdfEditorError(CODE, params) from loadPkcs12 / createSelfSigned / certificateFacts / signPdf
//   blocker     inspectPdf(...).blockers            (the same codes signPdf would throw for that file)
//   warning     { code, params } in inspectPdf(...).findings, signPdf(...).report.warnings,
//               certificateFacts(...).warnings and loadPkcs12(...).info.warnings
//   problem     { code, severity: "error" | "warning" | "info", params } in inspectSignatures(...).signatures[].problems
//   change      { code, params, allowed, warning? } in inspectSignatures(...).signatures[].changesAfterSigning.items
//               (warning: true = allowed, but explained by no signature: it is also a problem of the signature,
//               with the same code and parameters and the severity "warning")
// Parameter values are data (numbers, names of algorithms, ISO dates), never key material or passwords.

export const CODES = Object.freeze({
  // ---- environment -------------------------------------------------------------------------------------
  SIGN_NO_WEBCRYPTO: [], // thrown, blocker: crypto.subtle is missing (the page is not served over https / localhost)

  // ---- certificate files (thrown) ----------------------------------------------------------------------
  CERT_NOT_PKCS12: ["hint"], // hint: "empty" | "pem" | "jks" | "pdf" | "zip" | "certificate" | "private-key" | null
  CERT_CORRUPT: [], // a PKCS#12 structure that is cut off or damaged
  CERT_WRONG_PASSWORD: [],
  CERT_DECRYPT_FAILED: ["part"], // the password opens the file but not its "private-key" | "certificates"
  CERT_UNSUPPORTED_ALGORITHM: ["algorithm"], // RC4, scrypt, AES-GCM, PBMAC1 / PBKDF2 with a PRF WebCrypto lacks, ...
  CERT_UNSUPPORTED_KEY_TYPE: ["keyType", "curve"], // RSA-PSS-only, DSA, EdDSA, curves outside P-256 / P-384 / P-521
  CERT_NO_PRIVATE_KEY: [],
  CERT_NO_CERTIFICATE: [],
  CERT_KEY_CERTIFICATE_MISMATCH: [],
  CERT_UNREADABLE: [], // not an X.509 certificate
  CERT_ASN1_MALFORMED: ["reason", "offset"], // the ASN.1 reader itself (callers wrap it into the codes above)
  CERT_INVALID_OPTIONS: ["field"], // createSelfSigned / loadPkcs12 called with an unusable value

  // ---- certificate warnings ----------------------------------------------------------------------------
  CERT_EXPIRED: ["notAfter"],
  CERT_NOT_YET_VALID: ["notBefore"],
  CERT_KEY_USAGE_NO_SIGNING: [], // neither digitalSignature nor nonRepudiation
  CERT_KEY_USAGE_NO_NON_REPUDIATION: [], // strict validators (pyHanko) require the bit
  CERT_EKU_NOT_FOR_SIGNING: [],
  CERT_IS_CA: [],
  CERT_WEAK_KEY: ["bits"],
  CERT_WEAK_SIGNATURE_ALGORITHM: ["algorithm"],
  CERT_PKCS12_WEAK_ENCRYPTION: [], // 40-bit RC2
  CERT_PKCS12_KEY_UNENCRYPTED: [],
  CERT_PKCS12_NO_MAC: [],
  CERT_PKCS12_LEGACY_PASSWORD: [], // matched in the byte-wise form of OpenSSL < 1.1.0
  CERT_PKCS12_ENTRY_IGNORED: ["what"], // "certificate-type" | "unreadable-certificate"

  // ---- signing: refusals (thrown by signPdf; the document-related ones are blockers of inspectPdf) -----
  SIGN_NOT_A_PDF: [],
  SIGN_LEADING_BYTES: ["count"], // bytes before %PDF-
  SIGN_DAMAGED_XREF: ["reason"], // "no-startxref" | "bad-startxref" | "bad-xref" | "bad-catalog"
  SIGN_ENCRYPTED: [],
  SIGN_NO_PAGES: [],
  SIGN_CERTIFIED_NO_CHANGES: [], // DocMDP level 1
  SIGN_CERTIFY_NOT_FIRST: [],
  SIGN_BAD_OPTIONS: ["option"], // signPdf, inspectPdf and inspectSignatures: a missing, unknown or unusable option
  SIGN_BAD_SUBFILTER: ["subFilter"],
  SIGN_BAD_PAGE: ["pageIndex", "pageCount"],
  SIGN_BAD_RECT: [],
  SIGN_BAD_IMAGE: ["reason"], // "missing" | "format" | "decode"
  SIGN_BAD_FIELD_NAME: [],
  SIGN_FIELD_NAME_TAKEN: ["fieldName"],
  SIGN_UNSUPPORTED_FIELD: ["fieldName"],
  SIGN_BAD_SIGNER: ["reason"], // "certificate" | "private-key" | "extractable-key" | "key-algorithm" | "hash-binding" | "signature"
  SIGN_KEY_MISMATCH: [],
  SIGN_WEAK_KEY: ["bits"], // RSA below 2048 bits
  SIGN_UNSUPPORTED_KEY: ["keyType", "curve"],
  SIGN_PLACEHOLDER_TOO_SMALL: ["needed", "available"],
  SIGN_TOO_LARGE: [], // offsets beyond a cross-reference table or the /ByteRange slot; the platform ran out of memory
  SIGN_BAD_TIMESTAMP: ["reason"], // only with an injected timestamp.request
  SIGN_TIMESTAMP_REJECTED: ["status"],
  SIGN_INTERNAL: ["check"], // an invariant of the writer failed: nothing is returned
  SIGN_PDF_SYNTAX: ["reason", "offset"], // the raw-byte tokenizer (internal to the inspection, never surfaces)

  // ---- signing: warnings -------------------------------------------------------------------------------
  SIGN_HYBRID_XREF: [],
  SIGN_XREF_CHAIN_DAMAGED: ["problems"], // an OLDER section: "prev-loop" | "too-many-sections" | "unreadable-section"
  SIGN_NEED_APPEARANCES: [],
  SIGN_CERTIFIED: ["level"], // inspectPdf: certified with level 2 or 3
  SIGN_CERTIFIED_VISIBLE: [], // signPdf: a NEW visible field on a certified document
  SIGN_XFA: [],
  SIGN_FIELD_NOT_VISIBLE: ["fieldName"],
  SIGN_FIELD_NOT_ON_A_PAGE: ["fieldName"],
  SIGN_FIELD_LOCK: ["fieldName"],

  // ---- signature inspection: problems ------------------------------------------------------------------
  SIGN_BYTE_RANGE_SHAPE: ["count"],
  SIGN_NO_CONTENTS: [],
  SIGN_BYTE_RANGE_OUT_OF_FILE: [],
  SIGN_BYTE_RANGE_NOT_FROM_START: [],
  SIGN_BYTE_RANGE_GAP_MISMATCH: [],
  SIGN_COVERAGE_NOT_A_REVISION: ["signedEnd"],
  SIGN_CHANGED_AFTER_SIGNING: ["bytesAfter", "laterRevisions"],
  SIGN_LATER_REVISIONS: ["bytesAfter", "laterRevisions"],
  SIGN_UNSIGNED_PLACEHOLDER: [],
  SIGN_CONTENTS_NOT_HEX: ["count"],
  SIGN_CONTENTS_NOT_PLAIN_HEX: [],
  SIGN_CONTENTS_UNREADABLE: [],
  SIGN_CONTENTS_TRAILING_DATA: [],
  SIGN_LEGACY_SUBFILTER: ["subFilter"],
  SIGN_UNKNOWN_SUBFILTER: ["subFilter"],
  SIGN_CMS_UNREADABLE: [],
  SIGN_SIGNER_COUNT: ["count"],
  SIGN_NOT_DETACHED: [],
  SIGN_SIGNER_CERTIFICATE_MISSING: [],
  SIGN_UNSUPPORTED_DIGEST: ["algorithm"],
  SIGN_NO_MESSAGE_DIGEST: [],
  SIGN_CONTENT_TYPE_MISMATCH: [],
  SIGN_NO_CONTENT_TYPE: [],
  SIGN_SIGNING_CERTIFICATE_MISMATCH: [],
  SIGN_PADES_NO_SIGNING_CERTIFICATE: [],
  SIGN_WEAK_DIGEST: ["algorithm"],
  SIGN_DOCUMENT_MODIFIED: [],
  SIGN_SIGNATURE_INVALID: [],
  SIGN_CANNOT_VERIFY: ["reason", "name"], // reason: "hash" | "curve" | "algorithm" | "pss-mgf" | "key" | "webcrypto" | "digest"
  SIGN_NO_SIGNING_TIME: [],
  SIGN_TIME_MISMATCH: ["claimed", "timestamp"],
  SIGN_SIGNER_CERTIFICATE_ALTERED: ["selfSigned"],
  SIGN_SIGNER_NAME_UNPROTECTED: [],
  SIGN_CHAIN_BROKEN: [],
  SIGN_ENCRYPTED_STRINGS: [], // info: reason, name and date of the signature need the document password
  SIGN_NOT_REFERENCED: [],
  // error on a signature that declares "no changes" (DocMDP level 1) when anything but a document timestamp or
  // validation data came later; what: "signature" (another signature was added) | "other".
  // And on a certification of ANY level (it declares DocMDP and the document it signed names its dictionary under
  // /Perms /DocMDP) when a later state no longer names that dictionary there: what: "marker" (fix round 5, M27),
  // whoever signs later and whether or not a later signature covers the change
  SIGN_DOCMDP_VIOLATION: ["what"],
  // warning on a certification of level 2 or 3: a later signature in a NEW field that is visible (strict
  // validators call it a violation, lenient ones accept it)
  SIGN_DOCMDP_VISIBLE_SIGNATURE: [],
  // the platform failed while a signature was examined: a warning on that signature (verdict "unknown"), or
  // thrown by inspectSignatures when nothing could be examined
  SIGN_INSPECTION_FAILED: [],
  CERT_EXPIRED_AT_SIGNING: ["notAfter"],
  CERT_NOT_YET_VALID_AT_SIGNING: ["notBefore"],
  CERT_EXPIRED_SINCE: ["notAfter", "timeProven"],
  SIGN_TIMESTAMP_UNREADABLE: [],
  SIGN_TIMESTAMP_NOT_TSTINFO: [],
  SIGN_TIMESTAMP_MALFORMED: [],
  SIGN_TIMESTAMP_IMPRINT_MISMATCH: [],
  SIGN_TIMESTAMP_UNSUPPORTED_DIGEST: ["algorithm"],
  SIGN_TIMESTAMP_NO_SIGNER: [],
  SIGN_TIMESTAMP_SIGNATURE_INVALID: [],
  SIGN_TSA_CERTIFICATE_USAGE: [],
  SIGN_TSA_CERTIFICATE_NOT_VALID_AT_TIME: [],
  SIGN_TSA_CERTIFICATE_MISSING: [],

  // ---- signature inspection: what a later revision changed ---------------------------------------------
  // explained (allowed: true): a later signature THAT VERIFIES, a later document timestamp that verifies and whose
  // field cannot show anything on a page, validation data, and what every save refreshes in the document properties
  SIGN_CHANGE_SIGNATURE_FIELD_ADDED: ["object"],
  // visible: its rectangle has an area. Never true for the field of a document timestamp (one that can show is
  // SIGN_CHANGE_TIMESTAMP_DRAWS; of the others nothing is said to have been placed or signed).
  // signature: the signature dictionary ("12 0") that fills the field; signerVerified: false when the signer of
  // that signature is not verified (the card of the earlier signature says so). Neither for a document timestamp
  SIGN_CHANGE_SIGNATURE_WIDGET_ADDED: ["page", "object", "visible", "signature", "signerVerified"],
  SIGN_CHANGE_SIGNATURE_FIELD_FILLED: ["object", "page", "visible", "signature", "signerVerified"], // page: where its widget sits (null: on no page)
  SIGN_CHANGE_VALIDATION_DATA: ["object"],
  // Not a change: WHY the comparison answers classification "unknown" although both states could be loaded
  // (allowed: true, never a warning; the classification says the rest). reason:
  //   "encrypted"   the file is encrypted and its key is not known (no or wrong password, a handler this engine
  //                 does not know): with AES a difference between two stored values proves nothing (M28)
  //   "unreadable"  an object with a role changed (the document information, the XMP packet, validation data,
  //                 the form, its lists and resources) while the walk through the signed document that its
  //                 exception rests on could not be confirmed: neither explained nor known to be a change (M29)
  SIGN_CHANGE_UNDETERMINED: ["reason"],
  // Document properties, judged by what changed. what: "info" | "xmp".
  //   housekeeping: true   only what every save refreshes differs (/ModDate, /Producer, their mirrors and the
  //                        bookkeeping of the XMP packet): explained whoever wrote it, nothing is said
  //   otherwise            explained when a later SIGNATURE that verifies covers the change (covered: true; a
  //                        document timestamp covers nothing); else allowed: true with warning: true, and a
  //                        warning on the signature
  SIGN_CHANGE_METADATA: ["what", "covered", "housekeeping"],
  // an entry signing may touch. Perms: explained only when a later signature that verifies covers the change
  // (covered: true). Extensions, Version: also next to validation data, a later signature or a later document
  // timestamp that the same comparison explains. Otherwise allowed: true with warning: true.
  // marker: true (key "Perms", only on the card of a certification): the change took away or re-pointed the entry
  // that names THIS signature as the certification of the document (see SIGN_DOCMDP_VIOLATION, what "marker")
  SIGN_CHANGE_CATALOG_ENTRY: ["key", "covered", "marker"],
  // harmless for what the pages show, but explained by nothing (allowed: true, warning: true)
  // the /DSS entry of the catalog was taken away: nobody stands behind that, whoever signs later (M31.1)
  SIGN_CHANGE_VALIDATION_DATA_REMOVED: [],
  SIGN_CHANGE_SIGNATURE_FIELD_EMPTY: ["page", "object"], // a new signature field without a value and without an appearance
  // a field holds a later signature that could not be checked ("unchecked") or does not verify and cannot draw
  // ("failed"; "timestamp-failed" for a document timestamp). A document timestamp that could not be checked here
  // and cannot show or act is explained like one that verifies (round 3, M11.1; fix round 4b): no item of this kind
  SIGN_CHANGE_SIGNATURE_UNVERIFIED: ["page", "object", "reason"],
  // data nobody signed that changes nothing: bytes that belong to no saved version, a revision in which nothing is
  // named, objects the document does not use. Reported whenever no later signature covers the stretch
  SIGN_CHANGE_UNEXPLAINED_DATA: [],
  // not allowed (the document itself changed)
  SIGN_CHANGE_SIGNATURE_FIELD_UNSIGNED: ["page", "object"], // a new signature field that can draw (it has an appearance) and that no later signature that verifies fills
  SIGN_CHANGE_SIGNATURE_FIELD_REUSED: ["page", "object"], // a field whose value is the signature dictionary of an earlier signature
  // the field of a later DOCUMENT TIMESTAMP (one that verifies, or one that could not be checked) has a widget with
  // room on a page (/Rect) and something to paint (/AP or /MK). A timestamp says when, never who: nobody signed what
  // it shows. page: where that widget sits (null: on no page)
  SIGN_CHANGE_TIMESTAMP_DRAWS: ["page", "object"],
  SIGN_CHANGE_CATALOG_REPLACED: [],
  SIGN_CHANGE_CATALOG_OTHER_ENTRY: ["key"],
  SIGN_CHANGE_PAGE_COUNT: ["before", "after"],
  SIGN_CHANGE_PAGE_REPLACED: ["page"],
  SIGN_CHANGE_PAGE_CONTENT: ["page"],
  SIGN_CHANGE_PAGE_ENTRY: ["page", "key"],
  SIGN_CHANGE_ANNOTATION_REMOVED: ["page"],
  SIGN_CHANGE_ANNOTATION_ADDED: ["page"], // also: a new signature field that carries an action and that no signature that verifies fills
  // the /Annots list of a page may only grow at its end: an entry of the signed list was moved, or an entry is
  // listed twice (the order is the order in which a viewer paints, so something else may now lie on top)
  SIGN_CHANGE_ANNOTATION_ORDER: ["page"],
  // an entry of the form outside Fields / SigFlags / DR / DA; an existing /DA that changed or is gone; a /DR that
  // lost or changed an entry (it may only gain entries)
  SIGN_CHANGE_FORM_ENTRY: ["key"],
  SIGN_CHANGE_FORM_REPLACED: [],
  SIGN_CHANGE_FIELD_REMOVED: [], // also: the signed entries of /Fields are no longer where they were
  // a field that is no signature field (also below a new signature field), an entry of /Fields listed twice, a new
  // signature field on no page that carries an action and that no signature that verifies fills
  SIGN_CHANGE_FIELD_ADDED: [],
  SIGN_CHANGE_SIGNATURE_FIELD_ALTERED: ["keys"],
  SIGN_CHANGE_OBJECT: ["object", "objectType"],
  SIGN_CHANGE_OBJECT_REMOVED: ["object"], // a later cross-reference section frees an object of the signed document
  SIGN_CHANGE_DANGLING_REFERENCE: ["object"], // the signed document pointed at a missing object; it was supplied later
  // cross-reference data after the signature that changes what a viewer resolves without changing an object.
  // reason: "chain" (the later sections no longer lead to the signed revision and objects of it are lost or
  // re-pointed) | "redirected" (an object number points at other bytes of the signed part) | "ambiguous" (an
  // object is defined in two ways and viewers may pick either) | "encryption" (the trailer's /Encrypt changed)
  // | "unreadable" (the data cannot be read, or asks for more work than is reasonable); object: "12 0" or null
  SIGN_CHANGE_XREF: ["reason", "object"]
});

/** A finding of the signature inspection: a code with its weight and parameters. */
export function problem(code, severity, params = {}) {
  return { code, severity, params };
}
