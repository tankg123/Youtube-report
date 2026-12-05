// Does the pdf.js runtime folder answer with real files?
//
// pdf.js fetches character maps, standard fonts and image decoders by name from public/pdfjs/<version>/ when a
// document needs them (pdfWorker.js gives it the folder URLs). When that folder is missing in a deployment, or
// a server answers every unknown path with the application's index.html, pdf.js only logs a warning and draws
// the page WITHOUT the text or the picture that needed the file: nobody is told. This module asks for one real
// file of each folder, once, so that the editor can say it (ui/actions.js checkViewerAssets) and never turns a
// page into a picture of such a rendering (engine/pipeline: options.allowRaster).
//
// A file counts as there when the answer has status 200, is not HTML (the single-page fallback of a web
// server, an error page) and is not empty; a .wasm file must also begin with the WebAssembly magic. Only the
// first bytes are read, then the download is cancelled. The ".complete" stamp of the folder is NOT asked for:
// many servers refuse dot files, which would be a false alarm on a healthy deployment.
//
// No DOM, no pdf.js, no text for the user: `fetch` comes in as an argument (tests/pdfViewerAssets.test.mjs).

/** One file per folder that every build of pdfjs-dist ships (a test checks the installed package for them). */
export const ASSET_PROBES = Object.freeze([
  // the Shift-JIS character map: Japanese text without an embedded font needs it
  Object.freeze({ id: "cmaps", option: "cMapUrl", file: "90ms-RKSJ-H.bcmap", magic: null }),
  // the smallest of the fonts that stand in for the 14 standard fonts
  Object.freeze({ id: "standard_fonts", option: "standardFontDataUrl", file: "FoxitSymbol.pfb", magic: null }),
  // the JPEG 2000 decoder
  Object.freeze({ id: "wasm", option: "wasmUrl", file: "openjpeg.wasm", magic: Object.freeze([0x00, 0x61, 0x73, 0x6d]) })
]);

/** How many bytes of an answer are looked at. */
const HEAD_BYTES = 64;
const WHITE_SPACE = new Set([0x09, 0x0a, 0x0c, 0x0d, 0x20]);
const BYTE_ORDER_MARK = [0xef, 0xbb, 0xbf];

/** True when the bytes begin like markup: "<" after an optional byte order mark and white space. */
export function looksLikeMarkup(bytes) {
  let index = BYTE_ORDER_MARK.every((value, at) => bytes[at] === value) ? BYTE_ORDER_MARK.length : 0;
  while (index < bytes.length && WHITE_SPACE.has(bytes[index])) index += 1;
  return bytes[index] === 0x3c;
}

/** The first bytes of a response; the rest of the download is given up. */
async function headOf(response) {
  const reader = response.body?.getReader?.();
  if (!reader) return new Uint8Array(await response.arrayBuffer()).subarray(0, HEAD_BYTES);
  const head = new Uint8Array(HEAD_BYTES);
  let length = 0;
  try {
    while (length < HEAD_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      const take = Math.min(value.byteLength, HEAD_BYTES - length);
      head.set(value.subarray(0, take), length);
      length += take;
    }
  } finally {
    // (cancel() may reject when the stream is already closed: nothing to do about it)
    Promise.resolve()
      .then(() => reader.cancel())
      .catch(() => {});
  }
  return head.subarray(0, length);
}

/**
 * Why one file is not usable, or null when it is.
 * @returns {Promise<null | "network" | "timeout" | "status" | "html" | "empty" | "magic">}
 */
async function probe(url, magic, fetchFile, timeout) {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  let timedOut = false;
  const timer = controller && timeout > 0
    ? setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeout)
    : null;
  try {
    const response = await fetchFile(url, controller ? { signal: controller.signal } : {});
    if (!response || response.status !== 200) return "status";
    const type = String(response.headers?.get?.("content-type") || "").toLowerCase();
    if (type.includes("text/html")) return "html";
    const head = await headOf(response);
    if (!head.length) return "empty";
    if (looksLikeMarkup(head)) return "html";
    if (magic && !magic.every((value, index) => head[index] === value)) return "magic";
    return null;
  } catch {
    return timedOut ? "timeout" : "network";
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/**
 * Asks for one file of each asset folder.
 * @param {{ cMapUrl: string, standardFontDataUrl: string, wasmUrl: string }} urls  the folder URLs given to
 *        pdf.js (pdfWorker.js pdfAssetOptions()), each with a trailing slash
 * @param {{ fetch?: Function, timeout?: number, probes?: object[] }} [options]  timeout: milliseconds per file
 *        (0 = none)
 * @returns {Promise<{ ok: boolean, failed: string[], details: Array<{ id: string, url: string, reason: string }> }>}
 *          failed: the ids of the folders ("cmaps" | "standard_fonts" | "wasm") whose file was not usable. Never rejects.
 */
export async function checkPdfAssets(urls, { fetch: fetchFile = globalThis.fetch, timeout = 15000, probes = ASSET_PROBES } = {}) {
  const details = [];
  await Promise.all(
    probes.map(async (entry) => {
      const folder = urls?.[entry.option];
      const url = typeof folder === "string" && folder ? `${folder}${entry.file}` : "";
      let reason = "network";
      if (url && typeof fetchFile === "function") reason = await probe(url, entry.magic, fetchFile, timeout);
      if (reason) details.push({ id: entry.id, url, reason });
    })
  );
  // in the order of the probes, whatever answered first
  details.sort((first, second) => probes.findIndex((entry) => entry.id === first.id) - probes.findIndex((entry) => entry.id === second.id));
  return { ok: details.length === 0, failed: details.map((entry) => entry.id), details };
}
