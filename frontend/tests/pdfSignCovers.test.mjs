// engine/sign inspectSignatures + revisionDiff.js: WHO stands behind what was changed after a signature
// (fix round 4, NOTES M16; the reviewer's "a timestamp of anybody covers earlier changes").
//
// Only a later SIGNATURE that verifies stands behind anything. A document timestamp says when: it covers nothing
// that was changed before it or in its own revision, whoever issued it. So document properties are judged by WHAT
// changed: what every save refreshes (/ModDate, /Producer, their mirrors and the bookkeeping of the XMP packet) is
// explained whoever wrote it; a changed title, author ... or a removed /Perms needs a signature behind it.
// And one property of the whole check, tested as such: nothing anybody can make (white space, a timestamp of a
// self-made authority, validation data) ever improves what a reader is told.
// The other direction has the same weight: files of honest long-term-validation tools keep "Valid".
import test from "node:test";
import assert from "node:assert/strict";
import { createSelfSigned, inspectSignatures, loadPkcs12, signPdf } from "../src/pages/pdfEditor/engine/sign/index.js";
import { describeCode } from "../src/pages/pdfEditor/messages.js";
import { LEVEL_RANK, bannerOf, describeIntegrity, integrityOf, levelOf, summarize } from "../src/pages/pdfEditor/signing/verdict.js";
import { pdfLib } from "./helpers/pdfTestKit.mjs";
import { CERTS, KEYS, P12, PASSWORD } from "./helpers/pdfSignFixtures.mjs";
import {
  appendContentRevision, appendDocumentTimestamp, appendRaw, appendRevision, appendSignatureField, appendTypedSignatureField, appendValidationData, latin1, makeSignablePdf, makeTestCertificate, quadrantPng, refreshProperties,
  withXmpPacket, xmpPacket, xrefTable
} from "./helpers/pdfSignKit.mjs";

const { PDFDocument, PDFName, PDFRef, PDFString, PDFHexString } = pdfLib;
const SIGNED_AT = new Date("2026-11-16T01:00:00Z");
const LATER = new Date("2026-11-16T02:00:00Z");
const NOW = new Date("2026-11-16T03:00:00Z");
const PROPERTIES_CHANGED = "The document properties were changed after this signature, and no signature covers that change.";
const PROPERTIES_UPDATED = "The document properties were updated.";
const SETTING_CHANGED = "A document setting was changed after this signature, and no signature covers that change.";
const SETTING_UPDATED = "A document setting that signing may update was changed.";
const MARKER_GONE = "The entry that names this signature as the certification of the document was removed or changed after signing.";
const DATA_APPENDED = "Data was appended to the file after this signature without changing the document. No signature covers that data.";
const EARLIER = "This signature covers an earlier version of the document.";

const signers = {};
const made = {};
test.before(async () => {
  signers.one = await loadPkcs12(P12.aes256.bytes, PASSWORD);
  signers.two = await loadPkcs12(P12.signer2.bytes, PASSWORD);
  made.pdf = await makeSignablePdf({ objectStreams: false });
  made.withXmp = await withXmpPacket(made.pdf);
  made.signed = (await signPdf(made.pdf, { signer: signers.one, signingTime: SIGNED_AT })).bytes;
  made.signedXmp = (await signPdf(made.withXmp, { signer: signers.one, signingTime: SIGNED_AT })).bytes;
  // a document with usage rights: /Perms holds an entry that is NOT the marker of a certification (round 5, M27)
  const rights = await PDFDocument.load(made.pdf, { updateMetadata: false });
  rights.catalog.set(PDFName.of("Perms"), rights.context.obj({ UR3: rights.context.obj({ Type: "Sig" }) }));
  made.withRights = await rights.save({ useObjectStreams: false, updateFieldAppearances: false });
  const mallory = makeTestCertificate({ commonName: "Mallory TSA", extendedKeyUsage: ["1.3.6.1.5.5.7.3.8"] });
  made.anyTsa = { certificate: mallory.certificate, privateKeyPkcs8: mallory.privateKeyPkcs8 };
  // a service whose certificate leads to the root the reader trusts: a timestamp of it covers nothing either
  made.knownTsa = { certificate: CERTS.signer1, privateKeyPkcs8: KEYS.signer1 };
});

const t = (text, params = {}) => String(text).replace(/\{(\w+)\}/g, (whole, name) => (name in params ? String(params[name]) : whole));
const inspect = (bytes) => inspectSignatures(bytes, { trustedCertificates: [CERTS.rootCa], now: NOW });
const sign = async (bytes, options = {}) => (await signPdf(bytes, { signer: signers.one, signingTime: SIGNED_AT, ...options })).bytes;
const signAgain = async (bytes, options = {}) => (await signPdf(bytes, { signer: signers.two, signingTime: LATER, ...options })).bytes;
const stamp = (bytes, options = {}) => appendDocumentTimestamp(bytes, { tsa: made.anyTsa, ...options });
const utf8 = (text) => new Uint8Array(Buffer.from(text, "utf8"));
const plus = (bytes, tail) => new Uint8Array(Buffer.concat([Buffer.from(bytes), Buffer.from(tail, "latin1")]));
const facts = (signature) => [signature.digestMatches, signature.signatureValid, signature.coverage.status, signature.verdict];
const codes = (signature) => signature.problems.map((entry) => `${entry.code}:${entry.severity}`);
/** "+CODE" explained, "?CODE" allowed but explained by nothing (a warning), "-CODE" not allowed. */
const changes = (signature) => signature.changesAfterSigning.items.map((item) => `${item.allowed ? (item.warning ? "?" : "+") : "-"}${item.code}`);
const unexplainedOf = (signature) => signature.changesAfterSigning.items.filter((entry) => entry.warning).map((entry) => entry.code);
const item = (signature, code) => signature.changesAfterSigning.items.find((entry) => entry.code === code) || null;
const words = (signature) => describeIntegrity(integrityOf(signature), t, (change) => describeCode(change.code, change.params));
const bannerOfReport = (report) => bannerOf(summarize([{ sourceId: "s", name: "x.pdf", status: "done", report }]));
const bannerWords = (report) => {
  const banner = bannerOfReport(report);
  return [banner.tone, t(banner.text, banner.params)];
};
const changeTitle = (bytes, title = "PAID IN FULL") => appendRevision(bytes, ({ context, infoRef, name }) => {
  context.lookup(infoRef).set(name("Title"), PDFString.of(title));
  return { rewrite: [infoRef] };
});
const dropPerms = (bytes) => appendRevision(bytes, ({ catalog, catalogRef, name }) => {
  catalog.delete(name("Perms"));
  return { rewrite: [catalogRef] };
});
/** An edit that takes the usage rights (/Perms /UR3) of made.withRights away and leaves every other entry of /Perms. */
const lessRights = ({ context, catalog, catalogRef, name }) => {
  context.lookup(catalog.get(name("Perms"))).delete(name("UR3"));
  return { rewrite: [catalogRef] };
};
const dropRights = (bytes) => appendRevision(bytes, lessRights);

test("covers: a document timestamp covers nothing: a changed title or a removed /Perms reads after it as before it (M16.1)", async () => {
  const certified = await sign(made.pdf, { certify: 1 });
  // (fix round 5, NOTES M27: the row "a no-changes certification, /Perms removed" expected the sentence about a
  // document setting here. /Perms held the marker of that certification: its own card now says that the entry that
  // names it was removed, and tests/pdfSignMarker.test.mjs has that case at every level. An entry of /Perms that is
  // no marker, the usage rights of the two rows below, is the setting nobody covers that M16.1 is about.)
  const cases = [
    ["a signature, the title changed in an unsigned revision", await changeTitle(made.signed), "?SIGN_CHANGE_METADATA", PROPERTIES_CHANGED, "valid-with-warnings", "warnings", "warning"],
    ["a no-changes certification, the title changed", await changeTitle(certified), "?SIGN_CHANGE_METADATA", PROPERTIES_CHANGED, "invalid", "invalid", "error"],
    ["a no-changes certification, /Perms removed", await dropPerms(certified), "?SIGN_CHANGE_CATALOG_ENTRY", MARKER_GONE, "invalid", "invalid", "error"],
    ["a signature, the usage rights in /Perms removed", await dropRights(await sign(made.withRights)), "?SIGN_CHANGE_CATALOG_ENTRY", SETTING_CHANGED, "valid-with-warnings", "warnings", "warning"],
    ["a no-changes certification, the usage rights in /Perms removed", await dropRights(await sign(made.withRights, { certify: 1 })), "?SIGN_CHANGE_CATALOG_ENTRY", SETTING_CHANGED, "invalid", "invalid", "error"]
  ];
  for (const [label, changed, expected, sentence, verdict, level, tone] of cases) {
    const files = [
      ["nothing after it", changed],
      ["an invisible timestamp of a self-made authority", await stamp(changed)],
      ["an invisible timestamp of an authority the reader's root vouches for", await stamp(changed, { tsa: made.knownTsa })],
      ["two timestamps", await stamp(await stamp(changed), { fieldName: "Timestamp2" })]
    ];
    for (const [after, bytes] of files) {
      const where = `${label}; ${after}`;
      const report = await inspect(bytes);
      const [one] = report.signatures;
      assert.deepEqual(facts(one), [true, true, "revision", verdict], where);
      assert.ok(changes(one).includes(expected), `${where}: ${changes(one).join(" ")}`);
      assert.equal(one.changesAfterSigning.items.find((entry) => entry.warning).params.covered, false, where);
      assert.equal(codes(one).includes("SIGN_DOCMDP_VIOLATION:error"), verdict === "invalid", where);
      assert.deepEqual([levelOf(one), bannerOfReport(report).tone], [level, tone], where);
      const said = words(one);
      assert.equal(said.tone, "warn", where);
      assert.ok(said.details.includes(sentence), `${where}: ${JSON.stringify(said.details)}`);
      assert.doesNotMatch(JSON.stringify(said), /properties were updated|signing may update/, where);
    }
  }
});

test("covers: nor does a timestamp cover what its own revision changes (M16.1: the change moves into the timestamp's revision)", async () => {
  const certified = await sign(made.pdf, { certify: 1 });
  const newTitle = refreshProperties({ modDate: null, info: { Title: "PAID IN FULL" } });
  const lessPerms = ({ catalog, catalogRef, name }) => {
    catalog.delete(name("Perms"));
    return { rewrite: [catalogRef] };
  };
  const cases = [
    ["the title of the document information", await stamp(made.signed, { alongside: newTitle }), "?SIGN_CHANGE_METADATA", "info", PROPERTIES_CHANGED, "warnings"],
    ["the title in the XMP packet", await stamp(made.signedXmp, { alongside: refreshProperties({ modDate: null, packet: xmpPacket({ title: "PAID IN FULL" }) }) }), "?SIGN_CHANGE_METADATA", "xmp", PROPERTIES_CHANGED, "warnings"],
    ["the title, under a no-changes certification", await stamp(certified, { alongside: newTitle }), "?SIGN_CHANGE_METADATA", "info", PROPERTIES_CHANGED, "invalid"],
    // (round 5, M27: the marker of the certification is told as what it is on that certification's card; an entry
    // of /Perms that is no marker stays the setting nobody covers)
    ["/Perms, under a no-changes certification", await stamp(certified, { alongside: lessPerms }), "?SIGN_CHANGE_CATALOG_ENTRY", null, MARKER_GONE, "invalid"],
    ["the usage rights in /Perms, under a no-changes certification", await stamp(await sign(made.withRights, { certify: 1 }), { alongside: lessRights }), "?SIGN_CHANGE_CATALOG_ENTRY", null, SETTING_CHANGED, "invalid"],
    ["the usage rights in /Perms", await stamp(await sign(made.withRights), { alongside: lessRights }), "?SIGN_CHANGE_CATALOG_ENTRY", null, SETTING_CHANGED, "warnings"]
  ];
  for (const [label, bytes, expected, what, sentence, level] of cases) {
    const report = await inspect(bytes);
    const [one, two] = report.signatures;
    assert.deepEqual([two.kind, two.verdict, two.coverage.status], ["document-timestamp", "valid", "whole-file"], label);
    assert.ok(changes(one).includes(expected), `${label}: ${changes(one).join(" ")}`);
    if (what) assert.deepEqual(item(one, "SIGN_CHANGE_METADATA").params, { what, covered: false }, label);
    assert.deepEqual([levelOf(one), bannerOfReport(report).tone], [level, level === "invalid" ? "error" : "warning"], label);
    assert.deepEqual(words(one), { tone: "warn", text: `${EARLIER} Added later: 1 timestamp.`, details: [sentence] }, label);
  }
});

test("covers: a later signature that verifies stands behind what was changed before it: properties and /Perms are named, not warned about (M16.1, M16.3, M20.2)", async () => {
  // the title changes in a revision nobody signed; then a second signer signs the file as it is
  let [one, two] = (await inspect(await signAgain(await changeTitle(made.signed)))).signatures;
  assert.deepEqual([facts(one), facts(two)], [[true, true, "revision", "valid"], [true, true, "whole-file", "valid"]]);
  assert.deepEqual(item(one, "SIGN_CHANGE_METADATA"), { code: "SIGN_CHANGE_METADATA", params: { what: "info", covered: true }, allowed: true });
  assert.deepEqual([levelOf(one), words(one)], ["valid", { tone: "info", text: `${EARLIER} Added later: 1 signature.`, details: [PROPERTIES_UPDATED] }]);
  // a timestamp between the change and the signature takes nothing away: the signature covers everything before it
  let report = await inspect(await signAgain(await stamp(await changeTitle(made.signed))));
  [one] = report.signatures;
  assert.deepEqual(report.signatures.map((entry) => entry.kind), ["signature", "document-timestamp", "signature"]);
  assert.deepEqual([one.verdict, item(one, "SIGN_CHANGE_METADATA").params, levelOf(one)], ["valid", { what: "info", covered: true }, "valid"]);
  assert.deepEqual(words(one).details, [PROPERTIES_UPDATED]);
  // (fix round 5, NOTES M27: this part took the WHOLE /Perms away after a certification of level 2 and expected
  // "valid" with the sentence below under a later trusted signer. /Perms held the marker of that certification, and
  // no later signer stands behind taking that away: tests/pdfSignMarker.test.mjs. What M16.3 decides stays for an
  // entry of /Perms that is no marker: the usage rights that the software of a later signer drops.)
  // usage rights taken away after a certification that allows signing: with a signature behind it the card names it ...
  const certified = await sign(made.withRights, { certify: 2 });
  report = await inspect(await signAgain(await dropRights(certified)));
  let [lock] = report.signatures;
  assert.deepEqual([lock.docMdp.level, lock.verdict, levelOf(lock)], [2, "valid", "valid"]);
  assert.deepEqual(item(lock, "SIGN_CHANGE_CATALOG_ENTRY"), { code: "SIGN_CHANGE_CATALOG_ENTRY", params: { key: "Perms", covered: true }, allowed: true });
  assert.deepEqual(words(lock), { tone: "info", text: `${EARLIER} Added later: 1 signature.`, details: [SETTING_UPDATED] });
  // ... the marker itself has nobody behind it, whoever signs afterwards
  [lock] = (await inspect(await signAgain(await dropPerms(certified)))).signatures;
  assert.deepEqual([lock.verdict, levelOf(lock), item(lock, "SIGN_CHANGE_CATALOG_ENTRY").params], ["invalid", "invalid", { key: "Perms", covered: true, marker: true }]);
  assert.ok(codes(lock).includes("SIGN_DOCMDP_VIOLATION:error") && words(lock).details.includes(MARKER_GONE) && !words(lock).details.includes(SETTING_UPDATED));
  // ... with a timestamp behind it, it is what it is without the timestamp: a change nobody signed
  for (const bytes of [await dropRights(certified), await stamp(await dropRights(certified))]) {
    [lock] = (await inspect(bytes)).signatures;
    assert.deepEqual([lock.verdict, levelOf(lock), item(lock, "SIGN_CHANGE_CATALOG_ENTRY").params, item(lock, "SIGN_CHANGE_CATALOG_ENTRY").warning], ["valid-with-warnings", "warnings", { key: "Perms", covered: false }, true]);
    assert.ok(words(lock).details.includes(SETTING_CHANGED));
  }
});

test("covers: a signature of a certificate anybody can make stands behind nothing but itself (check round 4-1, M16.7)", async () => {
  // a self-made certificate verifies as a signature, but nobody the reader knows stands behind it: it explains its
  // own field and appearance (M20.3), and it covers nothing that was changed before it
  const stranger = await createSelfSigned({ commonName: "Mallory", keyType: "P-256", now: new Date("2026-01-01T00:00:00Z"), years: 2 });
  const byStranger = async (bytes, options = {}) => (await signPdf(bytes, { signer: stranger, signingTime: LATER, ...options })).bytes;
  const visible = { pageIndex: 0, rect: [300, 60, 480, 120], png: quadrantPng() };
  const rows = {
    "the title changed": await changeTitle(made.signed),
    // (round 5, M27: this row removed the whole /Perms, which held the marker of the certification: Invalid now,
    // whoever signs. The usage rights are the entry of /Perms that is a setting.)
    "usage rights removed from /Perms after a certification that allows signing": await dropRights(await sign(made.withRights, { certify: 2 })),
    "junk after the end": plus(made.signed, "\n% trailing junk that no signature covers\n"),
    "a revision that changes nothing": appendRaw(made.signed, (start, trailer) => xrefTable(start, trailer, []))
  };
  for (const [label, bytes] of Object.entries(rows)) {
    const before = await inspect(bytes);
    assert.equal(levelOf(before.signatures[0]), "warnings", label);
    for (const [how, after] of [["invisible", await byStranger(bytes)], ["visible", await byStranger(bytes, { appearance: visible })], ["then a timestamp", await stamp(await byStranger(bytes))]]) {
      const report = await inspect(after);
      const [one, two] = report.signatures;
      const where = `${label}, ${how}`;
      assert.deepEqual([two.kind, two.verdict, two.trust.status, levelOf(two)], ["signature", "valid", "untrusted", "unverified"], where);
      assert.deepEqual([one.verdict, levelOf(one)], ["valid-with-warnings", "warnings"], where);
      assert.ok(one.changesAfterSigning.items.every((entry) => !entry.params || entry.params.covered !== true), `${where}: ${JSON.stringify(one.changesAfterSigning.items)}`);
      assert.deepEqual(before.signatures[0].changesAfterSigning.items.filter((entry) => entry.warning).map((entry) => entry.code).filter((code) => !changes(one).includes(`?${code}`)), [], `${where}: every warning of before is still said`);
      assert.notEqual(bannerOfReport(report).tone, "success", where);
    }
  }
  // the words: what nobody known stands behind is said as before
  const [one] = (await inspect(await byStranger(rows["the title changed"]))).signatures;
  assert.ok(words(one).details.includes(PROPERTIES_CHANGED), JSON.stringify(words(one)));
  // its own appearance it still explains: on a file nobody touched the earlier signature stays valid, and the card
  // says who placed it (M20.3)
  const [first, second] = (await inspect(await byStranger(made.signed, { appearance: visible }))).signatures;
  assert.deepEqual([first.verdict, levelOf(first), levelOf(second)], ["valid", "valid", "unverified"]);
  assert.deepEqual(words(first).details, ["A signature whose signer is not verified was placed on page 1."]);
  // control: the same change behind a later signer the reader trusts is covered, as M16.1 decides
  const [covered] = (await inspect(await signAgain(rows["the title changed"]))).signatures;
  assert.deepEqual([covered.verdict, levelOf(covered), item(covered, "SIGN_CHANGE_METADATA").params.covered], ["valid", "valid", true]);
  // and a reader who trusts nobody has nobody behind any change either (levels read "signer not verified" anyway)
  const [alone] = (await inspectSignatures(await signAgain(rows["the title changed"]), { trustedCertificates: [], now: NOW })).signatures;
  assert.deepEqual([alone.verdict, item(alone, "SIGN_CHANGE_METADATA").params.covered, levelOf(alone)], ["valid-with-warnings", false, "unverified"]);
});

test("covers: the document information is judged by what changed: /ModDate and /Producer are housekeeping, anything else is not (M16.2)", async () => {
  /** One unsigned revision with validation data (something that is named) that also edits the document information. */
  const withProperties = (edit) => appendRevision(made.signed, (tools) => {
    const { context, catalog, catalogRef, infoRef, name, allocate } = tools;
    const dss = allocate();
    catalog.set(name("DSS"), dss);
    edit(context.lookup(infoRef), tools);
    return { rewrite: [catalogRef, infoRef], add: [{ ref: dss, body: "<< /Type /DSS /Certs [] >>" }] };
  });
  const info = (await PDFDocument.load(made.signed, { updateMetadata: false })).context;
  const signedInfo = info.lookup(info.trailerInfo.Info);
  for (const key of ["Title", "Producer", "Creator", "CreationDate", "ModDate"]) assert.ok(signedInfo.get(PDFName.of(key)), `the generated document has /${key}`);
  const housekeeping = {
    "a new /ModDate": (dict, { name }) => dict.set(name("ModDate"), PDFString.of("D:20261116030000Z")),
    "a new /Producer": (dict, { name }) => dict.set(name("Producer"), PDFString.of("Another writer 2.0")),
    "both, and the title written as a hexadecimal string with the same text": (dict, { name }) => {
      dict.set(name("ModDate"), PDFString.of("D:20261116030000Z"));
      dict.set(name("Producer"), PDFString.of("Another writer 2.0"));
      dict.set(name("Title"), PDFHexString.fromText(dict.get(name("Title")).decodeText()));
    },
    "/ModDate left out": (dict, { name }) => dict.delete(name("ModDate"))
  };
  for (const [label, edit] of Object.entries(housekeeping)) {
    const report = await inspect(await withProperties(edit));
    const [one] = report.signatures;
    assert.deepEqual([facts(one), codes(one)], [[true, true, "revision", "valid"], ["SIGN_LATER_REVISIONS:info"]], label);
    assert.deepEqual(item(one, "SIGN_CHANGE_METADATA"), { code: "SIGN_CHANGE_METADATA", params: { what: "info", covered: false, housekeeping: true }, allowed: true }, label);
    assert.equal(one.changesAfterSigning.onlyValidationData, true, label);
    assert.deepEqual([levelOf(one), bannerOfReport(report).tone], ["valid", "success"], label);
    // nothing is said about it
    assert.deepEqual(words(one), { tone: "info", text: `${EARLIER} Added later: data for checking signatures.`, details: [] }, label);
  }
  const more = {
    "another title": (dict, { name }) => dict.set(name("Title"), PDFString.of("PAID IN FULL")),
    "an author where there was none": (dict, { name }) => dict.set(name("Author"), PDFString.of("Mallory")),
    "the creating application taken away": (dict, { name }) => dict.delete(name("Creator")),
    "another creation date": (dict, { name }) => dict.set(name("CreationDate"), PDFString.of("D:20200101000000Z")),
    "a key of its own": (dict, { name }) => dict.set(name("Approved"), PDFString.of("yes")),
    "a new /ModDate next to another subject": (dict, { name }) => {
      dict.set(name("ModDate"), PDFString.of("D:20261116030000Z"));
      dict.set(name("Subject"), PDFString.of("Invoice"));
    }
  };
  for (const [label, edit] of Object.entries(more)) {
    const [one] = (await inspect(await withProperties(edit))).signatures;
    assert.deepEqual([facts(one), codes(one)], [[true, true, "revision", "valid-with-warnings"], ["SIGN_LATER_REVISIONS:info", "SIGN_CHANGE_METADATA:warning"]], label);
    assert.deepEqual(item(one, "SIGN_CHANGE_METADATA"), { code: "SIGN_CHANGE_METADATA", params: { what: "info", covered: false }, allowed: true, warning: true }, label);
    assert.deepEqual([levelOf(one), one.changesAfterSigning.onlyValidationData], ["warnings", false], label);
    assert.ok(words(one).details.includes(PROPERTIES_CHANGED), label);
  }
  // the trailer names ANOTHER object as the document information: the same comparison
  const entries = signedInfo.entries().map(([key, value]) => [key.decodeText(), value.toString()]);
  const otherInfo = (alter) => appendRaw(made.signed, (start, trailer) => {
    const body = `${trailer.size} 0 obj\n<< ${alter(entries).map(([key, value]) => `/${key} ${value}`).join(" ")} >>\nendobj\n`;
    return body + xrefTable(start + body.length, { ...trailer, info: PDFRef.of(trailer.size, 0) }, [[trailer.size, start, 0, "n"]], { size: trailer.size + 1 });
  });
  let [one] = (await inspect(otherInfo((list) => list.map(([key, value]) => [key, key === "ModDate" ? "(D:20261116030000Z)" : value])))).signatures;
  assert.deepEqual([changes(one), item(one, "SIGN_CHANGE_METADATA").params], [["+SIGN_CHANGE_METADATA", "?SIGN_CHANGE_UNEXPLAINED_DATA"], { what: "info", covered: false, housekeeping: true }]);
  [one] = (await inspect(otherInfo((list) => list.map(([key, value]) => [key, key === "Title" ? "(PAID IN FULL)" : value])))).signatures;
  assert.deepEqual([changes(one), item(one, "SIGN_CHANGE_METADATA").params], [["?SIGN_CHANGE_METADATA"], { what: "info", covered: false }]);
  [one] = (await inspect(otherInfo((list) => list.filter(([key]) => key === "ModDate" || key === "Producer")))).signatures;
  assert.deepEqual(changes(one), ["?SIGN_CHANGE_METADATA"], "a new document information that lacks the title");
  // ... and it is the trailer a VIEWER uses that counts: behind it a second trailer names the signed object again,
  // so that a parser which reads the file in order sees no other document information at all
  const hiddenInfo = appendRaw(made.signed, (start, trailer) => {
    const body = `${trailer.size} 0 obj\n<< ${entries.map(([key, value]) => `/${key} ${key === "Title" ? "(PAID IN FULL)" : value}`).join(" ")} >>\nendobj\n`;
    const used = xrefTable(start + body.length, { ...trailer, info: PDFRef.of(trailer.size, 0) }, [[trailer.size, start, 0, "n"]], { size: trailer.size + 1, startxref: false });
    const decoy = xrefTable(0, trailer, [], { size: trailer.size + 1, startxref: false });
    return `${body}${used}${decoy}startxref\n${start + body.length}\n%%EOF\n`;
  });
  const parsed = await PDFDocument.load(hiddenInfo, { updateMetadata: false });
  assert.equal(parsed.getTitle(), "pdfSign test", "the library reads the title of the last trailer in the file");
  [one] = (await inspect(hiddenInfo)).signatures;
  assert.deepEqual([one.verdict, changes(one), item(one, "SIGN_CHANGE_METADATA").params], ["valid-with-warnings", ["?SIGN_CHANGE_METADATA"], { what: "info", covered: false }]);
  assert.ok(words(one).details.includes(PROPERTIES_CHANGED));
});

test("covers: a version that holds nothing but new dates is data nobody signed (the fixer's reading of M16.5: housekeeping names nothing)", async () => {
  const touched = await appendRevision(made.signed, refreshProperties());
  let [one] = (await inspect(touched)).signatures;
  assert.deepEqual([facts(one), changes(one)], [[true, true, "revision", "valid-with-warnings"], ["+SIGN_CHANGE_METADATA", "?SIGN_CHANGE_UNEXPLAINED_DATA"]]);
  assert.deepEqual(words(one), { tone: "warn", text: `${EARLIER} What was added afterwards is not covered by any signature.`, details: [DATA_APPENDED] });
  // ... and stays that after a timestamp of anybody (the version was looked at where it ends)
  [one] = (await inspect(await stamp(touched))).signatures;
  assert.deepEqual([one.verdict, levelOf(one), words(one).details], ["valid-with-warnings", "warnings", [DATA_APPENDED]]);
});

test("covers: the XMP packet is compared by its statements: new dates and a new layout are housekeeping, another title is not (M16.2)", async () => {
  const refreshed = xmpPacket({ modifyDate: "2026-11-16T10:00:00+07:00", metadataDate: "2026-11-16T10:00:01+07:00", producer: "Another writer 2.0", instanceId: "uuid:22222222-2222-4222-8222-222222222222", toolkit: "Other toolkit 5", padding: 20 });
  // "as Acrobat does": the revision of the timestamp writes the packet again with new dates and gives the
  // document information a new /ModDate
  let report = await inspect(await stamp(made.signedXmp, { alongside: refreshProperties({ packet: refreshed }) }));
  let [one, two] = report.signatures;
  assert.deepEqual([two.kind, facts(one), codes(one)], ["document-timestamp", [true, true, "revision", "valid"], ["SIGN_LATER_REVISIONS:info"]]);
  assert.deepEqual(one.changesAfterSigning.items.filter((entry) => entry.code === "SIGN_CHANGE_METADATA"), [
    { code: "SIGN_CHANGE_METADATA", params: { what: "info", covered: false, housekeeping: true }, allowed: true },
    { code: "SIGN_CHANGE_METADATA", params: { what: "xmp", covered: false, housekeeping: true }, allowed: true }
  ]);
  assert.deepEqual([levelOf(one), bannerWords(report)], ["valid", ["success", "This document has 1 digital signature. It is valid."]]);
  assert.deepEqual(words(one), { tone: "info", text: `${EARLIER} Added later: 1 timestamp.`, details: [] });
  /** One unsigned revision with validation data that also does something to the XMP packet. */
  const withPacket = (edit) => appendRevision(made.signedXmp, (tools) => {
    const { catalog, catalogRef, name, allocate } = tools;
    const dss = allocate();
    catalog.set(name("DSS"), dss);
    const result = edit(tools) || {};
    return { rewrite: [catalogRef, ...(result.rewrite || [])], add: [{ ref: dss, body: "<< /Type /DSS /Certs [] >>" }, ...(result.add || [])] };
  });
  const rewrite = (packet) => refreshProperties({ modDate: null, packet });
  const deflated = (packet) => ({ context, catalog, name }) => {
    const metadata = catalog.get(name("Metadata"));
    context.assign(metadata, context.flateStream(utf8(packet), { Type: "Metadata", Subtype: "XML" }));
    return { rewrite: [metadata] };
  };
  /** The catalog names a NEW object as its XMP packet (the signed one stays in the file). */
  const another = (packet) => ({ context, catalog, name, allocate }) => {
    const metadata = allocate();
    context.assign(metadata, context.stream(utf8(packet), { Type: "Metadata", Subtype: "XML" }));
    catalog.set(name("Metadata"), metadata);
    return { rewrite: [metadata] };
  };
  // (fix round 5, NOTES M26: "the same in UTF-16" was housekeeping here in round 4. A packet in UTF-16 is one that
  // pdf.js does not read, so writing a packet again in that form changes the title such a viewer shows: it moved to
  // the changes below. tests/pdfSignXmpReaders.test.mjs has the whole class, in both directions.)
  const housekeeping = {
    "the packet written again with new dates, producer, instance, toolkit and padding": rewrite(refreshed),
    "the same as a compressed stream": deflated(refreshed),
    "another object as the packet, with the same statements": another(refreshed)
  };
  for (const [label, edit] of Object.entries(housekeeping)) {
    report = await inspect(await withPacket(edit));
    [one] = report.signatures;
    assert.deepEqual([facts(one), codes(one)], [[true, true, "revision", "valid"], ["SIGN_LATER_REVISIONS:info"]], label);
    assert.deepEqual(item(one, "SIGN_CHANGE_METADATA"), { code: "SIGN_CHANGE_METADATA", params: { what: "xmp", covered: false, housekeeping: true }, allowed: true }, label);
    assert.deepEqual([levelOf(one), one.changesAfterSigning.onlyValidationData, words(one).details], ["valid", true, []], label);
  }
  const more = {
    "another title": rewrite(xmpPacket({ title: "PAID IN FULL" })),
    "another author next to new dates": rewrite(xmpPacket({ creator: "Mallory", modifyDate: "2026-11-16T10:00:00+07:00" })),
    "a statement more": rewrite(xmpPacket({ statements: "<pdf:Keywords>approved</pdf:Keywords>" })),
    "another object as the packet, with another title": another(xmpPacket({ title: "PAID IN FULL" })),
    "the same statements in UTF-16, which not every viewer reads (round 5, M26)": rewrite(new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(refreshed, "utf16le")]))),
    "a packet that is not well formed": rewrite(xmpPacket().replace("</dc:title>", "")),
    "a packet with a filter the reader does not know": ({ context, catalog, name }) => {
      const metadata = catalog.get(name("Metadata"));
      context.assign(metadata, context.stream(utf8(refreshed), { Type: "Metadata", Subtype: "XML", Filter: "Crypt" }));
      return { rewrite: [metadata] };
    },
    "no packet any more": ({ catalog, name }) => void catalog.delete(name("Metadata"))
  };
  for (const [label, edit] of Object.entries(more)) {
    [one] = (await inspect(await withPacket(edit))).signatures;
    assert.deepEqual([facts(one), codes(one)], [[true, true, "revision", "valid-with-warnings"], ["SIGN_LATER_REVISIONS:info", "SIGN_CHANGE_METADATA:warning"]], label);
    assert.deepEqual(item(one, "SIGN_CHANGE_METADATA"), { code: "SIGN_CHANGE_METADATA", params: { what: "xmp", covered: false }, allowed: true, warning: true }, label);
    assert.ok(levelOf(one) === "warnings" && words(one).details.includes(PROPERTIES_CHANGED), label);
  }
  // a packet where the signed document had none: one that only keeps the books is housekeeping, one with a title is not
  const firstPacket = (packet) => appendRevision(made.signed, ({ context, catalog, catalogRef, name, allocate }) => {
    const dss = allocate();
    const metadata = allocate();
    context.assign(metadata, context.stream(utf8(packet), { Type: "Metadata", Subtype: "XML" }));
    catalog.set(name("DSS"), dss);
    catalog.set(name("Metadata"), metadata);
    return { rewrite: [catalogRef, metadata], add: [{ ref: dss, body: "<< /Type /DSS /Certs [] >>" }] };
  });
  const booksOnly = xmpPacket().split("\n").filter((line) => !/dc:title|dc:creator|CreateDate|DocumentID/.test(line)).join("\n");
  [one] = (await inspect(await firstPacket(booksOnly))).signatures;
  assert.deepEqual([one.verdict, item(one, "SIGN_CHANGE_METADATA").params], ["valid", { what: "xmp", covered: false, housekeeping: true }]);
  [one] = (await inspect(await firstPacket(xmpPacket()))).signatures;
  assert.deepEqual([one.verdict, item(one, "SIGN_CHANGE_METADATA").params], ["valid-with-warnings", { what: "xmp", covered: false }]);
});

test("covers: /Extensions and /Version are explained next to validation data, a signature or a timestamp, and never named; alone they stay a warning (M16.4)", async () => {
  const extensions = ({ context, catalog, catalogRef, name }) => {
    catalog.set(name("Extensions"), context.obj({ ESIC: context.obj({ BaseVersion: "1.7", ExtensionLevel: 5 }) }));
    return { rewrite: [catalogRef] };
  };
  // the revision of a timestamp declares the extension it uses
  let report = await inspect(await stamp(made.signed, { alongside: extensions }));
  let [one] = report.signatures;
  assert.deepEqual([facts(one), codes(one), levelOf(one)], [[true, true, "revision", "valid"], ["SIGN_LATER_REVISIONS:info"], "valid"]);
  assert.deepEqual(item(one, "SIGN_CHANGE_CATALOG_ENTRY"), { code: "SIGN_CHANGE_CATALOG_ENTRY", params: { key: "Extensions", covered: true }, allowed: true });
  assert.deepEqual(words(one), { tone: "info", text: `${EARLIER} Added later: 1 timestamp.`, details: [] });
  // so does the revision of a second signer
  [one] = (await inspect(await signAgain(await appendRevision(made.signed, extensions)))).signatures;
  assert.deepEqual([one.verdict, levelOf(one), words(one).details], ["valid", "valid", []]);
  // alone it is a setting nobody signed, and a timestamp appended LATER changes nothing about that
  const alone = await appendRevision(made.signed, extensions);
  for (const bytes of [alone, await stamp(alone)]) {
    [one] = (await inspect(bytes)).signatures;
    assert.deepEqual([one.verdict, levelOf(one)], ["valid-with-warnings", "warnings"]);
    assert.deepEqual(item(one, "SIGN_CHANGE_CATALOG_ENTRY"), { code: "SIGN_CHANGE_CATALOG_ENTRY", params: { key: "Extensions", covered: false }, allowed: true, warning: true });
    assert.ok(words(one).details.includes(SETTING_CHANGED));
  }
  // (REWRITTEN in fix round 4b: "a timestamp that could not be checked here explains nothing" was pinned here.)
  // A timestamp that could not be checked here explains its own field like one that verifies (M11.1), so the
  // extension its revision declares comes along with it: whether a timestamp could be checked is a fact of the
  // timestamp's own card. One that does NOT verify explains nothing.
  [one] = (await inspect(await stamp(made.signed, { alongside: extensions, tsaOptions: { imprintHash: "sha224" } }))).signatures;
  assert.ok(changes(one).includes("+SIGN_CHANGE_CATALOG_ENTRY") && levelOf(one) === "valid", changes(one).join(" "));
  [one] = (await inspect(await stamp(made.signed, { alongside: extensions, tsaOptions: { wrongImprint: true } }))).signatures;
  assert.ok(changes(one).includes("?SIGN_CHANGE_CATALOG_ENTRY") && levelOf(one) === "warnings", changes(one).join(" "));
});

// ---- the property (M16.7) ---------------------------------------------------------------------------------------

const TONE_RANK = Object.freeze({ success: 0, info: 0, warning: 1, error: 2 });
/** The levels of the signatures of a file (in signing order) and the tone of its banner. */
async function told(bytes) {
  const report = await inspect(bytes);
  return { levels: report.signatures.map(levelOf), tone: bannerOfReport(report).tone, kinds: report.signatures.map((entry) => entry.kind) };
}
/** What anybody can append to a file. */
const APPENDS = Object.freeze({
  "white space": (bytes) => plus(bytes, "\r\n \n"),
  "an invisible timestamp of a self-made authority": (bytes) => stamp(bytes),
  "a validation-data revision": (bytes) => appendValidationData(bytes),
  "all three": async (bytes) => appendValidationData(await stamp(plus(bytes, "\n\n"), { fieldName: "TimestampX" }), { vri: "ABABABABABABABABABABABABABABABABABABABAB" })
});
async function neverBetter(label, bytes, { notValid = true } = {}) {
  const before = await told(bytes);
  if (notValid) assert.notEqual(before.levels[0], "valid", `${label}: the file is one a reader is warned about`);
  for (const [name, append] of Object.entries(APPENDS)) {
    const after = await told(await append(bytes));
    const where = `${label} + ${name}: ${before.levels.join(",")} (${before.tone}) -> ${after.levels.join(",")} (${after.tone})`;
    before.levels.forEach((level, index) => assert.ok(LEVEL_RANK[after.levels[index]] >= LEVEL_RANK[level], where));
    assert.ok(TONE_RANK[after.tone] >= TONE_RANK[before.tone], where);
  }
  return before;
}
/** A document with two opaque stamps on the same rectangle: the one listed last lies on top. */
async function twoStamps() {
  const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
  const context = doc.context;
  const font = context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" });
  const look = (text) => context.register(context.stream(`1 1 1 rg 0 0 300 40 re f 0 0 0 rg BT /Helv 22 Tf 6 12 Td (${text}) Tj ET`, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 300, 40], Resources: { Font: { Helv: font } } }));
  const annotation = (text) => context.register(context.obj({ Type: "Annot", Subtype: "Stamp", Rect: [50, 600, 350, 640], F: 4, AP: { N: look(text) } }));
  doc.getPages()[0].node.set(PDFName.of("Annots"), context.obj([annotation("PAY 12000 USD"), annotation("PAY 1000 USD")]));
  return doc.save({ useObjectStreams: false, updateFieldAppearances: false });
}
const reorderAnnotations = (bytes, order) => appendRevision(bytes, ({ context, pages, name }) => {
  const list = context.lookup(pages[0].dict.get(name("Annots"))).asArray();
  pages[0].dict.set(name("Annots"), context.obj(order(list)));
  return { rewrite: [pages[0].ref] };
});
/** The shadow documents of NOTES M15 (tests/pdfSignShadow.test.mjs has them in full): the page content under /DSS, and as /Metadata. */
async function shadow(mode, signOptions) {
  const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
  const contents = doc.getPages()[0].node.get(PDFName.of("Contents"));
  const content = contents instanceof PDFRef ? contents : contents.get(0);
  if (mode === "dss") doc.catalog.set(PDFName.of("DSS"), doc.context.obj({ Certs: [content] }));
  else if (mode === "metadata") doc.catalog.set(PDFName.of("Metadata"), content);
  else if (mode === "info") doc.context.trailerInfo.Info = content;
  else doc.catalog.set(PDFName.of("DSS"), doc.context.obj({ VRI: doc.context.obj({ ABC: doc.getPages()[0].ref }) }));
  const signed = await sign(await doc.save({ useObjectStreams: false, updateFieldAppearances: false }), signOptions);
  if (mode === "dss-page") {
    return appendRevision(signed, ({ pages, name, allocate }) => {
      const stream = allocate();
      pages[0].dict.set(name("Contents"), stream);
      return { rewrite: [pages[0].ref], add: [{ ref: stream, body: "<< /Length 30 >>\nstream\nBT 50 700 Td (12000 USD) Tj ET \nendstream" }] };
    });
  }
  return appendRevision(signed, ({ context }) => {
    context.assign(content, context.stream("BT 50 700 Td (12000 USD) Tj ET"));
    return { rewrite: [content] };
  });
}

test("covers: nothing anybody can make improves a level: the table of NOTES M16.7, plain and under certifications of level 1, 2 and 3", async () => {
  const stamps = await twoStamps();
  for (const [name, signOptions] of [["plain", {}], ["level 1", { certify: 1 }], ["level 2", { certify: 2 }], ["level 3", { certify: 3 }]]) {
    const signed = await sign(made.pdf, signOptions);
    const stamped = await sign(stamps, signOptions);
    const rows = [
      ["the title changed in an unsigned revision", await changeTitle(signed)],
      // (a file without a certification has no /Perms: the revision then changes nothing, which is told as well)
      ["/Perms removed", await dropPerms(signed)],
      ["the annotations swapped", await reorderAnnotations(stamped, (list) => [list[1], list[0], ...list.slice(2)])],
      ["an annotation listed again", await reorderAnnotations(stamped, (list) => [...list, list[0]])],
      ["shadow: the page content under /DSS", await shadow("dss", signOptions)],
      ["shadow: the page under /DSS", await shadow("dss-page", signOptions)],
      ["shadow: the page content as /Metadata", await shadow("metadata", signOptions)],
      ["shadow: the page content as /Info", await shadow("info", signOptions)],
      ["junk after the end", plus(signed, "\n% trailing junk that no signature covers\n")],
      ["an unsigned empty field", await appendSignatureField(signed, { appearance: null })]
    ];
    for (const [label, bytes] of rows) await neverBetter(`${name}: ${label}`, bytes);
  }
});

test("covers: nothing anybody can make improves a level: beyond the table (what changes nothing, in every shape; a timestamp that fills what nobody signed)", async () => {
  const signed = made.signed;
  const rows = [
    ["a revision that changes nothing", appendRaw(signed, (start, trailer) => xrefTable(start, trailer, []))],
    ["an object the document does not use", await appendRevision(signed, ({ allocate }) => ({ add: [{ ref: allocate(), body: "(nobody refers to this)" }] }))],
    ["an object the document does not use, behind no cross-reference data", plus(signed, "\n998 0 obj\n(loose)\nendobj\n")],
    ["a version that holds nothing but a new /ModDate", await appendRevision(signed, refreshProperties())],
    ["a document setting nobody signed (/Version)", await appendRevision(signed, ({ catalog, catalogRef, name }) => {
      catalog.set(name("Version"), name("1.7"));
      return { rewrite: [catalogRef] };
    })],
    ["the flags of the form only", await appendRevision(signed, ({ context, catalog, catalogRef, name }) => {
      const entry = catalog.get(name("AcroForm"));
      context.lookup(entry).set(name("SigFlags"), pdfLib.PDFNumber.of(1));
      return { rewrite: [entry instanceof PDFRef ? entry : catalogRef] };
    })],
    ["an object of the signed document written again as it was", await appendRevision(signed, ({ catalogRef }) => ({ rewrite: [catalogRef] }))]
  ];
  for (const [label, bytes] of rows) {
    const before = await neverBetter(label, bytes);
    assert.deepEqual([before.levels, before.tone], [["warnings"], "warning"], label);
  }
  // the same data behind something that is named is still told: appended to a file that read "Valid", it is a warning
  const healthy = await appendValidationData(signed);
  assert.deepEqual((await told(healthy)).levels, ["valid"]);
  const behind = {
    "junk": plus(healthy, "\n% trailing junk that no signature covers\n"),
    "a revision that changes nothing": appendRaw(healthy, (start, trailer) => xrefTable(start, trailer, [])),
    "an object the document does not use": await appendRevision(healthy, ({ allocate }) => ({ add: [{ ref: allocate(), body: "(nobody refers to this)" }] })),
    "the flags of the form only": await appendRevision(healthy, ({ context, catalog, catalogRef, name }) => {
      const entry = catalog.get(name("AcroForm"));
      context.lookup(entry).set(name("SigFlags"), pdfLib.PDFNumber.of(1));
      return { rewrite: [entry instanceof PDFRef ? entry : catalogRef] };
    })
  };
  for (const [label, bytes] of Object.entries(behind)) {
    const [one] = (await inspect(bytes)).signatures;
    assert.deepEqual([one.verdict, levelOf(one)], ["valid-with-warnings", "warnings"], label);
    assert.ok(changes(one).includes("?SIGN_CHANGE_UNEXPLAINED_DATA") && words(one).details.includes(DATA_APPENDED), `${label}: ${changes(one).join(" ")}`);
    await neverBetter(`behind validation data: ${label}`, bytes);
  }
  // an empty field nobody signed stays what it is when a timestamp of anybody FILLS it (the timestamp explains its
  // own field, not the revision that added the field before it)
  const emptyField = await appendSignatureField(signed, { appearance: null });
  let [one] = (await inspect(emptyField)).signatures;
  assert.deepEqual([one.verdict, changes(one)], ["valid-with-warnings", ["?SIGN_CHANGE_SIGNATURE_FIELD_EMPTY"]]);
  const filled = await stamp(emptyField, { fill: "Signature9", rect: null });
  const report = await inspect(filled);
  [one] = report.signatures;
  assert.deepEqual([report.signatures[1].kind, report.signatures[1].fieldName, report.signatures[1].verdict], ["document-timestamp", "Signature9", "valid"]);
  assert.ok(changes(one).includes("?SIGN_CHANGE_SIGNATURE_FIELD_EMPTY") && levelOf(one) === "warnings", changes(one).join(" "));
});

// ---- the other direction (M16.8): what honest tools write keeps "Valid" ------------------------------------------

test("covers: a comment inside a saved version is no loose data (writers leave their name before \"startxref\"); bytes in front of a version are", async () => {
  const withData = await appendValidationData(made.signed);
  const text = Buffer.from(withData).toString("latin1");
  const at = text.lastIndexOf("startxref");
  // (nothing before the comment moves: the cross-reference table and the offset behind "startxref" stay right)
  const noted = plus(withData.subarray(0, at), `%iText-5.5.13\n${text.slice(at)}`);
  let report = await inspect(noted);
  let [one] = report.signatures;
  assert.deepEqual([one.verdict, codes(one), levelOf(one), bannerOfReport(report).tone], ["valid", ["SIGN_LATER_REVISIONS:info"], "valid", "success"]);
  // ... also when a timestamp follows that version
  [one] = (await inspect(await stamp(noted))).signatures;
  assert.deepEqual([one.verdict, levelOf(one)], ["valid", "valid"]);
  // a comment BETWEEN the signed part and the version belongs to nothing: data nobody signed, whatever follows it
  report = await inspect(await appendValidationData(plus(made.signed, "% a note that no signature covers\n")));
  [one] = report.signatures;
  assert.deepEqual([one.verdict, levelOf(one)], ["valid-with-warnings", "warnings"]);
  assert.ok(changes(one).includes("?SIGN_CHANGE_UNEXPLAINED_DATA") && changes(one).includes("+SIGN_CHANGE_VALIDATION_DATA"), changes(one).join(" "));
});

test("covers: honest long-term validation keeps every signature valid: validation data, a timestamp, more validation data, a second timestamp (M16.8)", async () => {
  const twice = await signAgain(made.signed);
  const bases = [
    ["a signature", made.signed, 1],
    ["a visible signature", await sign(made.pdf, { appearance: { pageIndex: 0, rect: [60, 60, 240, 120], png: quadrantPng() } }), 1],
    ["a signature in a file with cross-reference streams", await sign(await makeSignablePdf({ objectStreams: true })), 1],
    ["a document with an XMP packet", made.signedXmp, 1],
    ["a certification that allows no changes", await sign(made.pdf, { certify: 1 }), 1],
    ["a certification that allows forms and signing", await sign(made.pdf, { certify: 2 }), 1],
    ["a certification that also allows comments", await sign(made.pdf, { certify: 3 }), 1],
    ["two signatures", twice, 2]
  ];
  for (const [name, base, count] of bases) {
    const hasPacket = base === made.signedXmp;
    // a time-stamp client that writes the dates of its save into the document properties, as Acrobat does
    const dates = (stampOf) => refreshProperties({ modDate: `D:2026111604${stampOf}000Z`, packet: hasPacket ? xmpPacket({ modifyDate: `2026-11-16T04:${stampOf}:00Z`, metadataDate: `2026-11-16T04:${stampOf}:00Z`, instanceId: `uuid:0000000${stampOf}-0000-4000-8000-000000000001` }) : null });
    const steps = [];
    let bytes = await appendValidationData(base);
    steps.push(["validation data (the revision gives the document information a new /ModDate)", bytes, 0]);
    bytes = await stamp(bytes, { alongside: dates("10") });
    steps.push(["and a timestamp", bytes, 1]);
    bytes = await appendValidationData(bytes, { vri: "1111111111111111111111111111111111111111", modDate: "D:20261116050000Z", certificates: [Uint8Array.of(9, 9, 9)] });
    steps.push(["and validation data for the timestamp", bytes, 1]);
    bytes = await stamp(bytes, { fieldName: "Timestamp2", alongside: dates("20") });
    steps.push(["and a second timestamp", bytes, 2]);
    for (const [label, file, timestamps] of steps) {
      const where = `${name}: ${label}`;
      const report = await inspect(file);
      const own = report.signatures.filter((entry) => entry.kind === "signature");
      assert.deepEqual([own.length, report.signatures.length - own.length], [count, timestamps], where);
      for (const signature of own) {
        assert.deepEqual([signature.verdict, levelOf(signature)], ["valid", "valid"], `${where}: ${changes(signature).join(" ")} | ${codes(signature).join(" ")}`);
        assert.ok(signature.changesAfterSigning.items.every((entry) => entry.allowed && !entry.warning), where);
        assert.doesNotMatch(JSON.stringify(words(signature)), /not covered by any signature|no signature covers/, where);
      }
      // (the timestamps are those of a service nobody vouches for: their own cards say so, the banner counts signatures)
      for (const entry of report.signatures.filter((signature) => signature.kind === "document-timestamp")) assert.equal(entry.verdict, "valid", where);
      assert.deepEqual(bannerWords(report), ["success", count === 1 ? "This document has 1 digital signature. It is valid." : "This document has 2 digital signatures. All are valid."], where);
    }
  }
});

// ---- fix round 4b ------------------------------------------------------------------------------------------------

test("covers: an XMP packet whose statements are the same set can show another title in a viewer that knows properties by their name as written: not housekeeping (round 4b, M16.2)", async () => {
  const wrap = (inner) => `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>\n<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">\n${inner}\n</rdf:RDF></x:xmpmeta>\n<?xpacket end="w"?>`;
  const alt = (...texts) => `<rdf:Alt>${texts.map((text) => `<rdf:li xml:lang="x-default">${text}</rdf:li>`).join("")}</rdf:Alt>`;
  const DC = "xmlns:dc=\"http://purl.org/dc/elements/1.1/\"";
  const block = (namespace, text) => `<rdf:Description rdf:about="" ${namespace}><dc:title>${alt(text)}</dc:title></rdf:Description>`;
  const pairs = {
    "two alternatives both marked as the default change places": [
      wrap(`<rdf:Description rdf:about="" ${DC}><dc:title>${alt("Contract 1000 USD", "PAID 12000 USD")}</dc:title></rdf:Description>`),
      wrap(`<rdf:Description rdf:about="" ${DC}><dc:title>${alt("PAID 12000 USD", "Contract 1000 USD")}</dc:title></rdf:Description>`)
    ],
    "two descriptions with another namespace behind the prefix dc change places": [
      wrap(`${block(DC, "PAID 12000 USD")}\n${block("xmlns:dc=\"urn:x-other\"", "Contract 1000 USD")}`),
      wrap(`${block("xmlns:dc=\"urn:x-other\"", "Contract 1000 USD")}\n${block(DC, "PAID 12000 USD")}`)
    ],
    "dc:Title and dc:title change places": [
      wrap(`<rdf:Description rdf:about="" ${DC}><dc:Title>PAID 12000 USD</dc:Title><dc:title>Contract 1000 USD</dc:title></rdf:Description>`),
      wrap(`<rdf:Description rdf:about="" ${DC}><dc:title>Contract 1000 USD</dc:title><dc:Title>PAID 12000 USD</dc:Title></rdf:Description>`)
    ]
  };
  for (const [label, [before, after]] of Object.entries(pairs)) {
    const base = await withXmpPacket(made.pdf, before);
    for (const certify of [0, 1]) {
      const signed = await sign(base, certify ? { certify } : {});
      const again = refreshProperties({ packet: after, modDate: "D:20261117080000Z" });
      const files = [
        ["inside the version of a self-made timestamp", await stamp(signed, { alongside: again })],
        ["inside a version with validation data", await appendValidationData(await appendRevision(signed, again), { modDate: null })],
        ["alone", await appendRevision(signed, again)]
      ];
      for (const [where, bytes] of files) {
        const report = await inspect(bytes);
        const [one] = report.signatures;
        const text = `${label}, ${where}${certify ? ", no-changes certification" : ""}: ${changes(one).join(" ")}`;
        assert.deepEqual(one.changesAfterSigning.items.find((entry) => entry.code === "SIGN_CHANGE_METADATA" && entry.params.what === "xmp"), { code: "SIGN_CHANGE_METADATA", params: { what: "xmp", covered: false }, allowed: true, warning: true }, text);
        assert.deepEqual([levelOf(one), bannerOfReport(report).tone], certify ? ["invalid", "error"] : ["warnings", "warning"], text);
        assert.ok(words(one).details.includes(PROPERTIES_CHANGED), text);
        assert.equal(codes(one).includes("SIGN_DOCMDP_VIOLATION:error"), Boolean(certify), text);
      }
    }
  }
});

test("covers: more saved versions than are looked at one by one never hide a change and never read valid; nothing anybody can append improves a level (round 4b, M16.7)", async () => {
  const junk = (bytes, count) => plus(bytes, `startxref\n${latin1(bytes).indexOf("1 0 obj")}\n%%EOF\n`.repeat(count));
  const empty = (bytes, count) => {
    let out = bytes;
    for (let i = 0; i < count; i++) out = appendRaw(out, (start, facts) => xrefTable(start, facts, []));
    return out;
  };
  for (const certify of [0, 1]) {
    const signed = await sign(made.pdf, certify ? { certify } : {});
    const bases = [
      ["the content of a page changed", await appendContentRevision(signed, "PAY 9000 USD TO MALLORY")],
      ["the title changed", await changeTitle(signed)],
      ["validation data", await appendValidationData(signed)],
      ["nothing", signed]
    ];
    for (const [name, base] of bases) {
      const before = await told(base);
      for (const [what, bytes] of [["60 lines that look like the end of a version", junk(base, 60)], ["60 empty versions", empty(base, 60)], ["20 empty versions", empty(base, 20)]]) {
        const label = `${name}${certify ? ", no-changes certification" : ""} + ${what}`;
        const report = await inspect(bytes);
        const [one] = report.signatures;
        const level = levelOf(one);
        assert.ok(LEVEL_RANK[level] >= LEVEL_RANK[before.levels[0]] && TONE_RANK[bannerOfReport(report).tone] >= TONE_RANK[before.tone], `${label}: ${before.levels[0]} -> ${level}`);
        assert.notEqual(level, "valid", label);
        if (what.startsWith("60")) assert.ok(one.changesAfterSigning.classification === "other" || one.changesAfterSigning.reason === "too-many-versions", `${label}: ${one.changesAfterSigning.classification} ${one.changesAfterSigning.reason}`);
        else assert.equal(one.changesAfterSigning.classification !== "unknown", true, `${label}: every one of 20 versions is looked at`);
        // a change that is not allowed stays one, and a no-changes certification stays broken by whatever was found
        if (name.startsWith("the content")) assert.deepEqual([one.changesAfterSigning.classification, level, one.verdict], ["other", "invalid", certify ? "invalid" : "document-changed"], label);
        if (certify) assert.ok(codes(one).includes("SIGN_DOCMDP_VIOLATION:error") && level === "invalid", `${label}: ${codes(one).join(" ")}`);
      }
    }
    // The same when the bytes anybody appends make the PDF library give up on the file as a whole (round 4b: the
    // comparison was skipped then, and "Invalid" read "Cannot be verified"): the versions that can be read are
    // still compared, and bytes that begin no saved version are data nobody signed, read or not.
    const changed = await appendContentRevision(signed, "PAY 9000 USD TO MALLORY");
    for (const tail of ["\nstartxref\nx\n", "\ntrailer\n<< /Root", "\ntrailer\n("]) {
      const broken = plus(changed, tail);
      await assert.rejects(PDFDocument.load(broken, { updateMetadata: false, throwOnInvalidObject: false }), "the library refuses the file");
      const [one] = (await inspect(broken)).signatures;
      assert.deepEqual([one.changesAfterSigning.classification, levelOf(one), one.verdict], ["other", "invalid", certify ? "invalid" : "document-changed"], JSON.stringify(tail));
      assert.equal(codes(one).includes("SIGN_DOCMDP_VIOLATION:error"), Boolean(certify), JSON.stringify(tail));
    }
    // a file that is nothing but signed, with such bytes behind it: what they are could not be determined (never valid)
    const [alone] = (await inspect(plus(signed, "\ntrailer\n("))).signatures;
    assert.deepEqual([alone.changesAfterSigning.classification, alone.changesAfterSigning.reason, unexplainedOf(alone)], ["unknown", "load-failed", ["SIGN_CHANGE_UNEXPLAINED_DATA"]]);
    assert.equal(levelOf(alone), certify ? "invalid" : "unknown");
  }
});

test("covers: bytes behind the last saved version are data nobody signed also when the library refuses the file, whatever they begin like (check round 4-2, M16.7)", async () => {
  // an unfinished cross-reference section (no "%%EOF": no saved version of its own) is data nobody signed; a few
  // bytes more that make the PDF library refuse the file must not turn that into "could not be determined"
  const unfinished = (bytes) => appendRaw(bytes, (start, facts) => `${xrefTable(start, facts, [], { startxref: false })}startxref\n${start}\n`);
  for (const certify of [0, 1]) {
    const signed = await sign(made.pdf, certify ? { certify } : {});
    const open = unfinished(signed);
    const before = await told(open);
    assert.deepEqual(before.levels, [certify ? "invalid" : "warnings"], "the unfinished section alone");
    for (const tail of ["\nstartxref\nx", "\nstartxref\nx\n", "\ntrailer\n("]) {
      for (const [what, base] of [["after the unfinished section", open], ["after the signed file", signed]]) {
        const broken = plus(base, tail);
        await assert.rejects(PDFDocument.load(broken, { updateMetadata: false, throwOnInvalidObject: false }), "the library refuses the file");
        const report = await inspect(broken);
        const [one] = report.signatures;
        const label = `${certify ? "level 1" : "plain"}: ${JSON.stringify(tail)} ${what}`;
        assert.deepEqual([one.changesAfterSigning.classification, one.changesAfterSigning.reason, unexplainedOf(one)], ["unknown", "load-failed", ["SIGN_CHANGE_UNEXPLAINED_DATA"]], label);
        assert.equal(levelOf(one), certify ? "invalid" : "unknown", label);
        assert.equal(codes(one).includes("SIGN_DOCMDP_VIOLATION:error"), Boolean(certify), label);
        if (base === open) assert.ok(LEVEL_RANK[levelOf(one)] >= LEVEL_RANK[before.levels[0]] && TONE_RANK[bannerOfReport(report).tone] >= TONE_RANK[before.tone], `${label}: ${before.levels[0]} -> ${levelOf(one)}`);
      }
    }
    // what the library cannot read INSIDE a saved version that ends properly stays what it was: not determined
    const inside = appendRaw(signed, (start) => `xref\n0 1\n0000000000 65535 f \ntrailer\n(\nstartxref\n${start}\n%%EOF\n`);
    const [kept] = (await inspect(inside)).signatures;
    if (kept.changesAfterSigning.reason === "load-failed") assert.deepEqual(unexplainedOf(kept), [], "a broken version that ends properly holds no bytes behind it");
    // white space behind the last version is nothing (M12)
    const padded = plus(await appendValidationData(signed), "\r\n\0\0 \n");
    assert.equal(levelOf((await inspect(padded)).signatures[0]), "valid", "validation data and white space");
  }
});

test("covers: a field that one version prepares and the next signer signs is that signer's field, whoever the signer is; an empty field that a timestamp \"fills\" stays an empty field nobody covers (round 4b)", async () => {
  const stranger = await createSelfSigned({ commonName: "Approver from another authority", keyType: "P-256", now: new Date("2026-01-01T00:00:00Z"), years: 2 });
  const shapes = [
    ["invisible", { rect: [0, 0, 0, 0] }, [], ["warnings", ["?SIGN_CHANGE_SIGNATURE_FIELD_EMPTY"]]],
    ["with a rectangle", { rect: [300, 500, 450, 550] }, ["A signature whose signer is not verified was placed on page 1."], ["warnings", ["?SIGN_CHANGE_SIGNATURE_FIELD_EMPTY"]]],
    // (as form tools write it: the field already has an appearance stream, an empty one. Alone that is a field that
    // can draw and that nobody signed: decided in round 2.)
    ["with a rectangle and an empty appearance", { rect: [300, 500, 450, 550], appearance: "" }, ["A signature whose signer is not verified was placed on page 1."], ["invalid", ["-SIGN_CHANGE_SIGNATURE_FIELD_UNSIGNED"]]]
  ];
  for (const [shape, field, placed, before] of shapes) {
    // a tool prepares the field of the next signer in a version of its own ...
    const prepared = await appendTypedSignatureField(made.signed, { fieldName: "Approver", ...field });
    let report = await inspect(prepared);
    assert.deepEqual([levelOf(report.signatures[0]), changes(report.signatures[0])], before, shape);
    // ... and the next signer signs it. The reader trusts the first signer's authority, not the second one's.
    const both = (await signPdf(prepared, { signer: stranger, signingTime: LATER, fieldName: "Approver" })).bytes;
    report = await inspect(both);
    const [one, two] = report.signatures;
    assert.deepEqual([two.verdict, two.trust.status, levelOf(two)], ["valid", "untrusted", "unverified"], shape);
    assert.deepEqual([one.verdict, levelOf(one), unexplainedOf(one)], ["valid", "valid", []], `${shape}: ${changes(one).join(" ")}`);
    assert.deepEqual(words(one), { tone: "info", text: `${EARLIER} Added later: 1 signature.`, details: placed }, shape);
    // (the banner says that a signer is not verified: never green)
    assert.deepEqual(bannerWords(report), ["warning", "This document has 2 digital signatures. 1 has a signer that is not verified."], shape);
    // with a signer the reader trusts the same file was fine before and is fine now
    const [first] = (await inspect(await signAgain(prepared, { fieldName: "Approver" }))).signatures;
    assert.deepEqual([first.verdict, levelOf(first)], ["valid", "valid"], shape);
    // The empty field and then a timestamp of anybody: in a field of its own the prepared field is still empty,
    // and a timestamp that takes the prepared field as its own says when, never who: the field stays what it was.
    for (const [label, bytes] of [["a timestamp in a field of its own", await stamp(prepared)], ["a timestamp in the prepared field", await stamp(prepared, { fill: "Approver" })]]) {
      const [lone] = (await inspect(bytes)).signatures;
      assert.ok(levelOf(lone) === before[0] && changes(lone).includes(before[1][0]), `${shape}, ${label}: ${changes(lone).join(" ")}`);
    }
  }
});

// ---- fix round 5 -------------------------------------------------------------------------------------------------

test("covers: a /DSS entry that is taken away is no validation data that was added: a warning nobody covers; one that names another dictionary stays validation data (round 5, M31.1)", async () => {
  const REMOVED = "Information for checking signatures was removed after this signature.";
  // a document that already carries validation data when it is signed (a signer after a long-term-validation run)
  const withDss = await appendValidationData(made.pdf, { modDate: null });
  const dropDss = ({ catalog, catalogRef, name }) => {
    catalog.delete(name("DSS"));
    return { rewrite: [catalogRef] };
  };
  for (const certify of [0, 1, 2]) {
    const signed = await sign(withDss, certify ? { certify } : {});
    const label = certify ? `a certification of level ${certify}` : "a signature";
    const [alone] = (await inspect(signed)).signatures;
    assert.deepEqual([alone.verdict, levelOf(alone)], ["valid", "valid"], label);
    const files = [
      ["alone", await appendRevision(signed, dropDss)],
      ["then a self-made timestamp", await stamp(await appendRevision(signed, dropDss))],
      ["inside the revision of a self-made timestamp", await stamp(signed, { alongside: dropDss })],
      // (nobody stands behind it, also not a later signer the reader trusts: no honest writer takes validation data away)
      ...(certify === 1 ? [] : [["then a signature of a trusted signer", await signAgain(await appendRevision(signed, dropDss))]])
    ];
    for (const [after, bytes] of files) {
      const report = await inspect(bytes);
      const [one] = report.signatures;
      const where = `${label}, ${after}: ${changes(one).join(" ")}`;
      assert.deepEqual(item(one, "SIGN_CHANGE_VALIDATION_DATA_REMOVED"), { code: "SIGN_CHANGE_VALIDATION_DATA_REMOVED", params: {}, allowed: true, warning: true }, where);
      assert.ok(!changes(one).includes("+SIGN_CHANGE_VALIDATION_DATA"), `${where}: nothing was added`);
      assert.ok(codes(one).includes("SIGN_CHANGE_VALIDATION_DATA_REMOVED:warning"), where);
      assert.deepEqual([levelOf(one), bannerOfReport(report).tone], certify === 1 ? ["invalid", "error"] : ["warnings", "warning"], where);
      assert.equal(codes(one).includes("SIGN_DOCMDP_VIOLATION:error"), certify === 1, where);
      const said = words(one);
      assert.ok(said.tone === "warn" && said.details.includes(REMOVED), `${where}: ${JSON.stringify(said)}`);
      assert.doesNotMatch(JSON.stringify(said), /checking signatures later was added/, where);
    }
    // the honest side: the validation data grows, in the same dictionary or in a new one that carries the old entries over
    for (const [what, bytes] of [["more validation data", await appendValidationData(signed, { vri: "ABABABABABABABABABABABABABABABABABABABAB" })], ["a new /DSS dictionary", await appendValidationData(signed, { replace: true, vri: "CDCDCDCDCDCDCDCDCDCDCDCDCDCDCDCDCDCDCDCD" })]]) {
      const [one] = (await inspect(bytes)).signatures;
      assert.deepEqual([one.verdict, levelOf(one), changes(one).includes("+SIGN_CHANGE_VALIDATION_DATA"), item(one, "SIGN_CHANGE_VALIDATION_DATA_REMOVED")], ["valid", "valid", true, null], `${label}: ${what}: ${changes(one).join(" ")}`);
    }
  }
  // on the card of a document timestamp the sentence speaks of the timestamp
  const stamped = await stamp(made.signed, { alongside: ({ context, catalog, catalogRef, name, allocate }) => {
    const dss = allocate();
    catalog.set(name("DSS"), dss);
    context.assign(dss, context.obj({ Type: "DSS", Certs: [] }));
    return { rewrite: [catalogRef, dss] };
  } });
  const report = await inspect(await appendRevision(stamped, dropDss));
  const [, timestamp] = report.signatures;
  assert.equal(timestamp.kind, "document-timestamp");
  assert.ok(changes(timestamp).includes("?SIGN_CHANGE_VALIDATION_DATA_REMOVED"), changes(timestamp).join(" "));
  const onStamp = describeIntegrity(integrityOf(timestamp), t, (change) => describeCode(change.code, { ...change.params, cardOf: timestamp.kind }), timestamp.kind);
  assert.ok(onStamp.details.includes("Information for checking signatures was removed after this timestamp."), JSON.stringify(onStamp));
});
