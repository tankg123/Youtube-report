const assetCheck = require("./assetCheckService");
const store = require("./savedAssetStore");

async function checkAndWrite(userId, networkId, items, sources, recheck, signal) {
  const complete = [];
  const skipped = [];
  for await (const asset of assetCheck.iterateExportAssets({ networkId, items, signal, strictContacts: true })) {
    let reason;
    if (asset.missing) reason = "missing_asset";
    else if (!asset.owners.length) reason = "missing_owner";
    else if (asset.owners.some(owner => !owner.email || owner.contact_error)) reason = "missing_email";
    if (reason) skipped.push({ id: asset.id, reason });
    else complete.push(asset);
  }
  signal?.throwIfAborted();
  const written = store.writeSnapshots(userId, networkId, complete, sources, recheck);
  return { written, concurrent: complete.length - written, skipped };
}

async function saveSelection(userId, networkId, options) {
  const snippets = await assetCheck.selectedSnippets({ ...options, networkId });
  const existing = store.existingIds(userId, networkId, snippets);
  const items = snippets.filter(item => !existing.has(item.id));
  if (!items.length) return { added: 0, existing: existing.size, skipped: [] };
  const sources = new Map(items.map(item => [item.id, item]));
  const { written, concurrent, skipped } = await checkAndWrite(userId, networkId, items, sources, false, options.signal);
  return { added: written, existing: existing.size + concurrent, skipped };
}

async function recheckSelection(userId, networkId, selection, signal) {
  const rows = store.selectedRows(userId, networkId, selection);
  const sources = new Map(rows.map(row => [row.asset_id, row]));
  const { written, concurrent, skipped } = await checkAndWrite(userId, networkId,
    rows.map(row => JSON.parse(row.snippet)), sources, true, signal);
  const deselected = store.deselectedAfterRecheck(userId, networkId, selection);
  return { updated: written, concurrent, skipped, deselected };
}

module.exports = { saveSelection, recheckSelection };
