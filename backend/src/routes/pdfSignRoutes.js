// E-sign of the PDF editor, signed-in part; mounted at /api/pdf-sign (server.js). Every role may use it, read-only
// accounts included: the two POST paths are in the allow-list of middlewares/authMiddleware.js.
const express = require("express");
const pdfSignController = require("../controllers/pdfSignController");
const { authMiddleware } = require("../middlewares/authMiddleware");

const router = express.Router();

router.use(authMiddleware);

router.post("/certificates", pdfSignController.createCertificate);
router.post("/certificates/:docId/complete", pdfSignController.completeCertificate);
router.get("/certificates/:docId", pdfSignController.lookupCertificate);

module.exports = router;
