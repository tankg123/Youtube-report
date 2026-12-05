// Waiting for the font objects of a pdf.js page. No DOM, no pdf.js import, no text for the user.
//
// pdf.js hands a font to the main thread with the operator list of a page, but it RESOLVES the font object in
// page.commonObjs only after the FontFace of that font has loaded in the browser, and that can be after
// getOperatorList() has resolved (seen in Firefox for standard fonts that are not embedded; a busy Chrome can
// lose the same race). commonObjs.has(name) is false and commonObjs.get(name) throws for such a font, although
// it is only late. Whoever reads fonts right after the operator list must wait for them first, and must never
// take "not there yet" for "no font": that answer would be kept for the page.
import { PdfEditorError } from "../engine/errors.js";

/** A font object that has not arrived after this many milliseconds is an error (VIEW_FONT_TIMEOUT), not a gap. */
export const FONT_WAIT_MS = 10000;

/**
 * Resolves when every named font object of `commonObjs` is resolved (or pdf.js gave it up itself).
 * @param {{ has(name: string): boolean, get(name: string, callback?: Function, errorCallback?: Function): any }} commonObjs
 *        page.commonObjs of pdf.js
 * @param {Iterable<string>} names   the font names the caller is about to read (loadedName of pdf.js: "g_d0_f1")
 * @param {{ timeout?: number }} [options]
 * @returns {Promise<void>} rejects with PdfEditorError VIEW_FONT_TIMEOUT { font } when one is still missing
 *          after `timeout` milliseconds
 */
export function waitForFonts(commonObjs, names, { timeout = FONT_WAIT_MS } = {}) {
  const there = (name) => {
    try {
      return commonObjs.has(name);
    } catch {
      return false;
    }
  };
  const missing = [...new Set(names)].filter((name) => !there(name));
  if (!missing.length) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const waiting = new Set(missing);
    let timer = null;
    const settle = (name) => {
      if (!waiting.delete(name) || waiting.size) return;
      clearTimeout(timer);
      resolve();
    };
    timer = setTimeout(() => {
      const [font] = waiting;
      waiting.clear();
      reject(new PdfEditorError("VIEW_FONT_TIMEOUT", { font: String(font) }));
    }, timeout);
    for (const name of missing) {
      try {
        // the second callback: pdf.js rejected the object itself. That font is not late, it is not coming.
        commonObjs.get(
          name,
          () => settle(name),
          () => settle(name)
        );
      } catch {
        // an object store that cannot be waited on: nothing more to learn about this font
        settle(name);
      }
    }
  });
}
