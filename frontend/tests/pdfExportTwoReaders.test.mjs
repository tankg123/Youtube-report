// engine/export robust.js + viewerXref.js: THE PRODUCT WRITES A DOCUMENT AS THE LIBRARY READ IT (fix round 6, NOTES
// M34.5; findings of the coordinator and of review 6). The source check compares where the viewer and the writer
// read each object; equal places are the same reading only where the two read the same bytes the same way. They
// do not always:
//   - a NUMBER: "15.00000000000000000000000 0 R" (23 zeros) is the reference 15 0 R for the library and no
//     reference for pdf.js, which reads 15.000000000000002: a page whose /Contents holds it shows one stream in
//     the viewer and is written, and signed, with two;
//   - a NAME whose escape is cut short: "/X#1#6c" is "X#1#6c" for pdf.js and "X#1l" for the library, so a map can
//     hold one key twice for pdf.js and two keys for the library (check 5-2 knew only the name the library decodes
//     twice);
//   - a key in the dictionary of a CROSS-REFERENCE STREAM ("/Ro#236Ft" behind /Root): another catalog for the
//     writer; the trace gave that mark to the stream object, which nothing refers to;
//   - the viewer's side of the check itself, which reads the trailers with the library's parser.
// Each of these files was accepted before round 6 (inspectSource, loadForEdit, assembleDocument). Now a source
// with a token the two read in two ways, in an object the document reaches, in a trailer or in the dictionary of a
// cross-reference stream, is refused with EXPORT_SOURCE_INCONSISTENT: it opens view-only and is not signed.
import test from "node:test";
import assert from "node:assert/strict";
import { assembleDocument, inspectSource } from "../src/pages/pdfEditor/engine/export/index.js";
import { isPdfEditorError } from "../src/pages/pdfEditor/engine/errors.js";
import { numberSaysTwoThings } from "../src/pages/pdfEditor/engine/sign/pdfScan.js";
import { extractText, pdfLib } from "./helpers/pdfTestKit.mjs";
import { rawPage, rawPdfWithObjectStreams, rawPdfWithTable, skeleton, streamBody } from "./helpers/pdfExportFixtures.mjs";
import { fileFacts } from "./helpers/pdfExportScan.mjs";
import { appendRaw, makeSignablePdf, xrefStream } from "./helpers/pdfSignKit.mjs";

const { PDFDocument, PDFName, PDFRawStream } = pdfLib;
const OPTIONS = { now: new Date(Date.UTC(2026, 10, 20, 2, 0, 0)), idSeed: new Uint8Array(16).fill(9) };
const SHOWN = "SHOWN: pay 100 USD";
const HIDDEN = "HIDDEN: pay 900000 USD";
const ZEROS = "0".repeat(23);
/** The integer n in a long spelling that pdf.js reads as another number than the library ("3.000...0" with 23 zeros; how many zeros it takes depends on n). */
function longSpelling(n) {
  for (let zeros = 16; zeros < 80; zeros += 1) {
    const spelling = `${n}.${"0".repeat(zeros)}`;
    if (numberSaysTwoThings(new Uint8Array(Buffer.from(`${spelling} `, "latin1")), 0, spelling.length, Number(spelling))) return spelling;
  }
  throw new Error(`no long spelling of ${n} has two readings`);
}
const content = (text, y = 100) => streamBody("", `BT /F1 14 Tf 20 ${y} Td (${text}) Tj ET`);
const latin1 = (bytes) => Buffer.from(bytes).toString("latin1");
const bytesOf = (text) => new Uint8Array(Buffer.from(text, "latin1"));
const jobOf = (bytes, pages = [0]) => ({
  sources: [{ id: "s", bytes }],
  pages: pages.map((index) => ({ source: "s", index, rotate: 0 })),
  objects: pages.map(() => []), marks: [], assets: {}, info: {}, fileName: "two-readers"
});
/** One page (object 4) with a content stream (object 5), a font (3), a catalog (1), a page tree (2), and a second stream (6). */
const onePage = (page = rawPage(5), more = []) => [...skeleton([4]), { num: 4, body: page }, { num: 5, body: content(SHOWN) }, { num: 6, body: content(HIDDEN, 60) }, ...more];

/** What the library alone reads as the content of page 1. */
async function writerAlone(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
  const page = doc.getPage(0);
  const contents = page.node.Contents();
  const refs = contents instanceof pdfLib.PDFArray ? contents.asArray() : [page.node.get(PDFName.of("Contents"))];
  return refs.map((ref) => doc.context.lookup(ref)).map((stream) => (stream instanceof PDFRawStream ? (/\((.*)\) Tj/.exec(latin1(stream.contents)) || [])[1] : String(stream))).join(" | ");
}
async function expectInconsistent(bytes, label) {
  for (const [what, run] of [["assembleDocument", () => assembleDocument(jobOf(bytes), OPTIONS)], ["inspectSource", () => inspectSource(bytes, { source: "s" })]]) {
    await assert.rejects(run, (error) => {
      assert.ok(isPdfEditorError(error), `${label}: ${what} throws a PdfEditorError, got ${error && error.stack}`);
      assert.equal(error.code, "EXPORT_SOURCE_INCONSISTENT", `${label}: ${what}: ${error.message}`);
      assert.ok(!error.message.includes("SHOWN") && !error.message.includes("HIDDEN"), error.message);
      return true;
    }, `${label}: ${what}`);
  }
}
/** The export of an honest file shows what the viewer shows, and the file comes out clean. */
async function expectSameAsViewer(bytes, label) {
  const shown = await extractText(bytes);
  const { bytes: out } = await assembleDocument(jobOf(bytes, shown.map((_, index) => index)), OPTIONS);
  assert.deepEqual(await extractText(out), shown, label);
  const facts = await fileFacts(out);
  assert.deepEqual([facts.orphans, facts.audit, facts.revisions], [[], [], 1], label);
  await inspectSource(bytes, { source: "s", expectedPages: shown.length });
}

test("a number the library reads as an integer and pdf.js does not: a reference written with it is one for the writer alone, and the source is refused (coordinator-4, NOTES M34.5)", async () => {
  const hidden = rawPdfWithTable(onePage(rawPage(5).replace("/Contents 5 0 R", `/Contents [ 5 0 R 6.${ZEROS} 0 R ]`)));
  assert.deepEqual(await extractText(hidden), [SHOWN], "the viewer draws the first stream alone");
  assert.equal(await writerAlone(hidden), `${SHOWN} | ${HIDDEN}`, "the library reads two references");
  await expectInconsistent(hidden, "a reference with a long object number in /Contents");

  // other members: every number of an object the document reaches
  const members = {
    "the rotation of the page": rawPage(5, { extra: `/Rotate ${longSpelling(90)}` }),
    "a number in the page's boxes": rawPage(5).replace("[0 0 300 200]", `[0 0 300 ${longSpelling(200)}]`),
    "a number in an array of the page": rawPage(5, { extra: `/Dash [ ${longSpelling(7)} 1 ]` }),
    "a number pdf.js cuts elsewhere (a minus sign in the middle)": rawPage(5, { extra: "/UserUnit 1-5" })
  };
  for (const [label, page] of Object.entries(members)) {
    let bytes;
    try {
      bytes = rawPdfWithTable(onePage(page));
      await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
    } catch {
      continue; // (the library itself refuses that spelling: not a source the editor opens)
    }
    await expectInconsistent(bytes, label);
  }
  // in the page tree, inside an object stream, and outside every object: a trailer
  await expectInconsistent(rawPdfWithTable([...skeleton([4]).map((object) => (object.num === 2 ? { ...object, body: object.body.replace("/Count 1", `/Count 1 /Rotate ${longSpelling(90)}`) } : object)), { num: 4, body: rawPage(5) }, { num: 5, body: content(SHOWN) }]), "a rotation the page inherits from the page tree");
  const packed = rawPdfWithObjectStreams({
    plain: [{ num: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" }, { num: 5, body: content(SHOWN) }, { num: 6, body: content(HIDDEN, 60) }],
    packed: [{ num: 10, members: [{ num: 2, body: "<< /Type /Pages /Kids [4 0 R] /Count 1 >>" }, { num: 3, body: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>" }, { num: 4, body: rawPage(5).replace("/Contents 5 0 R", `/Contents [ 5 0 R 6.${ZEROS} 0 R ]`) }] }]
  });
  assert.deepEqual(await extractText(packed), [SHOWN]);
  await expectInconsistent(packed, "in an object stream");
  await expectInconsistent(rawPdfWithTable(onePage(), { trailerExtra: ` /Extra 3.${ZEROS}` }), "a number in the trailer");
});

test("the honest side of numbers: spellings that every reader reads the same way (signs, a point without digits, zeros, a real number printed with 17 digits) are accepted and exported as shown", async () => {
  const pages = [
    rawPage(5).replace("[0 0 300 200]", "[0 0.0 300.000000 +200]"),
    rawPage(5).replace("[0 0 300 200]", "[-.0 0. 300.00000000000000000000 200]"),
    rawPage(5, { extra: "/UserUnit 1.0000000000000002 /Zoom 0.30000000000000004 /Scale [130.12345678901234567 90.30000000000000004 0.000000000000000000001]" }),
    rawPage(5, { extra: "/Rotate 0.0 /Tabs /S /StructParents 007" })
  ];
  for (const page of pages) await expectSameAsViewer(rawPdfWithTable(onePage(page)), page);
});

test("a name pdf.js reads literally where the library decodes it (an escape that is cut short): a map with one key twice for the viewer and two for the writer is refused (review 6)", async () => {
  // the content draws "/F#1#6c"; the font map gives "/F#231#236c" (no font) and then "/F#1#6c" (the font): for pdf.js
  // one key twice, the last value wins; for the library the keys "F#1#6c" and "F#1l"
  const font = (map) => rawPdfWithTable([
    ...skeleton([4]),
    { num: 4, body: rawPage(5).replace("<< /F1 3 0 R >>", map) },
    { num: 5, body: streamBody("", `BT /F#1#6c 14 Tf 20 100 Td (${SHOWN}) Tj ET`) },
    { num: 6, body: "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 0 0] /FontMatrix [1 0 0 1 0 0] /CharProcs << >> /Encoding << /Type /Encoding /Differences [] >> /FirstChar 0 /LastChar 0 /Widths [0] >>" }
  ]);
  const twice = font("<< /F#231#236c 6 0 R /F#1#6c 3 0 R >>");
  assert.deepEqual(await extractText(twice), [SHOWN], "the viewer draws with the last value of its one key");
  const read = await PDFDocument.load(twice, { updateMetadata: false });
  const fonts = read.context.lookup(read.getPage(0).node.Resources().get(PDFName.of("Font")));
  assert.equal(fonts.entries().length, 2, "the library holds two keys");
  await expectInconsistent(twice, "/F#231#236c and /F#1#6c in one map");
  // other members: "#" twice, "#" and one digit at the end of a name, as a key and as a value
  for (const [label, extra] of [["/X##41", "/X##41 1"], ["/A#4#41 as a value", "/Mode /A#4#41"], ["/K#4#41 as a key", "/K#4#41 true"], ["a name the library decodes twice, as a value", "/Mode /X#2331"]]) {
    await expectInconsistent(rawPdfWithTable(onePage(rawPage(5, { extra }))), label);
  }
  // honest: names both read alike stay accepted
  for (const extra of ["/Na#23me 1", "/X#23ab 2", "/A#20B 3", "/Lab#2Fel /Ok", "/A#2 5", "/B# 6", "/C#g1 /D#zz", "/Mode /On#20State"]) {
    await expectSameAsViewer(rawPdfWithTable(onePage(rawPage(5, { extra }))), `honest name ${extra}`);
  }
});

/** A file with object streams, and behind it a new catalog (9000 USD) with a cross-reference stream that names it under `key`. */
async function withStreamSection(key) {
  const doc = await PDFDocument.load(await makeSignablePdf({ objectStreams: true }), { updateMetadata: false });
  const page = doc.getPages()[0];
  const first = page.node.get(PDFName.of("Contents"));
  page.node.set(PDFName.of("Contents"), doc.context.obj([first, doc.context.register(doc.context.stream("BT /Helv 24 Tf 60 120 Td (TOTAL: 1000 USD) Tj ET"))]));
  const base = await doc.save({ useObjectStreams: true, updateFieldAppearances: false });
  const bytes = appendRaw(base, (start, facts) => {
    const n = facts.size;
    let text = "";
    const rows = [];
    const add = (number, body) => {
      rows.push([number, 1, start + text.length, 0]);
      text += `${number} 0 obj\n${body}\nendobj\n`;
    };
    const drawing = "BT /F1 24 Tf 60 120 Td (TOTAL: 9000 USD) Tj ET";
    add(n, `<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`);
    add(n + 1, `<< /Type /Page /Parent ${n + 2} 0 R /MediaBox [0 0 595 842] /Contents ${n} 0 R /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>`);
    add(n + 2, `<< /Type /Pages /Kids [${n + 1} 0 R] /Count 1 >>`);
    add(n + 3, `<< /Type /Catalog /Pages ${n + 2} 0 R >>`);
    // the key goes behind /Root (the library keeps the last value of a key)
    return text + xrefStream(start + text.length, facts, rows, { number: n + 4 }).replace(" /W [", key === null ? " /W [" : ` ${key.replace("N", String(n + 3))} /W [`);
  });
  return { base, bytes };
}
const totals = async (bytes) => (await extractText(bytes)).join(" ").match(/TOTAL: \d+ USD/g) || [];

test("a key in the dictionary of a cross-reference stream that the library reads as another key (\"/Ro#236Ft\"): the writer's catalog is not the viewer's, and the source is refused (review 6)", async () => {
  const { base, bytes } = await withStreamSection("/Ro#236Ft N 0 R");
  assert.deepEqual(await totals(bytes), ["TOTAL: 1000 USD"], "pdf.js knows no key \"Ro#6Ft\" and keeps the catalog");
  const read = await PDFDocument.load(bytes, { updateMetadata: false });
  assert.notEqual(String(read.context.trailerInfo.Root), String((await PDFDocument.load(base, { updateMetadata: false })).context.trailerInfo.Root), "the library takes the other catalog");
  await expectInconsistent(bytes, "/Ro#236Ft in a cross-reference stream");
  // other members: a number of that dictionary, a name the two read alike under a key cut short
  await expectInconsistent((await withStreamSection(`/Extra ${longSpelling(3)}`)).bytes, "a number in the dictionary of a cross-reference stream");
  await expectInconsistent((await withStreamSection("/Pr#2365v 0")).bytes, "/Pr#2365v");
  // honest: the same section without such a key reads as the newer document for both, and a file with object
  // streams and a cross-reference stream is what every modern writer produces
  const honest = (await withStreamSection(null)).bytes;
  assert.deepEqual(await totals(honest), ["TOTAL: 1000 USD"]);
  await inspectSource(honest, { source: "s" });
  await expectSameAsViewer(base, "a file with object streams and a cross-reference stream");
});

test("the viewer's side is not read with the writer's eyes: a cross-reference section inside the data of a stream, whose trailer the library reads with another /Root than pdf.js, is refused (sibling found in fix round 6)", async () => {
  // objects 1-5: the document the viewer shows; 6-9: another one; 10: a stream whose data is the cross-reference
  // table the last "startxref" points at, with a trailer << /Root 1 0 R /Ro#236Ft 9 0 R >>; behind it the trailer
  // the library reads on its way through the file
  const bodies = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    rawPage(5),
    content(SHOWN),
    content(HIDDEN),
    rawPage(6).replace("/Parent 2 0 R", "/Parent 8 0 R"),
    "<< /Type /Pages /Kids [7 0 R] /Count 1 >>",
    "<< /Type /Catalog /Pages 8 0 R >>"
  ];
  const build = (hiddenTrailer) => {
    let text = "%PDF-1.7\n";
    const offsets = bodies.map((body, index) => {
      const at = text.length;
      text += `${index + 1} 0 obj\n${body}\nendobj\n`;
      return at;
    });
    offsets.push(text.length); // object 10, the stream
    const table = `xref\n0 11\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n${hiddenTrailer}\n`;
    const head = `10 0 obj\n<< /Length ${table.length} >>\nstream\n`;
    const hiddenAt = text.length + head.length;
    text += `${head}${table}endstream\nendobj\n`;
    text += `trailer\n<< /Size 11 /Root 9 0 R >>\nstartxref\n${hiddenAt}\n%%EOF\n`;
    return bytesOf(text);
  };
  const forged = build("<< /Size 11 /Root 1 0 R /Ro#236Ft 9 0 R >>");
  assert.deepEqual(await extractText(forged), [SHOWN], "pdf.js reads the hidden section and its /Root");
  assert.equal(await writerAlone(forged), HIDDEN, "the library reads the other catalog");
  await expectInconsistent(forged, "a trailer inside stream data with /Ro#236Ft");
  await expectInconsistent(build(`<< /Size 11 /Root 1 0 R /Extra ${longSpelling(3)} >>`), "the same with a number that has two readings");
});

test("a keyword with the next token glued to it (\"null6 0 R\", \"truefalse\", \"5 0 R6 0 R\") is one unknown word for the viewer and two values for the writer: refused (a sibling found in fix round 6)", async () => {
  const glued = rawPdfWithTable(onePage(rawPage(5).replace("/Contents 5 0 R", "/Contents [ 5 0 R null6 0 R ]")));
  assert.deepEqual(await extractText(glued), [SHOWN], "the viewer draws the first stream alone");
  const read = await PDFDocument.load(glued, { updateMetadata: false, throwOnInvalidObject: true });
  assert.equal(read.getPage(0).node.get(PDFName.of("Contents")).size(), 3, "the library reads a null and two references");
  await expectInconsistent(glued, "null glued to a reference");
  for (const [label, page] of [
    ["true glued to a number", rawPage(5, { extra: "/Odd [true1]" })],
    ["two keywords glued together", rawPage(5, { extra: "/Odd [truefalse]" })],
    ["null glued to null", rawPage(5, { extra: "/Odd [nullnull 7]" })],
    ["a reference glued to the next one", rawPage(5).replace("/Contents 5 0 R", "/Contents [ 5 0 R6 0 R ]")]
  ]) {
    let bytes;
    try {
      bytes = rawPdfWithTable(onePage(page));
      await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
    } catch {
      continue; // (the library itself refuses that spelling: the page is skipped, and the source is refused as damaged)
    }
    await expectInconsistent(bytes, label);
  }
  // honest: keywords and references with a delimiter or white space behind them
  await expectSameAsViewer(rawPdfWithTable(onePage(rawPage(5, { extra: "/Flags [true false null] /A true/B null/C [true(x)null<00>false 5 0 R] /D [5 0 R/N 5 0 R]" }))), "honest keywords");
});

test("a token with two readings in the dictionary of an OBJECT STREAM concerns every object in it, not only the first: a page that only the writer finds there is refused (a sibling found in fix round 6)", async () => {
  // A new version puts two objects into an object stream: a dummy nobody uses, and the page with other content.
  // The dictionary of the stream gives /First in a long spelling: pdf.js reads no integer and takes nothing out of
  // the stream; the library reads 15 and finds both objects.
  const doc = await PDFDocument.load(await makeSignablePdf({ objectStreams: true }), { updateMetadata: false });
  const page = doc.getPages()[0];
  page.node.set(PDFName.of("Contents"), doc.context.obj([page.node.get(PDFName.of("Contents")), doc.context.register(doc.context.stream("BT /Helv 24 Tf 60 120 Td (TOTAL: 1000 USD) Tj ET"))]));
  const base = await doc.save({ useObjectStreams: true, updateFieldAppearances: false });
  const pageNumber = page.ref.objectNumber;
  const build = (first) => appendRaw(base, (start, facts) => {
    const n = facts.size;
    const drawing = "BT /F1 24 Tf 60 120 Td (TOTAL: 9000 USD) Tj ET";
    let text = `${n} 0 obj\n<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream\nendobj\n`;
    const members = [`<< /Nobody /UsesThis >>`, `<< /Type /Page /Parent ${String(page.node.get(PDFName.of("Parent")))} /MediaBox [0 0 595 842] /Contents ${n} 0 R /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>`];
    const header = `${n + 1} 0 ${pageNumber} ${members[0].length + 1} `.padEnd(15, " ");
    assert.equal(header.length, 15);
    const data = `${header}${members.join("\n")}\n`;
    const containerAt = start + text.length;
    text += `${n + 2} 0 obj\n<< /Type /ObjStm /N 2 /First ${first} /Length ${data.length} >>\nstream\n${data}\nendstream\nendobj\n`;
    return text + xrefStream(start + text.length, facts, [[n, 1, start, 0], [n + 1, 2, n + 2, 0], [pageNumber, 2, n + 2, 1], [n + 2, 1, containerAt, 0]], { number: n + 3 });
  });
  // the control: /First as every reader reads it: both take the new page
  const plain = build("15");
  assert.deepEqual(await totals(plain), ["TOTAL: 9000 USD"], "the control: pdf.js reads the page out of the object stream");
  await inspectSource(plain, { source: "s" });
  const odd = build(longSpelling(15));
  assert.notDeepEqual(await totals(odd).catch(() => []), ["TOTAL: 9000 USD"], "pdf.js does not take the page out of that object stream");
  const read = await PDFDocument.load(odd, { updateMetadata: false });
  assert.match(String(read.getPage(0).node.get(PDFName.of("Contents"))), /^\d+ 0 R$/, "the library takes the new page out of it");
  await expectInconsistent(odd, "a long /First in the dictionary of an object stream");
});
