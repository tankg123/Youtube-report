// Helpers of the e-sign engine's suites (tests/pdfEsignEngine*.test.mjs): complete label sets in English and
// Vietnamese, a certificate as the server answers it, signature pictures and a spec for applyEsign().
import { createHash } from "node:crypto";
import { assembleDocument } from "../../src/pages/pdfEditor/engine/export/index.js";
import { canvasLib, makePng, makeTextPdf, withPdf } from "./pdfTestKit.mjs";

export const EXPORT_NOW = new Date(Date.UTC(2026, 11, 2, 11, 0, 0));

/**
 * B0 as the editor's "Download" writes it: a generated PDF through the export engine (one source, every page,
 * nothing drawn). `pages` as makeTextPdf() takes them; `source` = bytes of a ready PDF instead.
 */
export async function exportedPdf(pages, { source, info = {} } = {}) {
  const bytes = source || await makeTextPdf(pages);
  const count = await withPdf(bytes, (doc) => doc.numPages);
  const job = {
    sources: [{ id: "s", bytes, expectedPages: count }],
    pages: Array.from({ length: count }, (_, index) => ({ source: "s", index, rotate: 0 })),
    objects: Array.from({ length: count }, () => []),
    marks: [],
    assets: {},
    // (`info`: the document information of the job; every key "" = "Remove document properties")
    info,
    fileName: "b0"
  };
  const { bytes: out } = await assembleDocument(job, { draw: false, now: EXPORT_NOW, idSeed: new Uint8Array(16).fill(5) });
  return out;
}

/** A PNG whose left half is `left` and right half `right` (RGBA), so that a test can see which way it is turned. */
export function makeTwoColorPng(width, height, left, right) {
  if (!canvasLib) return makePng(width, height, left);
  const canvas = canvasLib.createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = `rgba(${left[0]}, ${left[1]}, ${left[2]}, ${left[3] / 255})`;
  ctx.fillRect(0, 0, width / 2, height);
  ctx.fillStyle = `rgba(${right[0]}, ${right[1]}, ${right[2]}, ${right[3] / 255})`;
  ctx.fillRect(width / 2, 0, width / 2, height);
  return new Uint8Array(canvas.toBuffer("image/png"));
}

/** A document ID as the server makes it (Crockford base 32: no I, L, O, U). */
export const DOC_ID = "DOC-7K3QZ-M8W2D-RT5XV-9HNCJ";
export const DOC_ID_2 = "DOC-A2B4C-6D8EF-GHJKM-NPQRS";

export const sha256Node = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Every label in English, with the placeholders the engine fills. */
export const LABELS_EN = Object.freeze({
  title: "Certificate of signing",
  sectionDocument: "Document",
  documentId: "Document ID",
  fileName: "File name",
  pageCount: "Pages",
  fingerprint: "Fingerprint before signing (SHA-256)",
  follows: "Follows certificate",
  sectionSigner: "Signer",
  signerName: "Name",
  signerEmail: "Signing email",
  emailVerified: "(verified)",
  ipAddress: "IP address of the signing device",
  // (round 2, D1: true also behind a proxy on the same machine that does not pass the address on; round 3, E1: a
  // private address may be the device's on the server's local network or a proxy's on that network)
  ipLoopback: "(the server's own local address)",
  ipPrivate: "(address on the server's local network)",
  signedAt: "Signed at",
  browser: "Browser",
  browserOn: "{browser} on {system}",
  unknown: "Unknown",
  method: "Signature made by",
  methodDraw: "Drawing",
  methodType: "Typed from the name",
  methodUpload: "Uploaded picture",
  methodSaved: "Saved signature",
  boxPage: "Signature box",
  boxPageValue: "Page {page} of {pages}",
  signature: "Signature",
  consent: "The signer confirmed: “I agree to sign this document electronically.”",
  verifyHeading: "How to verify",
  verifyInEditor: "Open this file in {appName}, panel “Signatures”: it is checked against the record of document ID {docId} kept by the server.",
  verifyOnline: "Without an account: open {url} and choose this file. Only its fingerprint is sent.",
  disclaimer: "This is an electronic signature with a record kept by the server. It is not a digital signature made with a certificate.",
  footer: "E-signed with {appName} · Document ID: {docId}"
});

/** The same in Vietnamese (the glossary of the brief: Chứng chỉ ký, Mã tài liệu, Người ký, Email ký, IP máy ký ...). */
export const LABELS_VI = Object.freeze({
  title: "Chứng chỉ ký",
  sectionDocument: "Tài liệu",
  documentId: "Mã tài liệu",
  fileName: "Tên tệp",
  pageCount: "Số trang",
  fingerprint: "Dấu vân tay trước khi ký (SHA-256)",
  follows: "Tiếp nối chứng chỉ",
  sectionSigner: "Người ký",
  signerName: "Họ và tên",
  signerEmail: "Email ký",
  emailVerified: "(đã xác minh)",
  ipAddress: "IP máy ký",
  ipLoopback: "(địa chỉ nội bộ của chính máy chủ)",
  ipPrivate: "(địa chỉ trong mạng nội bộ của máy chủ)",
  signedAt: "Thời điểm ký",
  browser: "Trình duyệt",
  browserOn: "{browser} trên {system}",
  unknown: "Không rõ",
  method: "Cách tạo chữ ký",
  methodDraw: "Vẽ tay",
  methodType: "Tạo tự động theo tên",
  methodUpload: "Tải ảnh lên",
  methodSaved: "Chữ ký đã lưu",
  boxPage: "Khung ký",
  boxPageValue: "Trang {page} / {pages}",
  signature: "Chữ ký",
  consent: "Người ký đã xác nhận: “Tôi đồng ý ký điện tử tài liệu này.”",
  verifyHeading: "Cách kiểm tra",
  verifyInEditor: "Mở tệp này trong {appName}, bảng “Chữ ký”: tệp được đối chiếu với hồ sơ của mã tài liệu {docId} do máy chủ lưu giữ.",
  verifyOnline: "Không cần tài khoản: mở {url} rồi chọn tệp này. Chỉ dấu vân tay của tệp được gửi đi.",
  disclaimer: "Đây là chữ ký điện tử kèm hồ sơ do máy chủ lưu giữ, không phải chữ ký số dùng chứng thư số.",
  footer: "Ký điện tử bằng {appName} · Mã tài liệu: {docId}"
});

export const APP_NAME = "ANS Network Tools";
export const CREATED_AT = "2026-12-02T11:46:05.000Z";
export const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";

/** The certificate object of the server for `bytes` (as POST /api/pdf-sign/certificates answers it). */
export function makeCertificate(bytes, overrides = {}) {
  return {
    docId: DOC_ID,
    status: "pending",
    signerName: "Nguyễn Văn An",
    signerEmail: "an.nguyen@example.com",
    emailVerified: true,
    ip: "203.113.152.7",
    userAgent: USER_AGENT,
    method: "type",
    page: 1,
    pageCount: 1,
    locale: "en",
    originalSha256: sha256Node(bytes),
    signedSha256: null,
    signedPages: null,
    signedBytes: null,
    previousDocId: null,
    previousSha256: null,
    createdAt: CREATED_AT,
    completedAt: null,
    verifyUrl: "https://sign.example.com/verify-signature/" + (overrides.docId || DOC_ID),
    ...overrides
  };
}

/** A PNG of `width` x `height` pixels: a solid colour with a darker band, or the 1-pixel PNG without a canvas. */
export function makeSignaturePng(width = 300, height = 100, rgba = [20, 40, 160, 255]) {
  if (!canvasLib) return makePng(width, height, rgba);
  const canvas = canvasLib.createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = `rgba(${rgba[0]}, ${rgba[1]}, ${rgba[2]}, ${rgba[3] / 255})`;
  ctx.fillRect(0, 0, width, height);
  return new Uint8Array(canvas.toBuffer("image/png"));
}

/**
 * A spec for applyEsign() with a box of 160 x 60 points at the lower right of page `pageIndex` (an upright
 * page of `pageSize` without /Rotate), the picture 300 x 100 pixels.
 */
export function makeSpec(bytes, overrides = {}) {
  const { certificate: certificateOverrides, ...rest } = overrides;
  return {
    certificate: makeCertificate(bytes, certificateOverrides),
    signerName: "Nguyễn Văn An",
    fileName: "Hợp đồng dịch vụ 2026.pdf",
    box: { pageIndex: 0, frame: { x: 595.28 - 48 - 80, y: 60 + 30, w: 160, h: 60, rot: 0 }, png: makeSignaturePng(320, 120, [200, 30, 120, 255]) },
    picture: { png: makeSignaturePng(300, 100), width: 300, height: 100 },
    footer: true,
    labels: LABELS_EN,
    appName: APP_NAME,
    utcOffsetMinutes: 420,
    ...rest
  };
}
