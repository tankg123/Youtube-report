import { useId, useState } from "react";
import { ChevronDown, ChevronUp, CircleCheck, CircleHelp, CircleX, FileWarning, Info, Lock, LocateFixed, TriangleAlert } from "lucide-react";
import { useI18n } from "../../../context/I18nContext";
import { Chip } from "../ui/controls.jsx";
import { useEditor } from "../ui/editorHooks.js";
import { goToSignature } from "./state.js";
import { LEVEL_LABELS, LEVEL_TONES, cardWords, certificationChipOf, describeIntegrity, describeTrust, goToLabel, integrityOf, readableName, signingTimeOf, timeLineOf, trustOf } from "./verdict.js";

// One signature in the Signatures panel (UX specification 7.12). What it says, each on its own line:
//   the level                Valid / Valid, with warnings / Valid, signer not verified / Cannot be verified /
//                            Signer's certificate not valid / Invalid (verdict.js: never better than the truth,
//                            never better than the engine's verdict)
//   who and when             the signer's name and organisation; the signing time, always as a statement that is
//                            NOT proven: "stated by the signer", or "of a timestamp whose service was not
//                            verified" (the engine never validates a time-stamp authority). A time that a token
//                            states but that could not be checked here, or whose token does not verify, is said as
//                            such, never as "no time stated" (verdict.js timeLineOf)
//   the lock chip            "Locked by the signer" / "Certified by the signer" only for a signature that declared a
//                            certification in what it signed (verdict.js certificationChipOf), never because the
//                            catalog's /Perms points at it now
//   integrity in words      not modified since signing / covers an earlier version, added later: ... / modified.
//                            Under it, each in its own sentence: what was added later (a visible signature on a
//                            page, validation data, properties a later signer updated), what was added that no
//                            signature explains (amber), and what was changed that is not allowed (red)
//   the three facts          the signed content, the signature value, what the signature covers: never merged
//   trust                    why the signer is (not) verified on this device; for a chain that was not accepted,
//                            one line per certificate and reason (verdict.js describeTrustFailures)
//   revocation               always "Revocation was not checked"
// A document timestamp is never called a signature: its level, its integrity line, the three facts, the time, the
// trust line and its findings speak of a timestamp and of the timestamp service (verdict.js cardWords, the kind
// passed to describeIntegrity / describeTrust and, as the parameter cardOf, to messages.describeCode).
// and, on request, the certificate: issued to, issued by (readable: name, organisation, country, as in the signing
// step), serial number, validity, SHA-256 fingerprint, algorithms, and the technical name (the X.500 form).
//
// Test hooks: pdfx-signature (data-level, data-index, data-kind, data-field, data-integrity, data-trust,
// data-content, data-value, data-coverage), pdfx-signature-level, pdfx-signature-integrity (data-tone "ok" |
// "info" | "warn" | "bad" | "unknown"), pdfx-signature-integrity-details, pdfx-signature-problem (data-code),
// pdfx-signature-trust, pdfx-signature-trust-details, pdfx-signature-revocation, pdfx-signature-time (data-source
// "timestamp" | "signer" | "", data-proven always "false"), pdfx-signature-lock,
// pdfx-action-signature-goto, pdfx-action-signature-details, pdfx-signature-details.

const LEVEL_ICON = { valid: CircleCheck, warnings: TriangleAlert, unverified: TriangleAlert, unknown: CircleHelp, certificate: FileWarning, invalid: CircleX };
const INTEGRITY_ICON = { ok: CircleCheck, info: Info, warn: TriangleAlert, bad: CircleX };
// already said by the integrity line and the sentences under it (every SIGN_CHANGE_ code is one of those)
const SILENT_PROBLEMS = new Set(["SIGN_CHANGED_AFTER_SIGNING", "SIGN_LATER_REVISIONS", "SIGN_DOCUMENT_MODIFIED"]);
const isSilent = (problem) => SILENT_PROBLEMS.has(problem.code) || String(problem.code).startsWith("SIGN_CHANGE_");
// One line per finding. A certification can be broken in two ways at once, each with a sentence of its own: the lock
// ("no changes") and the entry that names it as the certification (fix round 5, NOTES M27).
const lineKey = (problem) => (problem.code === "SIGN_DOCMDP_VIOLATION" ? `${problem.code}:${problem.params?.what || ""}` : problem.code);
/** The level in words. A document timestamp has no signer: its levels speak of the timestamp service. */
function levelLabel(level, stamp, t) {
  if (stamp && level === "unverified") return t("Valid, authority not verified");
  if (stamp && level === "certificate") return t("Certificate of the timestamp service not valid");
  return t(LEVEL_LABELS[level] || LEVEL_LABELS.unknown);
}

function Fact({ state, good, bad, unknown, testId }) {
  const Icon = state === true ? CircleCheck : state === false ? CircleX : CircleHelp;
  return (
    <li data-state={state === true ? "ok" : state === false ? "bad" : "unknown"} data-testid={testId}>
      <Icon size={13} strokeWidth={2} aria-hidden="true" />
      <span>{state === true ? good : state === false ? bad : unknown}</span>
    </li>
  );
}

export default function SignatureCard({ sourceId, signature, level }) {
  const { t, formatDate, formatDateTime, regionName } = useI18n();
  const editor = useEditor();
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const stamp = signature.kind === "document-timestamp";
  const integrity = integrityOf(signature);
  // (what the entry is chooses the words of a finding: messages.js, parameter cardOf)
  const describe = (code, params) => editor.messages.describeCode(code, { ...(params || {}), cardOf: signature.kind });
  const words = describeIntegrity(integrity, t, (change) => describe(change.code, change.params), signature.kind);
  const trust = trustOf(signature);
  const trustWords = describeTrust(trust, t, signature.kind);
  const labels = cardWords(signature);
  const time = signingTimeOf(signature);
  const timeLine = timeLineOf(signature, time.value === null ? "" : formatDateTime(time.value));
  const certificate = signature.signerCertificate || null;
  const subject = certificate?.subject || {};
  const issuer = certificate?.issuer || {};
  const Icon = LEVEL_ICON[level] || CircleHelp;
  const label = levelLabel(level, stamp, t);
  // (a time that a token states, even one that could not be checked, is said by the time line: "no time" is not)
  const problems = [...new Map((signature.problems || []).filter((problem) => problem && !isSilent(problem) && !(problem.code === "SIGN_NO_SIGNING_TIME" && time.value !== null)).map((problem) => [lineKey(problem), problem])).values()];
  const canGo = Number.isInteger(signature.pageIndex);
  // (only the certification the signer signed puts a chip on its card, never where /Perms points now)
  const chip = certificationChipOf(signature);
  const locked = chip === "locked";
  const certified = chip === "certified";
  const coverageState = integrity.coverage === "whole-file" ? true : integrity.coverage === "partial" ? false : null;
  const IntegrityIcon = INTEGRITY_ICON[words.tone] || CircleHelp;

  return (
    <li
      className="pdfx-signature"
      data-level={level}
      data-index={signature.index ?? ""}
      data-kind={signature.kind || "signature"}
      data-field={signature.fieldName || ""}
      data-integrity={integrity.state}
      data-trust={trust.state}
      data-content={String(integrity.content)}
      data-value={String(integrity.value)}
      data-coverage={integrity.coverage || ""}
      data-testid="pdfx-signature"
    >
      <div className="pdfx-signature-head" data-tone={LEVEL_TONES[level] || "neutral"}>
        <Icon size={18} strokeWidth={2} aria-hidden="true" />
        <strong data-testid="pdfx-signature-level">{label}</strong>
        {locked ? (
          <Chip tone="warning" icon={Lock} testId="pdfx-signature-lock">
            {t("Locked by the signer")}
          </Chip>
        ) : null}
        {certified ? (
          <Chip tone="info" icon={Lock} testId="pdfx-signature-lock">
            {t("Certified by the signer")}
          </Chip>
        ) : null}
      </div>

      <p className="pdfx-signature-who">
        {stamp ? t("Document timestamp") : signature.signerName || t("Unknown signer")}
        {!stamp && subject.organization ? <span className="pdfx-signature-org">{subject.organization}</span> : null}
      </p>
      {stamp && signature.signerName ? <p className="pdfx-signature-line">{t("Timestamp authority: {name}", { name: signature.signerName })}</p> : null}
      <p className="pdfx-signature-line" data-proven="false" data-source={time.source || ""} data-testid="pdfx-signature-time">
        {t(timeLine.key, timeLine.params)}
      </p>

      <p className="pdfx-signature-check" data-tone={words.tone} data-testid="pdfx-signature-integrity">
        <IntegrityIcon size={14} strokeWidth={2} aria-hidden="true" />
        <span>{words.text}</span>
      </p>
      {words.details.length ? (
        <ul className="pdfx-signature-changes" data-tone={words.tone} data-testid="pdfx-signature-integrity-details">
          {words.details.map((detail) => (
            <li key={detail}>{detail}</li>
          ))}
        </ul>
      ) : null}
      <ul className="pdfx-signature-facts" aria-label={t("What was checked")}>
        <Fact state={integrity.content} good={t(labels.content.good)} bad={t(labels.content.bad)} unknown={t(labels.content.unknown)} testId="pdfx-signature-fact-content" />
        <Fact state={integrity.value} good={t(labels.value.good)} bad={t(labels.value.bad)} unknown={t(labels.value.unknown)} testId="pdfx-signature-fact-value" />
        <Fact
          state={coverageState}
          good={t(labels.coverage.whole)}
          bad={t(labels.coverage.part)}
          unknown={integrity.coverage === "revision" ? t(labels.coverage.earlier) : t(labels.coverage.unknown)}
          testId="pdfx-signature-fact-coverage"
        />
      </ul>

      <p className="pdfx-signature-check" data-tone={trustWords.tone === "ok" ? "ok" : "warn"} data-testid="pdfx-signature-trust">
        {trustWords.tone === "ok" ? <CircleCheck size={14} strokeWidth={2} aria-hidden="true" /> : <TriangleAlert size={14} strokeWidth={2} aria-hidden="true" />}
        <span>{trustWords.text}</span>
      </p>
      {trustWords.details.length ? (
        <ul className="pdfx-signature-changes" data-testid="pdfx-signature-trust-details">
          {trustWords.details.map((detail) => (
            <li key={detail}>{detail}</li>
          ))}
        </ul>
      ) : null}
      {problems.map((problem) => (
        <p key={lineKey(problem)} className="pdfx-signature-check" data-tone={problem.severity === "error" ? "bad" : problem.severity === "warning" ? "warn" : "info"} data-code={problem.code} data-testid="pdfx-signature-problem">
          {problem.severity === "error" ? <CircleX size={14} strokeWidth={2} aria-hidden="true" /> : problem.severity === "warning" ? <TriangleAlert size={14} strokeWidth={2} aria-hidden="true" /> : <Info size={14} strokeWidth={2} aria-hidden="true" />}
          <span>{describe(problem.code, problem.params)}</span>
        </p>
      ))}
      <p className="pdfx-signature-check" data-tone="info" data-testid="pdfx-signature-revocation">
        <Info size={14} strokeWidth={2} aria-hidden="true" />
        <span>{t("Revocation was not checked")}</span>
      </p>

      {signature.reason ? <p className="pdfx-signature-line">{t("Reason: {reason}", { reason: signature.reason })}</p> : null}
      {signature.location ? <p className="pdfx-signature-line">{t("Location: {location}", { location: signature.location })}</p> : null}
      {signature.visible === false ? <p className="pdfx-signature-line pdfx-signature-muted">{t("No visible mark on the page")}</p> : null}

      <div className="pdfx-signature-actions">
        <button type="button" className="pdfx-btn pdfx-btn-text pdfx-btn-outline" disabled={!canGo} data-testid="pdfx-action-signature-goto" onClick={() => goToSignature(editor, sourceId, signature)}>
          <LocateFixed size={15} strokeWidth={1.75} aria-hidden="true" />
          <span className="pdfx-btn-label">{t(goToLabel(signature))}</span>
        </button>
        <button type="button" className="pdfx-btn pdfx-btn-text" aria-expanded={open ? "true" : "false"} aria-controls={detailsId} disabled={!certificate} data-testid="pdfx-action-signature-details" onClick={() => setOpen((now) => !now)}>
          <span className="pdfx-btn-label">{t("Certificate details")}</span>
          {open ? <ChevronUp size={15} strokeWidth={1.75} aria-hidden="true" /> : <ChevronDown size={15} strokeWidth={1.75} aria-hidden="true" />}
        </button>
      </div>
      {open && certificate ? (
        <dl id={detailsId} className="pdfx-signature-details" data-testid="pdfx-signature-details">
          <div>
            <dt>{t("Issued to")}</dt>
            <dd>{readableName(subject, regionName, certificate.displayName) || "-"}</dd>
          </div>
          <div>
            <dt>{t("Issued by")}</dt>
            <dd>{certificate.selfSigned ? t("The holder itself (self-signed)") : readableName(issuer, regionName, certificate.issuerDisplayName) || "-"}</dd>
          </div>
          <div>
            <dt>{t("Serial number")}</dt>
            <dd className="pdfx-mono">{certificate.serialNumber || "-"}</dd>
          </div>
          <div>
            <dt>{t("Validity")}</dt>
            <dd>{t("{from} to {to}", { from: formatDate(certificate.notBefore), to: formatDate(certificate.notAfter) })}</dd>
          </div>
          <div>
            <dt>{t("SHA-256 fingerprint")}</dt>
            <dd className="pdfx-mono">{certificate.fingerprintSha256 || "-"}</dd>
          </div>
          <div>
            <dt>{t("Key")}</dt>
            <dd>{certificate.publicKey?.description || "-"}</dd>
          </div>
          <div>
            <dt>{t("Certificate signed with")}</dt>
            <dd>{certificate.signatureAlgorithm?.name || "-"}</dd>
          </div>
          <div>
            <dt>{t("Document signed with")}</dt>
            <dd>{[signature.signatureAlgorithm, signature.digestAlgorithm].filter(Boolean).join(", ") || "-"}</dd>
          </div>
          <div>
            <dt>{t("Signature format")}</dt>
            <dd className="pdfx-mono">{signature.subFilter || "-"}</dd>
          </div>
          {signature.fieldName ? (
            <div>
              <dt>{t("Signature field")}</dt>
              <dd>{signature.fieldName}</dd>
            </div>
          ) : null}
          {subject.text ? (
            <div>
              <dt>{t("Technical name")}</dt>
              <dd className="pdfx-mono">{subject.text}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}
    </li>
  );
}
