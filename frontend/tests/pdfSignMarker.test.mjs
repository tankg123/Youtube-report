// engine/sign inspectSignatures + revisionDiff.js: the entry that marks a certification (fix round 5, NOTES M27).
//
// A certification is a signer's own declaration, signed with the signature: "this document is certified, and only
// these changes are allowed afterwards". The catalog names the certifying signature under /Perms /DocMDP, and that
// entry is what other programs read to know that a document is certified at all. Round 4 (M16.3) treated /Perms as
// one setting: explained when a later signature of a verified signer covers the change. So whoever could get a
// trusted party to sign afterwards (or was one) could take the marker away, or point it at another signature, and
// the certification stayed green "Valid" with "A document setting that signing may update was changed.".
// The decision: for the signature that certifies, a later state that no longer names its dictionary there is a
// change NO certification allows: SIGN_DOCMDP_VIOLATION { what: "marker" }, Invalid, at every level, whoever signs
// later. Everything else of M16.3 stays: another entry of /Perms (/UR3 ...) is explained and named under a later
// signature of a verified signer, and on the cards of other signatures the change is told as before.
import test from "node:test";
import assert from "node:assert/strict";
import { hasTranslation, setLanguage } from "../src/i18n/index.js";
import { createSelfSigned, inspectSignatures, loadPkcs12, signPdf } from "../src/pages/pdfEditor/engine/sign/index.js";
import { describeCode } from "../src/pages/pdfEditor/messages.js";
import { bannerOf, describeIntegrity, integrityOf, levelOf, summarize } from "../src/pages/pdfEditor/signing/verdict.js";
import { pdfLib } from "./helpers/pdfTestKit.mjs";
import { CERTS, P12, PASSWORD } from "./helpers/pdfSignFixtures.mjs";
import { appendDocumentTimestamp, appendRevision, makeSignablePdf, makeTestCertificate } from "./helpers/pdfSignKit.mjs";

const { PDFDocument, PDFName, PDFRef } = pdfLib;
const SIGNED_AT = new Date("2026-11-16T01:00:00Z");
const LATER = new Date("2026-11-16T02:00:00Z");
const NOW = new Date("2026-11-16T03:00:00Z");
const MARKER_GONE = "The entry that names this signature as the certification of the document was removed or changed after signing.";
const MARKER_VIOLATION = "This signature certified the document. The entry that says so was removed or changed afterwards, which no certification allows.";
const SETTING_CHANGED = "A document setting was changed after this signature, and no signature covers that change.";
const SETTING_UPDATED = "A document setting that signing may update was changed.";
const OBJECT_CHANGED = "Something inside the document was changed that is neither a page nor a form field.";

const made = {};
test.before(async () => {
  made.one = await loadPkcs12(P12.aes256.bytes, PASSWORD);
  made.two = await loadPkcs12(P12.signer2.bytes, PASSWORD);
  made.stranger = await createSelfSigned({ commonName: "Mallory", keyType: "P-256", now: new Date("2026-01-01T00:00:00Z"), years: 2 });
  made.pdf = await makeSignablePdf({ objectStreams: false });
  const mallory = makeTestCertificate({ commonName: "Mallory TSA", extendedKeyUsage: ["1.3.6.1.5.5.7.3.8"] });
  made.tsa = { certificate: mallory.certificate, privateKeyPkcs8: mallory.privateKeyPkcs8 };
});

const t = (text, params = {}) => String(text).replace(/\{(\w+)\}/g, (whole, name) => (name in params ? String(params[name]) : whole));
const inspect = (bytes) => inspectSignatures(bytes, { trustedCertificates: [CERTS.rootCa], now: NOW });
const certified = async (bytes, certify) => (await signPdf(bytes, { signer: made.one, signingTime: SIGNED_AT, certify })).bytes;
const signedBy = async (bytes, signer) => (await signPdf(bytes, { signer, signingTime: LATER })).bytes;
const stamp = (bytes, options = {}) => appendDocumentTimestamp(bytes, { tsa: made.tsa, ...options });
const changes = (signature) => signature.changesAfterSigning.items.map((item) => `${item.allowed ? (item.warning ? "?" : "+") : "-"}${item.code}`);
const violations = (signature) => signature.problems.filter((entry) => entry.code === "SIGN_DOCMDP_VIOLATION").map((entry) => `${entry.severity}:${entry.params.what}`);
const permsItem = (signature) => signature.changesAfterSigning.items.find((entry) => entry.code === "SIGN_CHANGE_CATALOG_ENTRY" && entry.params.key === "Perms") || null;
const words = (signature) => describeIntegrity(integrityOf(signature), t, (change) => describeCode(change.code, change.params));
const banner = (report) => bannerOf(summarize([{ sourceId: "s", name: "x.pdf", status: "done", report }])).tone;
const refOf = (key) => PDFRef.of(...key.split(" ").map(Number));

// ---- what can happen to the marker: each is an edit for appendRevision(), or the `alongside` of a field -----------
/** /Perms is gone. */
const permsRemoved = () => ({ catalog, catalogRef, name }) => {
  catalog.delete(name("Perms"));
  return { rewrite: [catalogRef] };
};
/** /Perms stays (with another entry), its /DocMDP entry is gone. */
const entryRemoved = () => ({ context, catalog, catalogRef, name }) => {
  catalog.set(name("Perms"), context.obj({ UR3: context.obj({ Type: "Sig" }) }));
  return { rewrite: [catalogRef] };
};
/** /DocMDP names another object: a dictionary of this revision that calls itself a signature. */
const pointedElsewhere = () => ({ context, catalog, catalogRef, name, allocate }) => {
  const other = allocate();
  catalog.set(name("Perms"), context.obj({ DocMDP: other }));
  return { rewrite: [catalogRef], add: [{ ref: other, body: "<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached >>" }] };
};
/** /DocMDP names the same object number with another generation. */
const otherGeneration = (certification) => ({ context, catalog, catalogRef, name }) => {
  catalog.set(name("Perms"), context.obj({ DocMDP: PDFRef.of(refOf(certification).objectNumber, 1) }));
  return { rewrite: [catalogRef] };
};
const MARKER_CHANGES = { "/Perms removed": permsRemoved, "the /DocMDP entry removed": entryRemoved, "/DocMDP pointed at another object": pointedElsewhere, "/DocMDP with another generation": otherGeneration };

test("marker: the entry that names a certification is removed or changed afterwards: Invalid at every level, alone, with a self-made timestamp, with a later signature of a stranger and of a trusted signer (M27)", async () => {
  for (const certify of [1, 2, 3]) {
    const base = await certified(made.pdf, certify);
    const [alone] = (await inspect(base)).signatures;
    assert.deepEqual([alone.verdict, levelOf(alone), alone.isCertification, alone.docMdp.level], ["valid", "valid", true, certify]);
    for (const [what, change] of Object.entries(MARKER_CHANGES)) {
      const edit = change(alone.object);
      const changed = await appendRevision(base, edit);
      const files = [
        ["alone", changed, false],
        ["then a self-made timestamp", await stamp(changed), false],
        ["inside the revision of a self-made timestamp", await stamp(base, { alongside: edit }), false],
        ["then a signature of a stranger", await signedBy(changed, made.stranger), false],
        ["then a signature of a trusted signer", await signedBy(changed, made.two), true]
      ];
      for (const [after, bytes, covered] of files) {
        const report = await inspect(bytes);
        const [one, ...later] = report.signatures;
        const label = `level ${certify}, ${what}, ${after}: ${changes(one).join(" ")} / ${violations(one).join(" ")}`;
        assert.ok(violations(one).includes("error:marker"), label);
        assert.deepEqual([one.verdict, levelOf(one), banner(report)], ["invalid", "invalid", "error"], label);
        // the item of the catalog entry says, on the card of the certification, what the entry was
        const item = permsItem(one);
        assert.deepEqual(item.params, { key: "Perms", covered, marker: true }, label);
        // (nobody stands behind taking it away, also when a trusted signer covers the revision)
        assert.deepEqual([item.allowed, item.warning], [true, true], label);
        const said = words(one);
        assert.ok(said.details.includes(MARKER_GONE), `${label}: ${JSON.stringify(said.details)}`);
        assert.ok(!said.details.includes(SETTING_UPDATED) && !said.details.includes(SETTING_CHANGED), `${label}: nothing calls it a setting that signing may update`);
        // the lock of level 1 is broken as before, by a later signature or by a change nobody signed
        if (certify === 1) assert.ok(violations(one).some((entry) => entry === "error:signature" || entry === "error:other"), label);
        else assert.deepEqual(violations(one), ["error:marker"], label);
        // the later signature itself covers the whole file and is what it is
        if (later.length && later[later.length - 1].kind === "signature") assert.equal(later[later.length - 1].verdict, "valid", label);
      }
    }
  }
});

test("marker: on the cards of other signatures the same change is told as M16.3 tells it; a signature that never certified gets no violation (M27.3)", async () => {
  // a certification of level 2, a stranger signs, then /DocMDP is pointed at the stranger's dictionary; a trusted signer signs last
  const base = await certified(made.pdf, 2);
  const withStranger = await signedBy(base, made.stranger);
  const [, second] = (await inspect(withStranger)).signatures;
  const repointed = await appendRevision(withStranger, ({ context, catalog, catalogRef, name }) => {
    catalog.set(name("Perms"), context.obj({ DocMDP: refOf(second.object) }));
    return { rewrite: [catalogRef] };
  });
  for (const [label, bytes, covered] of [["nobody signs afterwards", repointed, false], ["a trusted signer signs afterwards", await signedBy(repointed, made.two), true]]) {
    const report = await inspect(bytes);
    const [one, two] = report.signatures;
    assert.deepEqual([violations(one), levelOf(one), permsItem(one).params], [["error:marker"], "invalid", { key: "Perms", covered, marker: true }], label);
    assert.ok(words(one).details.includes(MARKER_GONE), label);
    // the stranger's signature declared nothing: the entry that was pointed at it is a setting like before
    assert.deepEqual([violations(two), two.docMdp, permsItem(two).params], [[], null, { key: "Perms", covered }], label);
    assert.ok(words(two).details.includes(covered ? SETTING_UPDATED : SETTING_CHANGED) && !words(two).details.includes(MARKER_GONE), `${label}: ${JSON.stringify(words(two).details)}`);
    assert.equal(banner(report), "error", label);
  }
  // an APPROVAL signature that somebody points /Perms at, and that is taken away again: it never certified
  const approval = (await signPdf(made.pdf, { signer: made.one, signingTime: SIGNED_AT })).bytes;
  const [plain] = (await inspect(approval)).signatures;
  const pointed = await appendRevision(approval, ({ context, catalog, catalogRef, name }) => {
    catalog.set(name("Perms"), context.obj({ DocMDP: refOf(plain.object) }));
    return { rewrite: [catalogRef] };
  });
  const [one] = (await inspect(await signedBy(await appendRevision(pointed, permsRemoved()), made.two))).signatures;
  assert.deepEqual([violations(one), one.docMdp, one.verdict, levelOf(one)], [[], null, "valid", "valid"]);
  assert.ok(!JSON.stringify(one.changesAfterSigning.items).includes("marker"));
});

test("marker: the honest side: another entry of /Perms that a later trusted signer's software drops stays explained and named; a certification whose marker stays keeps its level (M27.3, M16.3)", async () => {
  // a document with usage rights (/Perms /UR3); it is certified, and the software of a second signer drops the rights
  const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
  doc.catalog.set(PDFName.of("Perms"), doc.context.obj({ UR3: doc.context.obj({ Type: "Sig" }) }));
  const withRights = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
  const lessRights = ({ context, catalog, catalogRef, name }) => {
    context.lookup(catalog.get(name("Perms"))).delete(name("UR3"));
    return { rewrite: [catalogRef] };
  };
  for (const certify of [2, 3]) {
    const base = await certified(withRights, certify);
    const report = await inspect(await signedBy(await appendRevision(base, lessRights), made.two));
    const [one, two] = report.signatures;
    assert.deepEqual([one.verdict, levelOf(one), violations(one), two.verdict, banner(report)], ["valid", "valid", [], "valid", "success"], `level ${certify}`);
    assert.deepEqual(permsItem(one), { code: "SIGN_CHANGE_CATALOG_ENTRY", params: { key: "Perms", covered: true }, allowed: true }, `level ${certify}`);
    assert.deepEqual(words(one).details, [SETTING_UPDATED], `level ${certify}`);
    // without a signature behind it the same change is the warning it was
    const [alone] = (await inspect(await stamp(await appendRevision(base, lessRights)))).signatures;
    assert.deepEqual([levelOf(alone), violations(alone), permsItem(alone).params], ["warnings", [], { key: "Perms", covered: false }], `level ${certify}`);
    assert.ok(words(alone).details.includes(SETTING_CHANGED), `level ${certify}`);
  }
  // an approval signature under a certification of level 2, a timestamp, validation data: the marker stays, so does the level
  const base = await certified(made.pdf, 2);
  for (const bytes of [await signedBy(base, made.two), await stamp(base), await stamp(await signedBy(base, made.two))]) {
    const [one] = (await inspect(bytes)).signatures;
    assert.deepEqual([one.verdict, levelOf(one), violations(one)], ["valid", "valid", []]);
  }
});

test("marker: /Perms written as an object of its own, and that object changed (M27.4)", async () => {
  const doc = await PDFDocument.load(made.pdf, { updateMetadata: false });
  const perms = doc.context.register(doc.context.obj({}));
  doc.catalog.set(PDFName.of("Perms"), perms);
  const prepared = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
  for (const certify of [1, 2, 3]) {
    const base = await certified(prepared, certify);
    const [alone] = (await inspect(base)).signatures;
    assert.deepEqual([alone.verdict, alone.isCertification], ["valid", true], `level ${certify}`);
    const emptied = ({ context }) => {
      context.assign(perms, context.obj({}));
      return { rewrite: [perms] };
    };
    const changed = await appendRevision(base, emptied);
    for (const [after, bytes] of [["alone", changed], ["then a self-made timestamp", await stamp(changed)], ["then a signature of a stranger", await signedBy(changed, made.stranger)], ["then a signature of a trusted signer", await signedBy(changed, made.two)]]) {
      const report = await inspect(bytes);
      const [one] = report.signatures;
      const label = `level ${certify}, ${after}: ${changes(one).join(" ")} / ${violations(one).join(" ")}`;
      assert.ok(violations(one).includes("error:marker"), label);
      assert.deepEqual([levelOf(one), banner(report)], ["invalid", "error"], label);
      // (the dictionary itself is an object like any other, as before this round: its change is not allowed either)
      assert.ok(changes(one).includes("-SIGN_CHANGE_OBJECT") && words(one).details.includes(OBJECT_CHANGED), label);
    }
  }
});

// ---- fix round 5b (review 5): what a comparison knows about the SIGNED document does not depend on the later state --
// Which signature the signed document names as its certification is a fact of the signed document. The comparison
// worked it out only after it had read the pages of BOTH states, and every answer it gave before that ("the pages of
// this version cannot be read") came without it. A stretch nobody signed is looked at where every saved version in it
// ends, and the first look decides whose certification the stretch is about: so one version with a page tree the
// library cannot walk, in front of the version that takes the marker away, made the violation disappear.
test("marker: a saved version the library cannot read the pages of, in front of the version that takes the marker away, does not take the violation with it: Invalid at every level (review 5, C1)", async () => {
  const breakPages = ({ catalog, catalogRef, name }) => {
    catalog.set(name("Pages"), PDFRef.of(9999, 0));
    return { rewrite: [catalogRef] };
  };
  for (const certify of [1, 2, 3]) {
    const base = await certified(made.pdf, certify);
    const [alone] = (await inspect(base)).signatures;
    const pages = (await PDFDocument.load(base, { updateMetadata: false })).catalog.get(PDFName.of("Pages"));
    const broken = await appendRevision(base, breakPages);
    await assert.rejects(async () => (await PDFDocument.load(broken, { updateMetadata: false })).getPages(), "the library cannot walk the pages of that version");
    // the broken version alone keeps the marker: nothing is known to have happened to the certification
    let [one] = (await inspect(broken)).signatures;
    assert.deepEqual([one.changesAfterSigning.classification, one.changesAfterSigning.reason, violations(one).filter((entry) => entry === "error:marker")], ["unknown", "page-tree", []], `level ${certify}, the broken version alone`);
    for (const [what, change] of Object.entries(MARKER_CHANGES)) {
      const edit = change(alone.object);
      const restored = (tools) => {
        tools.catalog.set(tools.name("Pages"), pages);
        return edit(tools);
      };
      const changed = await appendRevision(broken, restored);
      assert.equal((await PDFDocument.load(changed, { updateMetadata: false })).getPages().length, 2, "the last version has its pages again");
      const files = [
        ["alone", changed],
        ["then white space", new Uint8Array(Buffer.concat([Buffer.from(changed), Buffer.from("\r\n \n", "latin1")]))],
        ["then a self-made timestamp", await stamp(changed)],
        ["then a signature of a trusted signer", await signedBy(changed, made.two)]
      ];
      for (const [after, bytes] of files) {
        const report = await inspect(bytes);
        [one] = report.signatures;
        const label = `level ${certify}, an unreadable page tree, then ${what}, ${after}: ${one.changesAfterSigning.classification}/${one.changesAfterSigning.reason} ${changes(one).join(" ")} / ${violations(one).join(" ")}`;
        assert.ok(violations(one).includes("error:marker"), label);
        assert.deepEqual([one.verdict, levelOf(one), banner(report)], ["invalid", "invalid", "error"], label);
        assert.equal(permsItem(one).params.marker, true, label);
        assert.equal(describeCode(permsItem(one).code, permsItem(one).params), MARKER_GONE, label);
      }
    }
    // The marker taken away in the very version whose pages cannot be read, and put back in the next one: a later
    // state did not name the certification, which no certification allows, whatever the last state says (M27.1).
    const both = (tools) => {
      breakPages(tools);
      return permsRemoved()(tools);
    };
    const back = ({ context, catalog, catalogRef, name }) => {
      catalog.set(name("Pages"), pages);
      catalog.set(name("Perms"), context.obj({ DocMDP: refOf(alone.object) }));
      return { rewrite: [catalogRef] };
    };
    const report = await inspect(await appendRevision(await appendRevision(base, both), back));
    [one] = report.signatures;
    assert.ok(violations(one).includes("error:marker") && levelOf(one) === "invalid", `level ${certify}, the marker gone in the unreadable version and back in the next: ${changes(one).join(" ")} / ${violations(one).join(" ")}`);
  }
});

test("marker: the two sentences, in English and in Vietnamese", () => {
  assert.equal(describeCode("SIGN_DOCMDP_VIOLATION", { what: "marker" }), MARKER_VIOLATION);
  for (const covered of [true, false]) assert.equal(describeCode("SIGN_CHANGE_CATALOG_ENTRY", { key: "Perms", covered, marker: true }), MARKER_GONE);
  assert.equal(describeCode("SIGN_CHANGE_CATALOG_ENTRY", { key: "Perms", covered: true }), SETTING_UPDATED);
  assert.equal(describeCode("SIGN_CHANGE_CATALOG_ENTRY", { key: "Perms", covered: false }), SETTING_CHANGED);
  for (const key of [MARKER_VIOLATION, MARKER_GONE]) assert.ok(hasTranslation(key, "vi"), key);
  setLanguage("vi");
  try {
    const violation = describeCode("SIGN_DOCMDP_VIOLATION", { what: "marker" });
    const gone = describeCode("SIGN_CHANGE_CATALOG_ENTRY", { key: "Perms", covered: false, marker: true });
    assert.match(violation, /chứng thực/);
    assert.match(gone, /chứng thực/);
    assert.notEqual(violation, MARKER_VIOLATION);
    assert.notEqual(gone, MARKER_GONE);
  } finally {
    setLanguage("en");
  }
});
