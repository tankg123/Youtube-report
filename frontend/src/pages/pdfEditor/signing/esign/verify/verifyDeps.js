// The parts of other modules that the verification needs, loaded on first use and never at start:
//   loadEsignApi()     the HTTP client of the application (signing/esign/esignApi.js getEsignApi: createEsignApi
//                      over the axios instance of src/api/api.js): the public page and the editor
//   loadVerifyDeps()   { api, sha256, readMarker } for verifyState.js createEsignVerifier (the editor):
//                      readMarker = engine/esign readEsignMarker (the engine pulls in the PDF library, so it is
//                      imported only here), sha256 = sha256.js sha256HexChunked (in pieces: a large file does not
//                      freeze the page, also without WebCrypto)
// This module itself is imported lazily (verifyHooks.js, VerifySignaturePage.jsx): its imports of the engine
// and of the client are resolved only when a check really starts.
import { sha256HexChunked } from "./sha256.js";

let depsPromise = null;

export function loadEsignApi() {
  return import("../esignApi.js").then((client) => client.getEsignApi());
}

export function loadVerifyDeps() {
  if (!depsPromise) {
    depsPromise = Promise.all([loadEsignApi(), import("../../../engine/esign/index.js")]).then(
      ([api, engine]) => ({
        api,
        sha256: (bytes, { signal } = {}) => sha256HexChunked(bytes, { signal }),
        readMarker: (bytes) => engine.readEsignMarker(bytes)
      }),
      (error) => {
        // a failed download of a chunk can be tried again
        depsPromise = null;
        throw error;
      }
    );
  }
  return depsPromise;
}
