// HTTP side of the PDF editor's e-sign (BRIEF-ESIGN section 4, BRIEF-ROUND2). The rules live in
// services/pdfSignService.js; this file maps requests to them and their errors to { success: false, code, message }
// with the HTTP status. The messages are English: the editor translates by `code`.
//
// The IP address of a request (pdfSignClientIp.clientIp, BRIEF-ROUND2 D1) is used twice, by ONE rule: as the
// recorded address of a signing (with its source, stored as ip_source) and as what the key of the public limit is
// made from, so a header the operator did not declare can neither choose the recorded address nor reset the limit.
// The key (pdfSignClientIp.publicLimitKey, BRIEF-ROUND3 E3) is that address for IPv4 and its /64 network for IPv6;
// the recorded address is never the key.
const pdfSign = require("../services/pdfSignService");
const { clientIp, publicLimitKey } = require("../services/pdfSignClientIp");

function sendError(res, error) {
  if (error instanceof pdfSign.PdfSignError) {
    if (error.retryAfter) res.set("Retry-After", String(error.retryAfter));
    return res.status(error.status).json({
      success: false,
      code: error.code,
      message: error.message,
      ...(error.field ? { field: error.field } : {})
    });
  }
  // the error object is not printed: it could carry a statement's parameters (hashes, the email)
  console.error("[pdf-sign] request failed:", error?.code || error?.name || "Error");
  return res.status(500).json({ success: false, code: "PDF_SIGN_SERVER", message: "The server could not handle the certificate of signing." });
}

function handle(work) {
  return (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      work(req, res);
    } catch (error) {
      sendError(res, error);
    }
  };
}

const createCertificate = handle((req, res) => {
  const { ip, forwardedFor, source } = clientIp(req);
  const certificate = pdfSign.createCertificate(req.user, req.body, { ip, forwardedFor, ipSource: source, userAgent: req.get("user-agent") });
  res.status(201).json({ success: true, certificate });
});

const completeCertificate = handle((req, res) => {
  const certificate = pdfSign.completeCertificate(req.user, req.params.docId, req.body);
  res.json({ success: true, certificate });
});

const lookupCertificate = handle((req, res) => {
  const sha256 = typeof req.query.sha256 === "string" ? req.query.sha256 : undefined;
  res.json({ success: true, ...pdfSign.lookupCertificate(req.params.docId, sha256) });
});

const verifyPublic = handle((req, res) => {
  pdfSign.takePublicVerifySlot(publicLimitKey(clientIp(req).ip));
  res.json({ success: true, ...pdfSign.verifyPublic(req.body) });
});

module.exports = { createCertificate, completeCertificate, lookupCertificate, verifyPublic };
