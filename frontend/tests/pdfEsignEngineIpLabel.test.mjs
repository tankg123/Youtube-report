// Round 2 (BRIEF-ROUND2 D1, D9.4): the label after a local IP address on the certificate page. The address keeps
// the fixed-width face of the values that are data (the hash, the ID it follows); the label after it ("(the
// server's own local address)", "(address on the server's local network)" since round 3) is printed in the ordinary text face of the other
// values: on the line of the address when it fits there, otherwise at the start of the next line. A public address
// has no label. Round 1 printed "<address> <label>" as ONE text in the fixed-width face.
import test from "node:test";
import assert from "node:assert/strict";
import { applyEsign } from "../src/pages/pdfEditor/engine/esign/index.js";
import { buildEsignLabels } from "../src/pages/pdfEditor/signing/esign/esignLabels.js";
import { extractText, loadFont, pageItems, withPdf } from "./helpers/pdfTestKit.mjs";
import { LABELS_EN, LABELS_VI, exportedPdf, makeSpec } from "./helpers/pdfEsignKit.mjs";

const LONG_IPV6 = "fd12:3456:789a:0001:abcd:ef01:2345:6789";
const certificateItems = (bytes) => withPdf(bytes, async (doc) => pageItems(await doc.getPage(doc.numPages)));
let b0 = null;
const source = async () => (b0 ||= await exportedPdf([{ lines: ["One page"] }]));

for (const [ip, note, labels] of [
  ["::1", LABELS_EN.ipLoopback, LABELS_EN],
  ["127.0.0.1", LABELS_EN.ipLoopback, LABELS_EN],
  ["192.168.1.179", LABELS_EN.ipPrivate, LABELS_EN],
  [LONG_IPV6, LABELS_EN.ipPrivate, LABELS_EN],
  ["127.0.0.1", LABELS_VI.ipLoopback, LABELS_VI]
]) {
  test(`round 2 (D1): ${ip}${labels === LABELS_VI ? " (vi)" : ""}: the address in the fixed-width face, the label after it in the ordinary text face`, async () => {
    const input = await source();
    const spec = makeSpec(input, { certificate: { ip }, labels });
    const { bytes } = await applyEsign(input, spec, { fonts: loadFont });
    const items = await certificateItems(bytes);
    const address = items.find((item) => item.str.includes(ip));
    const label = items.find((item) => item.str.normalize("NFC").includes(note.normalize("NFC")));
    const hash = items.find((item) => item.str.includes(spec.certificate.originalSha256.slice(0, 16)));
    const email = items.find((item) => item.str.includes(spec.certificate.signerEmail));
    assert.ok(address && label && hash && email, JSON.stringify(items.map((item) => item.str)));
    assert.ok(!address.str.includes(note), `the label is not written in the face of the address: "${address.str}"`);
    assert.equal(address.fontName, hash.fontName, "the address: the fixed-width face of the data");
    assert.equal(label.fontName, email.fontName, "the label: the ordinary text face of the values");
    assert.notEqual(label.fontName, address.fontName);
    // after the address: on its line (same baseline, to its right) or at the start of the next line, never over it
    const sameLine = Math.abs(label.transform[5] - address.transform[5]) < 0.5;
    if (sameLine) assert.ok(label.box[0] >= address.box[2] - 0.01, `right of the address: ${label.box} / ${address.box}`);
    else {
      assert.ok(label.transform[5] < address.transform[5], "below the address");
      assert.ok(Math.abs(label.box[0] - address.box[0]) < 0.5, "at the start of the value column");
    }
    assert.ok(label.box[2] <= 595.28 - 56 + 0.01, "inside the right margin");
    if (ip === LONG_IPV6) assert.equal(sameLine, false, "a long address leaves no room on its line: the label wraps");
    else assert.equal(sameLine, true, "a short address keeps its label on its line");
    // as a reader copies it: the address, then the label
    const text = (await extractText(bytes)).at(-1).replace(/\s+/g, " ").normalize("NFC");
    assert.ok(text.includes(`${ip} ${note.normalize("NFC")}`) || text.includes(`${ip}${note.normalize("NFC")}`), text);
  });
}

// ---- round 3 (BRIEF-ROUND3 E1) ----------------------------------------------------------------------------------------
// A private address may be the signing device's on the server's local network OR the address of a proxy on that network
// whose header was not declared: the label says "(address on the server's local network)" (longer than round 2's
// label, whose key is gone). Printed with the labels the editor really sends (esignLabels.js buildEsignLabels), in
// English and Vietnamese: right after the address in the ordinary face, on the next line when it does not fit (the long
// IPv6 address), inside the margin, over no other text. Loopback and public addresses are unchanged.
const PRIVATE_LABEL = { en: "(address on the server's local network)", vi: "(địa chỉ trong mạng nội bộ của máy chủ)" };
const LOOPBACK_LABEL = { en: "(the server's own local address)", vi: "(địa chỉ nội bộ của chính máy chủ)" };
const BRIEF_IPV6 = "fd12:3456:789a:1abc:abcd:ef01:2345:6789";
/** Do two text boxes print over each other (more than a touch of their font boxes on neighbouring lines)? */
const overprints = (a, b) => {
  const across = Math.min(a.box[2], b.box[2]) - Math.max(a.box[0], b.box[0]);
  const down = Math.min(a.box[3], b.box[3]) - Math.max(a.box[1], b.box[1]);
  return across > 0.5 && down > 0.5 * Math.min(a.box[3] - a.box[1], b.box[3] - b.box[1]);
};

for (const language of ["en", "vi"]) {
  for (const [ip, label, wraps] of [
    ["192.168.1.179", PRIVATE_LABEL[language], false],
    ["10.0.0.5", PRIVATE_LABEL[language], false],
    [BRIEF_IPV6, PRIVATE_LABEL[language], true],
    ["127.0.0.1", LOOPBACK_LABEL[language], false],
    ["203.0.113.9", null, false]
  ]) {
    test(`round 3 (E1): ${ip} (${language}, the editor's own labels): ${label ? "the label after the address, nothing over it" : "no label"}`, async () => {
      const input = await source();
      const labels = buildEsignLabels({ language });
      assert.equal(labels.ipPrivate, PRIVATE_LABEL[language], "the brief's private label");
      assert.equal(labels.ipLoopback, LOOPBACK_LABEL[language], "the loopback label is unchanged");
      const spec = makeSpec(input, { certificate: { ip }, labels });
      const { bytes } = await applyEsign(input, spec, { fonts: loadFont });
      const items = await certificateItems(bytes);
      const address = items.find((item) => item.str.includes(ip));
      assert.ok(address, JSON.stringify(items.map((item) => item.str)));
      const text = (await extractText(bytes)).at(-1).replace(/\s+/g, " ").normalize("NFC");
      if (!label) {
        assert.ok(!text.includes(PRIVATE_LABEL[language]) && !text.includes(LOOPBACK_LABEL[language]), text);
        return;
      }
      const printed = items.filter((item) => item.str.normalize("NFC").includes(label));
      assert.equal(printed.length, 1, `the label is printed once, whole: ${JSON.stringify(items.map((item) => item.str))}`);
      const [note] = printed;
      const email = items.find((item) => item.str.includes(spec.certificate.signerEmail));
      assert.equal(note.fontName, email.fontName, "the label: the ordinary text face");
      assert.notEqual(note.fontName, address.fontName, "the address keeps the fixed-width face");
      const sameLine = Math.abs(note.transform[5] - address.transform[5]) < 0.5;
      assert.equal(sameLine, !wraps, wraps ? "the long address: the label on the next line" : "a short address: the label on its line");
      if (sameLine) assert.ok(note.box[0] >= address.box[2] - 0.01, `right of the address: ${note.box} / ${address.box}`);
      else assert.ok(note.transform[5] < address.transform[5] && Math.abs(note.box[0] - address.box[0]) < 0.5, "below, at the start of the value column");
      assert.ok(note.box[2] <= 595.28 - 56 + 0.01, `inside the right margin: ${note.box}`);
      for (const other of items) if (other !== note) assert.ok(!overprints(note, other), `the label over "${other.str}": ${note.box} / ${other.box}`);
      assert.ok(text.includes(`${ip} ${label}`) || text.includes(`${ip}${label}`), text);
    });
  }
}

test("round 2 (D1): a public address (IPv4, IPv6) has no label", async () => {
  const input = await source();
  for (const ip of ["203.113.152.7", "2001:db8::1"]) {
    const { bytes } = await applyEsign(input, makeSpec(input, { certificate: { ip } }), { fonts: loadFont });
    const text = (await extractText(bytes)).at(-1);
    assert.ok(text.includes(ip), ip);
    assert.ok(!text.includes(LABELS_EN.ipLoopback) && !text.includes(LABELS_EN.ipPrivate), ip);
  }
});
