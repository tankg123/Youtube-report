// engine/esign without a PDF: SHA-256 (WebCrypto and the pure JavaScript fall-back against node:crypto), the
// document ID, the labels, the printed forms of the facts, and the text layout of the certificate page.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import {
  CODES, DOC_ID_PATTERN, ESIGN_LABEL_KEYS, ESIGN_LABEL_PLACEHOLDERS, ESIGN_MARKER_KEY, createSha256, describeUserAgent, formatSigningTime, isDocumentId,
  markerFromInfo, sha256Hex, sha256Js
} from "../src/pages/pdfEditor/engine/esign/index.js";
import * as idsModule from "../src/pages/pdfEditor/engine/esign/ids.js";
import * as shaModule from "../src/pages/pdfEditor/engine/esign/sha256.js";
import { checkLabels, fillLabel } from "../src/pages/pdfEditor/engine/esign/labels.js";
import { createTextKit, faceChain } from "../src/pages/pdfEditor/engine/esign/textLayout.js";
import { FACES } from "../src/pages/pdfEditor/engine/esign/certificatePage.js";
import { fontBytes, fontkit } from "./helpers/pdfTestKit.mjs";
import { DOC_ID, DOC_ID_2, LABELS_EN, LABELS_VI } from "./helpers/pdfEsignKit.mjs";

const nodeHex = (bytes) => createHash("sha256").update(bytes).digest("hex");
const rejectsWithCode = async (promise, code) => assert.rejects(promise, (error) => {
  assert.equal(error?.code, code, `expected ${code}, got ${error?.code}: ${error?.message}`);
  return true;
});
const throwsWithCode = (fn, code, params) => assert.throws(fn, (error) => {
  assert.equal(error?.code, code, `expected ${code}, got ${error?.code}: ${error?.message}`);
  if (params) for (const [key, value] of Object.entries(params)) assert.equal(error.params[key], value, key);
  return true;
});

// -----------------------------------------------------------------------------------------------------------
// SHA-256
// -----------------------------------------------------------------------------------------------------------

const LENGTHS = [0, 1, 55, 56, 63, 64, 65, 119, 120, 127, 128, 1000];
const FIVE_MB = randomBytes(5 * 1024 * 1024 + 3);

test("sha256Hex equals node:crypto for 0, 1, 55, 56, 63, 64, 65 ... bytes and 5 MB, with WebCrypto and with the pure JavaScript hash", async () => {
  for (const length of LENGTHS) {
    const bytes = new Uint8Array(randomBytes(length));
    const want = nodeHex(bytes);
    assert.equal(await sha256Hex(bytes), want, `WebCrypto, ${length} bytes`);
    assert.equal(await sha256Hex(bytes, { subtle: null }), want, `pure JS, ${length} bytes`);
    assert.match(want, /^[0-9a-f]{64}$/);
  }
  const big = new Uint8Array(FIVE_MB.buffer, FIVE_MB.byteOffset, FIVE_MB.length);
  const want = nodeHex(big);
  assert.equal(await sha256Hex(big), want, "WebCrypto, 5 MB");
  const started = performance.now();
  assert.equal(await sha256Hex(big, { subtle: null }), want, "pure JS, 5 MB");
  assert.ok(performance.now() - started < 5000, "the fall-back hashes 5 MB in well under 5 s");
  // the empty input: the well-known value
  assert.equal(await sha256Hex(new Uint8Array(0), { subtle: null }), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(await sha256Hex(new TextEncoder().encode("abc"), { subtle: null }), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("the pure JavaScript hash fed in pieces of any size gives the same digest; a view into a larger buffer hashes only the view", async () => {
  const data = new Uint8Array(randomBytes(4099));
  const want = nodeHex(data);
  for (const piece of [1, 3, 63, 64, 65, 200, 4099]) {
    const hash = createSha256();
    for (let offset = 0; offset < data.length; offset += piece) hash.update(data.subarray(offset, offset + piece));
    assert.equal(Buffer.from(hash.digest()).toString("hex"), want, `pieces of ${piece}`);
  }
  const view = data.subarray(17, 17 + 100);
  assert.equal(await sha256Hex(view), nodeHex(view));
  assert.equal(await sha256Hex(view, { subtle: null }), nodeHex(view));
  const hash = createSha256();
  hash.digest();
  assert.throws(() => hash.digest(), /already/);
});

test("without crypto.subtle (a page that is not a secure context) the fall-back answers; a WebCrypto that refuses is replaced too", async () => {
  const bytes = new Uint8Array(randomBytes(777));
  const want = nodeHex(bytes);
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  assert.ok(descriptor && descriptor.configurable, "globalThis.crypto can be replaced in this Node (else this test proves nothing)");
  {
    Object.defineProperty(globalThis, "crypto", { value: { getRandomValues: (array) => array }, configurable: true, writable: true });
    try {
      assert.equal(globalThis.crypto.subtle, undefined);
      assert.equal(await sha256Hex(bytes), want, "default path without crypto.subtle");
    } finally {
      Object.defineProperty(globalThis, "crypto", descriptor);
    }
    assert.ok(globalThis.crypto.subtle, "restored");
  }
  const refusing = { digest: async () => { throw new Error("NotSupportedError"); } };
  assert.equal(await sha256Hex(bytes, { subtle: refusing }), want);
  const broken = { digest: async () => new ArrayBuffer(3) };
  assert.equal(await sha256Hex(bytes, { subtle: broken }), want, "a digest of the wrong length is not trusted");
});

test("sha256Hex stops on a cancelled signal; it takes only a Uint8Array", async () => {
  const controller = new AbortController();
  controller.abort();
  await rejectsWithCode(sha256Hex(new Uint8Array(10), { signal: controller.signal }), "CANCELLED");
  await rejectsWithCode(sha256Js(new Uint8Array(3 << 20), { signal: controller.signal }), "CANCELLED");
  // aborted while the fall-back runs over several slices
  const running = new AbortController();
  const work = sha256Js(new Uint8Array(8 << 20), { signal: running.signal });
  setTimeout(() => running.abort(), 0);
  await rejectsWithCode(work, "CANCELLED");
  await assert.rejects(sha256Hex("abc"), TypeError);
  await assert.rejects(sha256Hex(new ArrayBuffer(4)), TypeError);
});

test("sha256.js and ids.js import nothing that brings the PDF library (the public page loads them)", async () => {
  const fs = await import("node:fs");
  for (const file of ["sha256.js", "ids.js", "codes.js", "labels.js", "facts.js"]) {
    const source = fs.readFileSync(new URL(`../src/pages/pdfEditor/engine/esign/${file}`, import.meta.url), "utf8");
    const imports = [...source.matchAll(/^import .* from "([^"]+)";$/gm)].map((match) => match[1]);
    for (const name of imports) assert.ok(["../errors.js"].includes(name), `${file} imports ${name}`);
  }
  assert.equal(typeof shaModule.sha256Hex, "function");
  assert.equal(typeof idsModule.isDocumentId, "function");
});

// -----------------------------------------------------------------------------------------------------------
// the document ID and the marker
// -----------------------------------------------------------------------------------------------------------

test("isDocumentId: the shape the server makes, nothing else", () => {
  assert.equal(ESIGN_MARKER_KEY, "ESignDocumentId");
  assert.equal(String(DOC_ID_PATTERN), String(/^[A-Z]{2,6}(-[0-9A-HJKMNP-TV-Z]{5}){4}$/));
  for (const good of [DOC_ID, DOC_ID_2, "AB-00000-11111-22222-33333", "ABCDEF-ZZZZZ-YYYYY-XXXXX-WWWWW"]) assert.equal(isDocumentId(good), true, good);
  for (const bad of [
    "", "DOC", "doc-7K3QZ-M8W2D-RT5XV-9HNCJ", "D-7K3QZ-M8W2D-RT5XV-9HNCJ", "ABCDEFG-7K3QZ-M8W2D-RT5XV-9HNCJ", "DOC-7K3QZ-M8W2D-RT5XV-9HNC",
    "DOC-7K3QZ-M8W2D-RT5XV-9HNCJ ", " DOC-7K3QZ-M8W2D-RT5XV-9HNCJ", "DOC-7K3QI-M8W2D-RT5XV-9HNCJ", "DOC-7K3QL-M8W2D-RT5XV-9HNCJ", "DOC-7K3QO-M8W2D-RT5XV-9HNCJ",
    "DOC-7K3QU-M8W2D-RT5XV-9HNCJ", "DOC-7K3QZ-M8W2D-RT5XV-9HNCJ\n", "DOC_7K3QZ_M8W2D_RT5XV_9HNCJ", null, undefined, 42, {}
  ]) assert.equal(isDocumentId(bad), false, JSON.stringify(bad));
});

test("markerFromInfo reads the entry pdf.js puts under info.Custom", () => {
  assert.equal(markerFromInfo({ info: { Title: "x", Custom: new Map([["ESignDocumentId", DOC_ID]]) }, metadata: null }), DOC_ID);
  assert.equal(markerFromInfo({ info: { Custom: new Map([["Other", DOC_ID]]) } }), null);
  assert.equal(markerFromInfo({ info: { Title: "x", Custom: { ESignDocumentId: DOC_ID } }, metadata: null }), DOC_ID);
  assert.equal(markerFromInfo({ Custom: { ESignDocumentId: DOC_ID } }), DOC_ID);
  assert.equal(markerFromInfo({ info: { Custom: { ESignDocumentId: "not an id" } } }), null);
  assert.equal(markerFromInfo({ info: {} }), null);
  assert.equal(markerFromInfo(null), null);
});

// -----------------------------------------------------------------------------------------------------------
// labels
// -----------------------------------------------------------------------------------------------------------

test("ESIGN_LABEL_KEYS: the English and Vietnamese sets of the kit are complete and pass the check", () => {
  assert.ok(ESIGN_LABEL_KEYS.length >= 25);
  assert.deepEqual(Object.keys(LABELS_EN).sort(), [...ESIGN_LABEL_KEYS].sort());
  assert.deepEqual(Object.keys(LABELS_VI).sort(), [...ESIGN_LABEL_KEYS].sort());
  for (const labels of [LABELS_EN, LABELS_VI]) {
    const checked = checkLabels(labels);
    assert.ok(Object.isFrozen(checked));
    assert.equal(fillLabel(checked, "footer", { docId: DOC_ID, appName: "App" }).includes(DOC_ID), true);
  }
  for (const key of ESIGN_LABEL_KEYS) assert.ok(ESIGN_LABEL_PLACEHOLDERS[key].includes("docId") && ESIGN_LABEL_PLACEHOLDERS[key].includes("appName"));
  assert.deepEqual([...ESIGN_LABEL_PLACEHOLDERS.browserOn].sort(), ["appName", "browser", "docId", "system"]);
});

test("a missing or empty label is an error, so is a placeholder the key does not take or lacks", () => {
  const without = { ...LABELS_EN };
  delete without.disclaimer;
  throwsWithCode(() => checkLabels(without), "ESIGN_LABEL_MISSING", { key: "disclaimer" });
  throwsWithCode(() => checkLabels({ ...LABELS_EN, title: "  " }), "ESIGN_LABEL_MISSING", { key: "title" });
  throwsWithCode(() => checkLabels({ ...LABELS_EN, title: 7 }), "ESIGN_LABEL_MISSING", { key: "title" });
  throwsWithCode(() => checkLabels({ ...LABELS_EN, footer: "Document ID" }), "ESIGN_LABEL_INVALID", { key: "footer", placeholder: "docId" });
  throwsWithCode(() => checkLabels({ ...LABELS_EN, title: "Certificate {name}" }), "ESIGN_LABEL_INVALID", { key: "title", placeholder: "name" });
  throwsWithCode(() => checkLabels({ ...LABELS_EN, verifyOnline: "Open the page" }), "ESIGN_LABEL_INVALID", { key: "verifyOnline", placeholder: "url" });
  throwsWithCode(() => checkLabels(null), "ESIGN_SPEC_INVALID", { field: "labels" });
  // a filled label keeps what it does not know verbatim (cannot happen after the check)
  assert.equal(fillLabel({ x: "{a} {b}" }, "x", { a: 1 }), "1 {b}");
});

test("CODES: every code is ESIGN_ and lists its parameters", () => {
  assert.ok(Object.keys(CODES).length >= 9);
  for (const [code, params] of Object.entries(CODES)) {
    assert.match(code, /^ESIGN_[A-Z_]+$/);
    assert.ok(Array.isArray(params) && Object.isFrozen(params), code);
  }
});

test("messages.js has a sentence for every code, in English and Vietnamese, with the same placeholders", async () => {
  const { describeCode, sentencesOf, KNOWN_CODES } = await import("../src/pages/pdfEditor/messages.js");
  const { NAMESPACES, placeholdersOf, setLanguage, getLanguage } = await import("../src/i18n/index.js");
  const dictionary = NAMESPACES.find((namespace) => namespace.name === "pdfEditorMessages").entries;
  for (const [code, params] of Object.entries(CODES)) {
    const sentences = sentencesOf(code);
    assert.ok(sentences.length > 0, `messages.js has no entry for ${code}`);
    for (const sentence of sentences) {
      assert.ok(Object.prototype.hasOwnProperty.call(dictionary, sentence), `no Vietnamese entry for ${sentence}`);
      const english = [...new Set(placeholdersOf(sentence))].sort();
      assert.deepEqual([...new Set(placeholdersOf(dictionary[sentence]))].sort(), english, code);
      for (const name of english) assert.ok(params.includes(name), `${code}: {${name}} is not a parameter`);
    }
  }
  assert.deepEqual(KNOWN_CODES.filter((code) => code.startsWith("ESIGN_") && !Object.hasOwn(CODES, code)), [], "entries for codes the engine does not have");
  const before = getLanguage();
  try {
    for (const language of ["en", "vi"]) {
      setLanguage(language);
      for (const code of Object.keys(CODES)) {
        const text = describeCode(code, { field: "signerName", key: "title", placeholder: "docId", check: "marker", stage: "draw", characters: "李" });
        assert.ok(text.length > 20 && !/[{}]|undefined|signerName|marker/.test(text), `${language} ${code}: ${text}`);
      }
    }
  } finally {
    setLanguage(before);
  }
});

// -----------------------------------------------------------------------------------------------------------
// the printed facts
// -----------------------------------------------------------------------------------------------------------

test("formatSigningTime: local time with its UTC offset, and UTC; across a change of date; negative and half-hour offsets", () => {
  const at = new Date("2026-12-02T11:46:05.400Z");
  assert.deepEqual(formatSigningTime(at, 420), { local: "2026-12-02 18:46:05 (UTC+07:00)", utc: "2026-12-02 11:46:05 UTC" });
  assert.deepEqual(formatSigningTime(at, 0), { local: "2026-12-02 11:46:05 (UTC+00:00)", utc: "2026-12-02 11:46:05 UTC" });
  assert.deepEqual(formatSigningTime(at, -210), { local: "2026-12-02 08:16:05 (UTC-03:30)", utc: "2026-12-02 11:46:05 UTC" });
  const late = new Date("2026-12-31T20:30:00Z");
  assert.equal(formatSigningTime(late, 420).local, "2027-01-01 03:30:00 (UTC+07:00)");
  assert.equal(formatSigningTime(late, 840).local, "2027-01-01 10:30:00 (UTC+14:00)");
  assert.equal(formatSigningTime(new Date("2026-01-01T02:00:00Z"), -720).local, "2025-12-31 14:00:00 (UTC-12:00)");
});

test("describeUserAgent: a short readable form, never the raw string", () => {
  const cases = [
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36", "Chrome 142", "Windows"],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.3595.53", "Edge 142", "Windows"],
    ["Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0", "Firefox 145", "Linux"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1", "Safari 18", "iOS 18.1"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15", "Safari 18", "macOS"],
    ["Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36", "Samsung Internet 27", "Android 14"],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) coc_coc_browser/131.0.282 Chrome/125.0.6422.176 Safari/537.36", "Cốc Cốc 131", "Windows"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1", "Chrome 131", "iOS 17.5"],
    ["Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36", "Chrome 130", "ChromeOS"],
    ["Mozilla/5.0 (Windows NT 6.1; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/109.0.0.0 Safari/537.36", "Chrome 109", "Windows 7"],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/158.0.0.0 Safari/537.36", "HeadlessChrome 158", "Windows"],
    ["curl/8.4.0", null, null],
    ["", null, null]
  ];
  for (const [ua, browser, system] of cases) assert.deepEqual(describeUserAgent(ua), { browser, system }, ua);
  assert.deepEqual(describeUserAgent(null), { browser: null, system: null });
  assert.deepEqual(describeUserAgent(undefined), { browser: null, system: null });
});

// -----------------------------------------------------------------------------------------------------------
// the text layout of the certificate page
// -----------------------------------------------------------------------------------------------------------

const parsed = new Map([...new Set(FACES.flatMap((key) => faceChain(key)))].map((key) => [key, fontkit.create(fontBytes(key))]));
const kit = createTextKit(parsed);
const advance = (fontKey, text, size) => kit.runWidth(fontKey, text, size);

test("faceChain: the face, then Arimo in the same weight and slant", () => {
  assert.deepEqual(faceChain("be-vietnam-pro-bold"), ["be-vietnam-pro-bold", "arimo-bold"]);
  assert.deepEqual(faceChain("cousine-regular"), ["cousine-regular", "arimo-regular"]);
  assert.deepEqual(faceChain("arimo-italic"), ["arimo-italic"]);
});

test("wrapping: no line wider than the box, the text comes back whole (no hyphen added), each run advances what the font says", () => {
  const samples = [
    ["arimo-regular", 10, "Hợp đồng dịch vụ số 12/2026 giữa Công ty TNHH Ánh Dương và Nguyễn Văn An, ký ngày 2 tháng 12 năm 2026 tại Hà Nội."],
    ["arimo-regular", 10, `very.long.address.${"m".repeat(80)}@sub.example-domain.com.vn`],
    ["arimo-bold", 10.5, "Ẫ".repeat(120)],
    ["cousine-regular", 8.5, "c669a1db3838ff33746b586aa3ff1877c06fd987627d9d1fcd9dc36187d00ff4"],
    ["arimo-regular", 8.5, "https://sign.example.com/verify-signature/DOC-7K3QZ-M8W2D-RT5XV-9HNCJ?lang=vi&from=certificate"],
    ["be-vietnam-pro-bold", 22, "Chứng chỉ ký điện tử của tài liệu"]
  ];
  for (const [font, size, text] of samples) {
    for (const maxWidth of [60, 150, 329, Infinity]) {
      const { layout, substituted } = kit.layoutText(text, { font, size, lineHeight: 1.3 }, maxWidth);
      assert.deepEqual(substituted, []);
      for (const line of layout.lines) {
        // a single cluster wider than the box is the only excuse
        if (line.runs.length === 1 && [...line.runs[0].text].length === 1) continue;
        assert.ok(line.width <= maxWidth + 1e-6, `${font} ${maxWidth}: a line of ${line.width} pt: ${line.text}`);
        let x = 0;
        for (const run of line.runs) {
          assert.ok(Math.abs(run.x - x) < 1e-9, "runs follow each other at the writer's advance");
          x += advance(run.font, run.text, size);
        }
        assert.ok(Math.abs(x - line.width) < 1e-9);
      }
      const joined = layout.lines.map((line) => line.text).join("");
      assert.equal(joined.replace(/ /g, ""), text.normalize("NFC").replace(/ /g, ""), `${font} ${maxWidth}: the text comes back`);
      assert.ok(layout.lines.every((line) => !line.text.endsWith(" ") && !(line.text.startsWith(" "))), "no space at either end of a wrapped line");
      for (let index = 1; index < layout.lines.length; index += 1) assert.ok(layout.lines[index].baseline > layout.lines[index - 1].baseline);
      assert.ok(layout.height >= layout.lines.at(-1).baseline);
    }
  }
});

test("wrapping prefers spaces, then the characters of addresses and file names", () => {
  const style = { font: "arimo-regular", size: 10, lineHeight: 1.3 };
  const words = kit.layoutText("alpha beta gamma delta epsilon", style, advance("arimo-regular", "alpha beta gamma", 10) + 1).layout;
  assert.deepEqual(words.lines.map((line) => line.text), ["alpha beta gamma", "delta epsilon"]);
  const email = kit.layoutText("first.second-third@example.com", style, advance("arimo-regular", "first.second-third@ex", 10)).layout;
  assert.deepEqual(email.lines.map((line) => line.text), ["first.second-third@", "example.com"]);
  const solid = kit.layoutText("x".repeat(40), style, advance("arimo-regular", "x".repeat(15), 10) + 0.01).layout;
  assert.deepEqual(solid.lines.map((line) => line.text.length), [15, 15, 10]);
  const hard = kit.layoutText(`one${String.fromCharCode(10)}two`, style, Infinity).layout;
  assert.deepEqual(hard.lines.map((line) => line.text), ["one", "two"]);
});

test("stacked Vietnamese marks: the first baseline and the line pitch leave room for the ink; nothing above the box", () => {
  const style = { font: "be-vietnam-pro-bold", size: 20, lineHeight: 1.0 };
  const plain = kit.layoutText("ace", style, Infinity).layout;
  const stacked = kit.layoutText(`ẪỄỖ${String.fromCharCode(10)}ẪỄỖ`, style, Infinity).layout;
  const font = parsed.get("be-vietnam-pro-bold");
  const ink = (char) => (font.glyphForCodePoint(char.codePointAt(0)).bbox.maxY / font.unitsPerEm) * 20;
  assert.ok(stacked.lines[0].baseline >= ink("Ẫ") - 1e-9, `first baseline ${stacked.lines[0].baseline} below the ink top ${ink("Ẫ")}`);
  assert.ok(stacked.lines[0].baseline > plain.lines[0].baseline);
  assert.ok(stacked.lines[1].baseline - stacked.lines[0].baseline > 20, "the pitch grows beyond lineHeight x size");
});

test("characters no bundled face writes become U+FFFD and are reported; Greek and arrows go to the fallback face", () => {
  const { layout, substituted } = kit.layoutText(`An 李 ${String.fromCodePoint(0x1f600)} → αβ`, { font: "be-vietnam-pro-bold", size: 12 }, Infinity);
  assert.deepEqual(substituted.sort(), ["李", String.fromCodePoint(0x1f600)].sort());
  const text = layout.lines[0].text;
  assert.ok(text.includes(String.fromCharCode(0xfffd)));
  assert.ok(!text.includes("李"));
  const fonts = new Set(layout.lines[0].runs.map((run) => run.font));
  assert.ok(fonts.has("arimo-bold") && fonts.has("be-vietnam-pro-bold"));
  // every run is writable by its face
  for (const run of layout.lines[0].runs) for (const char of run.text) assert.ok(parsed.get(run.font).hasGlyphForCodePoint(char.codePointAt(0)), `${char} in ${run.font}`);
  // a combining mark that survives NFC is not drawn with a detached accent
  const mark = kit.layoutText(`q${String.fromCharCode(0x0301)}`, { font: "arimo-regular", size: 10 }, Infinity);
  assert.equal(mark.substituted.length, 1);
});
