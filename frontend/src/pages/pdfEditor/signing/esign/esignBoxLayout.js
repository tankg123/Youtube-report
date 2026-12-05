// The signature box of "E-sign" (Khung ký) as it is written on the page: the signature picture and, when "Show
// frame and details" is on, a thin frame with small lines under the picture: "E-signed by {name}", the date and
// time, the document ID (before signing a placeholder says that the ID is assigned at signing). Pure: the text
// is measured by a function the caller supplies; esignBoxRender.js paints the plan on a canvas as ONE PNG, the
// whole box, which the engine places in the box's frame (tests/pdfEsignFlowBox.test.mjs).
//
// Units are points, origin top-left of the box, y down.
import { t } from "../../../../i18n/index.js";
// (library-free: the date of the box in the form the certificate page prints, the same in both languages: an
// English "12/02/2026" reads as 12 February to a Vietnamese reader)
import { formatSigningTime, platformOffset } from "../../engine/esign/facts.js";
import { LINE_HEIGHT, wrapText } from "../appearanceLayout.js";
import { BOX_LABELS } from "./esignLabels.js";

/** The size of a new box in points: room for a signature and three lines at a readable size. */
export const ESIGN_BOX_DEFAULT_SIZE = Object.freeze([200, 90]);
/** The text of the lines: from 8 pt down to 3.5 pt in steps of a quarter point. */
export const BOX_FONT_LIMITS = Object.freeze({ max: 8, min: 3.5, step: 0.25 });
/** Below this size the lines are hard to read on paper: the box step says so. */
export const BOX_READABLE_SIZE = 5;
/** The frame: line width in points. */
export const BOX_FRAME_WIDTH = 0.6;
/** The share of the inner height the lines may take when there is a picture above them. */
const TEXT_SHARE = 0.5;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/**
 * The lines of the box.
 * @param {{ name: string, signedAt?: Date | string | null, docId?: string | null, language?: string, translate?: Function }} options
 *        signedAt null: the time of signing is not known yet (it is the server's): now is shown
 * @returns {Array<{ key: "name" | "date" | "id", text: string }>}
 */
export function boxLines({ name, signedAt = null, docId = null, language, translate = t }) {
  const say = (key, params) => translate(key, params, language);
  const moment = signedAt ? new Date(signedAt) : new Date();
  const lines = [];
  const who = String(name ?? "").replace(/\s+/g, " ").trim();
  if (who) lines.push({ key: "name", text: say(BOX_LABELS.signedBy, { name: who }) });
  if (!Number.isNaN(moment.getTime())) lines.push({ key: "date", text: formatSigningTime(moment, platformOffset(moment)).local });
  lines.push({ key: "id", text: docId ? say(BOX_LABELS.documentId, { docId }) : say(BOX_LABELS.documentIdPending) });
  return lines;
}

function fitImage(area, size, alignBottom) {
  if (!size || !(size.width > 0) || !(size.height > 0) || !(area.w > 0) || !(area.h > 0)) return null;
  const scale = Math.min(area.w / size.width, area.h / size.height);
  const w = size.width * scale;
  const h = size.height * scale;
  return { x: area.x + (area.w - w) / 2, y: alignBottom ? area.y + area.h - h : area.y + (area.h - h) / 2, w, h };
}

/** Rows of the lines at one size: a line stays on one row ("line") or wraps where it must ("free"). */
function rowsAt(lines, width, size, measure, free) {
  const rows = [];
  for (const line of lines) {
    if (measure(line.text, size) <= width + 1e-6) {
      rows.push({ text: line.text, key: line.key });
      continue;
    }
    if (!free) return null;
    rows.push(...wrapText(line.text, width, (text) => measure(text, size)).map((text) => ({ text, key: line.key })));
  }
  return rows;
}

function fitLines(lines, width, maxHeight, measure) {
  const sizes = [];
  for (let size = BOX_FONT_LIMITS.max; size >= BOX_FONT_LIMITS.min - 1e-9; size -= BOX_FONT_LIMITS.step) sizes.push(Math.round(size * 100) / 100);
  const fits = (rows, size) => rows.length * size * LINE_HEIGHT <= maxHeight + 1e-6 && rows.every((row) => measure(row.text, size) <= width + 1e-6);
  // every line on one row at the largest size that allows it (down to the readable size), else wrapped
  for (const size of sizes) {
    if (size < BOX_READABLE_SIZE - 1e-9) break;
    const rows = rowsAt(lines, width, size, measure, false);
    if (rows && fits(rows, size)) return { size, rows, fits: true };
  }
  let chosen = null;
  for (const size of sizes) {
    const rows = rowsAt(lines, width, size, measure, true);
    chosen = { size, rows, fits: fits(rows, size) };
    if (chosen.fits) break;
  }
  return chosen;
}

/**
 * Where the frame, the picture and the lines of a box go.
 * @param {object} options
 * @param {number} options.width                 size of the box in points (as the reader sees it)
 * @param {number} options.height
 * @param {{ width: number, height: number } | null} [options.image]   the signature picture's own size
 * @param {boolean} [options.details]            "Show frame and details"
 * @param {Array<{ key, text }>} [options.lines] boxLines(...)
 * @param {(text: string, size: number) => number} [options.measure]  width of `text` in points at `size` points
 * @returns {{ width, height, frame: { x, y, w, h, lineWidth } | null, image: { x, y, w, h } | null,
 *             text: { size, lineHeight, clipped, dropped: string[], rows: [{ text, key, x, y, width }] } | null }}
 */
export function layoutEsignBox({ width, height, image = null, details = true, lines = [], measure }) {
  const w = Math.max(1, Number(width) || 0);
  const h = Math.max(1, Number(height) || 0);
  const hasImage = Boolean(image && image.width > 0 && image.height > 0);
  if (!details || !lines.length || typeof measure !== "function") {
    const pad = clamp(Math.min(w, h) * 0.04, 1, 4);
    return { width: w, height: h, frame: null, image: hasImage ? fitImage({ x: pad, y: pad, w: w - 2 * pad, h: h - 2 * pad }, image, false) : null, text: null };
  }
  const inset = BOX_FRAME_WIDTH / 2;
  const frame = { x: inset, y: inset, w: w - 2 * inset, h: h - 2 * inset, lineWidth: BOX_FRAME_WIDTH };
  const pad = clamp(Math.min(w, h) * 0.06, 2, 6);
  const inner = { x: pad, y: pad, w: w - 2 * pad, h: h - 2 * pad };
  const chosen = fitLines(lines, inner.w, hasImage ? inner.h * TEXT_SHARE : inner.h, measure);
  let { rows } = chosen;
  const { size } = chosen;
  const pitch = size * LINE_HEIGHT;
  const clipped = !chosen.fits;
  let dropped = [];
  if (clipped) {
    // at the smallest size the rows that do not fit are left out, never drawn outside the box
    const room = hasImage ? inner.h * TEXT_SHARE : inner.h;
    const kept = Math.max(1, Math.floor((room + 1e-6) / pitch));
    dropped = [...new Set(rows.slice(kept).map((row) => row.key))];
    rows = rows.slice(0, kept);
  }
  const textHeight = rows.length * pitch;
  const top = hasImage ? inner.y + inner.h - textHeight : inner.y + Math.max(0, (inner.h - textHeight) / 2);
  const gap = hasImage ? clamp(size * 0.4, 1, 3) : 0;
  return {
    width: w,
    height: h,
    frame,
    // the signature sits on the lines, as on a signature line
    image: hasImage ? fitImage({ x: inner.x, y: inner.y, w: inner.w, h: Math.max(0, top - gap - inner.y) }, image, true) : null,
    text: {
      size,
      lineHeight: LINE_HEIGHT,
      clipped,
      dropped,
      rows: rows.map(({ text, key }, index) => {
        const rowWidth = measure(text, size);
        return { text, key, x: inner.x + Math.max(0, (inner.w - rowWidth) / 2), y: top + index * pitch + (pitch - size) / 2 + size * 0.8, width: rowWidth };
      })
    }
  };
}

/** What the box step says about the lines at the chosen size, or null when they are fine. */
export function boxFit(plan) {
  if (!plan?.text) return null;
  const small = plan.text.size < BOX_READABLE_SIZE - 1e-9;
  return small || plan.text.dropped.length ? { small, dropped: [...plan.text.dropped], fontSize: plan.text.size } : null;
}
