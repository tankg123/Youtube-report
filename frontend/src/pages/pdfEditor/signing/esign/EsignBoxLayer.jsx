import { useI18n } from "../../../../context/I18nContext";
import { useDocument, useEditor, useInteraction } from "../../ui/editorHooks.js";
import { fieldScreenBox, liveField } from "../fieldGeometry.js";
import { FieldRectangle } from "../SignFieldLayer.jsx";
import { clearEsignBox, nudgeEsignBox } from "./esignFlow.js";
import { useEsignBoxPreview, useEsignFlow } from "./esignHooks.js";

// The signature box of "E-sign" on a page: the rectangle of the certificate flow (SignFieldLayer.jsx
// FieldRectangle, fieldGeometry.js), with the box picture inside it as it will be written (esignBoxRender.js,
// the document ID still a placeholder). In step 3 a layer over every page takes the pointer: a drag on empty
// paper draws a new box (the reducer's certSign tool), the box moves by its body and resizes by its handles,
// the arrow keys nudge it, Delete removes it. In step 4 it is shown where it will be; after the signing it is
// gone (the working document never holds it).
//
// Test hooks: pdfx-esign-capture (the pointer layer of a page), pdfx-esign-box (data-page-id, data-left,
// data-top, data-width, data-height in points as the reader sees the page; data-stamp "true" when the picture
// is painted), pdfx-esign-handle (data-sign-handle).
const TEST_IDS = Object.freeze({ field: "pdfx-esign-box", capture: "pdfx-esign-capture", handle: "pdfx-esign-handle" });

function BoxOnPage({ page, view, flow }) {
  const { t } = useI18n();
  const editor = useEditor();
  const interaction = useInteraction();
  const pages = useDocument((state) => state.pages);
  const { viewer } = editor;
  const capturing = flow.positioning && (interaction.tool === "certSign" || interaction.tool === "select") && !interaction.spaceHeld;
  const scaleOf = (pageId) => (pageId === page.id ? view.scale : viewer.getPageView(pageId)?.scale || view.scale);
  const field = flow.positioning ? liveField(flow.field, interaction, { pages, scaleOf }) : flow.field;
  const box = field && field.pageId === page.id ? fieldScreenBox(field, page) : null;
  const preview = useEsignBoxPreview(box?.width, box?.height, Boolean(box));
  // the viewer knows the number of its page: a walk through the page list here, on every page of the position step,
  // cost a 3000-page document 0.3 s at each change of the step (review of round 2)
  const pageNumber = view.pageNumber || pages.findIndex((candidate) => candidate.id === page.id) + 1;
  return (
    <FieldRectangle
      page={page}
      view={view}
      box={box}
      positioning={flow.positioning}
      capturing={capturing}
      tool={interaction.tool}
      image={preview && !preview.empty ? preview.url : null}
      label={t("Signature box on page {number}", { number: pageNumber })}
      onNudge={(key, distance) => nudgeEsignBox(editor, key, distance)}
      onClear={() => clearEsignBox(editor)}
      testIds={TEST_IDS}
    />
  );
}

export default function EsignBoxLayer({ page, view }) {
  const flow = useEsignFlow();
  const shown = Boolean(flow && !flow.result && (flow.positioning || (flow.step >= 3 && flow.field?.pageId === page.id)));
  if (!shown) return null;
  return <BoxOnPage page={page} view={view} flow={flow} />;
}
