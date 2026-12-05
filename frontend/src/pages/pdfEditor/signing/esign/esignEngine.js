// The e-sign engine (engine/esign/index.js: sha256Hex, readEsignMarker, isDocumentId, applyEsign,
// ESIGN_LABEL_KEYS) pulls in the PDF library: it is loaded on first use, like the other engines, never
// imported statically by user-interface code. The promise is kept; a failed download of the chunk can be tried
// again. The flow (esignFlow.js) gets this loader as a parameter, so that tests pass engines of their own.
let loading = null;

export function loadEsignEngine() {
  if (!loading) {
    loading = import("../../engine/esign/index.js").catch((error) => {
      loading = null;
      throw error;
    });
  }
  return loading;
}
