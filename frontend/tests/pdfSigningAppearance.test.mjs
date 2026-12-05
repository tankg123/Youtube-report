// The visible stamp of a certificate signature (signing/appearanceLayout.js): which lines it shows, how they
// wrap, where the picture and the lines go. The measurer of the tests gives every character half its font
// size, so the numbers can be checked by hand.
import test from "node:test";
import assert from "node:assert/strict";
import {
  APPEARANCE_LAYOUTS, APPEARANCE_LAYOUT_LABELS, DEFAULT_SHOW, DETAIL_CHOICES, DETAIL_KEYS, DETAIL_LABELS, FONT_SIZE_LIMITS, LINE_HEIGHT, READABLE_FONT_SIZE, REASON_PRESETS, appearanceIsEmpty, detailLines, layoutAppearance, stampFit, wrapText
} from "../src/pages/pdfEditor/signing/appearanceLayout.js";

const measure = (text, size) => Array.from(text).length * size * 0.5;
const VALUES = { name: "Nguyễn Văn An", date: "20/11/2026 14:03:05 GMT+7", reason: "Tôi phê duyệt tài liệu này", location: "Hà Nội", organisation: "ANS Network" };
const ALL = { name: true, date: true, reason: true, location: true, organisation: true, labels: true };
const vi = { "Signed by:": "Người ký:", "Date:": "Ngày ký:", "Reason:": "Lý do:", "Location:": "Địa điểm:", "Organisation:": "Tổ chức:" };
const inside = (box, area) => box.x >= area.x - 1e-6 && box.y >= area.y - 1e-6 && box.x + box.w <= area.x + area.w + 1e-6 && box.y + box.h <= area.y + area.h + 1e-6;

test("appearance: the lines follow the check boxes, in a fixed order, in the language of the interface", () => {
  assert.deepEqual(detailLines({ show: DEFAULT_SHOW, values: VALUES }).map((line) => line.text), ["Signed by: Nguyễn Văn An", "Date: 20/11/2026 14:03:05 GMT+7"]);
  const all = detailLines({ show: ALL, values: VALUES, t: (text) => vi[text] || text });
  assert.deepEqual(all.map((line) => line.key), ["name", "date", "reason", "location", "organisation"]);
  assert.deepEqual(all.map((line) => line.text), ["Người ký: Nguyễn Văn An", "Ngày ký: 20/11/2026 14:03:05 GMT+7", "Lý do: Tôi phê duyệt tài liệu này", "Địa điểm: Hà Nội", "Tổ chức: ANS Network"]);
  // labels off: the values alone
  assert.deepEqual(detailLines({ show: { ...ALL, labels: false }, values: VALUES }).map((line) => line.text), Object.values(VALUES));
  // a detail without a value is left out, and white space is tidied
  const some = detailLines({ show: ALL, values: { name: "  An \n Nguyễn ", date: "", reason: "   ", location: undefined } });
  assert.deepEqual(some.map((line) => line.text), ["Signed by: An Nguyễn"]);
  assert.deepEqual(detailLines({ show: { labels: true }, values: VALUES }), []);
  // every detail has its label, every layout its name, and there are three reasons to choose from
  for (const key of DETAIL_KEYS) assert.ok(DETAIL_LABELS[key].endsWith(":") && DETAIL_CHOICES[key]);
  for (const layout of APPEARANCE_LAYOUTS) assert.ok(APPEARANCE_LAYOUT_LABELS[layout]);
  assert.equal(REASON_PRESETS.length, 3);
});

test("appearance: wrapping at spaces, and inside a word only when the word alone is too wide", () => {
  const width = (text) => measure(text, 10);
  assert.deepEqual(wrapText("Signed by: Nguyễn Văn An", 60, width), ["Signed by:", "Nguyễn Văn", "An"]);
  assert.deepEqual(wrapText("short", 100, width), ["short"]);
  assert.deepEqual(wrapText("", 100, width), []);
  assert.deepEqual(wrapText("an@very-long-address.example.test", 50, width), ["an@very-lo", "ng-address", ".example.t", "est"]);
  // Vietnamese letters with marks are single characters and are never torn apart
  assert.deepEqual(wrapText("Nguyễn", 15, width), ["Ngu", "yễn"]);
  for (const row of wrapText("Tôi phê duyệt tài liệu này và đồng ý với toàn bộ nội dung", 70, width)) assert.ok(width(row) <= 70, row);
});

test("appearance: image and details side by side in a wide stamp, stacked in a narrow one", () => {
  const lines = detailLines({ show: DEFAULT_SHOW, values: VALUES });
  const wide = layoutAppearance({ width: 180, height: 60, layout: "imageAndDetails", image: { width: 400, height: 100 }, lines, measure });
  assert.equal(wide.width, 180);
  assert.equal(wide.height, 60);
  const whole = { x: 0, y: 0, w: 180, h: 60 };
  assert.ok(inside(wide.image, whole));
  // the picture keeps its proportions and sits left of the text
  assert.ok(Math.abs(wide.image.w / wide.image.h - 4) < 1e-9);
  assert.ok(wide.text.rows.every((row) => row.x >= wide.image.x + wide.image.w), "text right of the picture");
  assert.ok(wide.text.rows.every((row) => row.x + row.width <= 180 && row.y <= 60 && row.y - wide.text.size >= 0), "every row is inside the stamp");
  assert.equal(wide.text.clipped, false);
  assert.ok(wide.text.size <= FONT_SIZE_LIMITS.max && wide.text.size >= FONT_SIZE_LIMITS.min);
  // rows are one line pitch apart, top to bottom
  const ys = wide.text.rows.map((row) => row.y);
  for (let index = 1; index < ys.length; index += 1) assert.ok(Math.abs(ys[index] - ys[index - 1] - wide.text.size * LINE_HEIGHT) < 1e-6);

  const narrow = layoutAppearance({ width: 90, height: 120, layout: "imageAndDetails", image: { width: 400, height: 100 }, lines, measure });
  assert.ok(narrow.text.rows.every((row) => row.y - narrow.text.size >= narrow.image.y + narrow.image.h - 1e-6), "text under the picture");
  assert.ok(inside(narrow.image, { x: 0, y: 0, w: 90, h: 120 }));
});

test("appearance: the largest font size at which every line fits; fewer rows rather than text outside the stamp", () => {
  const few = layoutAppearance({ width: 300, height: 100, layout: "detailsOnly", lines: [{ text: "Signed by: An" }], measure });
  assert.equal(few.text.size, FONT_SIZE_LIMITS.max);
  assert.equal(few.image, null);
  // vertically centred: one row of 11 pt in 100 pt
  assert.ok(few.text.rows[0].y > 40 && few.text.rows[0].y < 60);

  const many = layoutAppearance({ width: 180, height: 60, layout: "detailsOnly", lines: detailLines({ show: ALL, values: VALUES }), measure });
  assert.ok(many.text.size < FONT_SIZE_LIMITS.max && many.text.size >= FONT_SIZE_LIMITS.min);
  assert.equal(many.text.clipped, false);
  assert.ok(many.text.rows.length * many.text.size * LINE_HEIGHT <= 60);
  // one step larger would not fit
  const larger = many.text.size + FONT_SIZE_LIMITS.step;
  const rows = detailLines({ show: ALL, values: VALUES }).flatMap((line) => wrapText(line.text, 180 - 2 * 3.6, (text) => measure(text, larger)));
  assert.ok(rows.length * larger * LINE_HEIGHT > 60 - 2 * 3.6, "the chosen size is the largest that fits");

  // the smallest rectangle (72 x 36 pt) with every detail: rows that do not fit are left out, none is drawn outside
  const wordy = { ...VALUES, reason: "Tôi phê duyệt tài liệu này và xác nhận rằng toàn bộ nội dung của hợp đồng dịch vụ số 12/2026 là chính xác, đầy đủ và đã được hai bên thống nhất" };
  const tiny = layoutAppearance({ width: 72, height: 36, layout: "detailsOnly", lines: detailLines({ show: ALL, values: wordy }), measure });
  assert.equal(tiny.text.size, FONT_SIZE_LIMITS.min);
  assert.equal(tiny.text.clipped, true);
  assert.ok(tiny.text.rows.length >= 1 && tiny.text.rows.every((row) => row.y <= 36 && row.x + row.width <= 72), JSON.stringify(tiny.text.rows));
});

// owner#5: the signer's name is never broken across rows while a readable size keeps it whole
test("appearance: the signer's name shrinks before it wraps (owner#5)", () => {
  const lines = detailLines({ show: DEFAULT_SHOW, values: VALUES, t: (text) => vi[text] || text });
  const rowsHolding = (layout, text) => layout.text.rows.filter((row) => row.text.includes(text));
  // the box of the review: 200 x 90 pt with a picture. "Người ký: Nguyễn Văn An" is wider than the text column at 11 pt
  const boxed = layoutAppearance({ width: 200, height: 90, layout: "imageAndDetails", image: { width: 400, height: 100 }, lines, measure });
  assert.equal(rowsHolding(boxed, lines[0].text).length, 1, JSON.stringify(boxed.text.rows.map((row) => row.text)));
  assert.ok(!boxed.text.rows.some((row) => row.text === "An"), "never a lone part of the name");
  assert.equal(boxed.text.clipped, false);
  assert.ok(boxed.text.size >= 6, `readable: ${boxed.text.size}`);
  assert.ok(boxed.text.rows.every((row) => row.x + row.width <= 200 && row.x >= boxed.image.x + boxed.image.w), "inside the text column");
  // the same at the default size, and without a picture
  for (const [width, height, image] of [[180, 60, { width: 400, height: 100 }], [180, 60, null], [120, 40, null]]) {
    const layout = layoutAppearance({ width, height, layout: "imageAndDetails", image, lines, measure });
    assert.equal(rowsHolding(layout, "Nguyễn Văn An").length, 1, `${width} x ${height}: ${JSON.stringify(layout.text.rows.map((row) => row.text))}`);
  }
  // a narrow stamp where label and name do not fit on one row at a readable size: the label stands on its own row
  // and the name stays whole
  // (60 pt: 52.8 pt for the text, "Người ký: Nguyễn Văn An" needs 69 pt at 6 pt)
  const narrow = layoutAppearance({ width: 60, height: 60, layout: "detailsOnly", lines: lines.slice(0, 1), measure });
  assert.deepEqual(narrow.text.rows.map((row) => row.text), ["Người ký:", "Nguyễn Văn An"]);
  assert.ok(narrow.text.size >= 6);
  // other details still wrap: a long reason does not shrink the whole stamp to nothing
  const wordy = detailLines({ show: { ...DEFAULT_SHOW, reason: true }, values: { ...VALUES, reason: "Tôi phê duyệt tài liệu này và đồng ý với toàn bộ nội dung" }, t: (text) => vi[text] || text });
  const long = layoutAppearance({ width: 180, height: 60, layout: "detailsOnly", lines: wordy, measure });
  assert.ok(long.text.size >= 6, String(long.text.size));
  assert.ok(long.text.rows.length > wordy.length, "the reason wraps");
  // a name that cannot stay whole even at the smallest readable size still fits the stamp somehow (the old rule)
  const huge = layoutAppearance({ width: 72, height: 36, layout: "detailsOnly", lines: detailLines({ show: DEFAULT_SHOW, values: { ...VALUES, name: "Nguyễn Thị Phương Thảo Ánh Dương Hoàng Long" } }), measure });
  assert.ok(huge.text.rows.length >= 1 && huge.text.rows.every((row) => row.x + row.width <= 72 + 1e-6));
});

test("appearance: without a picture the details take the whole stamp, also in the default layout (owner#5)", () => {
  const lines = detailLines({ show: DEFAULT_SHOW, values: VALUES, t: (text) => vi[text] || text });
  for (const [width, height] of [[180, 60], [200, 90], [90, 120]]) {
    const layout = layoutAppearance({ width, height, layout: "imageAndDetails", image: null, lines, measure });
    const pad = Math.min(6, Math.max(1.5, Math.min(width, height) * 0.06));
    assert.equal(layout.image, null);
    assert.ok(layout.text.rows.every((row) => Math.abs(row.x - pad) < 1e-6), `the rows start at the left edge of the stamp: ${JSON.stringify(layout.text.rows)}`);
    assert.ok(Math.max(...layout.text.rows.map((row) => row.x + row.width)) > width / 2, "and use its width");
  }
});

test("appearance: a layout that asks for what is not there falls back; nothing at all is empty", () => {
  const lines = [{ text: "Signed by: An" }];
  const image = { width: 200, height: 100 };
  const imageOnly = layoutAppearance({ width: 180, height: 60, layout: "imageOnly", image, lines, measure });
  assert.ok(imageOnly.image && !imageOnly.text);
  assert.ok(Math.abs(imageOnly.image.w / imageOnly.image.h - 2) < 1e-9);
  // centred in the stamp
  assert.ok(Math.abs(imageOnly.image.x + imageOnly.image.w / 2 - 90) < 1e-6 && Math.abs(imageOnly.image.y + imageOnly.image.h / 2 - 30) < 1e-6);
  const detailsOnly = layoutAppearance({ width: 180, height: 60, layout: "detailsOnly", image, lines, measure });
  assert.ok(!detailsOnly.image && detailsOnly.text);
  const noPicture = layoutAppearance({ width: 180, height: 60, layout: "imageAndDetails", image: null, lines, measure });
  assert.ok(!noPicture.image && noPicture.text.rows.length === 1);
  const noLines = layoutAppearance({ width: 180, height: 60, layout: "imageAndDetails", image, lines: [], measure });
  assert.ok(noLines.image && !noLines.text);
  const nothing = layoutAppearance({ width: 180, height: 60, layout: "imageAndDetails", image: null, lines: [], measure });
  assert.deepEqual([nothing.image, nothing.text], [null, null]);

  assert.equal(appearanceIsEmpty({ layout: "imageOnly", hasImage: false, lines }), true);
  assert.equal(appearanceIsEmpty({ layout: "imageOnly", hasImage: true, lines: [] }), false);
  assert.equal(appearanceIsEmpty({ layout: "detailsOnly", hasImage: true, lines: [] }), true);
  assert.equal(appearanceIsEmpty({ layout: "imageAndDetails", hasImage: false, lines: [] }), true);
  assert.equal(appearanceIsEmpty({ layout: "imageAndDetails", hasImage: false, lines }), false);
});

// signing#7 of the second review: a small rectangle drops ticked details and shrinks the text; steps 3 and 4 say
// which details are left out and when the text is below a readable size (stampFit, StampFitHint.jsx)
test("appearance: the details a small rectangle leaves out or cuts off are named, and text below 6 pt is reported", () => {
  const name = "Nguyễn Hoàng Phương Thảo Trần Thị Bích Ngọc Ánh";
  const lines = detailLines({ show: ALL, values: { ...VALUES, name, reason: "Tôi phê duyệt tài liệu này và xác nhận rằng toàn bộ nội dung là chính xác", location: "Thành phố Hồ Chí Minh, Việt Nam" }, t: (text) => vi[text] || text });
  // S2 of the review: 72 x 36 pt, every detail ticked
  const tiny = layoutAppearance({ width: 72, height: 36, layout: "detailsOnly", lines, measure });
  assert.equal(tiny.text.clipped, true);
  assert.ok(tiny.text.dropped.includes("organisation"), `the organisation is not in the stamp: ${JSON.stringify(tiny.text.dropped)}`);
  const shown = new Set(tiny.text.rows.map((row) => row.key));
  for (const key of tiny.text.dropped) {
    // a dropped detail lost at least one of its rows
    const all = lines.find((line) => line.key === key);
    const rowsOf = tiny.text.rows.filter((row) => row.key === key).map((row) => row.text).join(" ");
    assert.ok(!shown.has(key) || rowsOf !== all.text, key);
  }
  assert.deepEqual(stampFit({ fontSize: tiny.text.size, dropped: tiny.text.dropped }), { dropped: DETAIL_KEYS.filter((key) => tiny.text.dropped.includes(key)), small: true, fontSize: FONT_SIZE_LIMITS.min });

  // everything fits, but only at a size below the readable one
  const small = layoutAppearance({ width: 72, height: 36, layout: "detailsOnly", lines: detailLines({ show: ALL, values: VALUES }), measure });
  assert.equal(small.text.clipped, false);
  assert.deepEqual(small.text.dropped, []);
  assert.ok(small.text.size < READABLE_FONT_SIZE, String(small.text.size));
  assert.deepEqual(stampFit({ fontSize: small.text.size, dropped: [] }), { dropped: [], small: true, fontSize: small.text.size });

  // a stamp that fits at a readable size says nothing; neither does one without text
  const fine = layoutAppearance({ width: 200, height: 90, layout: "detailsOnly", lines: detailLines({ show: DEFAULT_SHOW, values: VALUES }), measure });
  assert.equal(stampFit({ fontSize: fine.text.size, dropped: fine.text.dropped }), null);
  assert.equal(stampFit({ fontSize: null, dropped: [] }), null);
  assert.equal(stampFit(null), null);
});
