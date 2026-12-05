// The lists of the signing feature belong to the signed-in account (signing/state.js, owner#3 of the product
// review): saved signature pictures and trusted certificates of one staff member are never offered to the next
// one on the same browser, the device-wide lists of the first version are deleted on first use, and without a
// signed-in user nothing reaches localStorage. Its own file: state.js keeps the account in a module variable.
import test from "node:test";
import assert from "node:assert/strict";
import { makePng } from "./helpers/pdfTestKit.mjs";

function memoryStorage() {
  const map = new Map();
  return {
    map,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key)
  };
}

const storage = memoryStorage();
globalThis.localStorage = storage;
const { pngDataUrl, signaturesKeyOf, trustedCertificatesKeyOf, SAVED_SIGNATURES_KEY, TRUSTED_CERTIFICATES_KEY } = await import("../src/pages/pdfEditor/signing/storage.js");
const picture = (seed) => ({ dataUrl: pngDataUrl(makePng(4 + seed, 4, [seed * 40, 30, 30, 255])), width: 4 + seed, height: 4, kind: "draw" });
// what the first version left on the device: whose it is, nobody knows
storage.setItem(SAVED_SIGNATURES_KEY, JSON.stringify([{ id: "old", ...picture(1) }]));
storage.setItem(TRUSTED_CERTIFICATES_KEY, "[]");
const state = await import("../src/pages/pdfEditor/signing/state.js");

test("account: the device-wide lists are deleted on first use and adopted by nobody", () => {
  assert.equal(storage.getItem(SAVED_SIGNATURES_KEY), JSON.stringify([{ id: "old", ...picture(1) }]), "nothing happens at import time");
  assert.deepEqual(state.getSignatureShelf().list(), [], "nobody signed in yet: nothing is read");
  assert.equal(storage.getItem(SAVED_SIGNATURES_KEY), null);
  assert.equal(storage.getItem(TRUSTED_CERTIFICATES_KEY), null);
  state.setSigningAccount("101");
  assert.deepEqual(state.getSignatureShelf().list(), [], "the old pictures are not account 101's");
});

test("account: the lists follow the signed-in user; the next account gets nothing of the previous one", () => {
  assert.equal(state.setSigningAccount("101"), false, "unchanged");
  assert.equal(state.getSigningAccount(), "101");
  assert.equal(state.getSignatureShelf(), state.signatureShelfOf("101"));
  assert.equal(state.getSignatureShelf().add(picture(2)).stored, true);
  assert.equal(JSON.parse(storage.getItem(signaturesKeyOf("101"))).length, 1);

  // A logs out, B logs in on the same browser
  assert.equal(state.setSigningAccount("777"), true);
  assert.equal(state.getTrustList(), state.trustListOf("777"));
  assert.deepEqual(state.getSignatureShelf().list(), []);
  assert.deepEqual(state.getTrustList().certificates(), []);
  assert.equal(storage.getItem(trustedCertificatesKeyOf("777")), null);

  // the session ended while the page stayed open: page-only lists, nothing written
  assert.equal(state.setSigningAccount(null), true);
  assert.equal(state.getSigningAccount(), null);
  const before = [...storage.map.keys()].sort();
  assert.deepEqual(state.getSignatureShelf().list(), []);
  assert.equal(state.getSignatureShelf().add(picture(3)).stored, false);
  assert.deepEqual([...storage.map.keys()].sort(), before);
  assert.equal(state.setSigningAccount(""), false, "an empty account is nobody as well");

  // A signs in again and finds exactly what A saved
  state.setSigningAccount("101");
  assert.equal(state.getSignatureShelf().list().length, 1);
  assert.equal(state.getSignatureShelf().list()[0].dataUrl, picture(2).dataUrl);
});
