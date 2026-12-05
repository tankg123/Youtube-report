const delivery = require("./assetDeliveryService");
const { claimSearchPages } = require("./claimManagerService");
const { getVideosMetadataFromYoutube } = require("./youtubeService");
const { cleanText, errorMessage } = require("./deliveryStore");

async function listVideoDeliveryClaims({ networkId, assetIds, signal }) {
  const ctx = { ...await delivery.authContext(networkId), signal };
  signal.throwIfAborted();
  const results = await delivery.mapWithConcurrency(assetIds, 3, async (assetId) => {
    signal.throwIfAborted();
    try {
      const { items, truncated } = await claimSearchPages(ctx, { assetId, includeThirdPartyClaims: false });
      const claims = items.filter((claim) => cleanText(claim.id) && (!claim.assetId || claim.assetId === assetId));
      return { asset_id: assetId, claims, truncated };
    } catch (error) {
      signal.throwIfAborted();
      return { asset_id: assetId, claims: [], message: errorMessage(error) };
    }
  });

  const claimIds = new Set();
  const byVideo = new Map();
  for (const { asset_id: assetId, claims } of results) {
    for (const claim of claims) {
      const id = cleanText(claim.id);
      if (claimIds.has(id)) continue;
      claimIds.add(id);
      const videoId = cleanText(claim.videoId);
      if (!/^[\w-]{11}$/.test(videoId)) continue;
      if (!byVideo.has(videoId)) byVideo.set(videoId, { video_id: videoId, title: "", claims: [] });
      const video = byVideo.get(videoId);
      video.title ||= cleanText(claim.videoTitle);
      video.claims.push({ claim_id: id, asset_id: assetId, status: cleanText(claim.status).toLowerCase() });
    }
  }

  signal.throwIfAborted();
  let metadataError = "";
  let metadata = {};
  if (byVideo.size) {
    try {
      metadata = await getVideosMetadataFromYoutube([...byVideo.keys()], { signal });
    } catch (error) {
      signal.throwIfAborted();
      metadataError = errorMessage(error);
    }
  }
  return {
    claim_count: claimIds.size,
    assets: results.map(({ asset_id, claims, truncated, message }) => ({
      asset_id, claim_count: new Set(claims.map((claim) => cleanText(claim.id))).size, truncated: Boolean(truncated), message
    })),
    videos: [...byVideo.values()].map((video) => {
      const detail = metadata[video.video_id];
      return { ...video, title: detail?.title || video.title, thumbnail: detail?.thumbnail || `https://i.ytimg.com/vi/${video.video_id}/mqdefault.jpg`,
        channel_id: detail?.channel_id || "", channel_title: detail?.channel_title || "" };
    }),
    metadata_error: metadataError
  };
}

module.exports = { listVideoDeliveryClaims };
