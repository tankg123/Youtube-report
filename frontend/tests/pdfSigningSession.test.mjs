// What the signing feature keeps belongs to the signed-in account and to one visit of the editor (privacy#1 =
// code#1 of the second review, NOTES M1 / M9): the certificate with its key, the remembered appearance (picture,
// reason, location), the lists kept "for the page only" while nobody is signed in, an open flow. A change of the
// account (the session that ended included) and leaving the editor forget all of it, so that the next person is
// asked for a certificate file and its password again. Plus what step 1 lets sign (signing#2, #9, NOTES M5).
// The real flow, identity, state and session modules on the kernel stand-ins (helpers/pdfSignFlowKit.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { closeFlow, getStampPicture, setStampPicture, signNow, startCertSign, updateFlow } from "../src/pages/pdfEditor/signing/certSignFlow.js";
import { blockOf, forgetIdentity, getBackup, getIdentity, getSigner, identityGeneration, setIdentity } from "../src/pages/pdfEditor/signing/identity.js";
import { CERTIFICATE_FORGOTTEN_NOTICE, accountChanged, onEditorClosed } from "../src/pages/pdfEditor/signing/session.js";
import { getSignatureShelf, getSigningAccount, getTrustList } from "../src/pages/pdfEditor/signing/state.js";
import { pngDataUrl } from "../src/pages/pdfEditor/signing/storage.js";
import { makePng } from "./helpers/pdfTestKit.mjs";
import { fakeIdentity, signingKernel, toStepFour } from "./helpers/pdfSignFlowKit.mjs";

const map = new Map();
globalThis.localStorage = { getItem: (key) => (map.has(key) ? map.get(key) : null), setItem: (key, value) => map.set(key, String(value)), removeItem: (key) => map.delete(key) };
const picture = (seed) => ({ dataUrl: pngDataUrl(makePng(4 + seed, 4, [seed * 40, 30, 30, 255])), width: 4 + seed, height: 4, kind: "draw" });
const notices = (kernel) => kernel.ui.getState().notices.map((notice) => notice.id);

test.afterEach(() => forgetIdentity());

test("account change: the certificate, the remembered appearance and the open flow of account A are gone for account B", async () => {
  const kernel = await signingKernel({ signatures: 0 });
  accountChanged(kernel.editor, "1");
  setIdentity(fakeIdentity(), { origin: "file", fileName: "signer1.pfx" });
  assert.equal(await startCertSign(kernel.editor), true);
  updateFlow(kernel.editor, { reason: "Approved by account A", location: "Hà Nội" });
  setStampPicture(kernel.editor, { ...picture(1), png: new Uint8Array([1]) });
  closeFlow(kernel.editor);
  // A comes back: the appearance is remembered for A
  assert.equal(await startCertSign(kernel.editor), true);
  assert.equal(kernel.flow().reason, "Approved by account A");
  assert.ok(getStampPicture());

  // A's session ends in another way than a reload, B signs in: the hook of the banner reports the accounts
  assert.equal(accountChanged(kernel.editor, "777"), true);
  assert.equal(getIdentity(), null, "no certificate card for B");
  assert.equal(getSigner(), null, "and no key");
  assert.equal(kernel.drawerOpen(), false, "the open flow was closed");
  assert.equal(getStampPicture(), null);
  assert.equal(await startCertSign(kernel.editor), true);
  assert.equal(kernel.flow().reason, "", "B does not get A's reason");
  assert.equal(kernel.flow().location, "");
  assert.equal(getStampPicture(), null, "nor A's picture");
  assert.equal(accountChanged(kernel.editor, "777"), false, "the same account again changes nothing");
});

test("the session ends (nobody signed in) with a certificate open: it is forgotten and a notice says so", async () => {
  const kernel = await signingKernel({ signatures: 0 });
  accountChanged(kernel.editor, "1");
  assert.equal(await toStepFour(kernel), true);
  assert.ok(getSigner());
  assert.equal(accountChanged(kernel.editor, null), true);
  assert.equal(getSigningAccount(), null);
  assert.equal(getSigner(), null);
  assert.equal(kernel.drawerOpen(), false);
  assert.ok(notices(kernel).includes(CERTIFICATE_FORGOTTEN_NOTICE), "the user is told that the certificate was forgotten");
  const notice = kernel.ui.getState().notices.find((entry) => entry.id === CERTIFICATE_FORGOTTEN_NOTICE);
  assert.match(notice.text, /certificate that was open for signing was forgotten/);
  // signing in again: the notice about the ended session goes
  accountChanged(kernel.editor, "1");
  assert.equal(notices(kernel).includes(CERTIFICATE_FORGOTTEN_NOTICE), false);

  // without a certificate open nothing is said
  accountChanged(kernel.editor, null);
  assert.equal(notices(kernel).includes(CERTIFICATE_FORGOTTEN_NOTICE), false);
});

test("the lists kept for the page only while nobody is signed in are not offered in the next signed-out period (f1-nobody-list)", async () => {
  const kernel = await signingKernel({ signatures: 0 });
  accountChanged(kernel.editor, "101");
  accountChanged(kernel.editor, null); // A's session ends while /pdf stays open
  assert.equal(getSignatureShelf().add(picture(2)).stored, false, "kept for the page only");
  assert.equal(getSignatureShelf().list().length, 1);
  accountChanged(kernel.editor, "777"); // B signs in in the same tab
  assert.equal(getSignatureShelf().list().length, 0);
  accountChanged(kernel.editor, null); // B's session ends
  assert.equal(getSignatureShelf().list().length, 0, "the picture of the first signed-out person is gone");
  assert.equal(getTrustList().list().length, 0);
});

test("leaving the editor (onEditorClosed) forgets the certificate, the appearance and the page-only lists; twice and with nothing open is harmless", async () => {
  const kernel = await signingKernel({ signatures: 0 });
  accountChanged(kernel.editor, null);
  getSignatureShelf().add(picture(3));
  const created = { ...fakeIdentity(), p12Bytes: Uint8Array.from([1, 2, 3, 4]) };
  setIdentity(created, { origin: "created", fileName: "an.p12" });
  const backup = getBackup();
  assert.ok(backup);
  assert.equal(await startCertSign(kernel.editor), true);
  updateFlow(kernel.editor, { reason: "Đồng ý" });

  onEditorClosed(kernel.editor);
  assert.equal(getIdentity(), null);
  assert.equal(getBackup(), null);
  assert.deepEqual([...backup.bytes], [0, 0, 0, 0], "the .p12 of the created certificate is wiped");
  assert.equal(kernel.drawerOpen(), false);
  assert.equal(getSignatureShelf().list().length, 0);
  onEditorClosed(kernel.editor);
  onEditorClosed(null);

  // the next visit: nothing of the previous one is remembered
  const next = await signingKernel({ signatures: 0 });
  assert.equal(await startCertSign(next.editor), true);
  assert.equal(next.flow().reason, "");
});

test("a certificate that was being opened when the account changed is not kept (the key derivation ends afterwards)", () => {
  const startedAt = identityGeneration();
  forgetIdentity(); // the session ended while the password was being checked
  assert.equal(setIdentity(fakeIdentity(), { origin: "file", fileName: "signer1.pfx", generation: startedAt }), null);
  assert.equal(getSigner(), null);
  assert.ok(setIdentity(fakeIdentity(), { origin: "file", fileName: "signer1.pfx", generation: identityGeneration() }), "a certificate opened now is kept");
});

test("a signing job that runs when the session ends delivers nothing", async () => {
  const kernel = await signingKernel({ signatures: 0 });
  accountChanged(kernel.editor, "1");
  assert.equal(await toStepFour(kernel), true);
  // the session ends while the file is being signed
  const pipeline = await kernel.editor.loadPipeline();
  kernel.editor.loadPipeline = async () => ({
    ...pipeline,
    signOutput: async (bytes, options) => {
      accountChanged(kernel.editor, null);
      return pipeline.signOutput(bytes, options);
    }
  });
  assert.equal(await signNow(kernel.editor), false);
  assert.equal(kernel.saved.length, 0, "nothing was downloaded");
  assert.equal(kernel.drawerOpen(), false);
});

// --- M5: what may sign (signing#2 second half, signing#9) ----------------------------------------------------------

test("step 1 blocks a key the signing engine refuses and a certificate that was not issued for signing", () => {
  const facts = (extra = {}) => ({ validity: "valid", publicKey: { type: "RSA", bits: 2048 }, ...extra });
  assert.equal(blockOf(facts()), null);
  assert.equal(blockOf(facts({ publicKey: { type: "RSA", bits: 1024 } })), "weakKey", "RSA 1024: SIGN_WEAK_KEY in signPdf");
  assert.equal(blockOf(facts({ publicKey: { type: "RSA", bits: 4096 } })), null);
  assert.equal(blockOf(facts({ publicKey: { type: "EC", bits: 256, curve: "P-256" } })), null);
  assert.equal(blockOf(facts(), [{ code: "CERT_WEAK_KEY", params: { bits: 1536 } }]), "weakKey");
  // the CA certificate of the review: key usage keyCertSign / cRLSign only
  assert.equal(blockOf(facts(), [{ code: "CERT_KEY_USAGE_NO_SIGNING" }, { code: "CERT_IS_CA" }]), "notForSigning");
  assert.equal(blockOf(facts(), [{ code: "CERT_EKU_NOT_FOR_SIGNING" }]), "notForSigning");
  // a certificate without those extensions, or one that only lacks non-repudiation, may sign
  assert.equal(blockOf(facts(), [{ code: "CERT_KEY_USAGE_NO_NON_REPUDIATION" }]), null);
  assert.equal(blockOf(facts(), [{ code: "CERT_IS_CA" }]), null);
  assert.equal(blockOf(facts({ validity: "expired" }), [{ code: "CERT_KEY_USAGE_NO_SIGNING" }]), "expired", "the validity is said first");
});

test("setIdentity: the block comes from the certificate's own warnings and from the container", () => {
  const weak = setIdentity(fakeIdentity({ certificate: { publicKey: { type: "RSA", bits: 1024, description: "RSA 1024" }, warnings: [{ code: "CERT_WEAK_KEY", params: { bits: 1024 } }] } }), { origin: "file" });
  assert.equal(weak.block, "weakKey");
  const ca = setIdentity(fakeIdentity({ certificate: { warnings: [{ code: "CERT_KEY_USAGE_NO_SIGNING", params: {} }, { code: "CERT_IS_CA", params: {} }] } }), { origin: "file" });
  assert.equal(ca.block, "notForSigning");
  const fine = setIdentity(fakeIdentity({ certificate: { warnings: [{ code: "CERT_KEY_USAGE_NO_NON_REPUDIATION", params: {} }] } }), { origin: "file" });
  assert.equal(fine.block, null);
});
