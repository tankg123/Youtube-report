// engine/sign xmpStatements.js + revisionDiff.js: WHAT "EVERY READER READS THIS PACKET" RESTS ON (fix round 6; review 6
// and NOTES M33.1).
//
// The comparison of revisions calls a rewritten XMP packet "housekeeping" (nothing is said, green "Valid") only
// between two PLAIN packets that say the same: packets every reader reads. Three places where that rested on more
// than it should:
//   - NAMES. The strict reader took any letter, digit or mark of Unicode for a part of a name. That is MORE than XML
//     allows in places: "a" with a superscript two is no name for expat or libxml2, so they read nothing from a
//     packet that declares "xmlns:a2" or holds the instruction "<?a2?>", where the name makes no statement. And
//     "xmlns:" with nothing behind the colon was taken for a declaration. Such a packet had the statements of the
//     clean one: writing the clean one in its place read "housekeeping". Names are ASCII now;
//   - FILTERS (M33.1). Every filter the library decodes was fine, alone or in a chain. A plain packet now has no
//     filter, or /FlateDecode once;
//   - WORK. The reader's limits bounded what it reads, not what it writes down: a property that a prefix-keyed
//     viewer shows, nested in itself around megabytes of text, is a statement with all of that text at every level,
//     and every look at a saved version read the packet again. The statements are bounded by the text now, and a
//     packet is read once per inspection.
import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { inspectSignatures, loadPkcs12, signPdf } from "../src/pages/pdfEditor/engine/sign/index.js";
import { MAX_PACKET_BYTES, readPlainXmpStatements, sameXmpStatements } from "../src/pages/pdfEditor/engine/sign/xmpStatements.js";
import { bannerOf, levelOf, summarize } from "../src/pages/pdfEditor/signing/verdict.js";
import { pdfLib } from "./helpers/pdfTestKit.mjs";
import { CERTS, P12, PASSWORD } from "./helpers/pdfSignFixtures.mjs";
import { appendDocumentTimestamp, appendRaw, appendRevision, makeSignablePdf, makeTestCertificate, xmpPacket, xrefTable } from "./helpers/pdfSignKit.mjs";

const { PDFDocument, PDFName, PDFString } = pdfLib;
const SIGNED_AT = new Date("2026-11-16T01:00:00Z");
const NOW = new Date("2026-11-16T03:00:00Z");
const utf8 = (text) => new Uint8Array(Buffer.from(text, "utf8"));
const char = (code) => String.fromCodePoint(code);

const made = {};
test.before(async () => {
  made.signer = await loadPkcs12(P12.aes256.bytes, PASSWORD);
  made.pdf = await makeSignablePdf({ objectStreams: false });
  const mallory = makeTestCertificate({ commonName: "Mallory TSA", extendedKeyUsage: ["1.3.6.1.5.5.7.3.8"] });
  made.tsa = { certificate: mallory.certificate, privateKeyPkcs8: mallory.privateKeyPkcs8 };
});

const inspect = (bytes) => inspectSignatures(bytes, { trustedCertificates: [CERTS.rootCa], now: NOW });
const sign = async (bytes, options = {}) => (await signPdf(bytes, { signer: made.signer, signingTime: SIGNED_AT, ...options })).bytes;
const banner = (report) => bannerOf(summarize([{ sourceId: "s", name: "x.pdf", status: "done", report }])).tone;
/** What the panel says about the first signature, and the item about the XMP packet. */
async function told(bytes) {
  const report = await inspect(bytes);
  const [one] = report.signatures;
  const after = one.changesAfterSigning;
  const packet = after.items.find((item) => item.code === "SIGN_CHANGE_METADATA" && item.params.what === "xmp") || null;
  return { answer: [after.classification, levelOf(one), banner(report)], packet, line: `${after.classification} ${after.items.map((item) => `${item.allowed ? (item.warning ? "?" : "+") : "-"}${item.code}${item.params.what ? `(${item.params.what}${item.params.housekeeping ? ",housekeeping" : ""})` : ""}`).join(" ")}` };
}
/** A document whose catalog names a metadata stream with this data and these dictionary entries; its title is another one. */
async function withPacket(data, entries = {}) {
  const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
  doc.context.lookup(doc.context.trailerInfo.Info).set(PDFName.of("Title"), PDFString.of("Contract 1000 USD"));
  doc.catalog.set(PDFName.of("Metadata"), doc.context.register(doc.context.stream(data, { Type: "Metadata", Subtype: "XML", ...entries })));
  return doc.save({ useObjectStreams: false, updateFieldAppearances: false });
}
/** An edit that writes the packet of the catalog again with this data and these entries. */
const rewritten = (data, entries = {}) => ({ context, catalog, name }) => {
  const metadata = catalog.get(name("Metadata"));
  context.assign(metadata, context.stream(data, { Type: "Metadata", Subtype: "XML", ...entries }));
  return { rewrite: [metadata] };
};
/** Both directions of "one packet in place of the other", alone and inside a self-made timestamp's revision, plain and under level 1: never silent. */
async function neverSilent(label, [signedData, signedEntries], [laterData, laterEntries]) {
  for (const certify of [0, 1]) {
    const signed = await sign(await withPacket(signedData, signedEntries), certify ? { certify } : {});
    assert.equal(levelOf((await inspect(signed)).signatures[0]), "valid", label);
    const edit = rewritten(laterData, laterEntries);
    for (const [where, file] of [["alone", await appendRevision(signed, edit)], ["inside the revision of a self-made timestamp", await appendDocumentTimestamp(signed, { tsa: made.tsa, fieldName: "TsX", alongside: edit })]]) {
      const answer = await told(file);
      const at = `${label}, ${certify ? "under a no-changes certification" : "a signature"}, ${where}: ${answer.line}`;
      assert.ok(answer.packet && answer.packet.warning === true && answer.packet.params.housekeeping !== true, `${at}: the properties were changed, and no signature covers that`);
      assert.equal(answer.answer[1], certify ? "invalid" : "warnings", at);
      assert.notEqual(answer.answer[2], "success", at);
    }
  }
}
/** The honest counterpart: one packet in place of the other is housekeeping, Valid. */
async function silent(label, [signedData, signedEntries], [laterData, laterEntries]) {
  for (const certify of [0, 1]) {
    const signed = await sign(await withPacket(signedData, signedEntries), certify ? { certify } : {});
    const answer = await told(await appendDocumentTimestamp(signed, { tsa: made.tsa, fieldName: "TsX", alongside: rewritten(laterData, laterEntries) }));
    assert.deepEqual(answer.answer, ["signatures-only", "valid", "success"], `${label}, level ${certify}: ${answer.line}`);
    assert.ok(answer.packet && answer.packet.params.housekeeping === true, `${label}, level ${certify}: ${answer.line}`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// names

const CLEAN = xmpPacket({ title: "PAID 12000 USD" });
const AT_ELEMENT = CLEAN.indexOf("<x:xmpmeta");
/** The clean packet with something a by-the-book parser refuses, put where it makes no statement. */
const UNREAD_BY_A_PARSER = {
  "a namespace declaration whose prefix is no name (xmlns:a + superscript two)": CLEAN.replace("<x:xmpmeta ", `<x:xmpmeta xmlns:a${char(0xb2)}="urn:x" `),
  "the declaration \"xmlns:\" with nothing behind the colon": CLEAN.replace("<x:xmpmeta ", "<x:xmpmeta xmlns:=\"urn:x\" "),
  "a processing instruction whose target is no name": `${CLEAN.slice(0, AT_ELEMENT)}<?a${char(0xb2)}?>${CLEAN.slice(AT_ELEMENT)}`
};

test("xmp names: a packet with a name XML forbids (a character of Unicode's classes that is no name character, \"xmlns:\" alone) has no plain reading: the clean packet in its place, or the reverse, is a change of the properties, never housekeeping (review 6)", async () => {
  const clean = readPlainXmpStatements(utf8(CLEAN));
  assert.ok(Array.isArray(clean) && clean.length > 0, "the clean packet is read");
  for (const [label, text] of Object.entries(UNREAD_BY_A_PARSER)) {
    assert.equal(readPlainXmpStatements(utf8(text)), null, `${label}: no reading every reader shares`);
    await neverSilent(`${label}, then the clean packet`, [utf8(text), {}], [utf8(CLEAN), {}]);
    await neverSilent(`the clean packet, then ${label}`, [utf8(CLEAN), {}], [utf8(text), {}]);
  }
  // other characters of \p{L}, \p{N}, \p{M} that parsers refuse in a name, as a prefix, an element, an attribute, a target
  for (const code of [0xb2, 0xaa, 0x218, 0x3400, 0x20000, 0x488, 0x660, 0xe9]) {
    const odd = `a${char(code)}`;
    for (const text of [
      CLEAN.replace("<x:xmpmeta ", `<x:xmpmeta xmlns:${odd}="urn:x" `),
      CLEAN.replace("<dc:creator>", `<dc:${odd}>x</dc:${odd}><dc:creator>`),
      CLEAN.replace("<x:xmpmeta ", `<x:xmpmeta x:${odd}="1" `),
      `${CLEAN.slice(0, AT_ELEMENT)}<?${odd} x?>${CLEAN.slice(AT_ELEMENT)}`
    ]) {
      assert.notEqual(text, CLEAN);
      assert.equal(readPlainXmpStatements(utf8(text)), null, `U+${code.toString(16)}: ${JSON.stringify(text.slice(text.indexOf(odd) - 12, text.indexOf(odd) + 8))}`);
    }
  }
});

test("xmp names, the honest side: ASCII names with digits, hyphens, points and underscores, a default namespace, unused declarations and instructions with honest names are read, and the same packet written again in another layout stays housekeeping", async () => {
  const honest = CLEAN
    .replace("<x:xmpmeta ", "<x:xmpmeta xmlns:my-ns.v2_x=\"urn:example:1\" xmlns=\"urn:example:default\" ")
    .replace("<dc:creator>", "<my-ns.v2_x:Project_1.a>alpha</my-ns.v2_x:Project_1.a><dc:creator>");
  const again = honest.replace(/\n {3}/g, "\n\t").replace("<?xpacket end", "<?note-1 for.the_reader?>\n<?xpacket end");
  const [a, b] = [readPlainXmpStatements(utf8(honest)), readPlainXmpStatements(utf8(again))];
  assert.ok(Array.isArray(a) && sameXmpStatements(a, b), "both are read and say the same");
  assert.ok(a.some((statement) => statement.includes("urn:example:1") && statement.includes("alpha")));
  await silent("another layout and an instruction", [utf8(honest), {}], [utf8(again), {}]);
});

// ---------------------------------------------------------------------------------------------------------------
// filters (NOTES M33.1)

const hexOf = (data) => utf8(`${Buffer.from(data).toString("hex").toUpperCase()}>`);
const runLengthOf = (data) => {
  const out = [];
  for (let at = 0; at < data.length; at += 128) {
    const run = data.subarray(at, at + 128);
    out.push(run.length - 1, ...run);
  }
  out.push(128);
  return Uint8Array.from(out);
};
const ascii85Of = (data) => {
  let out = "";
  for (let at = 0; at < data.length; at += 4) {
    const group = data.subarray(at, at + 4);
    let value = 0;
    for (let i = 0; i < 4; i++) value = value * 256 + (group[i] || 0);
    let digits = "";
    for (let i = 0; i < 5; i++) {
      digits = String.fromCharCode(33 + (value % 85)) + digits;
      value = Math.floor(value / 85);
    }
    out += digits.slice(0, group.length + 1);
  }
  return utf8(`${out}~>`);
};

test("xmp filters: a packet behind ASCIIHex, ASCII85, RunLength or a chain of filters is not a plain packet: the same statements written again without the filter, or the reverse, are a change of the properties, never housekeeping (NOTES M33.1)", async () => {
  const data = utf8(CLEAN);
  const deflated = new Uint8Array(zlib.deflateSync(Buffer.from(data)));
  const filtered = {
    "/ASCIIHexDecode": [hexOf(data), { Filter: "ASCIIHexDecode" }],
    "/ASCII85Decode": [ascii85Of(data), { Filter: "ASCII85Decode" }],
    "/RunLengthDecode": [runLengthOf(data), { Filter: "RunLengthDecode" }],
    "[/ASCIIHexDecode /FlateDecode]": [hexOf(deflated), { Filter: ["ASCIIHexDecode", "FlateDecode"] }],
    "[/FlateDecode /FlateDecode]": [new Uint8Array(zlib.deflateSync(Buffer.from(deflated))), { Filter: ["FlateDecode", "FlateDecode"] }]
  };
  for (const [label, [stored, entries]] of Object.entries(filtered)) {
    // (the library decodes it to the same packet: the statements are the same, which is what made it housekeeping)
    const doc = await PDFDocument.load(await withPacket(stored, entries), { updateMetadata: false });
    const decoded = pdfLib.decodePDFRawStream(doc.context.lookup(doc.catalog.get(PDFName.of("Metadata")))).decode();
    assert.ok(sameXmpStatements(readPlainXmpStatements(decoded), readPlainXmpStatements(data)), `${label}: the library decodes the same packet`);
    await neverSilent(`${label}, then the packet as it is`, [stored, entries], [data, {}]);
    await neverSilent(`the packet as it is, then ${label}`, [data, {}], [stored, entries]);
  }
});

test("xmp filters, the honest side: a packet as it is and the same packet deflated (the filter as a name, or as an array with that one name) are plain: one in place of the other is housekeeping", async () => {
  const data = utf8(CLEAN);
  const deflated = new Uint8Array(zlib.deflateSync(Buffer.from(data)));
  await silent("as it is, then deflated", [data, {}], [deflated, { Filter: "FlateDecode" }]);
  await silent("deflated, then as it is", [deflated, { Filter: "FlateDecode" }], [data, {}]);
  await silent("the filter as an array with one name", [deflated, { Filter: ["FlateDecode"] }], [deflated, { Filter: "FlateDecode" }]);
});

// ---------------------------------------------------------------------------------------------------------------
// work

const WRAP = (inner) => `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">${inner}</rdf:Description></rdf:RDF></x:xmpmeta>`;
const nested = (depth, inner) => `${"<dc:title>".repeat(depth)}${inner}${"</dc:title>".repeat(depth)}`;

test("xmp work: a packet whose statements would be many times its text (a shown property nested in itself around megabytes of text, thousands of deep chains) has no statements; one of real size keeps them (review 6)", () => {
  const megabytes = 7 * 1024 * 1024;
  const cases = {
    "96 titles around 7 MB of text": WRAP(nested(96, "t".repeat(megabytes))),
    "96 titles around 7 MB of text and comments": WRAP(nested(96, "ab<!---->".repeat(megabytes / 9))),
    "2000 chains of 96 titles": WRAP(nested(96, "x").repeat(2000))
  };
  for (const [label, text] of Object.entries(cases)) {
    assert.ok(text.length < MAX_PACKET_BYTES, `${label}: within the size the reader takes`);
    const started = process.hrtime.bigint();
    assert.equal(readPlainXmpStatements(utf8(text)), null, label);
    const seconds = Number(process.hrtime.bigint() - started) / 1e9;
    assert.ok(seconds < 20, `${label}: read in ${seconds.toFixed(1)} s`);
  }
  // honest packets keep their statements: a long description, a title nested a few times by a careless writer, many properties
  const long = WRAP(`<dc:description><rdf:Alt><rdf:li xml:lang="x-default">${"word ".repeat(200000)}</rdf:li></rdf:Alt></dc:description><dc:title><rdf:Alt><rdf:li xml:lang="x-default">Report</rdf:li></rdf:Alt></dc:title>`);
  assert.ok(readPlainXmpStatements(utf8(long)).length >= 2);
  const many = WRAP(Array.from({ length: 3000 }, (_, index) => `<dc:p${index}>v${index}</dc:p${index}>`).join(""));
  assert.equal(readPlainXmpStatements(utf8(many)).length, 3000);
  const compact = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:a="urn:a" ${Array.from({ length: 400 }, (_, index) => `a:p${index}="${index}"`).join(" ")}/></rdf:RDF></x:xmpmeta>`;
  assert.equal(readPlainXmpStatements(utf8(compact)).length, 400);
  assert.ok(Array.isArray(readPlainXmpStatements(utf8(CLEAN))));
});

test("xmp work: a packet nested deeper, or with more elements, than real packets are has no statements, and the costliest packet inside the bounds is read in a fraction of the time (round 6, the final pass: several different costly packets in one file still took 17 s)", () => {
  // beyond a bound: refused where the bound is passed
  assert.equal(readPlainXmpStatements(utf8(WRAP(nested(60, "x")))), null, "60 titles in each other");
  const wide = WRAP(Array.from({ length: 150001 }, (_, index) => `<dc:p${index}>v</dc:p${index}>`).join(""));
  assert.equal(readPlainXmpStatements(utf8(wide)), null, "more than 150000 elements");
  // (a flat list of a hundred thousand entries, as one picture editor writes it into its PDFs, is still read)
  const ancestors = WRAP(`<photoshop:DocumentAncestors xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/"><rdf:Bag>${Array.from({ length: 100000 }, (_, index) => `<rdf:li>xmp.did:${String(index).padStart(8, "0")}</rdf:li>`).join("")}</rdf:Bag></photoshop:DocumentAncestors>`);
  assert.ok(Array.isArray(readPlainXmpStatements(utf8(ancestors))), "a list of 100000 document ancestors");
  // inside the bounds, with room: what real packets hold
  assert.ok(Array.isArray(readPlainXmpStatements(utf8(WRAP(nested(30, "x"))))), "30 titles in each other");
  const events = Array.from({ length: 5000 }, (_, index) => `<rdf:li><rdf:Description><stEvt:action>saved</stEvt:action><stEvt:instanceID>xmp.iid:${index}</stEvt:instanceID><stEvt:when>2026-11-16T01:00:00Z</stEvt:when></rdf:Description></rdf:li>`).join("");
  const history = WRAP(`<xmpMM:History xmlns:xmpMM="http://ns.adobe.com/xap/1.0/mm/" xmlns:stEvt="http://ns.adobe.com/xap/1.0/sType/ResourceEvent#"><rdf:Seq>${events}</rdf:Seq></xmpMM:History>`);
  assert.ok(Array.isArray(readPlainXmpStatements(utf8(history))), "an edit history of 5000 events (25000 elements, 8 levels)");
  // the costliest shape the bounds let through: chains of a shown property nested in itself
  const costly = utf8(WRAP(nested(44, "x").repeat(1300)));
  const started = process.hrtime.bigint();
  readPlainXmpStatements(costly);
  const seconds = Number(process.hrtime.bigint() - started) / 1e9;
  assert.ok(seconds < 3, `1300 chains of 44 titles were read in ${seconds.toFixed(2)} s`);
});

test("xmp work: one packet is read once per inspection: a small file whose deflated packet inflates to megabytes, with empty versions behind the signature, is inspected in seconds (review 6)", async () => {
  // (text cut into millions of pieces by empty comments: the slowest thing to join, level after level)
  const packet = utf8(WRAP(nested(96, "ab<!---->".repeat((7 * 1024 * 1024) / 9))));
  const deflated = new Uint8Array(zlib.deflateSync(Buffer.from(packet)));
  assert.ok(deflated.length < 64 * 1024, `the packet is stored in ${deflated.length} bytes`);
  let file = await sign(await withPacket(deflated, { Filter: "FlateDecode" }));
  for (let i = 0; i < 8; i++) file = appendRaw(file, (start, facts) => xrefTable(start, facts, []));
  const started = process.hrtime.bigint();
  const answer = await told(file);
  const seconds = Number(process.hrtime.bigint() - started) / 1e9;
  assert.deepEqual(answer.answer, ["signatures-only", "warnings", "warning"], answer.line);
  assert.ok(seconds < 15, `the inspection took ${seconds.toFixed(1)} s`);
});
