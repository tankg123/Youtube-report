// The check of the pdf.js runtime folder (src/pages/pdfEditor/viewer/assetCheck.js): one real file of each
// asset folder must answer with status 200 and a body that is not HTML. `fetch` is a stand-in here; that the
// probed files really are part of the installed pdfjs-dist is checked against the package on disk.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { ASSET_PROBES, checkPdfAssets, looksLikeMarkup } from "../src/pages/pdfEditor/viewer/assetCheck.js";
import { FRONTEND_ROOT } from "./helpers/pdfTestKit.mjs";

const require = createRequire(path.join(FRONTEND_ROOT, "package.json"));
const PDFJS_ROOT = path.dirname(require.resolve("pdfjs-dist/package.json"));
const BASE = "https://app.example/pdfjs/9.9.9/";
const URLS = { cMapUrl: `${BASE}cmaps/`, standardFontDataUrl: `${BASE}standard_fonts/`, wasmUrl: `${BASE}wasm/`, iccUrl: `${BASE}iccs/` };
const bytesOfFile = (probe) => new Uint8Array(fs.readFileSync(path.join(PDFJS_ROOT, probe.id, probe.file)));
const HTML = new TextEncoder().encode("<!doctype html>\n<html><head><title>App</title></head><body><div id=\"root\"></div></body></html>");

/** A Response-like answer whose body is read chunk by chunk; `cancelled` tells whether the rest was given up. */
function answer(body, { status = 200, type = "application/octet-stream", chunk = 16, stream = true } = {}) {
  const state = { cancelled: false, read: 0 };
  const response = {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name) => (name.toLowerCase() === "content-type" ? type : null) },
    arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
    state
  };
  if (stream) {
    response.body = {
      getReader: () => ({
        read: async () => {
          if (state.read >= body.byteLength) return { done: true, value: undefined };
          const value = body.subarray(state.read, state.read + chunk);
          state.read += value.byteLength;
          return { done: false, value };
        },
        cancel: async () => {
          state.cancelled = true;
        }
      })
    };
  }
  return response;
}

/** A server: `rules` maps a file name to an answer (or a function that makes or throws one); everything else is the real file. */
function server(rules = {}) {
  const asked = [];
  const answers = [];
  const fetch = async (url, init) => {
    asked.push(url);
    const name = url.slice(url.lastIndexOf("/") + 1);
    const probe = ASSET_PROBES.find((entry) => entry.file === name);
    const rule = rules[name] ?? rules["*"];
    const made = typeof rule === "function" ? await rule(url, init) : rule || answer(bytesOfFile(probe));
    answers.push(made);
    return made;
  };
  return { fetch, asked, answers };
}

test("the probed files are part of the installed pdfjs-dist and are what the check takes them for", () => {
  assert.deepEqual(ASSET_PROBES.map((probe) => [probe.id, probe.option]), [["cmaps", "cMapUrl"], ["standard_fonts", "standardFontDataUrl"], ["wasm", "wasmUrl"]]);
  for (const probe of ASSET_PROBES) {
    const file = path.join(PDFJS_ROOT, probe.id, probe.file);
    assert.ok(fs.existsSync(file), `${probe.id}/${probe.file} is not in pdfjs-dist any more: choose another file`);
    const bytes = bytesOfFile(probe);
    assert.ok(bytes.byteLength > 0);
    assert.equal(looksLikeMarkup(bytes), false, `${probe.file} would be taken for HTML`);
    if (probe.magic) assert.deepEqual([...bytes.subarray(0, probe.magic.length)], [...probe.magic]);
  }
  // no real file of the three folders begins like markup: a healthy deployment can never raise the alarm
  for (const folder of ["cmaps", "standard_fonts", "wasm"]) {
    for (const name of fs.readdirSync(path.join(PDFJS_ROOT, folder))) {
      const head = new Uint8Array(fs.readFileSync(path.join(PDFJS_ROOT, folder, name)).subarray(0, 64));
      assert.equal(looksLikeMarkup(head), false, `${folder}/${name}`);
    }
  }
});

test("a healthy folder passes: one request per folder, only the first bytes are read", async () => {
  const site = server();
  const result = await checkPdfAssets(URLS, { fetch: site.fetch });
  assert.deepEqual(result, { ok: true, failed: [], details: [] });
  assert.deepEqual(site.asked.slice().sort(), [`${BASE}cmaps/90ms-RKSJ-H.bcmap`, `${BASE}standard_fonts/FoxitSymbol.pfb`, `${BASE}wasm/openjpeg.wasm`].sort());
  assert.ok(!site.asked.some((url) => url.includes(".complete")), "the stamp of the folder is a dot file: servers often refuse those");
  await new Promise((resolve) => setImmediate(resolve));
  for (const made of site.answers) {
    assert.ok(made.state.read <= 64, "the download of a large file is not read to its end");
    assert.equal(made.state.cancelled, true);
  }
  // a browser without readable streams reads the whole answer: still fine
  const plain = server({ "*": null });
  plain.fetch = async (url) => answer(bytesOfFile(ASSET_PROBES.find((entry) => url.endsWith(entry.file))), { stream: false });
  assert.equal((await checkPdfAssets(URLS, { fetch: plain.fetch })).ok, true);
});

test("the single-page fallback, a missing folder and a server that fails are told apart from real files", async () => {
  // every unknown path answered with index.html and status 200 (the usual rule of a single-page application)
  const spa = await checkPdfAssets(URLS, { fetch: server({ "*": () => answer(HTML, { type: "text/html; charset=utf-8" }) }).fetch });
  assert.deepEqual([spa.ok, spa.failed, spa.details.map((entry) => entry.reason)], [false, ["cmaps", "standard_fonts", "wasm"], ["html", "html", "html"]]);
  // the same page under a type that does not say so (a proxy that sets application/octet-stream)
  const disguised = await checkPdfAssets(URLS, { fetch: server({ "*": () => answer(HTML) }).fetch });
  assert.deepEqual(disguised.details.map((entry) => entry.reason), ["html", "html", "html"]);
  // 404, an empty answer, a network error
  const missing = await checkPdfAssets(URLS, {
    fetch: server({
      "90ms-RKSJ-H.bcmap": () => answer(new TextEncoder().encode("Not found"), { status: 404, type: "text/plain" }),
      "FoxitSymbol.pfb": () => answer(new Uint8Array(0)),
      "openjpeg.wasm": () => {
        throw new TypeError("Failed to fetch");
      }
    }).fetch
  });
  assert.deepEqual(missing.details.map((entry) => [entry.id, entry.reason]), [["cmaps", "status"], ["standard_fonts", "empty"], ["wasm", "network"]]);
  assert.equal(missing.details[0].url, `${BASE}cmaps/90ms-RKSJ-H.bcmap`);
  // one folder is enough for the alarm; a .wasm that is something else is caught by its first bytes
  const oneBad = await checkPdfAssets(URLS, { fetch: server({ "openjpeg.wasm": () => answer(new TextEncoder().encode("/* a script */ export default 1;"), { type: "text/javascript" }) }).fetch });
  assert.deepEqual([oneBad.ok, oneBad.failed, oneBad.details[0].reason], [false, ["wasm"], "magic"]);
  // a redirect to a login page that was followed ends as HTML, a partial answer is not a file
  const partial = await checkPdfAssets(URLS, { fetch: server({ "*": () => answer(new Uint8Array([1, 2, 3]), { status: 206 }) }).fetch });
  assert.equal(partial.ok, false);
});

test("the check never rejects: no fetch, no folder, a server that never answers", async () => {
  assert.deepEqual((await checkPdfAssets(URLS, { fetch: null })).failed, ["cmaps", "standard_fonts", "wasm"]);
  assert.deepEqual((await checkPdfAssets({}, { fetch: server().fetch })).failed, ["cmaps", "standard_fonts", "wasm"]);
  assert.deepEqual((await checkPdfAssets(null, { fetch: server().fetch })).ok, false);
  const hanging = (url, init) =>
    new Promise((resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });
  const slow = await checkPdfAssets(URLS, { fetch: hanging, timeout: 20 });
  assert.deepEqual(slow.details.map((entry) => entry.reason), ["timeout", "timeout", "timeout"]);
});

test("looksLikeMarkup: a byte order mark and white space before the first tag do not hide it", () => {
  const bytes = (text) => new TextEncoder().encode(text);
  assert.equal(looksLikeMarkup(bytes("<!DOCTYPE html>")), true);
  assert.equal(looksLikeMarkup(bytes("\n\n  <html>")), true);
  assert.equal(looksLikeMarkup(new Uint8Array([0xef, 0xbb, 0xbf, ...bytes("\r\n<?xml version=\"1.0\"?><Error/>")])), true);
  assert.equal(looksLikeMarkup(bytes("")), false);
  assert.equal(looksLikeMarkup(bytes("   ")), false);
  assert.equal(looksLikeMarkup(new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x3c])), false);
});
