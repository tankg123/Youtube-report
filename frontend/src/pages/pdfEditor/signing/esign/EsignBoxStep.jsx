import { useId, useState } from "react";
import { Trash2, TriangleAlert } from "lucide-react";
import { useI18n } from "../../../../context/I18nContext";
import { MM_PER_POINT } from "../../engine/geometry.js";
import { useDocument, useEditor, useViewer } from "../../ui/editorHooks.js";
import { FIELD_MIN_SIZE, FIELD_PRESETS, fieldMillimetres, fieldScreenBox } from "../fieldGeometry.js";
import { BOX_READABLE_SIZE } from "./esignBoxLayout.js";
import { clearEsignBox, placeEsignBox, setEsignBoxMillimetres, updateEsign } from "./esignFlow.js";
import { useEsignBoxPreview, useEsignFlow } from "./esignHooks.js";

// Step 3 of "E-sign" (BRIEF-ESIGN 2.2): the signature box on a page. It starts at the lower right of the page in
// view; it is moved and resized on the page like the rectangle of "Sign with certificate" (EsignBoxLayer.jsx),
// placed without dragging on a chosen page (three presets), or set in millimetres. "Show frame and details"
// (on by default) adds a thin frame and the small lines under the picture: "E-signed by {name}", the date and
// time, the document ID (assigned at signing). When the lines do not fit at a readable size the step says so.
//
// Test hooks: pdfx-esign-step-3 (data-has-box, data-box-page); pdfx-esign-preset-page,
// pdfx-action-esign-preset-<bottomRight | bottomLeft | topRight>; pdfx-esign-box-left / -top / -width /
// -height (millimetres); pdfx-action-esign-box-clear; pdfx-esign-details; pdfx-esign-fit.

const NUMBER_KEYS = ["left", "top", "width", "height"];

function NumberField({ label, value, testId, onCommit }) {
  const id = useId();
  const [draft, setDraft] = useState(null);
  const commit = () => {
    if (draft === null) return;
    const number = Number(String(draft).replace(",", "."));
    setDraft(null);
    if (Number.isFinite(number)) onCommit(number);
  };
  return (
    <div className="pdfx-sign-number">
      <label className="pdfx-sign-label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        className="pdfx-input"
        type="number"
        inputMode="decimal"
        step="1"
        min={0}
        value={draft === null ? value : draft}
        data-testid={testId}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          commit();
        }}
      />
    </div>
  );
}

export default function EsignBoxStep() {
  const { t, formatNumber } = useI18n();
  const editor = useEditor();
  const flow = useEsignFlow();
  const pages = useDocument((state) => state.pages);
  const currentPageNumber = useViewer((state) => state.currentPageNumber);
  const [chosenPage, setChosenPage] = useState(null);
  const pageSelectId = useId();
  const field = flow?.field || null;
  const fieldIndex = field ? pages.findIndex((page) => page.id === field.pageId) : -1;
  const fieldPage = fieldIndex >= 0 ? pages[fieldIndex] : null;
  const box = fieldPage ? fieldScreenBox(field, fieldPage) : null;
  const preview = useEsignBoxPreview(box?.width, box?.height, Boolean(box));
  if (!flow) return null;

  const fallbackPage = pages[Math.max(0, Math.min(pages.length, currentPageNumber || 1) - 1)];
  const presetPage = pages.find((page) => page.id === chosenPage) || fallbackPage;
  const numbers = fieldPage ? fieldMillimetres(field, fieldPage) : null;
  const labels = { left: t("From the left (mm)"), top: t("From the top (mm)"), width: t("Width (mm)"), height: t("Height (mm)") };
  const mm = (points) => formatNumber(points * MM_PER_POINT, { maximumFractionDigits: 1 });
  const tooSmall = Boolean(preview && flow.details && ((preview.fontSize !== null && preview.fontSize < BOX_READABLE_SIZE) || preview.dropped.length));
  const place = (preset) => {
    if (!presetPage || !placeEsignBox(editor, presetPage.id, preset)) return;
    requestAnimationFrame(() => editor.getElement("viewer")?.querySelector('[data-testid="pdfx-esign-box"]')?.focus({ preventScroll: true }));
  };

  return (
    <div className="pdfx-sign-step" data-testid="pdfx-esign-step-3" data-has-box={fieldPage ? "true" : "false"} data-box-page={fieldIndex >= 0 ? fieldIndex + 1 : ""}>
      <p className="pdfx-sign-lead">{fieldPage ? t("Drag the box to move it, or drag its handles to resize it. Drag somewhere else on a page to draw a new one.") : t("Drag a box on a page where the signature should appear.")}</p>
      <p className="pdfx-sign-hint">{t("With the keyboard: choose a place below. The box is then selected: the arrow keys move it, with Shift in larger steps.")}</p>

      <label className="pdfx-sign-check">
        <input type="checkbox" checked={Boolean(flow.details)} data-testid="pdfx-esign-details" onChange={(event) => updateEsign(editor, { details: event.target.checked })} />
        <span>{t("Show frame and details")}</span>
      </label>
      <p className="pdfx-sign-hint">{t("A thin frame and small lines under the signature: who signed, the date and time, and the document ID.")}</p>
      {tooSmall ? (
        <p className="pdfx-sign-warning" role="status" data-testid="pdfx-esign-fit">
          <TriangleAlert size={14} strokeWidth={2} aria-hidden="true" />
          <span>{t("The box is too small for its lines to be read easily. Make it larger.")}</span>
        </p>
      ) : null}

      <fieldset className="pdfx-sign-group">
        <legend>{t("Place it without dragging")}</legend>
        <label className="pdfx-sign-label" htmlFor={pageSelectId}>
          {t("Page")}
        </label>
        <select id={pageSelectId} className="pdfx-input" value={presetPage?.id || ""} data-testid="pdfx-esign-preset-page" onChange={(event) => setChosenPage(event.target.value)}>
          {pages.map((page, index) => (
            <option key={page.id} value={page.id}>
              {t("Page {number}", { number: index + 1 })}
            </option>
          ))}
        </select>
        <div className="pdfx-sign-row pdfx-sign-row-wrap">
          {FIELD_PRESETS.map((preset) => (
            <button key={preset} type="button" className="pdfx-btn pdfx-btn-text pdfx-btn-outline" data-testid={`pdfx-action-esign-preset-${preset}`} onClick={() => place(preset)}>
              <span className="pdfx-btn-label">{preset === "bottomRight" ? t("Bottom right") : preset === "bottomLeft" ? t("Bottom left") : t("Top right")}</span>
            </button>
          ))}
        </div>
      </fieldset>

      {numbers ? (
        <fieldset className="pdfx-sign-group">
          <legend>{t("Signature box on page {number}", { number: fieldIndex + 1 })}</legend>
          <div className="pdfx-sign-numbers">
            {NUMBER_KEYS.map((key) => (
              <NumberField key={key} label={labels[key]} value={numbers[key]} testId={`pdfx-esign-box-${key}`} onCommit={(value) => setEsignBoxMillimetres(editor, { [key]: value })} />
            ))}
          </div>
          <p className="pdfx-sign-hint">{t("Measured from the top-left corner of the page as you see it. The smallest size is {width} × {height} mm.", { width: mm(FIELD_MIN_SIZE[0]), height: mm(FIELD_MIN_SIZE[1]) })}</p>
          <div className="pdfx-sign-actions pdfx-sign-actions-start">
            <button type="button" className="pdfx-btn pdfx-btn-text pdfx-btn-outline" data-testid="pdfx-action-esign-box-clear" onClick={() => clearEsignBox(editor)}>
              <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />
              <span className="pdfx-btn-label">{t("Remove the box")}</span>
            </button>
          </div>
        </fieldset>
      ) : null}
      {flow.run?.failed && flow.run.message ? (
        <p className="pdfx-sign-error" role="alert" data-testid="pdfx-esign-run-error">
          {flow.run.message}
        </p>
      ) : null}
    </div>
  );
}
