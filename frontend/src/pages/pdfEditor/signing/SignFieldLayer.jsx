import { useEffect, useRef } from "react";
import { useI18n } from "../../../context/I18nContext";
import { pageScreen } from "../model/shapes.js";
import { resizeCursor } from "../model/transform.js";
import { SIGNATURE_FIELD_ID, SIGNATURE_FIELD_TYPE } from "../tools/interaction.js";
import { useDocument, useEditor, useInteraction } from "../ui/editorHooks.js";
import { clearField, nudgeField } from "./certSignFlow.js";
import { bindFieldCapture } from "./fieldCapture.js";
import { FIELD_HANDLES, fieldScreenBox, liveField } from "./fieldGeometry.js";
import { useSigningBag, useStampPreview } from "./signingHooks.js";
import "../styles/signing.css";

// What the signing feature draws over a page (the `pageOverlay` of its manifest):
//
//   * the rectangle of a visible certificate signature, with the real stamp inside. In the position step of
//     the drawer a layer over every page takes the pointer and feeds the interaction reducer
//     (tools/interaction.js): a drag on empty paper draws a rectangle with the certSign tool; the rectangle
//     itself is the pseudo object SIGNATURE_FIELD_ID, moved by its body and resized by its eight handles like
//     any selected object. The reducer answers with "create" / "move" / "resize" effects, which
//     certSignFlow.js turns into the field of the flow. While a gesture runs the rectangle is drawn from the
//     reducer's gesture (fieldGeometry.js liveField), so what is seen is what the release will give.
//     The layer listens natively and stops the events: the overlay feature under it must not see a gesture
//     that is not about an object of the document.
//   * the outline of "Go to signature" (two seconds).
// The rectangle itself (FieldRectangle) is shared with the signature box of "E-sign" (esign/EsignBoxLayer.jsx).
//
// Keyboard: the rectangle takes the focus (Tab); the arrow keys move it by 1 pt, with Shift by 10 pt; Delete
// removes it. Presets and numbers are in the drawer.
//
// Test hooks: pdfx-sign-capture (the pointer layer of a page), pdfx-sign-field (data-page-id, data-left,
// data-top, data-width, data-height in points as the reader sees the page; data-stamp "true" when the stamp is
// painted), pdfx-sign-handle (data-sign-handle), pdfx-sign-flash.

function Flash({ page, view, rect }) {
  const [left, top, right, bottom] = pageScreen(page).rectToScreen(rect);
  const { scale } = view;
  return <div className="pdfx-sign-flash" data-testid="pdfx-sign-flash" style={{ left: left * scale - 4, top: top * scale - 4, width: (right - left) * scale + 8, height: (bottom - top) * scale + 8 }} />;
}

/** The test hooks of the rectangle of "Sign with certificate"; E-sign passes its own (pdfx-esign-...). */
const FIELD_TEST_IDS = Object.freeze({ field: "pdfx-sign-field", capture: "pdfx-sign-capture", handle: "pdfx-sign-handle" });

/**
 * The rectangle of a signature on one page and, in a position step, the pointer layer over the page: shared by
 * "Sign with certificate" (the field of certSignFlow.js) and "E-sign" (the box of esign/esignFlow.js). The
 * caller computes the box as the reader sees it now (fieldGeometry.js liveField while a gesture runs) and the
 * picture inside it; this component draws both and feeds the interaction reducer.
 *   box         { left, top, width, height } in points on this page, or null (the rectangle is on another page)
 *   positioning the position step is open: the rectangle can be moved, resized, nudged and removed
 *   capturing   the layer over the page takes the pointer (position step, Select or the certSign tool, no Space)
 *   image       the data URL of the picture inside, or null
 *   label       the accessible name of the rectangle
 *   onNudge(key, distance) -> boolean, onClear()
 */
export function FieldRectangle({ page, view, box, positioning, capturing, tool, image, label, onNudge, onClear, testIds = FIELD_TEST_IDS }) {
  const editor = useEditor();
  const captureRef = useRef(null);
  const fieldRef = useRef(null);
  const { ui, viewer } = editor;
  const pageId = page.id;

  useEffect(() => {
    const element = captureRef.current;
    if (!element || !capturing) return undefined;
    const place = (event) => {
      const origin = element.getBoundingClientRect();
      return { x: event.clientX - origin.left, y: event.clientY - origin.top };
    };
    // the page under the pointer and the position inside IT: a rectangle can be dragged to another page
    const over = (event) => {
      const id = viewer.pageAtPoint(event.clientX, event.clientY);
      const target = id ? viewer.getPageView(id)?.element : null;
      if (!target) return null;
      const origin = target.getBoundingClientRect();
      return { pageId: id, x: event.clientX - origin.left, y: event.clientY - origin.top };
    };
    const targetOf = (event) => {
      const node = event.target instanceof Element ? event.target : null;
      const handle = node?.closest("[data-sign-handle]");
      if (handle) return { kind: "handle", id: SIGNATURE_FIELD_ID, handle: handle.getAttribute("data-sign-handle") };
      if (node?.closest("[data-sign-field]")) return { kind: "object", id: SIGNATURE_FIELD_ID, type: SIGNATURE_FIELD_TYPE };
      return { kind: "page" };
    };
    const beforeDown = (target) => {
      if (target.kind === "page") {
        // empty paper: a new rectangle is drawn (it replaces the one that is there)
        if (ui.getState().interaction.tool !== "certSign") ui.runInteraction({ type: "tool", tool: "certSign" });
      } else {
        if (ui.getState().interaction.tool !== "select") ui.runInteraction({ type: "tool", tool: "select" });
        if (!ui.getState().interaction.selection.includes(SIGNATURE_FIELD_ID)) ui.runInteraction({ type: "setSelection", ids: [SIGNATURE_FIELD_ID] });
        fieldRef.current?.focus({ preventScroll: true });
      }
    };
    // pointerdown / move / up / cancel / lostpointercapture: a release that gets lost never leaves the
    // reducer's gesture set (outputs are refused while one runs)
    return bindFieldCapture(element, { ui, pageId, place, over, targetOf, beforeDown });
  }, [capturing, pageId, ui, viewer]);

  const { scale } = view;
  const rectangle = box ? (
    <div
      ref={fieldRef}
      className="pdfx-sign-field"
      role="group"
      aria-label={label}
      tabIndex={positioning ? 0 : undefined}
      data-sign-field="true"
      data-object-id={capturing ? SIGNATURE_FIELD_ID : undefined}
      data-kind={capturing ? SIGNATURE_FIELD_TYPE : undefined}
      data-active={positioning ? "true" : "false"}
      data-page-id={page.id}
      data-left={box.left.toFixed(2)}
      data-top={box.top.toFixed(2)}
      data-width={box.width.toFixed(2)}
      data-height={box.height.toFixed(2)}
      data-stamp={image ? "true" : "false"}
      data-testid={testIds.field}
      style={{ left: box.left * scale, top: box.top * scale, width: box.width * scale, height: box.height * scale }}
      onKeyDown={(event) => {
        if (!positioning) return;
        if (event.key.startsWith("Arrow")) {
          if (onNudge?.(event.key, event.shiftKey ? 10 : 1)) {
            event.preventDefault();
            event.stopPropagation();
          }
        } else if (event.key === "Delete") {
          event.preventDefault();
          event.stopPropagation();
          onClear?.();
        }
      }}
    >
      {image ? <img src={image} alt="" draggable={false} /> : null}
      {positioning ? FIELD_HANDLES.map((handle) => <span key={handle} className="pdfx-sign-handle" data-sign-handle={handle} data-testid={testIds.handle} style={{ cursor: resizeCursor(handle, 0) }} />) : null}
    </div>
  ) : null;

  if (!capturing) return rectangle;
  return (
    <div ref={captureRef} className="pdfx-sign-capture" data-tool={tool} data-testid={testIds.capture}>
      {rectangle}
    </div>
  );
}

function FieldOnPage({ page, view, flow }) {
  const { t } = useI18n();
  const editor = useEditor();
  const interaction = useInteraction();
  const pages = useDocument((state) => state.pages);
  const { viewer } = editor;
  const capturing = flow.positioning && (interaction.tool === "certSign" || interaction.tool === "select") && !interaction.spaceHeld;
  const scaleOf = (pageId) => (pageId === page.id ? view.scale : viewer.getPageView(pageId)?.scale || view.scale);
  const field = flow.positioning ? liveField(flow.field, interaction, { pages, scaleOf }) : flow.field;
  const box = field && field.pageId === page.id ? fieldScreenBox(field, page) : null;
  const preview = useStampPreview(box?.width, box?.height, Boolean(box));
  // the viewer knows the number of its page (a walk through the page list on every page was quadratic)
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
      label={t("Signature rectangle on page {number}", { number: pageNumber })}
      onNudge={(key, distance) => nudgeField(editor, key, distance)}
      onClear={() => clearField(editor)}
    />
  );
}

export default function SignFieldLayer({ page, view }) {
  const bag = useSigningBag();
  const flow = bag?.flow || null;
  const flash = bag?.flash && bag.flash.pageId === page.id ? bag.flash : null;
  const shown = Boolean(flow && flow.visible && (flow.positioning || flow.field?.pageId === page.id));
  if (!shown && !flash) return null;
  return (
    <>
      {shown ? <FieldOnPage page={page} view={view} flow={flow} /> : null}
      {flash ? <Flash key={flash.token} page={page} view={view} rect={flash.rect} /> : null}
    </>
  );
}
