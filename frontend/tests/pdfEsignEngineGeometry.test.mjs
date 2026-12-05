// engine/esign on the sixteen page geometries of the export tests (/Rotate 0 / 90 / 180 / 270 x a plain page,
// a CropBox, a shifted MediaBox, a CropBox with /UserUnit 2): the signature box lands where its frame says and
// is turned as the reader sees the page (pixels), and the foot line is upright at the lower left of every page
// as it is shown (pdf.js text positions).
import test from "node:test";
import assert from "node:assert/strict";
import { applyEsign } from "../src/pages/pdfEditor/engine/esign/index.js";
import { frameFromScreen, visibleSize } from "../src/pages/pdfEditor/engine/geometry.js";
import { canRender, extractText, loadFont, withPdf } from "./helpers/pdfTestKit.mjs";
import { buildGeometryFixture } from "./helpers/pdfExportFixtures.mjs";
import { findColorBox, renderToPixels, screenTextItems } from "./helpers/pdfExportRender.mjs";
import { APP_NAME, DOC_ID, LABELS_EN, exportedPdf, makeSpec, makeTwoColorPng } from "./helpers/pdfEsignKit.mjs";

const noCanvas = !canRender && "no canvas binary on this platform";
const SCALE = 2;
const LEFT_COLOR = [200, 30, 120];
const RIGHT_COLOR = [30, 160, 60];
const BOX = { w: 80, h: 30 };
const footerLine = LABELS_EN.footer.replace("{appName}", APP_NAME).replace("{docId}", DOC_ID);

const geo = await buildGeometryFixture();
const b0 = await exportedPdf(null, { source: geo.bytes });
const geometries = geo.cases.map((entry) => ({ view: entry.view, rotate: entry.rotate, userUnit: entry.userUnit }));
const boxPng = makeTwoColorPng(160, 60, [...LEFT_COLOR, 255], [...RIGHT_COLOR, 255]);

/** The box of page `index` as the reader sees it: right of the middle of the visible page, upright. */
function screenBox(index) {
  const [width, height] = visibleSize(geometries[index], 0);
  return { cx: width - 20 - BOX.w / 2, cy: height * 0.45, w: BOX.w, h: BOX.h };
}

// one e-signing per page: the box on that page
const outputs = [];
for (let index = 0; index < geometries.length; index += 1) {
  const frame = frameFromScreen(geometries[index], { ...screenBox(index), rotation: 0 }, 1, 0);
  const spec = makeSpec(b0, { box: { pageIndex: index, frame, png: boxPng } });
  outputs.push(await applyEsign(b0, spec, { fonts: loadFont }));
}

test("the e-signed file keeps all sixteen pages and adds the certificate page; the foot line is on each of the sixteen", async () => {
  const pages = await extractText(outputs[0].bytes);
  assert.equal(pages.length, 17);
  for (let index = 0; index < 16; index += 1) assert.equal(pages[index].split(footerLine).length - 1, 1, `${geo.cases[index].name}: ${pages[index]}`);
  assert.ok(!pages[16].includes(footerLine));
});

test("the foot line is upright at the lower left of every page as it is shown, inside the page", async () => {
  await withPdf(outputs[0].bytes, async (doc) => {
    for (let index = 0; index < 16; index += 1) {
      const label = geo.cases[index].name;
      const [width, height] = visibleSize(geometries[index], 0);
      const item = (await screenTextItems(doc, index + 1, SCALE)).find((entry) => entry.str.includes("Document ID"));
      assert.ok(item, `${label}: the foot line is in the text layer`);
      const [a, b, c, d] = item.matrix;
      assert.ok(Math.abs(b) < 1e-6 && Math.abs(c) < 1e-6 && a > 0 && d < 0, `${label}: not upright: ${item.matrix.map((value) => value.toFixed(3))}`);
      const x = item.x / SCALE;
      const baseline = item.y / SCALE;
      assert.ok(x >= 3 && x <= 25, `${label}: starts at x ${x.toFixed(2)} pt`);
      assert.ok(baseline > height - 16 && baseline < height - 1, `${label}: baseline at ${baseline.toFixed(2)} of ${height}`);
      const page = await doc.getPage(index + 1);
      const content = await page.getTextContent();
      const raw = content.items.find((entry) => entry.str.includes("Document ID"));
      // pdf.js gives the advance in user-space units: one of them is UserUnit points
      const right = x + raw.width * geometries[index].userUnit;
      assert.ok(right <= width - 3 + 0.01, `${label}: runs off the page (${right.toFixed(1)} > ${width})`);
      assert.ok(right > width * 0.5, `${label}: the line is ${right.toFixed(1)} pt long on a page of ${width}`);
      assert.ok(item.height / SCALE >= 4 - 0.01 && item.height / SCALE <= 7 + 0.01, `${label}: ${item.height / SCALE} pt`);
    }
  });
});

test("the signature box lands where its frame says, the right way up, on all sixteen page geometries", { skip: noCanvas }, async () => {
  for (let index = 0; index < 16; index += 1) {
    const label = geo.cases[index].name;
    const want = screenBox(index);
    const image = await withPdf(outputs[index].bytes, (doc) => renderToPixels(doc, index + 1, { scale: SCALE }));
    const area = { x: (want.cx - want.w / 2 - 8) * SCALE, y: (want.cy - want.h / 2 - 8) * SCALE, w: (want.w + 16) * SCALE, h: (want.h + 16) * SCALE };
    const left = findColorBox(image, LEFT_COLOR, 40, area);
    const right = findColorBox(image, RIGHT_COLOR, 40, area);
    assert.ok(left && right, `${label}: the box is not where its frame says`);
    // the left half of the picture is on the left for the reader
    const leftWant = { cx: want.cx - want.w / 4, cy: want.cy, w: want.w / 2, h: want.h };
    const rightWant = { cx: want.cx + want.w / 4, cy: want.cy, w: want.w / 2, h: want.h };
    for (const [found, expected, part] of [[left, leftWant, "left half"], [right, rightWant, "right half"]]) {
      assert.ok(Math.abs(found.cx - expected.cx * SCALE) <= 1.5 && Math.abs(found.cy - expected.cy * SCALE) <= 1.5, `${label}: ${part} centre (${found.cx / SCALE}, ${found.cy / SCALE}), expected (${expected.cx}, ${expected.cy})`);
      assert.ok(Math.abs(found.w - expected.w * SCALE) <= 2.5 && Math.abs(found.h - expected.h * SCALE) <= 2.5, `${label}: ${part} ${found.w / SCALE} x ${found.h / SCALE} pt`);
    }
  }
});

test("the certificate page is the same A4 page whatever the pages of the document are", async () => {
  await withPdf(outputs[5].bytes, async (doc) => {
    const page = await doc.getPage(17);
    assert.deepEqual(page.view.map((value) => Math.round(value * 100) / 100), [0, 0, 595.28, 841.89]);
    assert.equal(page.rotate, 0);
    assert.equal(page.userUnit, 1);
  });
});
