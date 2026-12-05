// Paints the signature box of "E-sign" as ONE transparent PNG, the whole box (picture, thin frame, small lines),
// exactly as the stamp of a certificate signature is painted (appearanceRender.js: the same face, the same
// resolution, the same encoder). The layout is esignBoxLayout.js (pure); this module only measures and paints.
// It runs in the browser (canvas): the box step paints it with the placeholder of the document ID, the signing
// paints it again with the real ID and the server's time.
import { STAMP_INK, stampCanvas, stampText } from "../appearanceRender.js";
import { canvasToPng, loadImage } from "../signatureImages.js";
import { pngDataUrl } from "../storage.js";
import { layoutEsignBox } from "./esignBoxLayout.js";

/** The colour of the frame: a quiet grey on paper (the box is part of the page, never of the theme). */
export const BOX_FRAME_COLOR = "#4b5563";

/**
 * @param {object} options
 * @param {object} options.fonts        the font registry (editor.fonts)
 * @param {number} options.width        size of the box in points as the reader sees it
 * @param {number} options.height
 * @param {{ dataUrl: string, width: number, height: number } | null} options.picture   the signature picture
 * @param {boolean} options.details     "Show frame and details"
 * @param {Array<{ key, text }>} options.lines   esignBoxLayout.js boxLines(...)
 * @returns {Promise<{ png: Uint8Array, dataUrl: string, width: number, height: number, empty: boolean,
 *                     clipped: boolean, fontSize: number | null, dropped: string[] }>}
 */
export async function renderEsignBox({ fonts, width, height, picture = null, details = true, lines = [] }) {
  const text = details && lines.length ? await stampText(fonts) : null;
  const plan = layoutEsignBox({ width, height, image: picture ? { width: picture.width, height: picture.height } : null, details, lines, measure: text?.measure });
  const { canvas, context } = stampCanvas(plan.width, plan.height);
  if (plan.frame) {
    context.strokeStyle = BOX_FRAME_COLOR;
    context.lineWidth = plan.frame.lineWidth;
    context.strokeRect(plan.frame.x, plan.frame.y, plan.frame.w, plan.frame.h);
  }
  if (plan.image && picture) {
    const image = await loadImage(picture.dataUrl);
    context.imageSmoothingQuality = "high";
    context.drawImage(image, plan.image.x, plan.image.y, plan.image.w, plan.image.h);
  }
  if (plan.text && text) {
    context.font = text.fontOf(plan.text.size);
    context.fillStyle = STAMP_INK;
    context.textBaseline = "alphabetic";
    context.textAlign = "left";
    context.direction = "ltr";
    for (const row of plan.text.rows) context.fillText(row.text, row.x, row.y);
  }
  const png = await canvasToPng(canvas);
  return {
    png,
    dataUrl: pngDataUrl(png),
    width: plan.width,
    height: plan.height,
    empty: !plan.image && !plan.text,
    clipped: Boolean(plan.text?.clipped),
    fontSize: plan.text ? plan.text.size : null,
    dropped: plan.text ? [...plan.text.dropped] : []
  };
}
