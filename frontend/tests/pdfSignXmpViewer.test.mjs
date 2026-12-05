// engine/sign/xmpStatements.js: THE READING OF A PACKET THAT EVERY VIEWER SHARES is a claim about viewers, so it is
// checked against a viewer (fix round 5b; review 5 "a CDATA section or a no-break space before the root element",
// attack 5b "dc:creator is an array for pdf.js").
//
// Round 5 (NOTES M26) says "housekeeping" only between two PLAIN packets that say the same: packets every reader
// reads. What "plain" promised rested on a model of two readers, and the model was approximate on both sides:
//   - pdf.js (the viewer of Firefox and of this editor) takes the FIRST NODE of the packet for its document element,
//     and a node is an element, a CDATA section (also an empty one) or text that is more than the four white-space
//     characters of XML; it reads dc:creator and dc:subject as the rdf:li items of their FIRST child node; it stops
//     reading a start tag at an attribute that begins with "?"; and it rewrites text written as octal UTF-16 before
//     it parses. The strict reader took Unicode spaces for layout, a CDATA section outside the element for nothing,
//     and every property for its text: the same statements, another title in the viewer;
//   - a reader that parses XML by the book reads NOTHING from a packet that is not well formed, and the strict
//     reader was laxer than XML: a second root element, an attribute whose prefix nobody declared (on an element whose
//     attributes are no statements), a comment with "--" in it, a control character.
// So the test asks pdf.js itself: packets that have the same statements must show pdf.js the same title, authors,
// keywords and description, and what the statements say a prefix-keyed viewer reads must be what pdf.js reads.
// The other direction has the same weight: what honest writers produce stays plain, and stays housekeeping.
import test from "node:test";
import assert from "node:assert/strict";
import { inspectSignatures, loadPkcs12, signPdf } from "../src/pages/pdfEditor/engine/sign/index.js";
import { readPlainXmpStatements, sameXmpStatements } from "../src/pages/pdfEditor/engine/sign/xmpStatements.js";
import { describeCode } from "../src/pages/pdfEditor/messages.js";
import { bannerOf, describeIntegrity, integrityOf, levelOf, summarize } from "../src/pages/pdfEditor/signing/verdict.js";
import { closePdf, openPdf, pdfLib } from "./helpers/pdfTestKit.mjs";
import { CERTS, P12, PASSWORD } from "./helpers/pdfSignFixtures.mjs";
import { appendDocumentTimestamp, appendRevision, makeSignablePdf, makeTestCertificate, xmpPacket } from "./helpers/pdfSignKit.mjs";

const { PDFDocument, PDFName, PDFString } = pdfLib;
const SIGNED_AT = new Date("2026-11-16T01:00:00Z");
const NOW = new Date("2026-11-16T03:00:00Z");
const PROPERTIES_CHANGED = "The document properties were changed after this signature, and no signature covers that change.";
const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const DC = "http://purl.org/dc/elements/1.1/";
const NAMES = ["dc:title", "dc:creator", "dc:subject", "dc:description"];
const utf8 = (text) => new Uint8Array(Buffer.from(text, "utf8"));
const char = (code) => String.fromCharCode(code);
const BACKSLASH = char(0x5c);
/** Text as an old writer put it into a packet: UTF-16BE, every byte as an octal escape, behind the mark. */
const octal = (text) => `${BACKSLASH}376${BACKSLASH}377${[...text].map((letter) => `${BACKSLASH}000${BACKSLASH}${letter.charCodeAt(0).toString(8).padStart(3, "0")}`).join("")}`;

const made = {};
test.before(async () => {
  made.signer = await loadPkcs12(P12.aes256.bytes, PASSWORD);
  made.pdf = await makeSignablePdf({ objectStreams: false });
  const mallory = makeTestCertificate({ commonName: "Mallory TSA", extendedKeyUsage: ["1.3.6.1.5.5.7.3.8"] });
  made.tsa = { certificate: mallory.certificate, privateKeyPkcs8: mallory.privateKeyPkcs8 };
});

// ---- packets --------------------------------------------------------------------------------------------------
const TITLE = "<dc:title><rdf:Alt><rdf:li xml:lang=\"x-default\">PAID 12000 USD</rdf:li></rdf:Alt></dc:title>";
const CREATOR = "<dc:creator><rdf:Seq><rdf:li>Alice Signer</rdf:li></rdf:Seq></dc:creator>";
/**
 * A packet: the xpacket instruction, x:xmpmeta, rdf:RDF, one rdf:Description with `inner`.
 *   front    text between the instruction and x:xmpmeta
 *   rdf      attributes of rdf:RDF (after its namespace)
 *   wrapper  attributes of x:xmpmeta
 *   inside   text between x:xmpmeta and rdf:RDF
 *   behind   text behind the end tag of x:xmpmeta
 */
const packet = (inner = `${TITLE}${CREATOR}`, { front = "\n", rdf = "", wrapper = "", inside = "\n", behind = "\n", description = "" } = {}) => [
  `<?xpacket begin="${char(0xfeff)}" id="W5M0MpCehiHzreSzNTczkc9d"?>`,
  front,
  `<x:xmpmeta xmlns:x="adobe:ns:meta/"${wrapper}>`,
  inside,
  `<rdf:RDF xmlns:rdf="${RDF}"${rdf}>`,
  `<rdf:Description rdf:about="" xmlns:dc="${DC}" xmlns:pdf="http://ns.adobe.com/pdf/1.3/"${description}>${inner}</rdf:Description>`,
  "</rdf:RDF></x:xmpmeta>",
  behind,
  "<?xpacket end=\"w\"?>"
].join("");
const BASE = packet();
/** Packets around one title and one author: what the two readers may read differently. (name -> text) */
const BATTERY = {
  "the packet as writers produce it": BASE,
  "the same with other layout": packet(`\n  ${TITLE}\n  ${CREATOR}\n`, { front: "\n\n", inside: "\n  ", behind: `\n${" ".repeat(200)}\n` }),
  // ---- what stands outside the element (review 5, C5 / C5b / C5c)
  "a blank CDATA section in front of x:xmpmeta": packet(undefined, { front: "<![CDATA[ ]]>" }),
  "an empty CDATA section in front of x:xmpmeta": packet(undefined, { front: "<![CDATA[]]>" }),
  "a CDATA section with text in front of x:xmpmeta": packet(undefined, { front: "<![CDATA[x]]>" }),
  "a CDATA section behind x:xmpmeta": packet(undefined, { behind: "<![CDATA[]]>" }),
  "a no-break space in front of x:xmpmeta": packet(undefined, { front: char(0xa0) }),
  "a zero-width no-break space in front of x:xmpmeta": packet(undefined, { front: char(0xfeff) }),
  "a line separator in front of x:xmpmeta": packet(undefined, { front: char(0x2028) }),
  "an ideographic space in front of x:xmpmeta": packet(undefined, { front: char(0x3000) }),
  "a form feed in front of x:xmpmeta": packet(undefined, { front: char(0x0c) }),
  "a no-break space behind x:xmpmeta": packet(undefined, { behind: char(0xa0) }),
  "an empty x:xmpmeta element in front": packet(undefined, { front: "<x:xmpmeta xmlns:x=\"adobe:ns:meta/\"/>" }),
  "a second root element behind, with another title": packet(undefined, { behind: `<rdf:RDF xmlns:rdf="${RDF}"><rdf:Description rdf:about="" xmlns:dc="${DC}"><dc:rights>none</dc:rights></rdf:Description></rdf:RDF>` }),
  // ---- text a viewer keeps as a node inside the packet
  "a no-break space between x:xmpmeta and rdf:RDF": packet(undefined, { inside: char(0xa0) }),
  "an empty CDATA section between x:xmpmeta and rdf:RDF": packet(undefined, { inside: "<![CDATA[]]>" }),
  "a no-break space between the two properties": packet(`${TITLE}${char(0xa0)}${CREATOR}`),
  // ---- a start tag the viewer does not read
  "an attribute of rdf:RDF that begins with a question mark": packet(undefined, { rdf: " ?x=\"1\"" }),
  "an attribute of the list of authors that begins with a question mark": packet(`${TITLE}<dc:creator><rdf:Seq ?x="1"><rdf:li>Alice Signer</rdf:li></rdf:Seq></dc:creator>`),
  "an attribute of the description that begins with a question mark": packet(undefined, { description: " ?x=\"1\"" }),
  "two attributes with nothing between them": packet(undefined, { rdf: " a=\"1\"b=\"2\"" }),
  // ---- XML by the book
  "an attribute of rdf:RDF whose prefix nobody declared": packet(undefined, { rdf: " zz:a=\"1\"" }),
  "an element whose prefix nobody declared, inside a history of saves": packet(`${TITLE}${CREATOR}<xmpMM:History xmlns:xmpMM="http://ns.adobe.com/xap/1.0/mm/"><zz:x/></xmpMM:History>`),
  "a comment with two hyphens in it": packet(undefined, { front: "<!-- a -- b -->" }),
  "a control character in a comment": packet(undefined, { front: `<!-- ${char(1)} -->` }),
  "an XML declaration behind the xpacket instruction": packet(undefined, { front: "<?xml version=\"1.0\"?>" }),
  "the end of a CDATA section in the text of the producer": packet(`${TITLE}${CREATOR}<pdf:Producer>a ]]&gt; b ]]> c</pdf:Producer>`),
  "a reference to a control character in the text of the producer": packet(`${TITLE}${CREATOR}<pdf:Producer>a&#1;b</pdf:Producer>`),
  // ---- text written as octal UTF-16, which the viewer rewrites before it parses (old Ghostscript)
  "an octal UTF-16 title": packet(`<dc:title><rdf:Alt><rdf:li xml:lang="x-default">${octal("PAID 12000 USD")}</rdf:li></rdf:Alt></dc:title>${CREATOR}`),
  "an octal UTF-16 title behind a space": packet(`<dc:title><rdf:Alt><rdf:li xml:lang="x-default"> ${octal("PAID 12000 USD")}</rdf:li></rdf:Alt></dc:title>${CREATOR}`),
  "octal UTF-16 in a comment, which the rewriting turns into text without an end": packet(undefined, { front: `<!-- >${octal("x")} -->` }),
  "octal UTF-16 in a comment in the other packet layout": packet(`\n  ${TITLE}\n  ${CREATOR}\n`, { front: `<!-- >${octal("x")} -->`, inside: "\n  " }),
  "octal UTF-16 in the producer (bookkeeping)": packet(`${TITLE}${CREATOR}<pdf:Producer>${octal("Old writer")}</pdf:Producer>`),
  // ---- the authors and the keywords are lists for the viewer (attack 5b)
  "the author as text, without a list": packet(`${TITLE}<dc:creator>Alice Signer</dc:creator>`),
  "the author in a bag": packet(`${TITLE}<dc:creator><rdf:Bag><rdf:li>Alice Signer</rdf:li></rdf:Bag></dc:creator>`),
  "the author in a list of alternatives": packet(`${TITLE}<dc:creator><rdf:Alt><rdf:li>Alice Signer</rdf:li></rdf:Alt></dc:creator>`),
  "the author in a list behind a no-break space": packet(`${TITLE}<dc:creator>${char(0xa0)}<rdf:Seq><rdf:li>Alice Signer</rdf:li></rdf:Seq></dc:creator>`),
  "the author in a list behind an empty CDATA section": packet(`${TITLE}<dc:creator><![CDATA[]]><rdf:Seq><rdf:li>Alice Signer</rdf:li></rdf:Seq></dc:creator>`),
  "the author in a list behind a comment": packet(`${TITLE}<dc:creator><!-- one --><rdf:Seq><rdf:li>Alice Signer</rdf:li></rdf:Seq></dc:creator>`),
  "the author in a list under another prefix for RDF": packet(`${TITLE}<dc:creator><r:Seq xmlns:r="${RDF}"><r:li>Alice Signer</r:li></r:Seq></dc:creator>`),
  "the author in a second list of the same property": packet(`${TITLE}<dc:creator><rdf:Seq/><rdf:Seq><rdf:li>Alice Signer</rdf:li></rdf:Seq></dc:creator>`),
  "the author twice: a list, then an empty property": packet(`${TITLE}${CREATOR}<dc:creator/>`),
  "the author twice: a list, then text": packet(`${TITLE}${CREATOR}<dc:creator>Mallory</dc:creator>`),
  "the author twice: text, then a list": packet(`${TITLE}<dc:creator>Mallory</dc:creator>${CREATOR}`),
  "two authors": packet(`${TITLE}<dc:creator><rdf:Seq><rdf:li>Alice Signer</rdf:li><rdf:li>Bob</rdf:li></rdf:Seq></dc:creator>`),
  "one author whose text has an element in it": packet(`${TITLE}<dc:creator><rdf:Seq><rdf:li>Alice <zz:b xmlns:zz="urn:zz">Signer</zz:b></rdf:li></rdf:Seq></dc:creator>`),
  "keywords in a bag": packet(`${TITLE}${CREATOR}<dc:subject><rdf:Bag><rdf:li>contract</rdf:li></rdf:Bag></dc:subject>`),
  "keywords as text": packet(`${TITLE}${CREATOR}<dc:subject>contract</dc:subject>`),
  // ---- the title and the description are text for the viewer
  "the title as text, without a list": packet(`<dc:title>PAID 12000 USD</dc:title>${CREATOR}`),
  "the title in two alternatives": packet(`<dc:title><rdf:Alt><rdf:li xml:lang="x-default">PAID</rdf:li><rdf:li xml:lang="vi">12000 USD</rdf:li></rdf:Alt></dc:title>${CREATOR}`),
  "the title in two alternatives with a no-break space between them": packet(`<dc:title><rdf:Alt><rdf:li xml:lang="x-default">PAID</rdf:li>${char(0xa0)}<rdf:li xml:lang="vi">12000 USD</rdf:li></rdf:Alt></dc:title>${CREATOR}`),
  "the title in two alternatives with a blank CDATA section between them": packet(`<dc:title><rdf:Alt><rdf:li xml:lang="x-default">PAID</rdf:li><![CDATA[ ]]><rdf:li xml:lang="vi">12000 USD</rdf:li></rdf:Alt></dc:title>${CREATOR}`),
  "the title with a no-break space at its end": packet(`<dc:title><rdf:Alt><rdf:li xml:lang="x-default">PAID 12000 USD${char(0xa0)}</rdf:li></rdf:Alt></dc:title>${CREATOR}`),
  "the title in a CDATA section": packet(`<dc:title><rdf:Alt><rdf:li xml:lang="x-default"><![CDATA[PAID 12000 USD]]></rdf:li></rdf:Alt></dc:title>${CREATOR}`),
  "the title with character references": packet(`<dc:title><rdf:Alt><rdf:li xml:lang="x-default">P&#x41;ID 12000 &#85;SD</rdf:li></rdf:Alt></dc:title>${CREATOR}`),
  "a description": packet(`${TITLE}${CREATOR}<dc:description><rdf:Alt><rdf:li xml:lang="x-default">for the board</rdf:li></rdf:Alt></dc:description>`),
  "the kit's packet": xmpPacket({ title: "PAID 12000 USD", creator: "Alice Signer" }),
  "the kit's packet written again by another tool": xmpPacket({ title: "PAID 12000 USD", creator: "Alice Signer", modifyDate: "2026-11-16T10:00:00+07:00", metadataDate: "2026-11-16T10:00:01+07:00", producer: "Another writer 2.0", instanceId: "uuid:22222222-2222-4222-8222-222222222222", toolkit: "Other toolkit 5", padding: 20 })
};

/** A small file whose catalog names `text` as its XMP packet, typed by hand (no writer measures or changes anything). */
function fileWith(text) {
  const data = Buffer.from(text, "utf8");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R /Metadata 4 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>"
  ];
  const parts = [Buffer.from("%PDF-1.7\n", "latin1")];
  const offsets = [];
  let length = parts[0].length;
  const add = (buffer) => {
    parts.push(buffer);
    length += buffer.length;
  };
  objects.forEach((body, index) => {
    offsets.push(length);
    add(Buffer.from(`${index + 1} 0 obj\n${body}\nendobj\n`, "latin1"));
  });
  offsets.push(length);
  add(Buffer.from(`4 0 obj\n<< /Type /Metadata /Subtype /XML /Length ${data.length} >>\nstream\n`, "latin1"));
  add(data);
  add(Buffer.from("\nendstream\nendobj\n", "latin1"));
  const xref = length;
  add(Buffer.from(`xref\n0 5\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`, "latin1"));
  return new Uint8Array(Buffer.concat(parts));
}

/** What pdf.js reads from a packet: { "dc:title": text, "dc:creator": [..], ... } (a name it does not have is left out). */
async function viewerReads(text) {
  const doc = await openPdf(fileWith(text));
  try {
    const { metadata } = await doc.getMetadata();
    const out = {};
    if (metadata) for (const [name, value] of metadata) if (NAMES.includes(name)) out[name] = value;
    return out;
  } finally {
    await closePdf(doc);
  }
}

/** What the statements say a prefix-keyed viewer reads: per name the value of the last property that sets one. */
function saidToViewer(statements) {
  const entries = [];
  for (const statement of statements) {
    const [path, value] = JSON.parse(statement);
    if (path[0] !== "#as-written") continue;
    const [name, index] = path[1].split("#");
    entries.push([name, Number(index), value]);
  }
  const out = {};
  for (const name of NAMES) {
    // (in the order of the packet; a list property without any content leaves what was read before)
    for (const [, , value] of entries.filter((entry) => entry[0] === name).sort((a, b) => a[1] - b[1])) if (value !== null) out[name] = value;
  }
  return out;
}

test("viewer: what the statements say a prefix-keyed viewer reads is what pdf.js reads, for every packet with a plain reading; packets with the same statements show pdf.js the same title, authors, keywords and description", async () => {
  const rows = [];
  for (const [label, text] of Object.entries(BATTERY)) rows.push({ label, statements: readPlainXmpStatements(utf8(text)), viewer: await viewerReads(text) });
  assert.deepEqual(rows[0].viewer, { "dc:title": "PAID 12000 USD", "dc:creator": ["Alice Signer"] }, "the viewer reads the packet writers produce");
  // (1) the statements describe the viewer's reading exactly
  for (const row of rows) {
    if (row.statements === null) continue;
    assert.deepEqual(saidToViewer(row.statements), row.viewer, `${row.label}: the statements about the viewer, and what pdf.js reads`);
  }
  // (2) the same statements: the same reading in the viewer
  for (const a of rows) {
    for (const b of rows) {
      if (a === b || !sameXmpStatements(a.statements, b.statements)) continue;
      assert.deepEqual(a.viewer, b.viewer, `"${a.label}" and "${b.label}" have the same statements`);
    }
  }
  // what must not have a plain reading at all: a packet that is no well-formed XML document says nothing to a reader
  // that parses XML by the book, whatever pdf.js makes of it
  for (const label of [
    "a blank CDATA section in front of x:xmpmeta", "an empty CDATA section in front of x:xmpmeta", "a CDATA section with text in front of x:xmpmeta", "a CDATA section behind x:xmpmeta",
    "a no-break space in front of x:xmpmeta", "a zero-width no-break space in front of x:xmpmeta", "a line separator in front of x:xmpmeta", "an ideographic space in front of x:xmpmeta",
    "a form feed in front of x:xmpmeta", "a no-break space behind x:xmpmeta", "an empty x:xmpmeta element in front", "a second root element behind, with another title",
    "an attribute of rdf:RDF that begins with a question mark", "an attribute of the list of authors that begins with a question mark", "an attribute of the description that begins with a question mark",
    "two attributes with nothing between them", "an attribute of rdf:RDF whose prefix nobody declared", "an element whose prefix nobody declared, inside a history of saves",
    "a comment with two hyphens in it", "a control character in a comment", "an XML declaration behind the xpacket instruction", "the end of a CDATA section in the text of the producer",
    "a reference to a control character in the text of the producer", "octal UTF-16 in a comment, which the rewriting turns into text without an end"
  ]) assert.equal(rows.find((row) => row.label === label).statements, null, label);
  // ... and what must have one (the honest side): layout, lists, CDATA and references inside the properties
  for (const label of [
    "the packet as writers produce it", "the same with other layout", "the author as text, without a list", "the author in a bag", "two authors", "keywords in a bag", "the title as text, without a list",
    "the title in a CDATA section", "the title with character references", "a description", "the kit's packet", "the kit's packet written again by another tool", "an octal UTF-16 title", "octal UTF-16 in the producer (bookkeeping)"
  ]) assert.notEqual(rows.find((row) => row.label === label).statements, null, label);
  const statementsOf = (label) => rows.find((row) => row.label === label).statements;
  assert.equal(sameXmpStatements(statementsOf("the packet as writers produce it"), statementsOf("the same with other layout")), true, "layout is no statement");
  assert.equal(sameXmpStatements(statementsOf("the kit's packet"), statementsOf("the kit's packet written again by another tool")), true, "what a save refreshes is no statement");
  assert.equal(sameXmpStatements(statementsOf("the packet as writers produce it"), statementsOf("the title in a CDATA section")), true, "a CDATA section inside a property is its text");
  assert.equal(sameXmpStatements(statementsOf("the packet as writers produce it"), statementsOf("the title with character references")), true, "character references are their characters");
  // the pairs of the two findings, by name
  assert.equal(sameXmpStatements(statementsOf("the packet as writers produce it"), statementsOf("the author as text, without a list")), false, "attack 5b: a list of one author and the same text without a list");
  assert.equal(sameXmpStatements(statementsOf("the packet as writers produce it"), statementsOf("the author in a list behind an empty CDATA section")), false);
  assert.equal(sameXmpStatements(statementsOf("the packet as writers produce it"), statementsOf("the author in a list behind a no-break space")), false);
  assert.equal(sameXmpStatements(statementsOf("the title in two alternatives"), statementsOf("the title in two alternatives with a no-break space between them")), false);
  assert.equal(sameXmpStatements(statementsOf("the title in two alternatives"), statementsOf("the title in two alternatives with a blank CDATA section between them")), false);
  assert.equal(sameXmpStatements(statementsOf("an octal UTF-16 title"), statementsOf("an octal UTF-16 title behind a space")), false, "the viewer rewrites the one and not the other");
});

// ---- in a signed file -----------------------------------------------------------------------------------------
const t = (text, params = {}) => String(text).replace(/\{(\w+)\}/g, (whole, name) => (name in params ? String(params[name]) : whole));
const inspect = (bytes) => inspectSignatures(bytes, { trustedCertificates: [CERTS.rootCa], now: NOW });
const sign = async (bytes, options = {}) => (await signPdf(bytes, { signer: made.signer, signingTime: SIGNED_AT, ...options })).bytes;
const changes = (signature) => signature.changesAfterSigning.items.map((item) => `${item.allowed ? (item.warning ? "?" : "+") : "-"}${item.code}`);
const words = (signature) => describeIntegrity(integrityOf(signature), t, (change) => describeCode(change.code, change.params));
const banner = (report) => bannerOf(summarize([{ sourceId: "s", name: "x.pdf", status: "done", report }])).tone;
const xmpItem = (signature) => signature.changesAfterSigning.items.find((entry) => entry.code === "SIGN_CHANGE_METADATA" && entry.params.what === "xmp") || null;
const PLAIN_DICT = { Type: "Metadata", Subtype: "XML" };
/** The generated document with the title "Contract 1000 USD" and the author "Alice Signer" in its document information, and the given packet. */
async function prepared(text) {
  const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
  const info = doc.context.lookup(doc.context.trailerInfo.Info);
  info.set(PDFName.of("Title"), PDFString.of("Contract 1000 USD"));
  info.set(PDFName.of("Author"), PDFString.of("Alice Signer"));
  doc.catalog.set(PDFName.of("Metadata"), doc.context.register(doc.context.stream(utf8(text), PLAIN_DICT)));
  return doc.save({ useObjectStreams: false, updateFieldAppearances: false });
}
const rewritten = (text) => ({ context, catalog, name }) => {
  const metadata = catalog.get(name("Metadata"));
  context.assign(metadata, context.stream(utf8(text), PLAIN_DICT));
  return { rewrite: [metadata] };
};
const withValidationData = (edit) => (tools) => {
  const result = edit(tools) || {};
  const certificate = tools.allocate();
  tools.context.assign(certificate, tools.context.stream(Uint8Array.of(0x30, 0x03, 0x02, 0x01, 0x07)));
  tools.catalog.set(tools.name("DSS"), tools.context.obj({ Certs: [certificate] }));
  return { rewrite: [...new Set([...(result.rewrite || []), tools.catalogRef, certificate])], add: result.add || [] };
};
const placements = async (signed, edit) => [
  ["alone", await appendRevision(signed, edit)],
  ["inside the revision of a self-made timestamp", await appendDocumentTimestamp(signed, { tsa: made.tsa, alongside: edit })],
  ["next to validation data", await appendRevision(signed, withValidationData(edit))]
];
/** The title a pdf.js viewer shows for a file: dc:title of the packet it reads, else the /Title of the document information. */
async function shownTitle(bytes) {
  const doc = await openPdf(bytes);
  try {
    const { info, metadata } = await doc.getMetadata();
    const title = metadata ? metadata.get("dc:title") : null;
    return title || info.Title;
  } finally {
    await closePdf(doc);
  }
}

test("viewer: a packet that pdf.js does not read because of what stands in front of its element, written again without it (and the reverse), is a change of the document properties: never silent, Invalid under a no-changes certification (review 5, C5)", async () => {
  const hidden = ["a blank CDATA section in front of x:xmpmeta", "an empty CDATA section in front of x:xmpmeta", "a no-break space in front of x:xmpmeta", "a zero-width no-break space in front of x:xmpmeta", "a line separator in front of x:xmpmeta", "an ideographic space in front of x:xmpmeta", "an attribute of rdf:RDF that begins with a question mark", "octal UTF-16 in a comment, which the rewriting turns into text without an end"];
  for (const shape of hidden) {
    for (const [direction, from, to] of [["not read -> read", BATTERY[shape], BASE], ["read -> not read", BASE, BATTERY[shape]]]) {
      const base = await prepared(from);
      // (the attack is one only because the viewer shows another title afterwards)
      assert.equal(await shownTitle(base), direction.startsWith("not") ? "Contract 1000 USD" : "PAID 12000 USD", `${shape}, ${direction}: the title pdf.js shows for the signed document`);
      for (const certify of [0, 1]) {
        const signed = await sign(base, certify ? { certify } : {});
        const [alone] = (await inspect(signed)).signatures;
        assert.deepEqual([alone.verdict, levelOf(alone)], ["valid", "valid"], shape);
        for (const [where, bytes] of await placements(signed, rewritten(to))) {
          const report = await inspect(bytes);
          const [one] = report.signatures;
          const label = `${shape}, ${direction}, ${where}${certify ? ", under a no-changes certification" : ""}: ${changes(one).join(" ")}`;
          assert.notEqual(await shownTitle(bytes), await shownTitle(signed), `${label}: the title pdf.js shows changes`);
          assert.deepEqual(xmpItem(one), { code: "SIGN_CHANGE_METADATA", params: { what: "xmp", covered: false }, allowed: true, warning: true }, label);
          assert.deepEqual([levelOf(one), banner(report)], certify ? ["invalid", "error"] : ["warnings", "warning"], label);
          assert.ok(words(one).details.includes(PROPERTIES_CHANGED), label);
          assert.equal(one.problems.some((entry) => entry.code === "SIGN_DOCMDP_VIOLATION" && entry.severity === "error"), Boolean(certify), label);
        }
      }
    }
  }
});

test("viewer: the authors and the keywords are lists for pdf.js: a list of one author written again as the same text without a list (and the reverse) is a change of the document properties (attack 5b)", async () => {
  const pairs = [
    ["the author: a list -> text", BASE, BATTERY["the author as text, without a list"]],
    ["the author: text -> a list", BATTERY["the author as text, without a list"], BASE],
    ["the author: a list -> the list behind an empty CDATA section", BASE, BATTERY["the author in a list behind an empty CDATA section"]],
    ["the keywords: a bag -> text", BATTERY["keywords in a bag"], BATTERY["keywords as text"]]
  ];
  for (const [label, from, to] of pairs) {
    assert.notDeepEqual(await viewerReads(from), await viewerReads(to), `${label}: pdf.js reads the two differently`);
    for (const certify of [0, 1]) {
      const signed = await sign(await prepared(from), certify ? { certify } : {});
      for (const [where, bytes] of await placements(signed, rewritten(to))) {
        const report = await inspect(bytes);
        const [one] = report.signatures;
        const text = `${label}, ${where}${certify ? ", under a no-changes certification" : ""}: ${changes(one).join(" ")}`;
        assert.deepEqual(xmpItem(one), { code: "SIGN_CHANGE_METADATA", params: { what: "xmp", covered: false }, allowed: true, warning: true }, text);
        assert.deepEqual([levelOf(one), banner(report)], certify ? ["invalid", "error"] : ["warnings", "warning"], text);
        assert.ok(words(one).details.includes(PROPERTIES_CHANGED), text);
      }
    }
  }
});

test("viewer: the honest side: a packet written again with other layout, with its title in a CDATA section or with character references, and an old writer's octal title written again as it was, stays housekeeping", async () => {
  const rows = [
    ["other layout", BASE, BATTERY["the same with other layout"]],
    ["the title in a CDATA section", BASE, BATTERY["the title in a CDATA section"]],
    ["the title with character references", BATTERY["the title with character references"], BASE],
    ["an octal UTF-16 title written again with other layout", BATTERY["an octal UTF-16 title"], BATTERY["an octal UTF-16 title"].replace("<rdf:RDF", "\n  <rdf:RDF")],
    ["the kit's packet written again by another tool", BATTERY["the kit's packet"], BATTERY["the kit's packet written again by another tool"]]
  ];
  for (const [label, from, to] of rows) {
    for (const certify of [0, 1]) {
      const signed = await sign(await prepared(from), certify ? { certify } : {});
      for (const [where, bytes] of (await placements(signed, rewritten(to))).slice(1)) {
        const report = await inspect(bytes);
        const [one] = report.signatures;
        const text = `${label}, ${where}${certify ? ", under a no-changes certification" : ""}: ${changes(one).join(" ")}`;
        assert.equal(await shownTitle(bytes), await shownTitle(signed), `${text}: the title pdf.js shows stays`);
        assert.deepEqual(xmpItem(one), { code: "SIGN_CHANGE_METADATA", params: { what: "xmp", covered: false, housekeeping: true }, allowed: true }, text);
        assert.deepEqual([one.verdict, levelOf(one), banner(report)], ["valid", "valid", "success"], text);
      }
    }
  }
});
