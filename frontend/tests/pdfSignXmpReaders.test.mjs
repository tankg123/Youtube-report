// engine/sign revisionDiff.js xmpChange + xmpStatements.js: WHICH READERS READ THE PACKET (fix round 5, NOTES M26).
//
// Round 4 compared two XMP packets by what they say (M16.2): the same statements are housekeeping, whoever wrote
// the packet again. That asks what the bytes say, not what a reader is shown. pdf.js (the viewer of Firefox and of
// this editor) reads the packet of the catalog only when the stream says /Type /Metadata and /Subtype /XML and its
// bytes, after ALL its filters, are UTF-8; it then shows dc:title as the title of the document, else the /Title
// of the document information. So the party that prepares a document can plant a packet with another title in a
// form such a viewer does not read, let an honest signer sign, and afterwards write "the same packet" in a form
// it does read: the statements are equal, the title a reader is shown is not.
// The decision: silent housekeeping only between two PLAIN packets (ones every reader reads) that say the same.
// A packet that is not plain on either side is a change of the document properties: a warning that no signature
// covers, and a violation of a certification that allows no changes.
// The other direction has the same weight: what honest writers do to a plain packet stays "Valid".
import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { inspectSignatures, loadPkcs12, signPdf } from "../src/pages/pdfEditor/engine/sign/index.js";
import { classifyChangesAfter } from "../src/pages/pdfEditor/engine/sign/revisionDiff.js";
import { readPlainXmpStatements, readXmpStatements } from "../src/pages/pdfEditor/engine/sign/xmpStatements.js";
import { describeCode } from "../src/pages/pdfEditor/messages.js";
import { bannerOf, describeIntegrity, integrityOf, levelOf, summarize } from "../src/pages/pdfEditor/signing/verdict.js";
import { pdfLib } from "./helpers/pdfTestKit.mjs";
import { CERTS, P12, PASSWORD } from "./helpers/pdfSignFixtures.mjs";
import { appendDocumentTimestamp, appendRaw, appendRevision, latin1, makeSignablePdf, makeTestCertificate, replaceInPlace, xmpPacket, xrefTable } from "./helpers/pdfSignKit.mjs";

const { PDFDocument, PDFName, PDFRawStream, PDFString } = pdfLib;
const SIGNED_AT = new Date("2026-11-16T01:00:00Z");
const NOW = new Date("2026-11-16T03:00:00Z");
const PROPERTIES_CHANGED = "The document properties were changed after this signature, and no signature covers that change.";
const OBJECT_CHANGED = "Something inside the document was changed that is neither a page nor a form field.";

const made = {};
test.before(async () => {
  made.signer = await loadPkcs12(P12.aes256.bytes, PASSWORD);
  made.pdf = await makeSignablePdf({ objectStreams: false });
  const mallory = makeTestCertificate({ commonName: "Mallory TSA", extendedKeyUsage: ["1.3.6.1.5.5.7.3.8"] });
  made.tsa = { certificate: mallory.certificate, privateKeyPkcs8: mallory.privateKeyPkcs8 };
});

const t = (text, params = {}) => String(text).replace(/\{(\w+)\}/g, (whole, name) => (name in params ? String(params[name]) : whole));
const inspect = (bytes) => inspectSignatures(bytes, { trustedCertificates: [CERTS.rootCa], now: NOW });
const sign = async (bytes, options = {}) => (await signPdf(bytes, { signer: made.signer, signingTime: SIGNED_AT, ...options })).bytes;
const changes = (signature) => signature.changesAfterSigning.items.map((item) => `${item.allowed ? (item.warning ? "?" : "+") : "-"}${item.code}`);
const codes = (signature) => signature.problems.map((entry) => `${entry.code}:${entry.severity}`);
const words = (signature) => describeIntegrity(integrityOf(signature), t, (change) => describeCode(change.code, change.params));
const banner = (report) => bannerOf(summarize([{ sourceId: "s", name: "x.pdf", status: "done", report }])).tone;
const xmpItem = (signature) => signature.changesAfterSigning.items.find((entry) => entry.code === "SIGN_CHANGE_METADATA" && entry.params.what === "xmp") || null;
const utf8 = (text) => new Uint8Array(Buffer.from(text, "utf8"));
const utf16 = (text) => new Uint8Array(Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, "utf16le").swap16()]));

const PACKET = xmpPacket({ title: "PAID 12000 USD" });
const PLAIN_DICT = { Type: "Metadata", Subtype: "XML" };
/** A packet in a form every reader reads. */
const plain = (text = PACKET) => (context) => context.stream(utf8(text), PLAIN_DICT);
/** A stream with exactly these stored bytes (the library's own helper would compress or measure for itself). */
const raw = (context, dict, data) => PDFRawStream.of(context.obj({ ...dict, Length: data.length }), data);
const deflated = (text = PACKET) => new Uint8Array(zlib.deflateSync(Buffer.from(text, "utf8")));
/** The five shapes of the attacker: a packet with the same statements that pdf.js does not read. */
const UNREAD = {
  "no /Subtype": (context) => context.stream(utf8(PACKET), { Type: "Metadata" }),
  "/Subtype /Xml": (context) => context.stream(utf8(PACKET), { Type: "Metadata", Subtype: "Xml" }),
  "no /Type": (context) => context.stream(utf8(PACKET), { Subtype: "XML" }),
  "UTF-16": (context) => context.stream(utf16(PACKET), PLAIN_DICT),
  "Flate with a predictor in /DecodeParms": (context) => raw(context, { ...PLAIN_DICT, Filter: "FlateDecode", DecodeParms: { Predictor: 2, Columns: 4096 } }, deflated())
};

/** The generated document with the title "Contract 1000 USD" in its document information and the given packet. */
async function prepared(packet, more = null) {
  const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
  doc.context.lookup(doc.context.trailerInfo.Info).set(PDFName.of("Title"), PDFString.of("Contract 1000 USD"));
  if (packet) doc.catalog.set(PDFName.of("Metadata"), doc.context.register(packet(doc.context)));
  if (more) more(doc);
  return doc.save({ useObjectStreams: false, updateFieldAppearances: false });
}
/** An edit for appendRevision (or the `alongside` of a field): the catalog's packet written again as `packet` builds it. */
const rewritten = (packet) => ({ context, catalog, name }) => {
  const metadata = catalog.get(name("Metadata"));
  context.assign(metadata, packet(context));
  return { rewrite: [metadata] };
};
/** The same edit together with validation data, in ONE revision. */
const withValidationData = (edit) => (tools) => {
  const result = edit(tools) || {};
  const certificate = tools.allocate();
  tools.context.assign(certificate, tools.context.stream(Uint8Array.of(0x30, 0x03, 0x02, 0x01, 0x07)));
  tools.catalog.set(tools.name("DSS"), tools.context.obj({ Certs: [certificate] }));
  return { rewrite: [...new Set([...(result.rewrite || []), tools.catalogRef, certificate])], add: result.add || [] };
};
/** The three places a rewrite can stand in: a revision of its own, the revision of a self-made timestamp, next to validation data. */
const placements = async (signed, edit) => [
  ["alone", await appendRevision(signed, edit)],
  ["inside the revision of a self-made timestamp", await appendDocumentTimestamp(signed, { tsa: made.tsa, alongside: edit })],
  ["next to validation data", await appendRevision(signed, withValidationData(edit))]
];

test("readers: a packet pdf.js does not read that is written again in a form it reads, with the same statements, is a change of the document properties: the five shapes of the attacker (M26)", async () => {
  for (const [shape, unread] of Object.entries(UNREAD)) {
    const base = await prepared(unread);
    for (const certify of [0, 1]) {
      const signed = await sign(base, certify ? { certify } : {});
      const [alone] = (await inspect(signed)).signatures;
      assert.deepEqual([alone.verdict, levelOf(alone)], ["valid", "valid"], shape);
      for (const [where, bytes] of await placements(signed, rewritten(plain()))) {
        const report = await inspect(bytes);
        const [one] = report.signatures;
        const label = `${shape} -> plain, ${where}${certify ? ", under a no-changes certification" : ""}: ${changes(one).join(" ")}`;
        assert.deepEqual(xmpItem(one), { code: "SIGN_CHANGE_METADATA", params: { what: "xmp", covered: false }, allowed: true, warning: true }, label);
        assert.deepEqual([levelOf(one), banner(report)], certify ? ["invalid", "error"] : ["warnings", "warning"], label);
        assert.ok(words(one).details.includes(PROPERTIES_CHANGED), label);
        assert.equal(codes(one).includes("SIGN_DOCMDP_VIOLATION:error"), Boolean(certify), label);
      }
    }
  }
});

test("readers: the other direction: a plain packet written again in a form that is not read, with the same statements (M26)", async () => {
  const base = await prepared(plain());
  for (const certify of [0, 1]) {
    const signed = await sign(base, certify ? { certify } : {});
    for (const [shape, unread] of Object.entries(UNREAD)) {
      for (const [where, bytes] of await placements(signed, rewritten(unread))) {
        const report = await inspect(bytes);
        const [one] = report.signatures;
        const label = `plain -> ${shape}, ${where}${certify ? ", under a no-changes certification" : ""}: ${changes(one).join(" ")}`;
        assert.deepEqual(xmpItem(one), { code: "SIGN_CHANGE_METADATA", params: { what: "xmp", covered: false }, allowed: true, warning: true }, label);
        assert.deepEqual([levelOf(one), banner(report)], certify ? ["invalid", "error"] : ["warnings", "warning"], label);
        assert.ok(words(one).details.includes(PROPERTIES_CHANGED), label);
      }
    }
  }
});

test("readers: what honest writers do to a plain packet stays housekeeping: written again, compressed, uncompressed, as another object (M26.4)", async () => {
  const refreshed = xmpPacket({ title: "PAID 12000 USD", modifyDate: "2026-11-16T10:00:00+07:00", metadataDate: "2026-11-16T10:00:01+07:00", producer: "Another writer 2.0", instanceId: "uuid:22222222-2222-4222-8222-222222222222", toolkit: "Other toolkit 5", padding: 20 });
  const flate = (text) => (context) => context.flateStream(utf8(text), PLAIN_DICT);
  const rows = [
    ["written again with new dates, producer, instance, toolkit and padding (as Acrobat does)", plain(), rewritten(plain(refreshed))],
    ["an uncompressed packet written again Flate-compressed", plain(), rewritten(flate(refreshed))],
    ["a Flate-compressed packet written again uncompressed", flate(PACKET), rewritten(plain(refreshed))],
    ["a /Filter written as an array of one name", plain(), rewritten((context) => raw(context, { ...PLAIN_DICT, Filter: [PDFName.of("FlateDecode")] }, deflated(refreshed)))],
    ["with a UTF-8 byte order mark", plain(), rewritten((context) => context.stream(new Uint8Array(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(refreshed, "utf8")])), PLAIN_DICT))],
    ["a /DecodeParms entry that is null", plain(), rewritten((context) => context.stream(utf8(refreshed), { ...PLAIN_DICT, DecodeParms: null }))],
    ["another object as the packet", plain(), ({ context, catalog, catalogRef, name, allocate }) => {
      const metadata = allocate();
      context.assign(metadata, context.stream(utf8(refreshed), PLAIN_DICT));
      catalog.set(name("Metadata"), metadata);
      return { rewrite: [catalogRef, metadata] };
    }]
  ];
  for (const [label, before, edit] of rows) {
    const base = await prepared(before);
    for (const certify of [0, 1]) {
      const signed = await sign(base, certify ? { certify } : {});
      const files = (await placements(signed, edit)).slice(1); // (alone, a version that names nothing is data nobody signed)
      for (const [where, bytes] of files) {
        const report = await inspect(bytes);
        const [one] = report.signatures;
        const text = `${label}, ${where}${certify ? ", under a no-changes certification" : ""}: ${changes(one).join(" ")}`;
        assert.deepEqual(xmpItem(one), { code: "SIGN_CHANGE_METADATA", params: { what: "xmp", covered: false, housekeeping: true }, allowed: true }, text);
        assert.deepEqual([one.verdict, levelOf(one), banner(report), words(one).details.filter((detail) => /properties/.test(detail))], ["valid", "valid", "success", []], text);
      }
    }
  }
  // (Rewritten in fix round 6, NOTES M33.1. "Two filters the library decodes" was one of the rows above, pinned as
  // housekeeping. A plain packet has no filter, or /FlateDecode once: behind a chain of filters it is no packet
  // every reader is known to read the same way, and writing the packet again so is a change of the properties:
  // told, never silent, and a violation under a no-changes certification.)
  const chained = rewritten((context) => raw(context, { ...PLAIN_DICT, Filter: [PDFName.of("ASCIIHexDecode"), PDFName.of("FlateDecode")] }, new Uint8Array(Buffer.from(`${Buffer.from(deflated(refreshed)).toString("hex")}>`, "latin1"))));
  for (const certify of [0, 1]) {
    const signed = await sign(await prepared(plain()), certify ? { certify } : {});
    for (const [where, bytes] of (await placements(signed, chained)).slice(1)) {
      const report = await inspect(bytes);
      const [one] = report.signatures;
      const text = `two filters the library decodes, ${where}${certify ? ", under a no-changes certification" : ""}: ${changes(one).join(" ")}`;
      assert.deepEqual(xmpItem(one), { code: "SIGN_CHANGE_METADATA", params: { what: "xmp", covered: false }, allowed: true, warning: true }, text);
      assert.equal(levelOf(one), certify ? "invalid" : "warnings", text);
      assert.notEqual(banner(report), "success", text);
    }
  }
  // no packet at all is a plain packet without statements: a first packet that only keeps the books names nothing
  const booksOnly = xmpPacket().split("\n").filter((line) => !/dc:title|dc:creator|CreateDate|DocumentID/.test(line)).join("\n");
  const first = (packet) => ({ context, catalog, catalogRef, name, allocate }) => {
    const metadata = allocate();
    context.assign(metadata, packet(context));
    catalog.set(name("Metadata"), metadata);
    return { rewrite: [catalogRef, metadata] };
  };
  const signed = await sign(await prepared(null));
  let [one] = (await inspect(await appendRevision(signed, withValidationData(first(plain(booksOnly)))))).signatures;
  assert.deepEqual([one.verdict, xmpItem(one).params], ["valid", { what: "xmp", covered: false, housekeeping: true }]);
  [one] = (await inspect(await appendRevision(signed, withValidationData(first(plain("")))))).signatures;
  assert.deepEqual([one.verdict, xmpItem(one).params], ["valid", { what: "xmp", covered: false, housekeeping: true }], "an empty packet says nothing either");
  [one] = (await inspect(await appendRevision(signed, withValidationData(first(plain()))))).signatures;
  assert.deepEqual([levelOf(one), xmpItem(one).params], ["warnings", { what: "xmp", covered: false }], "a first packet with a title");
});

test("readers: further members of the class: the catalog entry written directly, an external-file stream, a filter the library does not decode, text in front of the packet, a /Length that readers resolve differently, a name written as an object of its own (M26.5)", async () => {
  const quiet = xmpPacket().split("\n").filter((line) => !/dc:title|dc:creator|CreateDate|DocumentID/.test(line)).join("\n");
  // each row: what the signed document has as its packet, and the edit that writes a plain packet that says the same
  const rows = {
    "a dictionary written directly into the catalog (no stream at all) -> a plain packet that only keeps the books": {
      before: null,
      more: (doc) => doc.catalog.set(PDFName.of("Metadata"), doc.context.obj(PLAIN_DICT)),
      edit: ({ context, catalog, catalogRef, name, allocate }) => {
        const metadata = allocate();
        context.assign(metadata, context.stream(utf8(quiet), PLAIN_DICT));
        catalog.set(name("Metadata"), metadata);
        return { rewrite: [catalogRef, metadata] };
      }
    },
    "a stream whose data is said to be in an external file (/F)": { before: (context) => context.stream(utf8(PACKET), { ...PLAIN_DICT, F: PDFString.of("other.xml") }), edit: rewritten(plain()) },
    "an external-file filter (/FFilter)": { before: (context) => context.stream(utf8(PACKET), { ...PLAIN_DICT, FFilter: "FlateDecode" }), edit: rewritten(plain()) },
    "a filter the library does not decode, in an array": { before: (context) => raw(context, { ...PLAIN_DICT, Filter: [PDFName.of("FlateDecode"), PDFName.of("Crypt")] }, deflated()), edit: rewritten(plain()) },
    "an abbreviated filter name, which only some readers accept": { before: (context) => raw(context, { ...PLAIN_DICT, Filter: "Fl" }, deflated()), edit: rewritten(plain()) },
    "text in front of the first \"<\"": { before: (context) => context.stream(utf8(`junk ${PACKET}`), PLAIN_DICT), edit: rewritten(plain()) },
    "UTF-16 without a byte order mark": { before: (context) => context.stream(new Uint8Array(Buffer.from(PACKET, "utf16le")), PLAIN_DICT), edit: rewritten(plain()) }
  };
  for (const [label, row] of Object.entries(rows)) {
    const signed = await sign(await prepared(row.before, row.more || null));
    for (const [where, bytes] of (await placements(signed, row.edit)).slice(1)) {
      const report = await inspect(bytes);
      const [one] = report.signatures;
      const text = `${label}, ${where}: ${changes(one).join(" ")}`;
      assert.deepEqual(xmpItem(one), { code: "SIGN_CHANGE_METADATA", params: { what: "xmp", covered: false }, allowed: true, warning: true }, text);
      assert.deepEqual([levelOf(one), banner(report)], ["warnings", "warning"], text);
    }
  }
  // a /Length that is an object of its own and says more than the library reads (it scans to the first "endstream"; a
  // reader that resolves /Length takes the tail too, and with an unclosed comment in it finds no packet at all)
  const decoy = async () => {
    const saved = await prepared(plain());
    const doc = await PDFDocument.load(saved, { updateMetadata: false });
    const number = doc.catalog.get(PDFName.of("Metadata")).objectNumber;
    const data = `${Buffer.from(PACKET, "utf8").toString("latin1")}\nendstream\n<!-- never closed`;
    // (typed by hand, as one more saved version before anybody signs: a writer of the library would measure the data itself)
    return appendRaw(saved, (start, facts) => {
      const stream = `${number} 0 obj\n<< /Type /Metadata /Subtype /XML /Length ${facts.size} 0 R >>\nstream\n${data}\nendstream\nendobj\n`;
      const length = `${facts.size} 0 obj\n${data.length}\nendobj\n`;
      return `${stream}${length}${xrefTable(start + stream.length + length.length, facts, [[number, start, 0, "n"], [facts.size, start + stream.length, 0, "n"]], { size: facts.size + 1 })}`;
    });
  };
  const withDecoy = await decoy();
  const library = await PDFDocument.load(withDecoy, { updateMetadata: false });
  assert.equal(Buffer.from(library.context.lookup(library.catalog.get(PDFName.of("Metadata"))).getContents()).toString("utf8"), PACKET, "the library reads the packet up to the first \"endstream\"");
  const another = ({ context, catalog, catalogRef, name, allocate }) => {
    const metadata = allocate();
    context.assign(metadata, context.stream(utf8(PACKET), PLAIN_DICT));
    catalog.set(name("Metadata"), metadata);
    return { rewrite: [catalogRef, metadata] };
  };
  let signed = await sign(withDecoy);
  for (const [where, bytes] of (await placements(signed, another)).slice(1)) {
    const [one] = (await inspect(bytes)).signatures;
    assert.deepEqual([levelOf(one), xmpItem(one)], ["warnings", { code: "SIGN_CHANGE_METADATA", params: { what: "xmp", covered: false }, allowed: true, warning: true }], `a /Length readers resolve differently, ${where}: ${changes(one).join(" ")}`);
  }
  // /Subtype written as an object of its own that holds the name: readers resolve it, so the packet is plain ...
  let subtype = null;
  signed = await sign(await prepared(null, (doc) => {
    subtype = doc.context.register(PDFName.of("XML"));
    doc.catalog.set(PDFName.of("Metadata"), doc.context.register(doc.context.stream(utf8(PACKET), { Type: "Metadata", Subtype: subtype })));
  }));
  for (const [where, bytes] of (await placements(signed, rewritten(plain()))).slice(1)) {
    const [one] = (await inspect(bytes)).signatures;
    assert.deepEqual([levelOf(one), xmpItem(one).params], ["valid", { what: "xmp", covered: false, housekeeping: true }], `the name as an object of its own, ${where}: ${changes(one).join(" ")}`);
  }
  // ... and the object that holds the name is a part of the document: changing it (the packet is no longer read)
  // is not housekeeping of anything
  const renamed = ({ context }) => {
    context.assign(subtype, PDFName.of("Xml"));
    return { rewrite: [subtype] };
  };
  for (const [where, bytes] of await placements(signed, renamed)) {
    const report = await inspect(bytes);
    const [one] = report.signatures;
    assert.deepEqual([levelOf(one), banner(report)], ["invalid", "error"], `the name object changed, ${where}: ${changes(one).join(" ")}`);
    assert.ok(changes(one).includes("-SIGN_CHANGE_OBJECT") && words(one).details.includes(OBJECT_CHANGED), where);
    assert.deepEqual(xmpItem(one), { code: "SIGN_CHANGE_METADATA", params: { what: "xmp", covered: false }, allowed: true, warning: true }, `${where}: and the packet itself reads as changed`);
  }
});

test("readers: the plain reading of a packet is strict UTF-8 that is well formed; the statement reader alone still reads UTF-16 (M26.1)", () => {
  const text = xmpPacket();
  assert.deepEqual(readPlainXmpStatements(utf8(text)), readXmpStatements(utf8(text)));
  assert.deepEqual(readPlainXmpStatements(new Uint8Array(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, "utf8")]))), readXmpStatements(utf8(text)), "a UTF-8 byte order mark");
  assert.deepEqual(readPlainXmpStatements(new Uint8Array(0)), [], "an empty stream says nothing");
  for (const [label, bytes] of [
    ["UTF-16BE with a mark", utf16(text)],
    ["UTF-16LE with a mark", new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]))],
    ["UTF-16LE without a mark", new Uint8Array(Buffer.from(text, "utf16le"))],
    ["UTF-16BE without a mark", new Uint8Array(Buffer.from(text, "utf16le").swap16())],
    ["UTF-32", new Uint8Array(Buffer.concat([Buffer.from([0, 0, 0xfe, 0xff]), Buffer.from(text, "utf8")]))],
    ["bytes that are not UTF-8", new Uint8Array(Buffer.concat([Buffer.from(text, "utf8"), Buffer.from([0xff])]))],
    ["a NUL character in the text", utf8(text.replace("pdfSign test", `pdfSign${String.fromCharCode(0)}test`))],
    ["text in front of the first \"<\"", utf8(`junk${text}`)],
    ["not well formed", utf8(text.replace("</dc:title>", ""))]
  ]) assert.equal(readPlainXmpStatements(bytes), null, label);
  assert.notEqual(readXmpStatements(utf16(text)), null, "the tolerant reader reads UTF-16");
  assert.equal(readPlainXmpStatements("not bytes"), null);
});

test("readers: a signed part whose cross-reference data cannot be read: which packet a viewer has there is not known, so the answer is neither housekeeping nor a change (M26 with M29)", async () => {
  const base = await prepared(plain());
  const doc = await PDFDocument.load(base, { updateMetadata: false });
  const root = doc.context.trailerInfo.Root;
  const next = doc.context.largestObjectNumber + 1;
  // another object as the packet, with the same statements, and the catalog that names it: appended without any
  // cross-reference data (a parser in file order reads both)
  doc.catalog.set(PDFName.of("Metadata"), pdfLib.PDFRef.of(next, 0));
  const refreshed = Buffer.from(xmpPacket({ title: "PAID 12000 USD", modifyDate: "2026-11-16T10:00:00+07:00", metadataDate: "2026-11-16T10:00:01+07:00" }), "utf8").toString("latin1");
  const tail = `\n${root.objectNumber} 0 obj\n${doc.catalog.toString()}\nendobj\n${next} 0 obj\n<< /Type /Metadata /Subtype /XML /Length ${refreshed.length} >>\nstream\n${refreshed}\nendstream\nendobj\n`;
  const later = (prefix) => new Uint8Array(Buffer.concat([Buffer.from(prefix), Buffer.from(tail, "latin1")]));
  // with its cross-reference data intact the signed packet is the one a viewer reads: the same statements, housekeeping
  let result = await classifyChangesAfter(later(base), base.length);
  assert.deepEqual([result.classification, result.items.find((item) => item.code === "SIGN_CHANGE_METADATA" && item.params.what === "xmp")?.params], ["signatures-only", { what: "xmp", covered: false, housekeeping: true }]);
  // the same file with a last "startxref" that leads nowhere: nothing about the signed part can be confirmed
  const broken = Uint8Array.from(base);
  const offset = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(latin1(base))[1];
  replaceInPlace(broken, `startxref\n${offset}`, `startxref\n${"7".padStart(offset.length, "0")}`);
  result = await classifyChangesAfter(later(broken), broken.length);
  assert.deepEqual([result.classification, result.reason], ["unknown", "unreadable"], JSON.stringify(result.items));
  assert.ok(result.items.every((item) => item.allowed) && !result.items.some((item) => item.code === "SIGN_CHANGE_METADATA" && item.params.what === "xmp"), JSON.stringify(result.items));
  assert.deepEqual(result.items.find((item) => item.code === "SIGN_CHANGE_UNDETERMINED"), { code: "SIGN_CHANGE_UNDETERMINED", params: { reason: "unreadable" }, allowed: true });
});
