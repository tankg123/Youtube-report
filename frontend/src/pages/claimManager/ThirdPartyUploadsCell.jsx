import { useI18n } from "../../context/I18nContext";
import { CopyButton, Spinner } from "../assetDelivery/shared";

function uploadOwners(claims) {
  const owners = new Map();
  for (const claim of claims) {
    for (const contact of claim.contacts || []) {
      const id = contact.owner_id;
      if (!owners.has(id)) owners.set(id, { id, name: "", emails: new Map(), submitted: true });
      const owner = owners.get(id);
      if (contact.name) owner.name = contact.name;
      if (contact.email) owner.emails.set(contact.email.toLowerCase(), contact.email);
      if (claim.ownership_source !== "submitted") owner.submitted = false;
    }
  }
  return [...owners.values()];
}

export default function ThirdPartyUploadsCell({ video, data, onOpen, rowSpan }) {
  const { t } = useI18n();
  const owners = uploadOwners(data?.claims || []);
  const hasErrors = Boolean(data?.errors.length);
  const hasUploads = Boolean(data?.claims.length);
  return (
    <td rowSpan={rowSpan} className="min-w-44 max-w-80 space-y-1 px-3 py-3 align-top text-xs text-slate-600">
      {!video.video_id ? "—" : !data ? (
        <span className="inline-flex items-center gap-1.5"><Spinner size={12} />{t("Loading…")}</span>
      ) : (
        <>
          {owners.map((owner) => (
            <div key={owner.id}>
              <div className="break-words font-bold text-slate-800">{owner.name || owner.id}</div>
              {owner.submitted && <span>{t("Submitted ownership")}</span>}
              {owner.emails.size ? [...owner.emails.values()].map((email) => (
                <div key={email} className="flex items-center gap-1">
                  <a className="break-all text-blue-700 hover:underline" href={`mailto:${email}`}>{email}</a>
                  <CopyButton text={email} label={t("Copy email")} iconOnly className="shrink-0" />
                </div>
              )) : <div>{t("No email available")}</div>}
            </div>
          ))}
          {!hasUploads && !hasErrors && t("No third-party")}
          {hasUploads && !owners.length && !hasErrors && <p>{t("YouTube did not provide an ownership contact.")}</p>}
          {hasErrors && <p className="text-amber-700">{t("Ownership lookup incomplete")}</p>}
          {(hasUploads || hasErrors) && (
            <button type="button" className="font-semibold text-blue-700 hover:underline" onClick={() => onOpen(video)}>
              {t("View upload details")}
            </button>
          )}
        </>
      )}
    </td>
  );
}
