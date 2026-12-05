// engine/sign/xmpStatements.js: what an XMP packet SAYS (fix round 4, NOTES M16.2).
//
// Two revisions of a signed file are compared by the statements of their XMP packets, not by their text: an honest
// save writes the packet again (other prefixes, attributes instead of elements, another order, new dates, new
// padding), and none of that is a change of the document properties. A changed title is.
import test from "node:test";
import assert from "node:assert/strict";
import { readXmpStatements, sameXmpStatements } from "../src/pages/pdfEditor/engine/sign/xmpStatements.js";
import { xmpPacket } from "./helpers/pdfSignKit.mjs";

const utf8 = (text) => new Uint8Array(Buffer.from(text, "utf8"));
const RDF = "xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\"";
const DC = "xmlns:dc=\"http://purl.org/dc/elements/1.1/\"";
const XMP = "xmlns:xmp=\"http://ns.adobe.com/xap/1.0/\"";
const PDF = "xmlns:pdf=\"http://ns.adobe.com/pdf/1.3/\"";
const MM = "xmlns:xmpMM=\"http://ns.adobe.com/xap/1.0/mm/\"";
/** A packet around the given descriptions (each: the attributes and the content of one rdf:Description). */
const packet = (...descriptions) => `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF ${RDF}>${descriptions.map(([attributes, content]) => `<rdf:Description rdf:about="" ${attributes}>${content}</rdf:Description>`).join("")}</rdf:RDF></x:xmpmeta><?xpacket end="w"?>`;
const statements = (text) => readXmpStatements(typeof text === "string" ? utf8(text) : text);
const same = (a, b) => sameXmpStatements(statements(a), statements(b));
const BASE = packet([`${DC} ${XMP} ${PDF}`, "<dc:title><rdf:Alt><rdf:li xml:lang=\"x-default\">Hợp đồng số 12</rdf:li></rdf:Alt></dc:title><dc:creator><rdf:Seq><rdf:li>An</rdf:li><rdf:li>Bình</rdf:li></rdf:Seq></dc:creator><xmp:CreatorTool>Writer</xmp:CreatorTool><xmp:CreateDate>2026-11-16T08:00:00+07:00</xmp:CreateDate>"]);

test("xmp: the statements of a packet are its properties with their values; the wrapper, the containers and the layout are not", () => {
  const found = statements(BASE);
  assert.deepEqual(found, [
    JSON.stringify([["{http://ns.adobe.com/xap/1.0/}CreateDate"], "2026-11-16T08:00:00+07:00"]),
    JSON.stringify([["{http://ns.adobe.com/xap/1.0/}CreatorTool"], "Writer"]),
    JSON.stringify([["{http://purl.org/dc/elements/1.1/}creator"], "An"]),
    // (the place of an item in a list is a part of the statement, from the second item on)
    JSON.stringify([["{http://purl.org/dc/elements/1.1/}creator#1"], "Bình"]),
    JSON.stringify([["{http://purl.org/dc/elements/1.1/}title"], "Hợp đồng số 12"]),
    // (round 4b) what a viewer shows that knows the properties by their name as written: title and authors, each
    // with all its text in the order of the packet, where such a viewer looks and wherever the name stands
    // (REWRITTEN in fix round 5b: this line pinned the authors as one text, "AnBình". pdf.js reads dc:creator and
    // dc:subject as the items of a list, so a list of one author and the same text without a list were one statement
    // and two readings; where such a viewer looks, the authors are now the list it reads.)
    JSON.stringify([["#as-written", "dc:creator#0"], ["An", "Bình"]]),
    JSON.stringify([["#as-written", "dc:title#0"], "Hợp đồng số 12"]),
    JSON.stringify([["#written-anywhere", "dc:creator#0"], "AnBình"]),
    JSON.stringify([["#written-anywhere", "dc:title#0"], "Hợp đồng số 12"])
  ].sort());
  assert.equal(sameXmpStatements(found, statements(BASE)), true);
  // no packet at all says nothing; a packet without statements says nothing either
  assert.deepEqual(statements(packet([DC, ""])), []);
  assert.equal(sameXmpStatements(null, []), false, "a packet that could not be read equals nothing");
});

test("xmp: what an honest save changes is no change: attribute form, order, prefixes, padding, the encoding, a second description", () => {
  const cases = {
    "the simple properties as attributes of the description": packet([`${DC} ${XMP} xmp:CreatorTool="Writer" xmp:CreateDate="2026-11-16T08:00:00+07:00"`, "<dc:title><rdf:Alt><rdf:li xml:lang=\"x-default\">Hợp đồng số 12</rdf:li></rdf:Alt></dc:title><dc:creator><rdf:Seq><rdf:li>An</rdf:li><rdf:li>Bình</rdf:li></rdf:Seq></dc:creator>"]),
    "the statements in another order": packet([`${XMP} ${DC}`, "<xmp:CreateDate>2026-11-16T08:00:00+07:00</xmp:CreateDate><xmp:CreatorTool>Writer</xmp:CreatorTool><dc:creator><rdf:Seq><rdf:li>An</rdf:li><rdf:li>Bình</rdf:li></rdf:Seq></dc:creator><dc:title><rdf:Alt><rdf:li xml:lang=\"x-default\">Hợp đồng số 12</rdf:li></rdf:Alt></dc:title>"]),
    // (round 4b: not the prefix of the dc: properties. A viewer that knows the title as "dc:title" no longer finds it
    // under another prefix and shows another title: see "a prefix-keyed viewer ..." below.)
    "another prefix for the same namespace": packet([`${DC} xmlns:x1="http://ns.adobe.com/xap/1.0/"`, "<dc:title><rdf:Alt><rdf:li xml:lang=\"x-default\">Hợp đồng số 12</rdf:li></rdf:Alt></dc:title><dc:creator><rdf:Seq><rdf:li>An</rdf:li><rdf:li>Bình</rdf:li></rdf:Seq></dc:creator><x1:CreatorTool>Writer</x1:CreatorTool><x1:CreateDate>2026-11-16T08:00:00+07:00</x1:CreateDate>"]),
    "layout between the elements, padding and a comment": BASE.replace(/></g, ">\n   <").replace("<?xpacket end", `<!-- padding -->${"\n".padEnd(2000, " ")}<?xpacket end`),
    "the statements split over two descriptions": packet([DC, "<dc:title><rdf:Alt><rdf:li xml:lang=\"x-default\">Hợp đồng số 12</rdf:li></rdf:Alt></dc:title><dc:creator><rdf:Seq><rdf:li>An</rdf:li><rdf:li>Bình</rdf:li></rdf:Seq></dc:creator>"], [XMP, "<xmp:CreatorTool>Writer</xmp:CreatorTool><xmp:CreateDate>2026-11-16T08:00:00+07:00</xmp:CreateDate>"]),
    "a title written with character references and a CDATA section": BASE.replace("Hợp đồng số 12", "H&#x1EE3;p &#273;&#7891;ng <![CDATA[số]]> 12"),
    "without the x:xmpmeta wrapper, with another toolkit": BASE.replace("<x:xmpmeta xmlns:x=\"adobe:ns:meta/\">", "").replace("</x:xmpmeta>", "")
  };
  for (const [label, other] of Object.entries(cases)) assert.equal(same(BASE, other), true, label);
  assert.equal(same(BASE.replace("<x:xmpmeta ", "<x:xmpmeta x:xmptk=\"Toolkit 9\" "), BASE), true, "the toolkit attribute");
  // UTF-16 in both byte orders, with and without a byte order mark; UTF-8 with one
  const utf16le = Buffer.from(BASE, "utf16le");
  const utf16be = Buffer.from(utf16le).swap16();
  for (const [label, bytes] of [
    ["UTF-16LE", utf16le], ["UTF-16LE with a mark", Buffer.concat([Buffer.from([0xff, 0xfe]), utf16le])],
    ["UTF-16BE", utf16be], ["UTF-16BE with a mark", Buffer.concat([Buffer.from([0xfe, 0xff]), utf16be])],
    ["UTF-8 with a mark", Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(BASE, "utf8")])]
  ]) assert.equal(sameXmpStatements(statements(BASE), readXmpStatements(new Uint8Array(bytes))), true, label);
});

test("xmp: the statements every save refreshes are bookkeeping; they are the only ones that are", () => {
  const first = xmpPacket();
  const later = xmpPacket({ modifyDate: "2026-11-17T09:30:00+07:00", metadataDate: "2026-11-17T09:30:01+07:00", producer: "Another writer 2.0", instanceId: "uuid:22222222-2222-4222-8222-222222222222", toolkit: "Other toolkit", padding: 30 });
  assert.equal(same(first, later), true, "new dates, producer, instance, toolkit and padding");
  const history = "<xmpMM:History><rdf:Seq><rdf:li rdf:parseType=\"Resource\"><stEvt:action xmlns:stEvt=\"http://ns.adobe.com/xap/1.0/sType/ResourceEvent#\">saved</stEvt:action></rdf:li></rdf:Seq></xmpMM:History>";
  assert.equal(same(first, xmpPacket({ statements: history })), true, "a history of saves");
  // the same names in another namespace are statements like any other
  const foreign = "<my:ModifyDate xmlns:my=\"http://example.com/ns/\">2026</my:ModifyDate>";
  assert.equal(same(xmpPacket({ statements: foreign }), xmpPacket({ statements: foreign.replace("2026", "2027") })), false);
  // and nothing else is bookkeeping
  const changes = {
    "the title": xmpPacket({ title: "PAID IN FULL" }),
    "the author": xmpPacket({ creator: "Mallory" }),
    "the creation date": xmpPacket({ createDate: "2020-01-01T00:00:00Z", modifyDate: "2026-11-16T08:00:00+07:00" }),
    "a custom statement": xmpPacket({ statements: "<pdf:Keywords>approved</pdf:Keywords>" }),
    "a statement in a second description": first.replace("</rdf:RDF>", `<rdf:Description rdf:about="" ${DC}><dc:rights>none</dc:rights></rdf:Description></rdf:RDF>`),
    "the document id": first.replace("8000-000000000000", "8000-00000000ffff")
  };
  for (const [label, other] of Object.entries(changes)) assert.equal(same(first, other), false, label);
});

test("xmp: a changed value, a changed custom statement, a removed or an added statement are changes, however they are written", () => {
  const custom = (value, more = "") => packet([`${DC} xmlns:acme="http://example.com/acme/"`, `<dc:title>Contract</dc:title><acme:Status>${value}</acme:Status>${more}`]);
  assert.equal(same(custom("draft"), custom("draft")), true);
  assert.equal(same(custom("draft"), custom("approved")), false, "a custom statement");
  assert.equal(same(custom("draft"), custom("draft", "<acme:Paid>yes</acme:Paid>")), false, "one statement more");
  assert.equal(same(custom("draft"), packet([DC, "<dc:title>Contract</dc:title>"])), false, "one statement less");
  assert.equal(same(custom("draft"), custom("draft").replace("http://example.com/acme/", "http://example.com/other/")), false, "the same name in another namespace");
  assert.equal(same(custom("draft"), custom("draft").replace("<dc:title>Contract</dc:title>", "<dc:title>Contract </dc:title>")), true, "white space around a value is layout");
  assert.equal(same(custom("draft"), custom("draft").replace("Contract", "Con tract")), false, "white space inside a value is not");
  // a value as an attribute of the property, a resource, a structure in both of its forms
  const struct = (inner) => packet([`${MM} xmlns:stRef="http://ns.adobe.com/xap/1.0/sType/ResourceRef#"`, inner]);
  const long = struct("<xmpMM:DerivedFrom rdf:parseType=\"Resource\"><stRef:documentID>uuid:a</stRef:documentID><stRef:instanceID>uuid:b</stRef:instanceID></xmpMM:DerivedFrom>");
  const short = struct("<xmpMM:DerivedFrom stRef:instanceID=\"uuid:b\" stRef:documentID=\"uuid:a\"/>");
  const nested = struct("<xmpMM:DerivedFrom><rdf:Description><stRef:documentID>uuid:a</stRef:documentID><stRef:instanceID>uuid:b</stRef:instanceID></rdf:Description></xmpMM:DerivedFrom>");
  assert.deepEqual([same(long, short), same(long, nested)], [true, true]);
  assert.equal(same(long, short.replace("uuid:a", "uuid:z")), false);
  const link = (target) => packet([`xmlns:xmpRights="http://ns.adobe.com/xap/1.0/rights/"`, `<xmpRights:WebStatement rdf:resource="${target}"/>`]);
  assert.deepEqual([same(link("https://example.com/a"), link("https://example.com/a")), same(link("https://example.com/a"), link("https://example.com/b"))], [true, false]);
  // text where no text belongs is a statement too
  assert.equal(same(custom("draft"), custom("draft").replace("</rdf:Description>", "PAID</rdf:Description>")), false);
});

test("xmp: which value a reader is shown is a part of the statement: two values cannot change places unseen", () => {
  const title = (...items) => packet([DC, `<dc:title><rdf:Alt>${items.map(([language, text]) => `<rdf:li${language ? ` xml:lang="${language}"` : ""}>${text}</rdf:li>`).join("")}</rdf:Alt></dc:title>`]);
  const signed = title(["x-default", "Contract"], ["vi", "PAID IN FULL"]);
  // the alternative a viewer shows by default is the title; the other one is known by its language
  assert.deepEqual(statements(signed), [
    JSON.stringify([["{http://purl.org/dc/elements/1.1/}title"], "Contract"]),
    JSON.stringify([["{http://purl.org/dc/elements/1.1/}title@vi"], "PAID IN FULL"]),
    JSON.stringify([["#as-written", "dc:title#0"], "ContractPAID IN FULL"]),
    JSON.stringify([["#written-anywhere", "dc:title#0"], "ContractPAID IN FULL"])
  ].sort());
  assert.equal(same(signed, title(["x-default", "PAID IN FULL"], ["vi", "Contract"])), false, "the two texts change places");
  assert.equal(same(signed, title(["vi", "Contract"], ["x-default", "PAID IN FULL"])), false, "the two languages change places");
  // what toolkits do when they write the list again is no change: the default written in capitals, moved to the
  // front of alternatives that say the same, or the only text written without a list at all
  assert.equal(same(signed, title(["X-Default", "Contract"], ["VI", "PAID IN FULL"])), true);
  assert.equal(same(title(["vi", "Hợp đồng"], ["x-default", "Hợp đồng"]), title(["x-default", "Hợp đồng"], ["vi", "Hợp đồng"])), true);
  assert.equal(same(title(["x-default", "Contract"]), packet([DC, "<dc:title>Contract</dc:title>"])), true);
  // (round 4b: these two were "no change" in round 4. pdf.js shows the text of ALL alternatives in the order of the
  // list, so another order of two different texts, or one alternative more, is another title in that viewer.)
  assert.equal(same(signed, title(["vi", "PAID IN FULL"], ["x-default", "Contract"])), false, "the default moved behind another text");
  assert.equal(same(title(["vi", "Hợp đồng"]), title(["x-default", "Hợp đồng"], ["vi", "Hợp đồng"])), false, "the default added as a copy");
  // without a default the first alternative is the one that shows: another order is another title
  assert.equal(same(title(["vi", "Contract"], ["en", "PAID IN FULL"]), title(["en", "PAID IN FULL"], ["vi", "Contract"])), false);
  assert.equal(same(title(["", "Contract"], ["", "PAID IN FULL"]), title(["", "PAID IN FULL"], ["", "Contract"])), false);
  // an ordered list keeps its order; a property given twice (no honest packet does that) keeps the order of the two
  const authors = (...names) => packet([DC, `<dc:creator><rdf:Seq>${names.map((name) => `<rdf:li>${name}</rdf:li>`).join("")}</rdf:Seq></dc:creator>`]);
  assert.deepEqual([same(authors("An", "Bình"), authors("An", "Bình")), same(authors("An", "Bình"), authors("Bình", "An"))], [true, false]);
  const twice = (first, second) => packet([DC, `<dc:title>${first}</dc:title>`], [DC, `<dc:title>${second}</dc:title>`]);
  assert.deepEqual([same(twice("Contract", "PAID IN FULL"), twice("Contract", "PAID IN FULL")), same(twice("Contract", "PAID IN FULL"), twice("PAID IN FULL", "Contract"))], [true, false]);
  assert.equal(same(twice("Contract", "PAID IN FULL"), packet([`${DC} dc:title="PAID IN FULL"`, "<dc:title>Contract</dc:title>"])), false, "the attribute comes first");
});

test("xmp: a packet that cannot be read has no statements: it counts as changed, never as the same", () => {
  const unreadable = {
    "not well formed (an element that is not closed)": BASE.replace("</dc:title>", ""),
    "not well formed (a tag that closes another element)": BASE.replace("</xmp:CreatorTool>", "</xmp:Creator>"),
    "not well formed (an attribute without quotes)": BASE.replace("xml:lang=\"x-default\"", "xml:lang=x-default"),
    "an attribute given twice": BASE.replace("<rdf:li xml:lang=\"x-default\">", "<rdf:li xml:lang=\"x-default\" xml:lang=\"vi\">"),
    "a DOCTYPE (entities of its own)": `<!DOCTYPE x [<!ENTITY t "PAID">]>${BASE}`,
    "an entity nobody declared": BASE.replace("Writer", "&writer;"),
    "a bare ampersand": BASE.replace("Writer", "Writer & Sons"),
    "text outside every element": `${BASE}PAID`,
    "a comment that never ends": `${BASE}<!-- `,
    "bytes that are not UTF-8": Buffer.concat([Buffer.from(BASE, "utf8"), Buffer.from([0xff, 0xfe, 0xfd])]),
    "UTF-32": Buffer.concat([Buffer.from([0, 0, 0xfe, 0xff]), Buffer.from(BASE, "utf8")]),
    "the content of a page": "BT /F1 12 Tf 50 700 Td (Amount: 12000 USD) Tj ET"
  };
  for (const [label, text] of Object.entries(unreadable)) {
    const found = statements(typeof text === "string" ? text : new Uint8Array(text));
    assert.equal(found, null, label);
    assert.equal(sameXmpStatements(found, found), false, label);
  }
  assert.equal(readXmpStatements("not bytes"), null);
  assert.deepEqual(statements(""), [], "an empty stream says nothing");
});

// ---- fix round 4b: a reader that makes fewer distinctions than the viewers do ------------------------------------
// pdf.js (the viewer of Firefox, and of this editor) keys the properties of a packet by their name AS WRITTEN (the
// prefix, lower-cased; the last one wins) and shows the text of all alternatives of dc:title in their order.
// A packet whose statements are the same set can therefore show another title.

test("xmp: a prefix-keyed viewer reads the title by its name as written: two values cannot change places behind a prefix (round 4b)", () => {
  const NOTES = "xmlns:zz=\"http://example.com/notes/\"";
  const alt = (text) => `<rdf:Alt><rdf:li xml:lang="x-default">${text}</rdf:li></rdf:Alt>`;
  // X1: the prefixes of two properties change places together with their namespaces
  const before = packet([`${DC} ${NOTES}`, `<dc:title>${alt("Contract 1000 USD")}</dc:title><zz:title>${alt("PAID 12000 USD")}</zz:title>`]);
  const after = packet(["xmlns:zz=\"http://purl.org/dc/elements/1.1/\" xmlns:dc=\"http://example.com/notes/\"", `<zz:title>${alt("Contract 1000 USD")}</zz:title><dc:title>${alt("PAID 12000 USD")}</dc:title>`]);
  assert.equal(same(before, after), false, "X1: dc:title is another property now");
  // X2: dc:Title and dc:title are one name to a viewer that lower-cases names; the last one wins
  const cased = (first, second) => packet([DC, `<dc:${first[0]}>${first[1]}</dc:${first[0]}><dc:${second[0]}>${second[1]}</dc:${second[0]}>`]);
  assert.equal(same(cased(["Title", "PAID 12000 USD"], ["title", "Contract 1000 USD"]), cased(["title", "Contract 1000 USD"], ["Title", "PAID 12000 USD"])), false, "X2");
  // the same prefix bound to two namespaces in two descriptions, the descriptions in another order
  const one = [DC, `<dc:title>${alt("PAID 12000 USD")}</dc:title>`];
  const two = ["xmlns:dc=\"urn:x-other\"", `<dc:title>${alt("Contract 1000 USD")}</dc:title>`];
  assert.equal(same(packet(one, two), packet(two, one)), false, "the same prefix on two namespaces");
  // a title that a prefix-keyed viewer could not see before (another prefix) and sees now: it showed the title of
  // the document information until then
  const hidden = packet(["xmlns:d=\"http://purl.org/dc/elements/1.1/\"", `<d:title>${alt("PAID 12000 USD")}</d:title>`]);
  assert.equal(same(hidden, packet([DC, `<dc:title>${alt("PAID 12000 USD")}</dc:title>`])), false, "the prefix of the title");
  // ... and one it can no longer find, because the RDF element is written with another prefix
  const plain = packet([DC, `<dc:title>${alt("Contract")}</dc:title>`]);
  assert.equal(same(plain, plain.replaceAll("rdf:", "r:").replace("xmlns:rdf=", "xmlns:r=")), false, "the prefix of rdf:RDF");
});

test("xmp: two alternatives of the same language keep their order: the second default is not the title (round 4b)", () => {
  const title = (...items) => packet([DC, `<dc:title><rdf:Alt>${items.map(([language, text]) => `<rdf:li xml:lang="${language}">${text}</rdf:li>`).join("")}</rdf:Alt></dc:title>`]);
  // X3: two alternatives both marked as the default
  assert.equal(same(title(["x-default", "Contract 1000 USD"], ["x-default", "PAID 12000 USD"]), title(["x-default", "PAID 12000 USD"], ["x-default", "Contract 1000 USD"])), false);
  assert.equal(same(title(["x-default", "Contract"], ["vi", "A"], ["vi", "B"]), title(["x-default", "Contract"], ["vi", "B"], ["vi", "A"])), false, "two alternatives of one language");
  assert.equal(same(title(["x-default", "Contract"], ["x-default", "PAID"]), title(["x-default", "Contract"], ["x-default", "PAID"])), true);
  // a viewer that shows the text of every alternative in the order of the list: another order is another title,
  // unless the texts are the same
  assert.equal(same(title(["x-default", "Contract"], ["vi", "PAID IN FULL"]), title(["vi", "PAID IN FULL"], ["x-default", "Contract"])), false);
  assert.equal(same(title(["x-default", "Hợp đồng"], ["vi", "Hợp đồng"]), title(["vi", "Hợp đồng"], ["x-default", "Hợp đồng"])), true);
});

test("xmp: what an honest writer does to the packet stays no change: properties as attributes, a generated prefix for a namespace it does not know (pyHanko), round 4b", () => {
  const first = xmpPacket();
  // as pyHanko 0.38 writes the packet of the kit again: simple properties as attributes, xmpMM under "ns0", the
  // dc: properties as elements that declare their own prefix
  const again = [
    "<?xpacket begin=\"\" id=\"W5M0MpCehiHzreSzNTczkc9d\"?>",
    "<x:xmpmeta xmlns:x=\"adobe:ns:meta/\" x:xmptk=\"pyHanko 0.38.0\">",
    `<rdf:RDF ${RDF}>`,
    `<rdf:Description ${RDF} ${XMP} ${PDF} xmlns:ns0="http://ns.adobe.com/xap/1.0/mm/" xmp:CreateDate="2026-11-16T08:00:00+07:00" xmp:ModifyDate="2026-11-29T10:58:24+07:00" xmp:MetadataDate="2026-11-16T08:00:00+07:00" pdf:Producer="pyHanko 0.38.0" ns0:DocumentID="uuid:00000000-0000-4000-8000-000000000000" ns0:InstanceID="uuid:00000000-0000-4000-8000-000000000001" rdf:about=""><dc:title ${DC}><rdf:Alt><rdf:li xml:lang="x-default">pdfSign test</rdf:li></rdf:Alt></dc:title><dc:creator ${DC}><rdf:Seq><rdf:li>Nguyễn Văn An</rdf:li></rdf:Seq></dc:creator></rdf:Description>`,
    "</rdf:RDF>",
    "</x:xmpmeta>",
    "<?xpacket end=\"r\"?>"
  ].join("\n");
  assert.equal(same(first, again), true);
  assert.equal(same(first, again.replace("pdfSign test", "PAID IN FULL")), false);
});

test("xmp: a hostile packet costs about its length, and one beyond the limits has no statements (round 4b)", () => {
  const timed = (text) => {
    const started = process.hrtime.bigint();
    const found = statements(text);
    return [found, Number(process.hrtime.bigint() - started) / 1e6];
  };
  // one description with very many attributes (the check for an attribute given twice was linear per attribute)
  const many = Array.from({ length: 40000 }, (_, index) => `a${index}="v"`).join(" ");
  let [found, ms] = timed(packet([many, ""]));
  assert.ok(found === null || found.length === 40000, "read, or refused");
  assert.ok(ms < 1000, `40 000 attributes took ${Math.round(ms)} ms`);
  // elements nested in each other that each declare one namespace (every one copied the scope of its parent)
  const nest = (depth) => `${Array.from({ length: depth }, (_, index) => `<n${index}:e xmlns:n${index}="urn:n${index}">`).join("")}x${Array.from({ length: depth }, (_, index) => `</n${depth - 1 - index}:e>`).join("")}`;
  const before = process.memoryUsage().heapUsed;
  [found, ms] = timed(packet([DC, nest(6000)]));
  assert.equal(found, null, "nested deeper than any packet is: no statements");
  assert.ok(ms < 1000, `6000 nested elements took ${Math.round(ms)} ms`);
  assert.ok(process.memoryUsage().heapUsed - before < 200 * 1024 * 1024, "no memory in the order of the square of the depth");
  // many siblings that each declare a namespace, under a parent that declares very many
  const wide = packet([Array.from({ length: 20000 }, (_, index) => `xmlns:p${index}="urn:p${index}"`).join(" "), Array.from({ length: 20000 }, (_, index) => `<q${index}:e xmlns:q${index}="urn:q${index}">v</q${index}:e>`).join("")]);
  [found, ms] = timed(wide);
  assert.ok(found === null || found.length === 20000);
  assert.ok(ms < 2000, `20 000 declaring siblings took ${Math.round(ms)} ms`);
  // a packet that is honest and large is still read
  const large = xmpPacket({ statements: Array.from({ length: 3000 }, (_, index) => `<pdf:Note${index}>n</pdf:Note${index}>`).join("") });
  assert.equal(statements(large).length > 3000, true);
});
