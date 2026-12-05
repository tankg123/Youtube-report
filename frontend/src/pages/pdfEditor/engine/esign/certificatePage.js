// What the e-sign engine draws: the certificate page (one A4 page at the end of the file), the foot line of
// every page of the document and the signature box. Everything is an object of model/schema.js (text with its
// TextLayout, image, rect) that the export engine's painter draws; this module only places them.
//
// The certificate page, top to bottom (A4, 56 pt margins left and right, 54 at the top, 52 at the bottom):
//   the name of the application, the title, an accent rule
//   "Document":  document ID / file name / pages / fingerprint before signing / follows certificate
//   "Signer":    name / signing email (verified) / IP address / signed at (local, UTC) / browser / method /
//                signature box (page) / the signature picture in a light frame
//   the consent of the signer
//   at the foot of the page: how to verify, then the honest line (small)
// Labels are on the left (140 pt), values on the right; the first baselines of a row line up. Long values wrap
// (textLayout.js); nothing is cut. When the content would not fit, the frame of the signature picture gets
// lower (down to 44 pt), then the type smaller (down to 72 %, the title excepted); beyond that
// ESIGN_LAYOUT_OVERFLOW (not reached within the limits of applyEsign: tests/pdfEsignEngineApply.test.mjs puts
// every limit at once on one page).
import { PdfEditorError } from "../errors.js";
import { frameFromScreen, visibleSize } from "../geometry.js";
import { quantizeFontSize } from "../textRules.js";
import { fillLabel } from "./labels.js";
import { parseFontKey } from "./textLayout.js";

export const CERTIFICATE_PAGE_SIZE = Object.freeze([595.28, 841.89]); // A4 in points
const [PAGE_W, PAGE_H] = CERTIFICATE_PAGE_SIZE;
export const CERTIFICATE_MARGINS = Object.freeze({ left: 56, right: 56, top: 54, bottom: 52 });
const LEFT = CERTIFICATE_MARGINS.left;
const CONTENT_W = PAGE_W - CERTIFICATE_MARGINS.left - CERTIFICATE_MARGINS.right;
const LABEL_W = 140;
const COLUMN_GAP = 14;
const VALUE_X = LEFT + LABEL_W + COLUMN_GAP;
const VALUE_W = CONTENT_W - LABEL_W - COLUMN_GAP;
const ROW_GAP = 6;
const SECTION_GAP = 20;
const PICTURE = Object.freeze({ width: 230, height: 92, minHeight: 44, padding: 8 });

const COLORS = Object.freeze({
  ink: "#111827",
  muted: "#4b5563",
  soft: "#6b7280",
  rule: "#d1d5db",
  accent: "#1e3a8a",
  frameFill: "#f9fafb",
  footer: "#4b5563"
});

/** The text styles (FontKey, size in points, colour, line height). */
export const STYLES = Object.freeze({
  app: { font: "arimo-bold", size: 9, color: COLORS.soft, lineHeight: 1.3 },
  title: { font: "be-vietnam-pro-bold", size: 22, color: COLORS.ink, lineHeight: 1.15 },
  heading: { font: "be-vietnam-pro-bold", size: 11.5, color: COLORS.accent, lineHeight: 1.25 },
  label: { font: "arimo-regular", size: 9, color: COLORS.muted, lineHeight: 1.3 },
  value: { font: "arimo-regular", size: 10, color: COLORS.ink, lineHeight: 1.3 },
  strong: { font: "arimo-bold", size: 10.5, color: COLORS.ink, lineHeight: 1.3 },
  id: { font: "cousine-bold", size: 11, color: COLORS.ink, lineHeight: 1.3 },
  mono: { font: "cousine-regular", size: 10, color: COLORS.ink, lineHeight: 1.3 },
  hash: { font: "cousine-regular", size: 8.5, color: COLORS.ink, lineHeight: 1.3 },
  consent: { font: "arimo-regular", size: 9, color: COLORS.ink, lineHeight: 1.35 },
  small: { font: "arimo-regular", size: 8.5, color: COLORS.muted, lineHeight: 1.35 },
  smallStrong: { font: "arimo-bold", size: 8.5, color: COLORS.muted, lineHeight: 1.35 },
  closing: { font: "arimo-italic", size: 8, color: COLORS.soft, lineHeight: 1.35 },
  footer: { font: "arimo-regular", size: 7, color: COLORS.footer, lineHeight: 1.2 }
});

/** Every face the certificate page and the foot line can use (without their fallback faces). */
export const FACES = Object.freeze([...new Set(Object.values(STYLES).map((style) => style.font))]);

/** Ids of the objects and assets the engine adds (they never meet the user's objects: the file is written anew). */
export const ASSET_BOX = "esign-box";
export const ASSET_PICTURE = "esign-picture";

/**
 * Creates the objects of one drawing: a counter for ids, and the substitutions of characters no face has.
 * @param {object} kit  textLayout.js createTextKit()
 */
export function createComposer(kit, pageId) {
  let counter = 0;
  const substitutions = [];
  const nextId = (kind) => {
    counter += 1;
    return `esign-${kind}-${pageId}-${counter}`;
  };

  /**
   * A text object at (left, top) of a page seen upright (points, y down), wrapped at maxWidth.
   * @returns {{ object: object, width: number, height: number, firstBaseline: number }}
   */
  function text(value, style, maxWidth, { left = 0, top = 0, field = "label", geometry } = {}) {
    const { layout, substituted } = kit.layoutText(value, style, maxWidth);
    if (substituted.length) substitutions.push({ field, characters: substituted.join("") });
    const face = parseFontKey(style.font);
    const object = {
      id: nextId("text"),
      type: "text",
      pageId,
      frame: null,
      text: layout.lines.map((line) => line.text).join(String.fromCharCode(10)),
      font: face.family,
      size: style.size,
      bold: face.bold,
      italic: face.italic,
      underline: false,
      color: style.color,
      align: "left",
      lineHeight: style.lineHeight,
      opacity: 1,
      autoWidth: false,
      layout
    };
    const placed = { object, width: layout.width, height: layout.height, firstBaseline: layout.metrics.firstAscent, left, top };
    if (geometry) place(placed, geometry);
    return placed;
  }

  /** Puts a placed text / box at its (left, top) on a page seen upright: the frame in user space. */
  function place(item, geometry) {
    const w = item.width;
    const h = item.height;
    item.object.frame = frameFromScreen(geometry, { cx: item.left + w / 2, cy: item.top + h / 2, w, h, rotation: 0 }, 1, 0);
    return item.object;
  }

  function rect(left, top, width, height, { fill = null, stroke = null, strokeWidth = 0 } = {}) {
    return {
      object: { id: nextId("rect"), type: "rect", pageId, frame: null, stroke, strokeWidth, dash: "solid", fill, opacity: 1 },
      width,
      height,
      left,
      top
    };
  }

  function image(assetId, left, top, width, height) {
    return { object: { id: nextId("image"), type: "image", pageId, frame: null, assetId, role: "signature", opacity: 1 }, width, height, left, top };
  }

  return { text, place, rect, image, substitutions };
}

/**
 * The objects of the certificate page.
 * @param {object} kit       textLayout.js createTextKit()
 * @param {object} labels    labels.js checkLabels() result
 * @param {object} facts     what is printed: { appName, docId, fileName, pages, fingerprint, previousDocId,
 *                           signerName, email, emailVerified, ip (null: `unknown` is printed), ipNote (the
 *                           label of a loopback / LAN address, printed after it, or null), unknown, signedAt:
 *                           { local, utc }, browser, method, boxPage, verifyUrl, picture: { width, height } }
 *                           (browser, method and boxPage already in words)
 * @param {object} geometry  { view, rotate, userUnit } of the certificate page
 * @returns {{ objects: object[], substitutions: Array<{ field: string, characters: string }>, pictureFrame: object,
 *            contentBox: number[] }}  contentBox = [left, top, right, bottom] of everything drawn (points, y down)
 */
export function buildCertificatePage(kit, labels, facts, geometry, pageId = "certificate") {
  // what gives way when the content is long: first the height of the picture frame, then the size of the type
  const attempts = [[1, PICTURE.height], [1, 72], [1, 56], [0.9, 52], [0.82, PICTURE.minHeight], [0.72, PICTURE.minHeight]];
  for (const [density, pictureHeight] of attempts) {
    const attempt = composeCertificate(kit, labels, facts, geometry, pageId, { density, pictureHeight });
    if (attempt) return { ...attempt, density, pictureHeight };
  }
  throw new PdfEditorError("ESIGN_LAYOUT_OVERFLOW", {}, { detail: "the certificate of signing does not fit on one page" });
}

/** The styles at a density below 1 (the title keeps its size; nothing goes below 4 pt). */
function stylesAt(density) {
  if (density === 1) return STYLES;
  return Object.fromEntries(Object.entries(STYLES).map(([name, style]) => [name, name === "title" ? style : { ...style, size: Math.max(4, quantizeFontSize(style.size * density)) }]));
}

function composeCertificate(kit, labels, facts, geometry, pageId, { density, pictureHeight }) {
  const compose = createComposer(kit, pageId);
  const S = stylesAt(density);
  const rowGap = ROW_GAP * density;
  const sectionGap = SECTION_GAP * density;
  const values = { appName: facts.appName, docId: facts.docId, url: facts.verifyUrl || "" };
  const label = (key, extra = {}) => fillLabel(labels, key, { ...values, ...extra });
  const items = [];
  let y = CERTIFICATE_MARGINS.top;

  // ---- header
  const app = compose.text(facts.appName, S.app, CONTENT_W, { left: LEFT, top: y, field: "appName" });
  items.push(app);
  y += app.height + 4;
  const title = compose.text(label("title"), S.title, CONTENT_W, { left: LEFT, top: y });
  items.push(title);
  y += title.height + 8;
  items.push(compose.rect(LEFT, y, CONTENT_W, 2, { fill: COLORS.accent }));
  y += 2 + sectionGap;

  /** A section heading with a thin rule under it. */
  const heading = (key) => {
    const item = compose.text(label(key), S.heading, CONTENT_W, { left: LEFT, top: y });
    items.push(item);
    y += item.height + 4;
    items.push(compose.rect(LEFT, y, CONTENT_W, 0.75, { fill: COLORS.rule }));
    y += 0.75 + 8 * density;
  };

  /** A row: the label on the left, the value on the right, their first baselines on one line. */
  const row = (key, value, style, field) => {
    const left = compose.text(label(key), S.label, LABEL_W, { left: LEFT, top: 0 });
    const right = compose.text(value, style, VALUE_W, { left: VALUE_X, top: 0, field });
    const baseline = y + Math.max(left.firstBaseline, right.firstBaseline);
    left.top = baseline - left.firstBaseline;
    right.top = baseline - right.firstBaseline;
    items.push(left, right);
    y = Math.max(left.top + left.height, right.top + right.height) + rowGap;
  };

  /**
   * The row of the IP address: the address in the fixed-width face of data; the label of a loopback or LAN address
   * after it in the face of the other values (round 2, D1: one text in the fixed-width face made the label look like
   * part of the address), on the last line of the address when it fits there, else at the start of the next line.
   */
  const ipRow = (address, note) => {
    const left = compose.text(label("ipAddress"), S.label, LABEL_W, { left: LEFT, top: 0 });
    const right = compose.text(address, S.mono, VALUE_W, { left: VALUE_X, top: 0, field: "ip" });
    const baseline = y + Math.max(left.firstBaseline, right.firstBaseline);
    left.top = baseline - left.firstBaseline;
    right.top = baseline - right.firstBaseline;
    items.push(left, right);
    let bottom = Math.max(left.top + left.height, right.top + right.height);
    if (note) {
      const last = right.object.layout.lines.at(-1);
      const lastBaseline = right.top + last.baseline;
      const space = kit.runWidth(S.value.font, " ", S.value.size);
      const room = VALUE_W - last.width - space;
      let after;
      if (kit.layoutText(note, S.value, Infinity).layout.width <= room) {
        after = compose.text(note, S.value, room, { left: VALUE_X + last.width + space, top: 0 });
        after.top = lastBaseline - after.firstBaseline;
      } else {
        after = compose.text(note, S.value, VALUE_W, { left: VALUE_X, top: 0 });
        const lastDescent = right.height - last.baseline;
        after.top = lastBaseline + Math.max(S.mono.size * S.mono.lineHeight, lastDescent + after.firstBaseline) - after.firstBaseline;
      }
      items.push(after);
      bottom = Math.max(bottom, after.top + after.height);
    }
    y = bottom + rowGap;
  };

  // ---- the document
  heading("sectionDocument");
  row("documentId", facts.docId, S.id, "docId");
  row("fileName", facts.fileName, S.value, "fileName");
  row("pageCount", String(facts.pages), S.value, "pages");
  row("fingerprint", facts.fingerprint, S.hash, "fingerprint");
  if (facts.previousDocId) row("follows", facts.previousDocId, S.mono, "previousDocId");
  y += sectionGap - rowGap;

  // ---- the signer
  heading("sectionSigner");
  row("signerName", facts.signerName, S.strong, "signerName");
  row("signerEmail", facts.emailVerified ? `${facts.email} ${label("emailVerified")}` : facts.email, S.value, "signerEmail");
  // a loopback or LAN address says so: without a proxy the server sees only that (facts.js ipScope)
  if (facts.ip) ipRow(facts.ip, facts.ipNote);
  else row("ipAddress", facts.unknown, S.value, "ip");
  row("signedAt", `${facts.signedAt.local}${String.fromCharCode(10)}${facts.signedAt.utc}`, S.value, "signedAt");
  row("browser", facts.browser, S.value, "browser");
  row("method", facts.method, S.value, "method");
  row("boxPage", facts.boxPage, S.value, "boxPage");

  // the signature picture in a light frame, its label beside the top of the frame
  const frameW = Math.min(PICTURE.width, VALUE_W);
  const frameH = pictureHeight;
  const pictureLabel = compose.text(label("signature"), S.label, LABEL_W, { left: LEFT, top: y + 4 });
  items.push(pictureLabel);
  items.push(compose.rect(VALUE_X, y, frameW, frameH, { fill: COLORS.frameFill, stroke: COLORS.rule, strokeWidth: 0.75 }));
  const innerW = frameW - 2 * PICTURE.padding;
  const innerH = frameH - 2 * PICTURE.padding;
  const scale = Math.min(innerW / facts.picture.width, innerH / facts.picture.height);
  const pictureW = Math.max(1, facts.picture.width * scale);
  const pictureH = Math.max(1, facts.picture.height * scale);
  const picture = compose.image(ASSET_PICTURE, VALUE_X + (frameW - pictureW) / 2, y + (frameH - pictureH) / 2, pictureW, pictureH);
  items.push(picture);
  y = Math.max(y + frameH, pictureLabel.top + pictureLabel.height) + 12;

  // the consent of the signer, over the whole width
  const consent = compose.text(label("consent"), S.consent, CONTENT_W, { left: LEFT, top: y });
  items.push(consent);
  y += consent.height;
  const bodyBottom = y;

  // ---- the foot of the page: how to verify, the honest line
  const foot = [];
  let footY = 0;
  foot.push(compose.rect(LEFT, footY, CONTENT_W, 0.75, { fill: COLORS.rule }));
  footY += 0.75 + 8 * density;
  const verifyHeading = compose.text(label("verifyHeading"), S.smallStrong, CONTENT_W, { left: LEFT, top: footY });
  foot.push(verifyHeading);
  footY += verifyHeading.height + 3;
  const inEditor = compose.text(label("verifyInEditor"), S.small, CONTENT_W, { left: LEFT, top: footY, field: "label" });
  foot.push(inEditor);
  footY += inEditor.height;
  if (facts.verifyUrl) {
    footY += 2;
    const online = compose.text(label("verifyOnline"), S.small, CONTENT_W, { left: LEFT, top: footY, field: "verifyUrl" });
    foot.push(online);
    footY += online.height;
  }
  footY += 9 * density;
  const closing = compose.text(label("disclaimer"), S.closing, CONTENT_W, { left: LEFT, top: footY });
  foot.push(closing);
  footY += closing.height;

  const footTop = PAGE_H - CERTIFICATE_MARGINS.bottom - footY;
  if (footTop < bodyBottom + 16) return null; // does not fit: the caller tries a lower picture frame
  for (const item of foot) item.top += footTop;
  items.push(...foot);

  const objects = items.map((item) => compose.place(item, geometry));
  const contentBox = [
    Math.min(...items.map((item) => item.left)),
    Math.min(...items.map((item) => item.top)),
    Math.max(...items.map((item) => item.left + item.width)),
    Math.max(...items.map((item) => item.top + item.height))
  ];
  return { objects, substitutions: compose.substitutions, pictureFrame: picture.object.frame, contentBox };
}

/**
 * The foot line of one page of the document: small text at the lower left corner of the page AS IT IS SHOWN
 * (turned pages, shifted boxes and user units included), upright for the reader. A page too narrow for the
 * line at 7 pt gets a smaller size (down to 4 pt), then wrapping.
 * @param {object} kit
 * @param {string} line   the filled label
 * @param {object} geometry  { view, rotate, userUnit } of the page (engine/export pageGeometry)
 * @param {string} pageId
 * @returns {{ object: object, substitutions: Array<{ field: string, characters: string }> }}
 */
export function buildFooter(kit, line, geometry, pageId) {
  const compose = createComposer(kit, pageId);
  const [width, height] = visibleSize(geometry, 0);
  const margin = Math.min(24, Math.max(4, Math.min(width, height) * 0.04));
  const bottomGap = Math.min(12, Math.max(3, height * 0.015));
  const maxWidth = Math.max(8, width - 2 * margin);
  let style = STYLES.footer;
  const natural = kit.layoutText(line, style, Infinity).layout.width;
  if (natural > maxWidth) {
    // smaller first (a quantized size, never rounded up), then wrapping at the smallest size
    style = { ...style, size: Math.max(4, Math.floor(quantizeFontSize((style.size * maxWidth) / natural) * 100 - 1) / 100) };
  }
  const item = compose.text(line, style, maxWidth, { left: margin, field: "footer" });
  item.top = height - bottomGap - item.height;
  compose.place(item, geometry);
  return { object: item.object, substitutions: compose.substitutions };
}
