import SignFieldLayer from "../SignFieldLayer.jsx";
import EsignBoxLayer from "./EsignBoxLayer.jsx";

// The `pageOverlay` of the signing feature (a manifest has one): the rectangle of "Sign with certificate" and
// the "Go to signature" outline (SignFieldLayer.jsx), and the signature box of "E-sign" (EsignBoxLayer.jsx).
// At most one of the two flows is open at a time.
export default function SigningPageLayers({ page, view }) {
  return (
    <>
      <SignFieldLayer page={page} view={view} />
      <EsignBoxLayer page={page} view={view} />
    </>
  );
}
