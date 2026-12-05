import { useCallback, useEffect, useId, useRef, useState } from "react";
import { CheckCircle2, FileCheck2, FileUp, Loader2, RotateCw, ShieldAlert, ShieldCheck, ShieldQuestion, XCircle } from "lucide-react";
import { useNavigate, useParams } from "react-router-dom";
import LanguageToggle from "../components/LanguageToggle";
import { useI18n } from "../context/I18nContext";
import { useSystemSettings } from "../context/SystemSettingsContext";
import { DOC_ID_MAX_LENGTH, readDocumentId, scanEsignMarkers } from "./pdfEditor/signing/esign/verify/docId.js";
import { isAbortError, sha256HexOfBlob } from "./pdfEditor/signing/esign/verify/sha256.js";
import { STATUS, causeOf, readLookup } from "./pdfEditor/signing/esign/verify/verifyState.js";
import { certificateFacts, describeAnswer, mismatchAdvice, provenanceOf } from "./pdfEditor/signing/esign/verify/verifyText.js";

// /verify-signature/:docId? — the public page on which anybody, without an account, checks a certificate of
// signing (BRIEF-ESIGN 2.5): the document ID (from the address, or typed; checked against the pattern before
// anything is sent) and the signed PDF file, which NEVER leaves the browser: it is hashed here, in pieces with
// progress (also over plain http, without WebCrypto: sha256.js), and only the SHA-256 goes to
// POST /api/public/pdf-sign/verify. The answer: exactly the e-signed file (with what the server holds), not that
// file, unknown ID, too many attempts (429), or could not be made. Everything from the address and from the
// server is rendered as text by React; nothing is ever written into the page as HTML.
// The document ID the file itself carries (its marker, read from the bytes without the PDF library: docId.js
// scanEsignMarkers) fills an empty ID field, and when the file names another ID than the one checked the result
// says so. The ID to use is the one of the LAST certificate of signing: a file e-signed twice carries the first
// ID at the foot of its pages (review of 2026-12-02). That look runs in pieces with pauses and the budgets the
// editor uses (docId.js SCAN_BUDGET, BRIEF-ROUND2 D8): a crafted file of thousands of large object streams cannot
// hang the visitor's tab; choosing another file or leaving the page cancels it.
// Round 2: a match shows what the public form of a certificate holds (D2), the consent when the server recorded
// it (D3), and the label after a local IP address in the ordinary text face (D1). Under the facts, the lines of
// provenance (verifyText.js provenanceOf: PROVENANCE, and CONSENT_PROVENANCE when the consent is one of them).
//
// Test hooks: verify-signature-page, verify-signature-docid (input), verify-signature-docid-error,
// verify-signature-file-input, verify-signature-drop, verify-signature-progress (data-percent),
// verify-signature-hash, verify-signature-run, verify-signature-result (data-status, data-cause),
// verify-signature-facts (rows with data-fact; in a row verify-signature-value and verify-signature-label),
// verify-signature-provenance, verify-signature-advice, verify-signature-other-id.

// only colour utilities that the dark theme of the application re-colours (src/index.css .theme-dark ...)
const RESULT_STYLE = {
  match: { box: "border-emerald-200 bg-emerald-50", headline: "text-emerald-700", Icon: CheckCircle2, icon: "text-emerald-600" },
  mismatch: { box: "border-amber-200 bg-amber-50", headline: "text-amber-800", Icon: ShieldAlert, icon: "text-amber-600" },
  notFound: { box: "border-amber-200 bg-amber-50", headline: "text-amber-800", Icon: ShieldQuestion, icon: "text-amber-600" },
  failed: { box: "border-red-100 bg-red-50", headline: "text-red-700", Icon: XCircle, icon: "text-red-600" }
};

const styleOf = (status) => (status === STATUS.MATCH ? RESULT_STYLE.match : status === STATUS.MISMATCH ? RESULT_STYLE.mismatch : status === STATUS.NOT_FOUND ? RESULT_STYLE.notFound : RESULT_STYLE.failed);

/** The text of the address segment, as far as it can be an ID: shown in the field, never as HTML. */
const initialIdText = (param) => (typeof param === "string" ? param.slice(0, DOC_ID_MAX_LENGTH + 10) : "");

/** The shape of a document ID, the same in both languages. */
const ID_SHAPE = "DOC-XXXXX-XXXXX-XXXXX-XXXXX";
/** Above this size the file is not read a second time to look for its document ID (it is hashed in pieces). */
const SCAN_LIMIT = 256 * 1024 * 1024;

const loadApi = () => import("./pdfEditor/signing/esign/verify/verifyDeps.js").then((module) => module.loadEsignApi());

export default function VerifySignaturePage() {
  const { t, formatNumber } = useI18n();
  const { settings } = useSystemSettings();
  const params = useParams();
  const navigate = useNavigate();
  const idFieldId = useId();
  const idHintId = useId();
  const fileInput = useRef(null);
  const hashJob = useRef(null);
  const scanJob = useRef(null); // the AbortController of the look at the chosen file for its document ID
  const checkJob = useRef(null); // the AbortController of the request on its way

  const [idText, setIdText] = useState(() => initialIdText(params.docId));
  const [idTouched, setIdTouched] = useState(() => Boolean(params.docId));
  const [file, setFile] = useState(null); // { name, size }
  const [percent, setPercent] = useState(0);
  const [hash, setHash] = useState(null);
  const [hashFailed, setHashFailed] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState(null); // { status, cause, certificate, checkedId }
  const [fileIds, setFileIds] = useState([]); // the document IDs the chosen file carries (its marker)
  const hashRef = useRef(null);

  // the latest typed ID, for the end of a hash that started earlier
  const idTextRef = useRef(idText);
  useEffect(() => {
    idTextRef.current = idText;
  }, [idText]);

  const docId = readDocumentId(idText);
  const idInvalid = idTouched && idText.trim() !== "" && !docId;
  const hashing = Boolean(file) && !hash && !hashFailed;
  const brandName = settings?.brand_name || "ANS Network";

  // a newer address (a link followed inside the page) replaces the typed ID
  const [seenParam, setSeenParam] = useState(params.docId);
  if (params.docId !== seenParam) {
    setSeenParam(params.docId);
    setIdText(initialIdText(params.docId));
    setIdTouched(Boolean(params.docId));
    setResult(null);
  }

  // whatever runs is stopped when the page is left
  useEffect(
    () => () => {
      hashJob.current?.abort();
      scanJob.current?.abort();
      checkJob.current?.abort();
    },
    []
  );

  /** Forgets the request on its way: its answer, when it still comes, is dropped. */
  const stopCheck = () => {
    checkJob.current?.abort();
    checkJob.current = null;
    setChecking(false);
  };

  const verify = useCallback(
    async (id, sha256) => {
      if (!id || !sha256) return;
      checkJob.current?.abort();
      const controller = new AbortController();
      checkJob.current = controller;
      const live = () => checkJob.current === controller && !controller.signal.aborted;
      setChecking(true);
      setResult(null);
      try {
        const api = await loadApi();
        if (!live()) return;
        const answer = await api.verifyPublic(id, sha256, { signal: controller.signal });
        if (!live()) return;
        setResult({ ...readLookup(answer, id, sha256), checkedId: id });
      } catch (error) {
        if (!live()) return;
        const cause = causeOf(error);
        // no account is involved here: a "signed out" answer is a refusal of the server
        setResult({ status: STATUS.FAILED, cause: cause === "signed-out" ? "refused" : cause, certificate: null, previous: null, checkedId: id });
      } finally {
        if (checkJob.current === controller) {
          checkJob.current = null;
          setChecking(false);
        }
      }
    },
    []
  );

  const chooseFile = (picked) => {
    if (!picked) return;
    hashJob.current?.abort();
    scanJob.current?.abort();
    const controller = new AbortController();
    hashJob.current = controller;
    const scanning = new AbortController();
    scanJob.current = scanning;
    stopCheck();
    setFile({ name: String(picked.name || ""), size: Number(picked.size) || 0 });
    setHash(null);
    hashRef.current = null;
    setHashFailed(false);
    setPercent(0);
    setResult(null);
    setFileIds([]);
    // the document ID the file carries: fills an empty field (and starts the check when the hash is ready). The
    // look has the budgets of the editor's (docId.js SCAN_BUDGET) and stops when another file is chosen.
    if ((Number(picked.size) || 0) <= SCAN_LIMIT && typeof picked.arrayBuffer === "function") {
      picked
        .arrayBuffer()
        .then((buffer) => scanEsignMarkers(new Uint8Array(buffer), { signal: scanning.signal }))
        .then(
          (ids) => {
            if (scanJob.current === scanning) scanJob.current = null;
            if (scanning.signal.aborted) return;
            if (hashJob.current !== controller && hashRef.current?.controller !== controller) return;
            setFileIds(ids);
            if (ids.length === 1 && !idTextRef.current.trim()) {
              idTextRef.current = ids[0];
              setIdText(ids[0]);
              setIdTouched(true);
              if (hashRef.current?.controller === controller) verify(ids[0], hashRef.current.hex);
            }
          },
          () => {}
        );
    }
    sha256HexOfBlob(picked, { signal: controller.signal, onProgress: (fraction) => setPercent(Math.floor(fraction * 100)) }).then(
      (hex) => {
        if (hashJob.current !== controller) return;
        hashJob.current = null;
        hashRef.current = { controller, hex };
        setHash(hex);
        setPercent(100);
        // the ID is there already (from the address, or typed): the check starts by itself
        const id = readDocumentId(idTextRef.current);
        if (id) verify(id, hex);
      },
      (error) => {
        if (hashJob.current !== controller || isAbortError(error)) return;
        hashJob.current = null;
        setHashFailed(true);
      }
    );
  };

  const onIdChange = (event) => {
    setIdText(event.target.value.slice(0, 200));
    setResult(null);
    stopCheck();
  };

  const run = () => {
    setIdTouched(true);
    if (!docId || !hash || checking) return;
    // the address names the ID that was checked (a link that can be passed on), never anything else
    if (params.docId !== docId) navigate(`/verify-signature/${docId}`, { replace: true });
    verify(docId, hash);
  };

  const onDrop = (event) => {
    event.preventDefault();
    setDragging(false);
    const picked = event.dataTransfer?.files?.[0];
    if (picked) chooseFile(picked);
  };

  const style = result ? styleOf(result.status) : null;
  const answer = result ? describeAnswer(result) : null;
  const resultDetail = result?.status === STATUS.FAILED && result.cause === "rate-limited" ? t("Too many attempts from this connection. Wait a minute, then try again.") : answer?.detail ? t(answer.detail) : null;
  const facts = result?.status === STATUS.MATCH ? certificateFacts(result.certificate) : [];
  const provenance = provenanceOf(facts);
  // the file names another document ID than the one that was checked (its marker): said under any answer
  const otherId = result?.checkedId && fileIds.length && !fileIds.includes(result.checkedId) ? fileIds[fileIds.length - 1] : null;
  const ResultIcon = style?.Icon;

  return (
    <div className="public-page-3d min-h-screen bg-[radial-gradient(circle_at_top_left,#dcfce7,transparent_30%),radial-gradient(circle_at_bottom_right,#dbeafe,transparent_34%)] px-4 py-10" data-testid="verify-signature-page">
      <div className="mx-auto max-w-3xl">
        <div className="mb-4 flex justify-end">
          <LanguageToggle compact />
        </div>
        <div className="mb-6 text-center">
          <div className="mx-auto mb-4 flex h-20 w-20 items-center justify-center rounded-3xl bg-emerald-600 text-white shadow-xl">
            <ShieldCheck size={36} aria-hidden="true" />
          </div>
          <p className="text-sm font-bold uppercase tracking-wide text-slate-500">{brandName}</p>
          <h1 className="mt-1 text-3xl font-black text-slate-950 sm:text-4xl">{t("Verify a certificate of signing")}</h1>
          <p className="mx-auto mt-2 max-w-xl text-slate-600">{t("Check that a PDF file is exactly the file that was e-signed with a document ID. No account is needed.")}</p>
        </div>

        <section className="space-y-6 rounded-[32px] border border-white/80 bg-white/95 p-6 shadow-2xl shadow-slate-900/10">
          <div>
            <label htmlFor={idFieldId} className="mb-2 block text-sm font-bold text-slate-600">{t("Document ID")}</label>
            <input
              id={idFieldId}
              type="text"
              value={idText}
              onChange={onIdChange}
              onBlur={() => setIdTouched(true)}
              onKeyDown={(event) => {
                if (event.key === "Enter") run();
              }}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              aria-invalid={idInvalid ? "true" : "false"}
              aria-describedby={idHintId}
              placeholder={ID_SHAPE}
              className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 font-mono text-slate-900 outline-none focus:border-blue-500 focus-visible:ring-2 focus-visible:ring-blue-500"
              data-testid="verify-signature-docid"
            />
            {idInvalid ? (
              <p id={idHintId} className="mt-2 text-sm font-semibold text-red-600" data-testid="verify-signature-docid-error">
                {t("This is not a document ID. A document ID looks like DOC-XXXXX-XXXXX-XXXXX-XXXXX.")}
              </p>
            ) : (
              <p id={idHintId} className="mt-2 text-sm text-slate-500">{t("Use the document ID on the last certificate of signing (the last page). A file e-signed more than once carries the first ID at the foot of its pages.")}</p>
            )}
          </div>

          <div>
            <p className="mb-2 block text-sm font-bold text-slate-600">{t("The signed PDF file")}</p>
            <div
              onDragOver={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
              className={["flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed px-4 py-8 text-center transition", dragging ? "border-blue-500 bg-blue-50" : "border-slate-200 bg-slate-50"].join(" ")}
              data-testid="verify-signature-drop"
            >
              {file ? <FileCheck2 size={32} className="text-emerald-600" aria-hidden="true" /> : <FileUp size={32} className="text-slate-400" aria-hidden="true" />}
              {file ? <p className="max-w-full break-all font-semibold text-slate-800">{file.name}</p> : <p className="text-slate-600">{t("Drop the file here, or choose it.")}</p>}
              <button
                type="button"
                onClick={() => fileInput.current?.click()}
                className="inline-flex items-center gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-2 text-sm font-bold text-slate-700 shadow-sm hover:border-blue-400 focus-visible:outline-2 focus-visible:outline-blue-500"
              >
                <FileUp size={16} aria-hidden="true" />
                {file ? t("Choose another file") : t("Choose the file")}
              </button>
              <input
                ref={fileInput}
                type="file"
                accept="application/pdf,.pdf"
                className="hidden"
                data-testid="verify-signature-file-input"
                onChange={(event) => {
                  chooseFile(event.target.files?.[0]);
                  event.target.value = "";
                }}
              />
            </div>
            <p className="mt-2 text-sm text-slate-500">{t("Your file never leaves this browser: only its fingerprint (a SHA-256 hash) is sent to the server.")}</p>
            {hashing ? (
              <div className="mt-3" data-testid="verify-signature-progress" data-percent={percent}>
                <p className="mb-1 text-sm text-slate-600" aria-live="polite">{t("Calculating the fingerprint of the file: {percent}%", { percent: formatNumber(percent) })}</p>
                <div className="h-2 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label={t("Fingerprint of the file")}>
                  <div className="h-full rounded-full bg-blue-600 transition-[width]" style={{ width: `${percent}%` }} />
                </div>
              </div>
            ) : null}
            {hashFailed ? <p className="mt-3 text-sm font-semibold text-red-600" role="alert">{t("The file could not be read. Choose it again.")}</p> : null}
            {hash ? (
              <p className="mt-3 text-xs text-slate-500">
                {t("Fingerprint (SHA-256) that is sent:")} <span className="break-all font-mono text-slate-700" data-testid="verify-signature-hash">{hash}</span>
              </p>
            ) : null}
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={run}
              disabled={!docId || !hash || checking}
              className="inline-flex items-center gap-2 rounded-2xl bg-blue-600 px-6 py-3 font-black text-white shadow-lg shadow-blue-900/20 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500"
              data-testid="verify-signature-run"
            >
              {checking ? <Loader2 className="animate-spin" size={18} aria-hidden="true" /> : <ShieldCheck size={18} aria-hidden="true" />}
              {checking ? t("Checking…") : t("Verify")}
            </button>
          </div>

          {result && answer ? (
            <div className={`rounded-2xl border p-5 text-slate-800 ${style.box}`} role="status" data-testid="verify-signature-result" data-status={result.status} data-cause={result.cause || ""}>
              <div className="flex items-start gap-3">
                <ResultIcon className={`mt-0.5 shrink-0 ${style.icon}`} size={24} aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className={`font-black ${style.headline}`}>{t(answer.headline)}</p>
                  {resultDetail ? <p className="mt-1 text-sm">{resultDetail}</p> : null}
                  {result.status === STATUS.MISMATCH ? (
                    <p className="mt-1 text-sm" data-testid="verify-signature-advice">
                      {t(mismatchAdvice)}
                    </p>
                  ) : null}
                  {otherId ? (
                    <p className="mt-2 text-sm font-semibold" data-testid="verify-signature-other-id">
                      {t("This file carries the document ID {fileId}, not the ID that was checked.", { fileId: otherId })}
                    </p>
                  ) : null}
                </div>
              </div>
              {facts.length ? (
                <dl className="mt-4 grid gap-3 border-t border-emerald-200 pt-4 text-sm sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]" data-testid="verify-signature-facts">
                  {facts.map((row) => (
                    <div key={row.key} className="contents" data-fact={row.key}>
                      <dt className="font-bold text-slate-600">{t(row.label)}</dt>
                      <dd className="min-w-0 break-words">
                        <span className={row.mono ? "font-mono" : undefined} data-testid="verify-signature-value">{row.translate ? t(row.value) : row.value}</span>
                        {row.verified ? <span className="font-semibold"> {t("(verified)")}</span> : null}
                        {row.note?.inline ? (
                          <span className="text-slate-600" data-testid="verify-signature-label">
                            {" "}
                            {t(row.note.key, row.note.params)}
                          </span>
                        ) : null}
                        {row.note && !row.note.inline ? <span className="block text-xs text-slate-600">{t(row.note.key, row.note.params)}</span> : null}
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : null}
              {provenance.length ? (
                <div className="mt-3 space-y-1 text-xs text-slate-600" data-testid="verify-signature-provenance">
                  {provenance.map((line) => (
                    <p key={line}>{t(line)}</p>
                  ))}
                </div>
              ) : null}
              {result.status === STATUS.FAILED ? (
                <button
                  type="button"
                  onClick={run}
                  disabled={checking}
                  className="mt-4 inline-flex items-center gap-2 rounded-2xl border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 disabled:opacity-60"
                  data-testid="verify-signature-retry"
                >
                  <RotateCw size={16} aria-hidden="true" />
                  {t("Try again")}
                </button>
              ) : null}
              {result.status === STATUS.MATCH ? <p className="mt-4 text-xs text-slate-600">{t("This is an electronic signature with a record kept by the server. It is not a digital signature made with a certificate.")}</p> : null}
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}
