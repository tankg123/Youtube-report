import { useEffect, useState } from "react";
import { getThirdPartyUploadsBatch } from "../../api/contentIdClaimsApi";
import { tk } from "../../i18n/index.js";
import { requestMessage } from "./utils";

const EMPTY = new Map();
const BATCH_SIZE = 10;

// The networks array belongs to one search result. Reuse completed reads across its
// pages, filters and modal, and start fresh even when a new search selects the same CMS.
export default function useThirdPartyUploads(networks, videos) {
  const [cache, setCache] = useState(null);
  const byVideo = networks && cache?.networks === networks ? cache.byVideo : EMPTY;
  const distinctIds = new Set(videos.map((row) => row.video_id).filter(Boolean));
  const batch = networks?.length
    ? [...distinctIds].filter((id) => !byVideo.has(id)).slice(0, BATCH_SIZE).join(",") : "";

  useEffect(() => {
    if (!batch) return;
    const ids = batch.split(",");
    const controller = new AbortController();
    async function load() {
      const entries = new Map();
      try {
        const results = await getThirdPartyUploadsBatch(ids, networks.map(({ id }) => id), { signal: controller.signal });
        for (const id of ids) {
          const row = results?.[id];
          entries.set(id, Array.isArray(row?.claims) && Array.isArray(row?.errors)
            ? row : { claims: [], errors: [{ message: tk("Ownership lookup incomplete") }] });
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        for (const id of ids) entries.set(id, { claims: [], errors: [{ message: requestMessage(error) }] });
      }
      if (!controller.signal.aborted) {
        setCache((prev) => ({ networks, byVideo: new Map([...(prev?.networks === networks ? prev.byVideo : EMPTY), ...entries]) }));
      }
    }
    load();
    return () => controller.abort();
  }, [batch, networks]);

  function retry(id) {
    setCache((prev) => {
      if (prev?.networks !== networks) return prev;
      const next = new Map(prev.byVideo);
      next.delete(id);
      return { networks, byVideo: next };
    });
  }
  return { byVideo, retry };
}
