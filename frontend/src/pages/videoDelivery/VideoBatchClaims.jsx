import { useEffect, useImperativeHandle, useRef, useState } from "react";
import { ListChecks, Mail, Search } from "lucide-react";
import api from "../../api/api";
import { getVideoBatchClaims } from "../../api/deliveryApi";
import { useI18n } from "../../context/I18nContext";
import { OwnerContact, VideoOwnership } from "../ContentIdOwnershipEmailPage";
import { Button, Card, Field, InlineMessage, Modal, Select, Spinner } from "../assetDelivery/shared";
import { ClaimStatusBadge, VideoSummary } from "../claimManager/shared";
import { requestMessage } from "../claimManager/utils";

const VIDEO_PAGE_SIZE = 25;

function OwnershipDetails({ videoId, networkId }) {
  const { t, tm } = useI18n();
  const [result, setResult] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    api.get("/content-id/ownership-email", {
      params: { network_id: networkId, id: videoId }, signal: controller.signal, timeout: 120000
    }).then(({ data }) => {
      if (!controller.signal.aborted) setResult({ data });
    }).catch((error) => {
      if (!controller.signal.aborted) setResult({ error: requestMessage(error) });
    });
    return () => controller.abort();
  }, [networkId, videoId]);

  if (!result) return <p role="status" className="flex items-center gap-2 text-sm"><Spinner />{t("Checking ownership contacts…")}</p>;
  if (result.error) return <InlineMessage tone="error">{tm(result.error)}</InlineMessage>;

  return (
    <div className="space-y-3">
      {result.data.warnings.map((message) => <InlineMessage key={message} tone="warning">{tm(message)}</InlineMessage>)}
      <section className="space-y-1">
        <h3 className="font-semibold">{t("Channel managing network")}</h3>
        {result.data.channel.manager ? <OwnerContact owner={result.data.channel.manager} />
          : <p className="text-sm text-slate-600">{t("YouTube did not disclose the channel’s managing network to this CMS.")}</p>}
      </section>
      {result.data.videos.map((video) => <VideoOwnership key={video.id} video={video} />)}
    </div>
  );
}

function ClaimedVideosModal({ result, networkId, onClose }) {
  const { t, tm } = useI18n();
  const [limit, setLimit] = useState(VIDEO_PAGE_SIZE);
  const [selected, setSelected] = useState(null);
  return (
    <Modal open size="lg" title={selected ? t("Ownership and email") : t("View claims")}
      subtitle={selected ? selected.title || selected.video_id : t("{claims} claims across {videos} videos", { claims: result.claim_count, videos: result.videos.length })}
      onClose={onClose}
      footer={selected ? <Button variant="secondary" onClick={() => setSelected(null)}>{t("Back to claims")}</Button>
        : <Button variant="secondary" onClick={onClose}>{t("Close")}</Button>}>
      {selected ? <OwnershipDetails key={selected.video_id} videoId={selected.video_id} networkId={networkId} /> : (
        <div className="space-y-3">
          {result.metadata_error && <InlineMessage tone="warning">{t("Some video details could not be loaded: {error}", { error: tm(result.metadata_error) })}</InlineMessage>}
          {!result.videos.length && <InlineMessage tone="info">{t("YouTube did not return video IDs for these claims.")}</InlineMessage>}
          <ul className="space-y-2">
            {result.videos.slice(0, limit).map((video) => (
              <li key={video.video_id} className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-slate-200 p-3">
                <div className="min-w-0 space-y-1">
                  <VideoSummary size="md" group={{ ...video, title: video.title || video.video_id }} />
                  {!video.channel_title && <p className="text-xs text-slate-600">{t("Channel Name")} —</p>}
                  <p className="break-all text-xs text-slate-600">{t("Channel ID")} {video.channel_id || "—"}</p>
                  <div className="flex flex-wrap gap-1">
                    {video.claims.map((claim) => <ClaimStatusBadge key={claim.claim_id} status={claim.status} title={`${claim.asset_id} · ${claim.claim_id}`} />)}
                  </div>
                </div>
                <Button variant="secondary" size="sm" icon={Mail} onClick={() => setSelected(video)}>{t("Ownership and email")}</Button>
              </li>
            ))}
          </ul>
          {result.videos.length > limit && <Button variant="secondary" onClick={() => setLimit((current) => current + VIDEO_PAGE_SIZE)}>{t("Show more claimed videos")}</Button>}
        </div>
      )}
    </Modal>
  );
}

export default function VideoBatchClaims({ product, tracks, ref }) {
  const { t, tm } = useI18n();
  const assets = new Map(tracks.filter((track) => track.asset_id).map((track) => [track.asset_id, track.title]));
  const [selected, setSelected] = useState("");
  const scope = assets.has(selected) ? selected : "";
  const [state, setState] = useState(null);
  const [viewOpen, setViewOpen] = useState(false);
  const pending = useRef(null);
  const panel = useRef(null);
  const batchAssets = JSON.stringify([...assets.keys()]);
  const scopeKey = scope || batchAssets;
  const current = state?.scopeKey === scopeKey ? state : null;
  const result = current?.data;
  const loading = current?.loading;

  useEffect(() => () => pending.current?.abort(), []);

  async function getClaims(assetId = scope) {
    pending.current?.abort();
    const controller = new AbortController();
    const key = assetId || batchAssets;
    pending.current = controller;
    setViewOpen(false);
    setState({ scopeKey: key, loading: true });
    try {
      const data = await getVideoBatchClaims(product.id, assetId, controller.signal);
      if (!controller.signal.aborted) setState({ scopeKey: key, data });
    } catch (error) {
      if (!controller.signal.aborted) setState({ scopeKey: key, error: requestMessage(error) });
    }
  }

  useImperativeHandle(ref, () => ({
    lookup(assetId) {
      if (!assets.has(assetId)) return;
      setSelected(assetId);
      getClaims(assetId);
      panel.current?.scrollIntoView({ block: "nearest" });
    }
  }));

  const incomplete = result?.assets.some((asset) => asset.message || asset.truncated);
  return (
    <Card bodyClassName="space-y-3">
      <div ref={panel} className="flex flex-wrap items-end gap-3">
        <div className="min-w-48 flex-1 sm:max-w-md">
          <Field htmlFor="video-batch-claim-scope" label={t("Asset scope")}>
            <Select id="video-batch-claim-scope" value={scope} disabled={!assets.size} onChange={(event) => {
              pending.current?.abort();
              setSelected(event.target.value);
              setState(null);
              setViewOpen(false);
            }}>
              <option value="">{t("All assets in this batch")}</option>
              {[...assets].map(([id, title]) => <option key={id} value={id}>{title ? `${title} · ${id}` : id}</option>)}
            </Select>
          </Field>
        </div>
        <Button icon={Search} loading={loading} disabled={!assets.size} onClick={() => getClaims()}>{t("Get claims")}</Button>
        {result?.claim_count > 0 && <Button icon={ListChecks} variant="secondary" onClick={() => setViewOpen(true)}>{t("View claims")}</Button>}
      </div>
      {!assets.size && <p className="text-sm text-slate-600">{t("This video batch has no CMS assets yet.")}</p>}
      {current?.error && <InlineMessage tone="error">{tm(current.error)}</InlineMessage>}
      {result && <p role="status" className="text-sm font-semibold text-slate-800">
        {incomplete ? t("Claims found so far: {count}", { count: result.claim_count }) : t("Total claims: {count}", { count: result.claim_count })}
      </p>}
      {result?.assets.filter((asset) => asset.message || asset.truncated).map((asset) => (
        <InlineMessage key={asset.asset_id} tone="warning" title={asset.asset_id}>
          {asset.message ? tm(asset.message) : t("The CMS returned more claims than the lookup can read.")}
        </InlineMessage>
      ))}
      {viewOpen && result && <ClaimedVideosModal result={result} networkId={product.network_id} onClose={() => setViewOpen(false)} />}
    </Card>
  );
}
