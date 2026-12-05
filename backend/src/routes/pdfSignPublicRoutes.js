// E-sign of the PDF editor, public part: verifying a certificate of signing without an account. Mounted at
// /api/public next to publicRoutes (server.js), so after the x-api-key middleware. No router-wide middleware:
// other routers share the /api/public mount.
const express = require("express");
const pdfSignController = require("../controllers/pdfSignController");

const router = express.Router();

router.post("/pdf-sign/verify", pdfSignController.verifyPublic);

module.exports = router;
