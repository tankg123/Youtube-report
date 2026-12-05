// Copies of redacted text elsewhere in the file (review 2, privacy#3). A click on a line takes the whole line
// ("Secret code: ZEBRA-7731-QUOKKA"); a note, a link address or a field that repeats only the code used to go
// unreported, because a place counted only when it held the WHOLE removed run or lay inside it. Now the
// pieces of a run are looked for too (documentScrub.piecesOf), the place of a link address is named, and the
// rows say which pages hold the annotations; what the review dialog may show of a place travels in a property
// that is not enumerable (never in a copy, a log or JSON of the report).
import test from "node:test";
import assert from "node:assert/strict";
import { canRender, pdfLib } from "./helpers/pdfTestKit.mjs";
import { boxOf, load, makePdf, redactEnv } from "./helpers/pdfRedactKit.mjs";
import { findTextElsewhere, piecesOf, stripStructAttributes, stripStructureWords } from "../src/pages/pdfEditor/engine/redact/documentScrub.js";
import { removedText, snapshotPage } from "../src/pages/pdfEditor/engine/redact/verifyRedaction.js";
import { redactPdf } from "../src/pages/pdfEditor/engine/redact/index.js";
import { buildOutput } from "../src/pages/pdfEditor/engine/pipeline/index.js";
import { closePdf, openPdf, pdfjs } from "./helpers/pdfTestKit.mjs";
import { fixedOptions, makeJob, pipelineEnv, sourceOf } from "./helpers/pdfPipelineKit.mjs";

const { PDFName, PDFHexString, PDFString } = pdfLib;
const needCanvas = { skip: !canRender && "no canvas binary on this platform" };
const SECRET = "ZEBRA-7731-QUOKKA";
const S = (text) => PDFHexString.fromText(text);

test("the pieces of a removed run: codes, numbers, dates, addresses, long words, and names of two or three words", () => {
  assert.deepEqual(piecesOf(`Secret code: ${SECRET}`), { words: [SECRET], groups: ["Secret code", `code: ${SECRET}`, `Secret code: ${SECRET}`] });
  // a name: only the three words together are long enough; an e-mail address and a date count alone
  assert.deepEqual(piecesOf("Nguyễn Văn An"), { words: [], groups: ["Nguyễn Văn An"] });
  assert.deepEqual(piecesOf("(an.nguyen@example.vn), 16/11/2026;").words, ["an.nguyen@example.vn", "16/11/2026"]);
  // short numbers, short words and plain words below ten letters are no pieces of their own
  assert.deepEqual(piecesOf("Tel 0912 code").words, []);
  assert.deepEqual(piecesOf("Representative").words, ["Representative"]);
  // decomposed accents are composed first: the same pieces as the composed text
  const decomposed = `Nguye${String.fromCharCode(0x302, 0x303)}n Va${String.fromCharCode(0x306)}n An`;
  assert.deepEqual(piecesOf(decomposed), piecesOf(decomposed.normalize("NFC")));
  assert.notEqual(decomposed, decomposed.normalize("NFC"), "the fixture is decomposed");
  assert.deepEqual(piecesOf(""), { words: [], groups: [] });
});

/** The reviewer's leaky file, built here: the code on page 1 and repeated in many other places. */
async function leakyPdf() {
  return makePdf([
    {
      content: `BT /F1 20 Tf 72 760 Td (Report for the board) Tj ET BT /F1 14 Tf 72 700 Td (Secret code: ${SECRET}) Tj ET BT /F1 14 Tf 72 660 Td (This line stays: PUBLIC-LINE-4455) Tj ET`,
      annots: [{ Type: "Annot", Subtype: "Text", Rect: [450, 100, 470, 120], Contents: S(`Note: ${SECRET}`), T: S("Reviewer") }]
    },
    {
      content: "BT /F1 14 Tf 72 760 Td (Second page: PAGE-TWO-MARKER) Tj ET BT /F1 12 Tf 72 700 Td (Open the client record) Tj ET",
      annots: [
        { Type: "Annot", Subtype: "Link", Rect: [72, 695, 220, 712], Border: [0, 0, 0], A: { S: "URI", URI: PDFString.of(`https://crm.example.test/client/${SECRET}`) } },
        { Type: "Annot", Subtype: "Widget", FT: "Tx", Rect: [72, 600, 292, 624], T: S("clientCode"), V: S(SECRET), DA: S("/Helv 12 Tf 0 g") }
      ]
    }
  ], {
    setup: (doc, refs) => {
      const ctx = doc.context;
      doc.setTitle(`Client ${SECRET}`);
      doc.setSubject(`About ${SECRET}`);
      const outlines = ctx.nextRef();
      const item = ctx.register(ctx.obj({ Title: S(`Secret code: ${SECRET}`), Parent: outlines, Dest: [refs.pages[0], "Fit"] }));
      ctx.assign(outlines, ctx.obj({ Type: "Outlines", First: item, Last: item, Count: 1 }));
      doc.catalog.set(PDFName.of("Outlines"), outlines);
    }
  });
}

const where = (warnings) => warnings.filter((warning) => warning.code === "REDACT_TEXT_ELSEWHERE").map((warning) => [warning.params.where, warning.params.count, warning.params.pageNumbers]);

test("a mark over the whole line finds what a mark over the code alone finds: the note, the link address, the field, the bookmark, the properties", needCanvas, async () => {
  const { bytes } = await leakyPdf();
  const line = await boxOf(bytes, `Secret code: ${SECRET}`, { pad: 1 });
  const token = await boxOf(bytes, SECRET, { pad: 1 });
  const expected = [["annotation", 1, [1]], ["form", 1, [2]], ["link", 1, [2]], ["metadata", 2, []], ["outline", 1, []]];
  const results = [];
  for (const rect of [line, token]) {
    const { report } = await redactPdf(bytes, [{ pageIndex: 0, rect, mode: "redact" }], redactEnv());
    assert.equal(report.pages[0].path, "precise");
    assert.deepEqual(where(report.warnings), expected);
    assert.ok(!JSON.stringify(report).includes("ZEBRA"), "the report never carries the text");
    results.push(report);
  }
  // what the review dialog may show: the shared piece, as the reader wrote it, on the warning but not enumerable
  const [lineReport] = results;
  const byPlace = Object.fromEntries(lineReport.warnings.filter((warning) => warning.code === "REDACT_TEXT_ELSEWHERE").map((warning) => [warning.params.where, warning.samples]));
  assert.deepEqual(byPlace.annotation, [SECRET]);
  assert.deepEqual(byPlace.link, [SECRET]);
  assert.deepEqual(byPlace.outline, [`Secret code: ${SECRET}`], "a piece that a longer sample already shows is not shown again");
  for (const warning of lineReport.warnings) assert.ok(!Object.keys(warning).includes("samples"));
  assert.deepEqual(structuredClone(lineReport.warnings[0]).samples, undefined, "a copy of the report does not carry the samples");
});

test("through the pipeline: the rows name the output pages of comments and links, and the samples stay out of the report", needCanvas, async () => {
  const { bytes } = await leakyPdf();
  const line = await boxOf(bytes, `Secret code: ${SECRET}`, { pad: 1 });
  // the pages in reverse order: the output page numbers are those of the job, not of the source
  const job = makeJob({ sources: [sourceOf("s", bytes, 2)], pages: [{ source: "s", index: 1, rotate: 0 }, { source: "s", index: 0, rotate: 0 }], marks: [{ pageIndex: 1, rect: line, mode: "redact", color: "#000000", objectId: "m" }] });
  const { report } = await buildOutput(job, pipelineEnv(), fixedOptions());
  const rows = report.redaction.elsewhere;
  // (the properties of the source come along with an empty job.info: title, subject and their XMP copy)
  assert.deepEqual(rows.map((row) => [row.where, row.count, row.pageIndexes]), [["annotation", 1, [1]], ["form", 1, [0]], ["link", 1, [0]], ["metadata", 3, undefined], ["outline", 1, undefined]]);
  assert.deepEqual(rows.find((row) => row.where === "link").samples, [SECRET]);
  assert.ok(rows.every((row) => !Object.keys(row).includes("samples")));
  assert.equal(JSON.stringify(report).includes("ZEBRA"), false, "neither the rows nor the warnings carry the text");
  // the warnings of the report are plain copies: no samples there at all
  assert.ok(report.warnings.filter((warning) => warning.code === "REDACT_TEXT_ELSEWHERE").every((warning) => warning.samples === undefined));
});

test("words set apart by positioning (no space glyph) are still words: their pieces are found", async () => {
  // TJ with gaps, as TeX writes it: no space character between the words
  const content = "BT /F1 12 Tf 72 700 Td [(Client) -333 (Nguyen) -333 (Van) -333 (An,) -333 (phone) -333 (0912-345-678)] TJ ET";
  const { bytes } = await makePdf([{ content, annots: [{ Type: "Annot", Subtype: "Text", Rect: [300, 300, 320, 320], Contents: S("call 0912-345-678 tomorrow") }] }], {
    setup: (doc) => doc.setAuthor("Nguyen Van An")
  });
  const pdf = await openPdf(bytes);
  try {
    const before = await snapshotPage(await pdf.getPage(1), pdfjs);
    const [run] = removedText(before, [[60, 680, 560, 720]], { includeAnnotations: true });
    assert.equal(run, "Client Nguyen Van An, phone 0912-345-678", "a space where the reader sees one");
    const places = findTextElsewhere(await load(bytes), [run]);
    assert.deepEqual(places.map((row) => [row.where, row.count]), [["annotation", 1], ["metadata", 1]]);
  } finally {
    await closePdf(pdf);
  }
});

// ---------------------------------------------------------------- review 3 (M14): letter case, percent-encoding
// A copy in another case used to go unreported: a redacted "John.Smith@Acme.com" whose link address is
// "mailto:john.smith@acme.com", a name repeated in capitals. Both sides now go through the same folding
// (upper-casing after the composition of accents) before they are compared, and a link address is compared
// percent-decoded as well.
const ch = (...codes) => String.fromCharCode(...codes);

/** A one-page document with a note (`note`), a link (`uri`) and a title (`title`), each only when given. */
async function docWith({ note, uri, title } = {}) {
  const annots = [];
  if (note !== undefined) annots.push({ Type: "Annot", Subtype: "Text", Rect: [450, 100, 470, 120], Contents: S(note) });
  if (uri !== undefined) annots.push({ Type: "Annot", Subtype: "Link", Rect: [72, 695, 220, 712], Border: [0, 0, 0], A: { S: "URI", URI: PDFString.of(uri) } });
  const { bytes } = await makePdf([{ content: "BT /F1 12 Tf 72 700 Td (body) Tj ET", annots }], { setup: title === undefined ? undefined : (doc) => doc.setTitle(title) });
  return load(bytes);
}
const placesOf = (doc, removed) => findTextElsewhere(doc, removed).map((row) => [row.where, row.count]);
const samplesOf = (doc, removed, place) => findTextElsewhere(doc, removed).find((row) => row.where === place)?.samples;

test("review 3 (M14): the attacker's cases, a code, an e-mail address in a link and a name in capitals, are found in another case", async () => {
  assert.deepEqual(placesOf(await docWith({ note: `Note: ${SECRET}` }), [SECRET]), [["annotation", 1]], "the control: the same case");
  assert.deepEqual(placesOf(await docWith({ note: "note: zebra-7731-quokka" }), [SECRET]), [["annotation", 1]]);
  const mail = await docWith({ uri: "mailto:john.smith@acme.com" });
  assert.deepEqual(placesOf(mail, ["John.Smith@Acme.com"]), [["link", 1]]);
  assert.deepEqual(samplesOf(mail, ["John.Smith@Acme.com"], "link"), ["John.Smith@Acme.com"], "the sample is the text as it was removed");
  // (the whole line taken by one click: the address is a piece of it)
  assert.deepEqual(placesOf(mail, ["Contact: John.Smith@Acme.com, phone 0912"]), [["link", 1]]);
  assert.deepEqual(placesOf(await docWith({ note: "Ky boi NGUYỄN VĂN AN 2026" }), ["Nguyễn Văn An 2026"]), [["annotation", 1]]);
});

test("review 3 (M14): a Vietnamese name in capitals, with composed and with decomposed accents on either side", async () => {
  const name = "Nguyễn Văn An".normalize("NFC");
  const capitals = "NGUYỄN VĂN AN".normalize("NFC");
  assert.notEqual(name.normalize("NFD"), name, "the fixture has accents to decompose");
  for (const copy of [capitals, capitals.normalize("NFD")]) {
    for (const removed of [name, name.normalize("NFD")]) {
      assert.deepEqual(placesOf(await docWith({ note: `Người ký: ${copy}` }), [`Khách hàng: ${removed}`]), [["annotation", 1]], `${copy.length}/${removed.length}`);
    }
  }
  // and the other way round: the name removed in capitals, its copy in small letters
  assert.deepEqual(placesOf(await docWith({ note: `ký bởi ${name.toLowerCase().normalize("NFD")}` }), [capitals]), [["annotation", 1]]);
  // review 4 (M22.1) decided against round 3 here: the same letters WITHOUT their accents are a copy too (a
  // Vietnamese name is written so in addresses, file names and properties all the time); round 3 pinned []
  assert.deepEqual(placesOf(await docWith({ note: "NGUYEN VAN AN" }), [name]), [["annotation", 1]]);
});

test("review 3 (M14): letters whose folded form has another length: sharp s, ligatures, the dotted capital I", async () => {
  // sharp s: one letter, two in capitals ("SS"); the capital sharp s folds the same way
  for (const copy of ["GROSSMANN-STRASSE 12", `GRO${ch(0x1e9e)}MANN-STRA${ch(0x1e9e)}E 12`, "grossmann-strasse 12"]) {
    assert.deepEqual(placesOf(await docWith({ note: `Adresse: ${copy}` }), ["Großmann-Straße 12"]), [["annotation", 1]], copy);
  }
  assert.deepEqual(placesOf(await docWith({ note: "Adresse: Großmann-Straße 12" }), ["GROSSMANN-STRASSE 12"]), [["annotation", 1]], "and back");
  // a ligature (one character, two letters in capitals), in the removed text and in the copy
  const fi = ch(0xfb01);
  assert.deepEqual(placesOf(await docWith({ note: "FINANCE-7731 due" }), [`${fi}nance-7731`]), [["annotation", 1]]);
  assert.deepEqual(placesOf(await docWith({ note: `${fi}nance-7731 due` }), ["Finance-7731"]), [["annotation", 1]]);
  // the dotted capital I: its small letter is two characters (i and a combining dot); a Turkish writer drops the dot
  const dottedI = ch(0x130);
  for (const copy of [`i${ch(0x307)}zmir-${ch(0x15f)}ube-04`, `izmir-${ch(0x15f)}ube-04`, `IZMIR-${ch(0x15e)}UBE-04`]) {
    assert.deepEqual(placesOf(await docWith({ note: `Branch ${copy}` }), [`${dottedI}zmir-${ch(0x15e)}ube-04`]), [["annotation", 1]], copy);
  }
  assert.deepEqual(placesOf(await docWith({ note: `BRANCH ${dottedI}ZMIR-04` }), ["izmir-04 branch"]), [["annotation", 1]], "and back");
});

test("review 3 (M14): the Greek final sigma (the reason the folding upper-cases)", async () => {
  // small letters spell the last sigma of a word "ς", capitals "Σ" for both; without white space the words run
  // together, so a lower-casing fold would turn the inner "Σ" into "σ" and miss the copy
  const name = "Οδυσσέας Ελύτης";
  assert.deepEqual(name.split(" ").map((word) => word.at(-1).charCodeAt(0)), [0x3c2, 0x3c2], "the fixture's words end in a final sigma");
  assert.deepEqual(placesOf(await docWith({ note: `Ποιητής: ${name}` }), [name.toUpperCase()]), [["annotation", 1]]);
  assert.deepEqual(placesOf(await docWith({ note: `Ποιητής: ${name}`.toUpperCase() }), [name]), [["annotation", 1]]);
  // (squashed and lower-cased, the capitals would read "...σελύτης" where the copy has "...ςελύτης")
  assert.notEqual(name.toUpperCase().replace(/\s+/g, "").toLowerCase(), name.replace(/\s+/g, ""));
  // regression pass 3: the capital theta symbol (U+03F4) upper-cases to itself, its small form to the plain
  // capital theta; it is the one letter of U+0000 to U+1FFFF the upper-casing left apart, so it is mapped
  assert.equal(ch(0x3f4).toLowerCase(), ch(0x3b8));
  assert.deepEqual(placesOf(await docWith({ note: `Formula ${ch(0x3f4)}-7731-B` }), [`${ch(0x3b8)}-7731-b`]), [["annotation", 1]]);
  assert.deepEqual(placesOf(await docWith({ note: `formula ${ch(0x3b8)}-7731-b` }), [`${ch(0x3f4)}-7731-B`]), [["annotation", 1]]);
});

test("review 3 (M14): a link address is compared percent-decoded as well (UTF-8), in any case", async () => {
  assert.deepEqual(placesOf(await docWith({ uri: "mailto:john.smith%40acme.com" }), ["John.Smith@Acme.com"]), [["link", 1]]);
  assert.deepEqual(placesOf(await docWith({ uri: "mailto:JOHN.SMITH%40ACME.COM?subject=Hi" }), ["john.smith@acme.com"]), [["link", 1]]);
  const vietnamese = await docWith({ uri: "https://crm.example.test/?name=Nguy%E1%BB%85n%20V%C4%83n%20An&id=7" });
  assert.deepEqual(placesOf(vietnamese, ["Khách hàng: Nguyễn Văn An"]), [["link", 1]]);
  assert.deepEqual(samplesOf(vietnamese, ["Khách hàng: Nguyễn Văn An"], "link"), ["Nguyễn Văn An"]);
  // small hex digits, and the name in capitals (Ễ is E1 BB 84)
  assert.deepEqual(placesOf(await docWith({ uri: "https://crm.example.test/?name=NGUY%e1%bb%84N%20V%C4%82N%20AN" }), ["Nguyễn Văn An"]), [["link", 1]]);
  // review 4 (M22.2) decided against round 3 here: a %XX sequence is decoded wherever it stands, in a note too
  // (round 3 pinned [] for this note: "only link addresses are decoded")
  assert.deepEqual(placesOf(await docWith({ note: "mailto:john.smith%40acme.com" }), ["John.Smith@Acme.com"]), [["annotation", 1]]);
});

test("regression pass 3: a '+' written for a space in the query of an address, and the other web addresses of a file (where a form is sent, the base of the links) are decoded too", async () => {
  // a query string writes a space as "+" (forms on the web): the name of three words is a piece of the line
  assert.deepEqual(placesOf(await docWith({ uri: "https://crm.example.test/?name=Nguyen+Van+An&id=7" }), ["Customer: Nguyen Van An"]), [["link", 1]]);
  assert.deepEqual(placesOf(await docWith({ uri: "mailto:desk@example.test?subject=JOHN+SMITH+CONTRACT" }), ["John Smith contract"]), [["link", 1]]);
  // "%2B" is a plus the writer meant: it is decoded after the "+" became a space, so it stays a plus
  assert.deepEqual(placesOf(await docWith({ uri: "https://crm.example.test/?name=Nguyen%2BVan%2BAn" }), ["Customer: Nguyen Van An"]), []);
  // the address a form is sent to (SubmitForm: a URL file specification, or a plain string) and the base of the
  // document's relative links (/URI /Base of the catalog): web addresses as well, compared decoded too
  const submit = (F) => async () => {
    const { bytes } = await makePdf([{ content: "BT /F1 12 Tf 72 700 Td (body) Tj ET", annots: [{ Type: "Annot", Subtype: "Widget", FT: "Btn", Ff: 65536, T: S("Send"), Rect: [72, 600, 160, 620], A: { S: "SubmitForm", F } }] }]);
    return load(bytes);
  };
  // (review 4, M25: where a form is sent is a place of the form, whose remedy takes the form and its buttons
  // out; round 3 listed the file specification under "attachment" and the string under "other")
  const viaSpec = await submit({ Type: "Filespec", FS: "URL", F: PDFString.of("https://forms.example.test/send?to=john.smith%40acme.com") })();
  assert.deepEqual(placesOf(viaSpec, ["John.Smith@Acme.com"]), [["form", 1]]);
  const viaString = await submit(PDFString.of("https://forms.example.test/send?to=JOHN.SMITH%40ACME.COM"))();
  assert.deepEqual(placesOf(viaString, ["John.Smith@Acme.com"]), [["form", 1]]);
  const { bytes } = await makePdf([{ content: "BT /F1 12 Tf 72 700 Td (body) Tj ET" }], { catalog: { URI: { Base: PDFString.of("https://files.example.test/john.smith%40acme.com/") } } });
  assert.deepEqual(placesOf(await load(bytes), ["John.Smith@Acme.com"]), [["other", 1]]);
  // the "+" for a space stays a rule of web addresses: a note is compared with its "+" as written
  assert.deepEqual(placesOf(await docWith({ note: "see ?name=Nguyen+Van+An" }), ["Customer: Nguyen Van An"]), []);
  // review 4 (M22.2) decided against round 3 here: a %XX sequence is decoded wherever it stands, also in the
  // name of a file on disk (round 3 pinned []); it is where the form is sent, so a place of the form (M25)
  const onDisk = await submit({ Type: "Filespec", F: PDFString.of("john.smith%40acme.com.fdf") })();
  assert.deepEqual(placesOf(onDisk, ["John.Smith@Acme.com"]), [["form", 1]]);
});

test("review 3 (M14): a percent sequence that does not decode stays as it is, and the rest of the address still decodes", async () => {
  // %FF is no UTF-8: it stays "%FF" between two dashes that decode
  assert.deepEqual(placesOf(await docWith({ uri: "https://shop.example.test/?c=Discount%2D100%FF%2D2026" }), ["Discount-100%FF-2026"]), [["link", 1]]);
  // a cut sequence (E1 BB without its last byte), a lone "%", "%G1", and an encoded surrogate: no error, nothing lost
  for (const uri of ["mailto:john.smith%40acme.com?x=%E1%BB", "mailto:john.smith%40acme.com%", "mailto:john.smith%40acme.com%G1", "mailto:john.smith%40acme.com?x=%ED%A0%80", "mailto:%E1%BB%40john.smith%40acme.com"]) {
    assert.deepEqual(placesOf(await docWith({ uri }), ["John.Smith@Acme.com"]), [["link", 1]], uri);
  }
  // a broken sequence is not read as something else: "%E1%BB" before "n" is not "ễ"
  assert.deepEqual(placesOf(await docWith({ uri: "https://crm.example.test/?name=Nguy%E1%BBn%20V%C4%83n%20An" }), ["Nguyễn Văn An"]), []);
});

test("review 3 (M14): folding makes no copy of a short common word, and the length limits count the text as removed", async () => {
  // short words in another case are no copy: below six characters nothing is looked for or counts as a part
  const doc = await docWith({ note: "CODE", title: "SECRETS OF THE BOARD" });
  assert.deepEqual(placesOf(doc, [`Secret code: ${SECRET}`, "Tel 0912", "the"]), []);
  assert.deepEqual(placesOf(await docWith({ note: "THE CODE IS 0912" }), [`Secret code: ${SECRET}`, "Tel 0912"]), []);
  // a removed "Straße" has six letters as written; "Straß" has five and is not looked for, although it has six in capitals
  assert.deepEqual(placesOf(await docWith({ note: "STRASSE" }), ["Straß"]), []);
  assert.deepEqual(placesOf(await docWith({ note: "STRASSE" }), ["Straße"]), [["annotation", 1]]);
});

test("review 3 (M14): the words of the structure tree that repeat the removed text go in any case too", async () => {
  // a tagged page: the line with id 0 is removed; the Document element's title repeats it in capitals, the
  // /Alt of the element of another line in small letters
  const { bytes } = await makePdf([{ content: "/P <</MCID 0>> BDC BT /F1 12 Tf 72 700 Td (Merger-Plan-Q4) Tj ET EMC /P <</MCID 1>> BDC BT /F1 12 Tf 72 600 Td (Other line) Tj ET EMC", extra: { StructParents: 0 } }], {
    setup: (doc, refs) => {
      const ctx = doc.context;
      const rootRef = ctx.nextRef();
      const docRef = ctx.nextRef();
      const element = (mcid, extra = {}) => ctx.register(ctx.obj({ Type: "StructElem", S: "P", P: docRef, Pg: refs.pages[0], K: mcid, ...extra }));
      const kids = [element(0), element(1, { Alt: S("about merger-plan-q4"), T: S("Other line") })];
      ctx.assign(docRef, ctx.obj({ Type: "StructElem", S: "Document", P: rootRef, K: kids, T: S("MERGER-PLAN-Q4") }));
      ctx.assign(rootRef, ctx.obj({ Type: "StructTreeRoot", K: docRef, ParentTree: { Nums: [0, kids] } }));
      doc.catalog.set(PDFName.of("StructTreeRoot"), rootRef);
    }
  });
  const doc = await load(bytes);
  assert.equal(stripStructAttributes(doc, 0, [0], { removedStrings: ["Merger-Plan-Q4"] }), 1, "the title of the ancestor, in capitals");
  assert.equal(stripStructureWords(doc, ["Merger-Plan-Q4"]), 1, "the /Alt of another element, in small letters");
  assert.equal(stripStructureWords(doc, ["Merger-Plan-Q4"]), 0);
  assert.deepEqual(findTextElsewhere(doc, ["Merger-Plan-Q4"]), [], "nothing of it is left in the tree");
  // (a title that repeats nothing stays)
  const titles = [];
  for (const [, object] of doc.context.enumerateIndirectObjects()) if (object instanceof pdfLib.PDFDict && object.has(PDFName.of("T"))) titles.push(object.lookup(PDFName.of("T")).decodeText());
  assert.deepEqual(titles, ["Other line"]);
});

test("review 3 (M14): through the engine, a line with a mixed-case e-mail address whose link keeps it in small letters, percent-encoded", needCanvas, async () => {
  const { bytes } = await makePdf([{
    content: "BT /F1 14 Tf 72 700 Td (Contact: John.Smith@Acme.com) Tj ET BT /F1 14 Tf 72 660 Td (This line stays) Tj ET",
    // (the link sits on the line that stays: a link under the mark goes with it)
    annots: [{ Type: "Annot", Subtype: "Link", Rect: [72, 655, 200, 672], Border: [0, 0, 0], A: { S: "URI", URI: PDFString.of("mailto:john.smith%40acme.com") } }]
  }]);
  const line = await boxOf(bytes, "Contact: John.Smith@Acme.com", { pad: 1 });
  const { report } = await redactPdf(bytes, [{ pageIndex: 0, rect: line, mode: "redact" }], redactEnv());
  assert.equal(report.pages[0].path, "precise");
  assert.deepEqual(where(report.warnings), [["link", 1, [1]]]);
  assert.deepEqual(report.warnings.find((warning) => warning.code === "REDACT_TEXT_ELSEWHERE").samples, ["John.Smith@Acme.com"]);
  assert.ok(!JSON.stringify(report).toLowerCase().includes("smith"), "the report never carries the text");
});

test("pieces do not make unrelated text a copy: plain words, short numbers and other codes are not reported", async () => {
  const { bytes } = await makePdf([{ content: "BT /F1 12 Tf 72 700 Td (body) Tj ET", annots: [{ Type: "Annot", Subtype: "Text", Rect: [300, 300, 320, 320], Contents: S("Secret ZEBRA-7731-QUOKKB code 0912") }] }], {
    setup: (doc) => {
      doc.setTitle("Secrets of the board");
      doc.setSubject("code 7731");
    }
  });
  const doc = await load(bytes);
  assert.deepEqual(findTextElsewhere(doc, [`Secret code: ${SECRET}`, "Tel 0912"]), []);
  // (a string that lies inside a removed run, with six characters or more, counts as before: a title "Secret code")
  doc.setTitle("Secret code");
  assert.deepEqual(findTextElsewhere(doc, [`Secret code: ${SECRET}`]).map((row) => [row.where, row.count]), [["metadata", 1]]);
});

// ---------------------------------------------------------------- review 4 (M22 to M25)
// Copies that round 3 still missed: written without accents ("Nguyễn Văn An" on the page, "nguyenvanan@..." in
// a link, "Nguyen Van An" as the author), in full-width characters, with another dash, with invisible
// characters inside; percent-encoded more than once or outside a link; inside markup (rich text, XFA, XMP)
// with tags or character entities. And a false alarm: the NAME of a form field that equals a label word of the
// removed line. And where a form is sent belongs to the form.
const fullWidth = (text) => [...text].map((c) => (c >= "!" && c <= "~" ? ch(c.charCodeAt(0) + 0xfee0) : c)).join("");
/** A one-page document with the given annotations (dictionaries of the library) and a last touch. */
async function docOf({ annots = [], setup } = {}) {
  const { bytes } = await makePdf([{ content: "BT /F1 12 Tf 72 700 Td (body) Tj ET", annots }], { setup });
  return load(bytes);
}
const note = (contents, extra = {}) => ({ Type: "Annot", Subtype: "Text", Rect: [450, 100, 470, 120], Contents: S(contents), ...extra });

test("review 4 (M22.1): accents, widths and dashes do not matter: the attacker's missed copies are found", async () => {
  assert.deepEqual(placesOf(await docWith({ note: "ΟΔΥΣΣΕΑΣ ΕΛΥΤΗΣ" }), ["Οδυσσέας Ελύτης"]), [["annotation", 1]], "Greek capitals drop the tonos");
  assert.deepEqual(placesOf(await docWith({ note: "HELENE DUBOIS-LEFEVRE" }), ["Hélène Dubois-Lefèvre"]), [["annotation", 1]], "French capitals without accents");
  assert.deepEqual(placesOf(await docWith({ note: fullWidth("JOHN.SMITH@ACME.COM") }), ["John.Smith@Acme.com"]), [["annotation", 1]], "full-width letters");
  assert.deepEqual(placesOf(await docWith({ note: `ACCT-${fullWidth("12345678")}` }), ["ACCT-12345678"]), [["annotation", 1]], "full-width digits");
  assert.deepEqual(placesOf(await docWith({ note: "Ref: John.Smith@Acme.com" }), [fullWidth("JOHN.SMITH@ACME.COM")]), [["annotation", 1]], "and back");
  // every dash is "-": en dash, em dash, the minus sign, the non-breaking hyphen, the full-width hyphen-minus
  for (const dash of [0x2013, 0x2014, 0x2212, 0x2011, 0x2010, 0xff0d]) {
    assert.deepEqual(placesOf(await docWith({ note: `account ACCT${ch(dash)}12345678` }), ["ACCT-12345678"]), [["annotation", 1]], dash.toString(16));
    assert.deepEqual(placesOf(await docWith({ note: "account ACCT-12345678" }), [`ACCT${ch(dash)}12345678`]), [["annotation", 1]], `back ${dash.toString(16)}`);
  }
  // the soft hyphen and the zero-width characters are ignored like white space, on either side
  for (const hidden of [0xad, 0x200b, 0x200c, 0x200d, 0x2060, 0xfeff]) {
    assert.deepEqual(placesOf(await docWith({ note: `Nguy${ch(hidden)}ễn Văn An` }), ["Nguyễn Văn An"]), [["annotation", 1]], hidden.toString(16));
    assert.deepEqual(placesOf(await docWith({ note: "ZEBRA-7731-QUOKKA" }), [`ZEBRA-77${ch(hidden)}31-QUOKKA`]), [["annotation", 1]], `back ${hidden.toString(16)}`);
  }
});

test("review 4 (M22.1): a Vietnamese name with accents on the page is found without them, as the author, in an e-mail address, in a file name; đ is d", async () => {
  const name = "Nguyễn Văn An";
  const line = `Người đại diện: ${name}`;
  assert.deepEqual(placesOf(await docOf({ setup: (doc) => doc.setAuthor("Nguyen Van An") }), [line]), [["metadata", 1]], "the author");
  const mail = await docWith({ uri: "mailto:nguyenvanan@example.vn" });
  assert.deepEqual(placesOf(mail, [line]), [["link", 1]], "an e-mail address");
  assert.deepEqual(samplesOf(mail, [line], "link"), [name], "the sample is the name as it was removed");
  const attached = await docOf({ annots: [{ Type: "Annot", Subtype: "FileAttachment", Rect: [300, 300, 320, 320], FS: { Type: "Filespec", F: PDFString.of("NguyenVanAn.pdf"), UF: S("HopDong_NguyenVanAn.pdf") } }] });
  assert.deepEqual(placesOf(attached, [line]), [["attachment", 2]], "file names");
  // the stroke of đ / Đ is no accent: the letter does not decompose, and is read as d
  for (const [removed, copy] of [["Đỗ Đức Dũng", "Do Duc Dung"], ["Đỗ Đức Dũng", "do duc dung"], ["đỗ đức dũng", "DO DUC DUNG"], ["Do Duc Dung", "ĐỖ ĐỨC DŨNG"]]) {
    assert.deepEqual(placesOf(await docWith({ note: `Ký bởi ${copy}` }), [removed]), [["annotation", 1]], `${removed} / ${copy}`);
  }
  // (a name of three words with ten letters or more is a piece of the line: "Đặng Đức Dũng" in an address)
  assert.deepEqual(placesOf(await docWith({ uri: "mailto:dangducdung@example.vn" }), ["Liên hệ: Đặng Đức Dũng"]), [["link", 1]]);
});

test("review 4 (M22.1): the stronger fold makes no copy of short common words: the length limits count the text as written", async () => {
  // runs below six characters as written are not looked for, whatever the fold makes of them
  assert.deepEqual(placesOf(await docWith({ note: "HA NOI CAPITAL", title: "LE VAN TAM" }), ["Hà Nội", "Lê Văn", "Café"]), []);
  assert.deepEqual(placesOf(await docWith({ note: "OFFICE1 code" }), [`O${ch(0xfb03)}ce1`]), [], "five characters as written, seven folded");
  assert.deepEqual(placesOf(await docWith({ note: "ABC12 here" }), [fullWidth("ABC12")]), [], "full-width: five characters");
  // the invisible characters are not counted either: five letters with a zero-width space between them
  assert.deepEqual(placesOf(await docWith({ note: "ABCDE here" }), [`AB${ch(0x200b)}CDE`]), []);
  // and the pieces keep their rules: a word below six letters of a removed line is no copy, with or without accents
  assert.deepEqual(placesOf(await docWith({ note: "Ha Noi", title: "HÀ NỘI" }), ["Địa chỉ: 12 Hàng Bài, Hà Nội"]), []);
});

test("review 4 (M22.2): percent sequences are decoded up to three times, wherever the string stands", async () => {
  // a link inside a tracking link, and a safe-links wrapper: encoded twice
  assert.deepEqual(placesOf(await docWith({ uri: "https://t.example/r?u=mailto%3Ajohn.smith%2540acme.com" }), ["John.Smith@Acme.com"]), [["link", 1]]);
  const safe = await docWith({ uri: "https://safe.example/?url=https%3A%2F%2Fcrm.example%2F%3Fn%3DNguy%25E1%25BB%2585n%2520V%25C4%2583n%2520An" });
  assert.deepEqual(placesOf(safe, ["Khách hàng: Nguyễn Văn An"]), [["link", 1]]);
  assert.deepEqual(samplesOf(safe, ["Khách hàng: Nguyễn Văn An"], "link"), ["Nguyễn Văn An"]);
  assert.deepEqual(placesOf(await docWith({ uri: "https://t.example/r?u=mailto%3Ajohn.smith%252540acme.com" }), ["John.Smith@Acme.com"]), [["link", 1]], "three times");
  // outside a link: a URI action without /S, a script, a note, the title
  const action = (A) => docOf({ annots: [{ Type: "Annot", Subtype: "Link", Rect: [0, 0, 100, 20], A }] });
  // (check round 4-1 moved a URI action without /S on a link annotation to the links: see its test below)
  assert.deepEqual(placesOf(await action({ URI: PDFString.of("mailto:john.smith%40acme.com") }), ["John.Smith@Acme.com"]), [["link", 1]]);
  assert.deepEqual(placesOf(await action({ S: "JavaScript", JS: PDFString.of("app.launchURL('mailto:john.smith%40acme.com');") }), ["John.Smith@Acme.com"]), [["other", 1]]);
  assert.deepEqual(placesOf(await docWith({ title: "Report for john.smith%2540acme.com" }), ["John.Smith@Acme.com"]), [["metadata", 1]]);
  // a script held as a stream
  const script = await docOf({
    annots: [(ctx) => ctx.register(ctx.obj({ Type: "Annot", Subtype: "Link", Rect: [0, 0, 100, 20], A: { S: "JavaScript", JS: ctx.register(ctx.stream(new TextEncoder().encode("app.launchURL('mailto:john.smith%40acme.com');"))) } }))]
  });
  assert.deepEqual(placesOf(script, ["John.Smith@Acme.com"]), [["other", 1]]);
  // what does not decode to the text is still no copy (a %2B is a plus, a broken sequence stays written)
  assert.deepEqual(placesOf(await docWith({ note: "Nguyen%2BVan%2BAn" }), ["Customer: Nguyen Van An"]), []);
});

test("review 4 (M22.3): rich text, XFA and XMP are also compared without their markup: tags removed, character entities decoded", async () => {
  const freeText = (rc) => docOf({ annots: [{ Type: "Annot", Subtype: "FreeText", Rect: [0, 0, 200, 40], DA: PDFString.of("/Helv 12 Tf 0 g"), RC: S(rc) }] });
  const body = (inner) => `<?xml version="1.0"?><body xmlns="http://www.w3.org/1999/xhtml"><p>${inner}</p></body>`;
  for (const inner of ["Nguy&#7877;n V&#259;n An", "Nguy&#x1EC5;n V&#x103;n An", "<span style=\"font-weight:bold\">Nguyễn</span> Văn An", "Nguy<b>ễ</b>n&nbsp;Văn&#160;An"]) {
    assert.deepEqual(placesOf(await freeText(body(inner)), ["Nguyễn Văn An"]), [["annotation", 1]], inner);
  }
  assert.deepEqual(placesOf(await freeText("<body><p>Ref A&amp;B-7731-QK</p></body>"), ["Ref A&B-7731-QK"]), [["annotation", 1]]);
  assert.deepEqual(placesOf(await freeText("<body><p>&lt;ZEBRA&gt;-7731-&quot;QUOKKA&apos;</p></body>"), ["<ZEBRA>-7731-\"QUOKKA'"]), [["annotation", 1]]);
  // an XFA packet and an XMP packet (streams) with the name in character entities
  const stream = (text, dict) => (ctx) => ctx.register(ctx.stream(new TextEncoder().encode(text), dict));
  const xfa = await docOf({
    setup: (doc) => doc.catalog.set(PDFName.of("AcroForm"), doc.context.obj({ Fields: [], XFA: stream("<xdp:xdp><form><field name=\"signer\"><value><text>Nguy&#7877;n V&#259;n An</text></value></field></form></xdp:xdp>")(doc.context) }))
  });
  assert.deepEqual(placesOf(xfa, ["Nguyễn Văn An"]), [["form", 1]]);
  const xmp = await docOf({
    setup: (doc) => doc.catalog.set(PDFName.of("Metadata"), stream("<x:xmpmeta xmlns:x=\"adobe:ns:meta/\"><rdf:RDF><rdf:Description><dc:creator><rdf:Seq><rdf:li>Nguy&#x1EC5;n V&#x103;n An</rdf:li></rdf:Seq></dc:creator></rdf:Description></rdf:RDF></x:xmpmeta>", { Type: "Metadata", Subtype: "XML" })(doc.context))
  });
  assert.deepEqual(placesOf(xmp, ["Nguyễn Văn An"]), [["metadata", 1]]);
  // the text of a CDATA section is text
  const cdata = await docOf({ setup: (doc) => doc.catalog.set(PDFName.of("AcroForm"), doc.context.obj({ Fields: [], XFA: stream("<value><text><![CDATA[Nguy<>ễn Văn An]]></text></value>")(doc.context) })) });
  assert.deepEqual(placesOf(cdata, ["Nguy<>ễn Văn An"]), [["form", 1]]);
});

test("review 4 (M23): the name, tooltip and mapping name of a form field count only when they CONTAIN removed text, never as a part of a removed line", async () => {
  const widget = (entries) => ({ Type: "Annot", Subtype: "Widget", FT: "Tx", Rect: [72, 600, 292, 624], DA: PDFString.of("/Helv 12 Tf 0 g"), ...entries });
  // the labels of the corpus forms: the names equal a label word of the line the mark took
  const labelled = await docOf({
    annots: [
      widget({ T: S("fullName"), TU: S("Full name"), TM: S("full_name") }),
      widget({ T: S("contract"), TU: S("Contract") }),
      widget({ T: S("country") }),
      widget({ T: S("female"), FT: "Btn" })
    ]
  });
  assert.deepEqual(placesOf(labelled, ["Full name: Nguyễn Văn An", "Contract: HD-2026-0042", "Country: Việt Nam", "Sex: male / female"]), []);
  // (a label of two words with ten letters is itself a PIECE of the line, "Contract no": a name that contains
  // it, "contractNo", still counts, by the rule of M23 as decided)
  assert.deepEqual(placesOf(await docOf({ annots: [widget({ T: S("contractNo") })] }), ["Contract no.: HD-2026-0042"]), [["form", 1]]);
  // a field whose NAME contains the removed name (accents and case do not matter) still counts
  assert.deepEqual(placesOf(await docOf({ annots: [widget({ T: S("signer.NguyenVanAn") })] }), ["Full name: Nguyễn Văn An"]), [["form", 1]]);
  assert.deepEqual(placesOf(await docOf({ annots: [widget({ T: S("x"), TU: S("Signature of NGUYỄN VĂN AN") })] }), ["Full name: Nguyễn Văn An"]), [["form", 1]]);
  // a field whose VALUE is a part of the removed line still counts (both directions for values)
  assert.deepEqual(placesOf(await docOf({ annots: [widget({ T: S("ref"), V: S("no: HD-2026") })] }), ["Contract no: HD-2026-0042"]), [["form", 1]]);
  assert.deepEqual(placesOf(await docOf({ annots: [widget({ T: S("ref"), DV: S("no: HD-2026") })] }), ["Contract no: HD-2026-0042"]), [["form", 1]]);
  // (the author of a comment is no field name: a part of the line counts there as before)
  assert.deepEqual(placesOf(await docWith({ note: undefined, uri: undefined, title: undefined }), ["Full name: Nguyễn Văn An"]), []);
  assert.deepEqual(placesOf(await docOf({ annots: [note("hello", { T: S("Full name") })] }), ["Full name: Nguyễn Văn An"]), [["annotation", 1]]);
});

test("review 4 (M25): the address a form is sent to is a place of the form, wherever the action hangs", async () => {
  const submitOn = (annot) => docOf({ annots: [annot] });
  const action = { S: "SubmitForm", F: { Type: "Filespec", FS: "URL", F: PDFString.of("https://forms.example.test/send?to=john.smith%40acme.com") } };
  assert.deepEqual(placesOf(await submitOn({ Type: "Annot", Subtype: "Widget", FT: "Btn", Ff: 65536, T: S("Send"), Rect: [72, 600, 160, 620], AA: { U: action } }), ["John.Smith@Acme.com"]), [["form", 1]], "in the additional actions of a button");
  // (on a LINK annotation the address is a place of the link since round 5, M31.2: see the test below; this row
  // said "form" in round 4)
  assert.deepEqual(placesOf(await submitOn({ Type: "Annot", Subtype: "Link", Rect: [72, 600, 160, 620], A: { S: "SubmitForm", F: PDFString.of("mailto:john.smith@acme.com") } }), ["John.Smith@Acme.com"]), [["link", 1]], "on a link");
  // a file specification that is no address a form is sent to stays an attachment
  assert.deepEqual(placesOf(await submitOn({ Type: "Annot", Subtype: "FileAttachment", Rect: [300, 300, 320, 320], FS: { Type: "Filespec", F: PDFString.of("john.smith@acme.com.txt") } }), ["John.Smith@Acme.com"]), [["attachment", 1]]);
});

test("round 5 (M31.2): a SubmitForm action on a LINK annotation is a place of the link on its page; on a button or the document it stays a place of the form", async () => {
  const SEND = "https://forms.example.test/send?to=john.smith%40acme.com";
  const rows = (doc) => findTextElsewhere(doc, ["John.Smith@Acme.com"]).map((row) => [row.where, row.count, row.pageNumbers]);
  const link = (A, extra = {}) => ({ Type: "Annot", Subtype: "Link", Rect: [72, 600, 160, 620], Border: [0, 0, 0], A, ...extra });
  const spec = () => ({ Type: "Filespec", FS: "URL", F: PDFString.of(SEND) });
  const twoPages = async (annots) => load((await makePdf([{ content: "BT /F1 12 Tf 72 700 Td (one) Tj ET" }, { content: "BT /F1 12 Tf 72 700 Td (two) Tj ET", annots }])).bytes);
  // the address as a string, as a URL file specification, in the additional actions: the page of the link (2)
  assert.deepEqual(rows(await twoPages([link({ S: "SubmitForm", F: PDFString.of("mailto:john.smith@acme.com") })])), [["link", 1, [2]]]);
  assert.deepEqual(rows(await twoPages([link({ S: "SubmitForm", F: spec() })])), [["link", 1, [2]]], "a file specification takes the page of its link");
  assert.deepEqual(rows(await twoPages([link({ S: "URI", URI: PDFString.of("https://example.test/") }, { AA: { U: { S: "SubmitForm", F: spec() } } })])), [["link", 1, [2]]]);
  // the controls: on a button, and as the action the document opens with, it is a place of the form
  assert.deepEqual(rows(await twoPages([{ Type: "Annot", Subtype: "Widget", FT: "Btn", Ff: 65536, T: S("Send"), Rect: [72, 600, 160, 620], A: { S: "SubmitForm", F: spec() } }])), [["form", 1, []]]);
  const opening = await makePdf([{ content: "BT /F1 12 Tf 72 700 Td (one) Tj ET" }], { setup: (doc) => doc.catalog.set(PDFName.of("OpenAction"), doc.context.obj({ S: "SubmitForm", F: PDFString.of(SEND) })) });
  assert.deepEqual(rows(await load(opening.bytes)), [["form", 1, []]]);
  // one file specification named by a button AND by a link: leaving the form out would leave the link, so it
  // is a place of the link (whichever object the walk meets first)
  for (const order of [["button", "link"], ["link", "button"]]) {
    const shared = await makePdf([{ content: "BT /F1 12 Tf 72 700 Td (one) Tj ET" }], {
      setup: (doc) => {
        const ctx = doc.context;
        const fileSpec = ctx.register(ctx.obj(spec()));
        const made = {
          button: () => ctx.register(ctx.obj({ Type: "Annot", Subtype: "Widget", FT: "Btn", Ff: 65536, T: S("Send"), Rect: [72, 560, 160, 580], A: { S: "SubmitForm", F: fileSpec } })),
          link: () => ctx.register(ctx.obj(link({ S: "SubmitForm", F: fileSpec })))
        };
        doc.getPages()[0].node.set(PDFName.of("Annots"), ctx.obj(order.map((kind) => made[kind]())));
      }
    });
    assert.deepEqual(rows(await load(shared.bytes)), [["link", 1, [1]]], order.join(" then "));
  }
});

test("round 5 (M31.2) through the pipeline: the link that sends the form is offered with its page, and converting that page takes the address out", needCanvas, async () => {
  const SEND = "https://forms.example.test/send?to=john.smith%40acme.com";
  const { bytes } = await makePdf([
    { content: "BT /F1 14 Tf 72 700 Td (Contact: John.Smith@Acme.com) Tj ET" },
    { content: "BT /F1 12 Tf 72 700 Td (Send the form) Tj ET", annots: [{ Type: "Annot", Subtype: "Link", Rect: [72, 695, 220, 712], Border: [0, 0, 0], A: { S: "SubmitForm", F: { Type: "Filespec", FS: "URL", F: PDFString.of(SEND) } } }] }
  ]);
  const line = await boxOf(bytes, "Contact: John.Smith@Acme.com", { pad: 1 });
  const job = makeJob({ sources: [sourceOf("s", bytes, 2)], pages: [{ source: "s", index: 0, rotate: 0 }, { source: "s", index: 1, rotate: 0 }], marks: [{ pageIndex: 0, rect: line, mode: "redact", color: "#000000", objectId: "m" }] });
  const first = await buildOutput(job, pipelineEnv(), fixedOptions());
  assert.deepEqual(first.report.redaction.elsewhere.map((row) => [row.where, row.count, row.pageIndexes]), [["link", 1, [1]]], "round 4 said form, without a page");
  // the remedy of the links (the page becomes a picture) removes it; leaving the forms out would not have
  const kept = await buildOutput(job, pipelineEnv(), fixedOptions({ keepForms: false }));
  assert.deepEqual(kept.report.redaction.elsewhere.map((row) => row.where), ["link"]);
  const converted = await buildOutput(job, pipelineEnv(), fixedOptions({ rasterPages: [1] }));
  assert.deepEqual(converted.report.redaction.elsewhere, []);
  assert.deepEqual(findTextElsewhere(await load(converted.bytes), ["John.Smith@Acme.com"]), []);
});

test("check round 4-1: letters that do not decompose (the eth for Đ, Ø, Ł, Æ, Œ, Ħ), a link action without /S, a '+' of a query that appears only after decoding", async () => {
  // converted Vietnamese text writes the eth (U+00D0 / U+00F0) where Đ / đ belong; names of other languages lose
  // their stroke or ligature in an address or a file name
  const cases = [
    [`${ch(0xd0)}ỗ ${ch(0xd0)}ức Dũng`, "Ký bởi Do Duc Dung"],
    ["Đỗ Đức Dũng", `Ký bởi ${ch(0xd0)}Ỗ ${ch(0xd0)}ỨC DŨNG`],
    [`${ch(0xf0)}ỗ ${ch(0xf0)}ức dũng`, "Ký bởi DO DUC DUNG"],
    [`S${ch(0xf8)}ren Kierkegaard`, "soren.kierkegaard@example.dk"],
    [`${ch(0x141)}ukasz Wi${ch(0x15b)}niewski`, "lukasz wisniewski"],
    [`${ch(0xc6)}thelred Marchand`, "AETHELRED MARCHAND"],
    [`${ch(0x152)}uvre Collective`, "oeuvre collective"],
    [`${ch(0x126)}amrun Spiteri`, "hamrun spiteri"]
  ];
  for (const [removed, copy] of cases) assert.deepEqual(placesOf(await docWith({ note: copy }), [removed]), [["annotation", 1]], `${removed} / ${copy}`);
  // and back: the copy keeps the letter, the removed text does not
  assert.deepEqual(placesOf(await docWith({ note: `S${ch(0xd8)}REN KIERKEGAARD` }), ["Soren Kierkegaard"]), [["annotation", 1]]);
  // the length limits still count the text as written: "Æble" is four characters, five folded
  assert.deepEqual(placesOf(await docWith({ note: "AEBLE here" }), [`${ch(0xc6)}ble`]), []);
  // a URI action that names no /S on a link annotation is a place of the links (its page can be converted),
  // not of the "other" parts that the editor cannot clean
  const noS = await docOf({ annots: [{ Type: "Annot", Subtype: "Link", Rect: [72, 695, 220, 712], Border: [0, 0, 0], A: { URI: PDFString.of("mailto:john.smith%40acme.com") } }] });
  assert.deepEqual(placesOf(noS, ["John.Smith@Acme.com"]), [["link", 1]]);
  // a tracking link that wraps an address whose query writes spaces as "+": the "+" only appears after decoding
  const wrapped = await docWith({ uri: "https://t.example/r?u=https%3A%2F%2Fcrm.example%2F%3Fname%3DNguyen%2BVan%2BAn" });
  assert.deepEqual(placesOf(wrapped, ["Customer: Nguyen Van An"]), [["link", 1]]);
  assert.deepEqual(samplesOf(wrapped, ["Customer: Nguyen Van An"], "link"), ["Nguyen Van An"]);
  // ... encoded twice too; and a note is still not a web address: its "+" stays a plus
  assert.deepEqual(placesOf(await docWith({ uri: "https://t.example/r?u=https%253A%252F%252Fcrm.example%252F%253Fname%253DNguyen%252BVan%252BAn" }), ["Customer: Nguyen Van An"]), [["link", 1]]);
  assert.deepEqual(placesOf(await docWith({ note: "see ?u=x%3Fname%3DNguyen%2BVan%2BAn" }), ["Customer: Nguyen Van An"]), []);
});

test("regression pass 4: a removed run that folds to nothing (combining marks only) is no needle, and finds nothing", async () => {
  // six combining marks: six characters as written, nothing once the accents are folded away. The empty needle
  // used to sit at the start of every string, so every document property was reported as a copy.
  const marks = ch(0x301, 0x300, 0x303, 0x309, 0x323, 0x302);
  const doc = await docWith({ note: "Quarterly report", title: "Quarterly report" });
  doc.setAuthor("Finance team");
  doc.setKeywords(["budget", "planning"]);
  assert.deepEqual(placesOf(doc, [marks]), []);
  assert.deepEqual(placesOf(doc, [`${marks}${marks}`, ch(0x301, 0x300)]), [], "longer, and as a short structure word too");
  // a run that folds to one or two letters looks for nothing either; a real copy beside it is still found
  assert.deepEqual(placesOf(doc, [`A${marks}`]), []);
  assert.deepEqual(placesOf(doc, [marks, "Quarterly report"]), [["annotation", 1], ["metadata", 1]]);
});
