// Text layout without a browser, for the text the e-sign engine prints (the certificate page, the foot line).
//
// The text boxes of the editor are laid out by the browser (text/layout.js) and only DRAWN by the export
// engine. The e-sign engine has no browser: it measures with the same font program and the same switched-off
// features (../textRules.js) that the export engine embeds and writes with, so a run measures here exactly
// what it advances in the file. The result is the TextLayout of model/schema.js, drawn by the export engine's
// painter like any text object.
//
// Rules:
//   - text is the canonical form of text/fontSupport.js normalizeText() (NFC, no controls, line feeds = hard
//     breaks); every grapheme cluster goes to the first face of its chain that has a glyph for each of its code
//     points (chain = the face, then the fallback family Arimo in the same weight and slant); a cluster no face
//     can write (Chinese, emoji, a combining mark that survives NFC) becomes U+FFFD in the face that has it, and
//     the caller learns which characters that were;
//   - lines wrap at spaces; a word longer than the line breaks after "/", "_", ".", "@", "?", "&", "=", "+",
//     ",", ";", ":", before "-" (a line that ENDS with a hyphen reads as a word split by hyphenation, and text
//     extractors drop such a hyphen: an email address would come back without it), or, without one of those,
//     anywhere (an email address, a file name, a hash, an address); no hyphen is added, so the text extracts as
//     it was given;
//   - spaces at the end of a line are neither width nor text (schema.js);
//   - the line pitch is lineHeight x size, larger where the INK of a line needs it (Vietnamese capitals with
//     stacked marks reach 1.22 em above the baseline in Be Vietnam Pro): lines never touch, and the box
//     (height) holds every glyph.
import { normalizeTextForm, pdfFontFeatures } from "../textRules.js";
import { FALLBACK_TEXT_FONT, fontKeyOf } from "../../model/schema.js";
import { graphemes, normalizeText } from "../../text/fontSupport.js";

const REPLACEMENT = String.fromCharCode(0xfffd);
const LINE_FEED = String.fromCharCode(0x0a);
const SPACE = " ";
const MARK = /\p{M}/u;
const FORMAT = /\p{Cf}/u;
const SOFT_BREAK_AFTER = new Set(["/", "_", ".", "@", "?", "&", "=", "+", ",", ";", ":", "\\", "|"]);
const SOFT_BREAK_BEFORE = new Set(["-"]);

/** { family, bold, italic } of a FontKey such as "be-vietnam-pro-bold-italic". */
export function parseFontKey(fontKey) {
  const match = /^(.+?)-(regular|bold|italic|bold-italic)$/.exec(fontKey);
  if (!match) return null;
  return { family: match[1], bold: match[2].startsWith("bold"), italic: match[2].endsWith("italic") };
}

/** The faces that write a text set in `fontKey`: the face itself, then the fallback family in the same style. */
export function faceChain(fontKey) {
  const parsed = parseFontKey(fontKey);
  if (!parsed) return [fontKey];
  const fallback = fontKeyOf(FALLBACK_TEXT_FONT, parsed.bold, parsed.italic);
  return fallback === fontKey ? [fontKey] : [fontKey, fallback];
}

/**
 * A text kit over parsed font programs.
 * @param {Map<string, object>} fonts  FontKey -> fontkit font (every face of every chain that is used)
 */
export function createTextKit(fonts) {
  const clusterCache = new Map(); // fontKey -> Map(cluster -> { width, top, bottom } in em)

  const fontOf = (fontKey) => {
    const font = fonts.get(fontKey);
    if (!font) throw new Error(`textLayout: the face ${fontKey} was not loaded`);
    return font;
  };

  /** Can this face write the cluster as real text (one glyph per code point, no mark to position)? */
  function writes(fontKey, cluster) {
    const font = fontOf(fontKey);
    for (const char of cluster) {
      if (MARK.test(char) || FORMAT.test(char)) return false;
      if (!font.hasGlyphForCodePoint(char.codePointAt(0))) return false;
    }
    return true;
  }

  /** Advance (em) and ink extent above / below the baseline (em) of a text in one face, as the writer lays it out. */
  function measureEm(fontKey, text) {
    const font = fontOf(fontKey);
    const { glyphs } = font.layout(text, pdfFontFeatures());
    let width = 0;
    let top = font.ascent;
    let bottom = font.descent;
    for (const glyph of glyphs) {
      width += glyph.advanceWidth;
      const box = glyph.bbox;
      if (box && Number.isFinite(box.maxY) && box.maxY > top && box.maxY > box.minY) top = box.maxY;
      if (box && Number.isFinite(box.minY) && box.minY < bottom && box.maxY > box.minY) bottom = box.minY;
    }
    const upm = font.unitsPerEm;
    return { width: width / upm, top: top / upm, bottom: bottom / upm };
  }

  function clusterMetrics(fontKey, cluster) {
    let cache = clusterCache.get(fontKey);
    if (!cache) {
      cache = new Map();
      clusterCache.set(fontKey, cache);
    }
    let value = cache.get(cluster);
    if (!value) {
      value = measureEm(fontKey, cluster);
      if (cache.size < 8192) cache.set(cluster, value);
    }
    return value;
  }

  /** Width in points of a run of text in one face (what the painter will advance). */
  const runWidth = (fontKey, text, size) => measureEm(fontKey, text).width * size;

  /**
   * The clusters of a text with their face: [{ text, font, width (pt), top, bottom (pt), space, softAfter }].
   * Clusters no face writes become U+FFFD; `substituted` collects what they were.
   */
  function shape(text, fontKey, size, substituted) {
    const chain = faceChain(fontKey);
    const out = [];
    for (const { segment } of graphemes(text)) {
      if (segment === LINE_FEED) {
        out.push({ text: LINE_FEED, hard: true });
        continue;
      }
      let cluster = segment;
      let face = chain.find((key) => writes(key, cluster));
      if (!face) {
        substituted.add(segment);
        cluster = REPLACEMENT;
        face = chain.find((key) => writes(key, cluster)) || chain[0];
        if (!writes(face, cluster)) {
          cluster = "?";
          face = chain.find((key) => writes(key, cluster)) || chain[0];
        }
      }
      const metrics = clusterMetrics(face, cluster);
      out.push({
        text: cluster,
        font: face,
        width: metrics.width * size,
        top: metrics.top * size,
        bottom: metrics.bottom * size,
        space: cluster === SPACE,
        softAfter: SOFT_BREAK_AFTER.has(cluster),
        softBefore: SOFT_BREAK_BEFORE.has(cluster)
      });
    }
    return out;
  }

  /**
   * Where the next line starts when `line` is full: after its last space (not a leading one), else at its last
   * soft break (after "/", "@", "." ..., before "-", never before the first cluster), else at its end (the next
   * cluster starts the new line).
   */
  function breakPoint(line) {
    for (let back = line.length - 1; back > 0; back -= 1) if (line[back].space) return back + 1;
    for (let back = line.length - 1; back >= 0; back -= 1) {
      if (line[back].softAfter) return back + 1;
      if (line[back].softBefore && back > 0) return back;
    }
    return line.length;
  }

  /** Splits shaped clusters into lines no wider than maxWidth (a line holds at least one cluster). */
  function wrap(clusters, maxWidth) {
    const lines = [];
    let current = [];
    let width = 0;
    let afterSoftBreak = false;
    for (const cluster of clusters) {
      if (cluster.hard) {
        lines.push(current);
        current = [];
        width = 0;
        afterSoftBreak = false;
        continue;
      }
      // the spaces a line was broken at belong to neither line
      if (cluster.space && current.length === 0 && afterSoftBreak) continue;
      // spaces may hang over the edge (they are dropped at the end of a line); anything else must fit
      while (!cluster.space && current.length > 0 && width + cluster.width > maxWidth + 1e-6) {
        const at = breakPoint(current);
        const tail = current.slice(at);
        lines.push(current.slice(0, at));
        afterSoftBreak = true;
        current = [];
        width = 0;
        for (const kept of tail) {
          if (current.length === 0 && kept.space) continue;
          current.push(kept);
          width += kept.width;
        }
        // the loop runs again when the carried part and this cluster still do not fit: the carried part is broken
        // at its own soft breaks, or ends a line of its own (each round makes the carried part shorter)
      }
      if (cluster.space && current.length === 0 && afterSoftBreak) continue;
      current.push(cluster);
      width += cluster.width;
    }
    lines.push(current);
    return lines;
  }

  /**
   * Lays a text out in a box `maxWidth` points wide (left aligned).
   * @param {string} text
   * @param {{ font: string, size: number, lineHeight?: number }} style  font = FontKey of the primary face
   * @param {number} maxWidth  Infinity: no wrapping
   * @returns {{ layout: object, substituted: string[] }}  layout = TextLayout of model/schema.js (+ lines[].text,
   *          metrics.firstAscent / lastDescent: ink-aware distances of the first baseline from the top and of the
   *          bottom from the last baseline)
   */
  function layoutText(text, style, maxWidth = Infinity) {
    const size = style.size;
    const lineHeight = style.lineHeight ?? 1.25;
    const value = normalizeText(text);
    const substituted = new Set();
    const lines = wrap(shape(value, style.font, size, substituted), maxWidth);
    const primary = fontOf(style.font);
    const nominalTop = (primary.ascent / primary.unitsPerEm) * size;
    const nominalBottom = (-primary.descent / primary.unitsPerEm) * size;
    const built = [];
    let previousBaseline = null;
    let previousDescent = 0;
    for (const clusters of lines) {
      const visible = clusters.slice();
      while (visible.length && visible.at(-1).space) visible.pop();
      let ascent = nominalTop;
      let descent = nominalBottom;
      for (const cluster of visible) {
        if (cluster.top > ascent) ascent = cluster.top;
        if (-cluster.bottom > descent) descent = -cluster.bottom;
      }
      // runs: consecutive clusters of one face; each run is placed where the writer's own advance puts it
      const runs = [];
      let x = 0;
      let run = null;
      for (const cluster of visible) {
        if (!run || run.font !== cluster.font) {
          if (run) x += runWidth(run.font, run.text, size);
          run = { text: "", x, font: cluster.font };
          runs.push(run);
        }
        run.text += cluster.text;
      }
      const width = run ? x + runWidth(run.font, run.text, size) : 0;
      for (const entry of runs) entry.text = normalizeTextForm(entry.text);
      const baseline = previousBaseline === null ? ascent : previousBaseline + Math.max(lineHeight * size, previousDescent + ascent);
      built.push({ baseline, x: 0, width, runs, text: runs.map((entry) => entry.text).join(""), ascent, descent });
      previousBaseline = baseline;
      previousDescent = descent;
    }
    const last = built.at(-1);
    const height = last.baseline + last.descent;
    const width = Math.max(0, ...built.map((line) => line.width));
    const layout = {
      width,
      height,
      lines: built.map(({ baseline, x, width: lineWidth, runs, text: lineText }) => ({ baseline, x, width: lineWidth, runs, text: lineText })),
      raster: null,
      problems: [],
      fonts: [...new Set(built.flatMap((line) => line.runs.map((entry) => entry.font)))],
      metrics: { firstAscent: built[0].baseline, lastDescent: last.descent, lineHeight: lineHeight * size }
    };
    return { layout, substituted: [...substituted] };
  }

  return { layoutText, runWidth, writes, faceChain };
}
