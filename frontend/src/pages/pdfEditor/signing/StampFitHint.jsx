import { TriangleAlert } from "lucide-react";
import { useI18n } from "../../../context/I18nContext";
import { DETAIL_CHOICES, READABLE_FONT_SIZE, stampFit } from "./appearanceLayout.js";

// What steps 3 and 4 of "Sign with certificate" say when the stamp does not fit its rectangle (signing#7 of the
// second review): the details that are left out or cut off, by name, and text below a readable size. Nothing
// when the stamp is fine. `preview`: useStampPreview() for the rectangle as it is placed.
//
// Test hooks: pdfx-sign-fit (data-dropped: the keys, comma-separated; data-small; data-font-size).
export default function StampFitHint({ preview }) {
  const { t, formatNumber } = useI18n();
  const fit = stampFit(preview);
  if (!fit) return null;
  const details = fit.dropped.map((key) => t(DETAIL_CHOICES[key])).join(", ");
  return (
    <div className="pdfx-sign-fit" data-testid="pdfx-sign-fit" data-dropped={fit.dropped.join(",")} data-small={fit.small ? "true" : "false"} data-font-size={fit.fontSize ?? ""}>
      {fit.dropped.length ? (
        <p className="pdfx-sign-warning">
          <TriangleAlert size={14} strokeWidth={2} aria-hidden="true" />
          <span>{t("These details do not fit into the rectangle and are left out or cut off: {details}. Make the rectangle larger, or show fewer details.", { details })}</span>
        </p>
      ) : null}
      {fit.small ? (
        <p className="pdfx-sign-warning">
          <TriangleAlert size={14} strokeWidth={2} aria-hidden="true" />
          <span>
            {t("At this size the text of the signature is very small ({size} pt; {readable} pt or more reads well on paper). Make the rectangle larger, or show fewer details.", {
              size: formatNumber(fit.fontSize, { maximumFractionDigits: 2 }),
              readable: formatNumber(READABLE_FONT_SIZE)
            })}
          </span>
        </p>
      ) : null}
    </div>
  );
}
