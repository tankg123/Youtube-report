const db = require("../config/database");
const { removeVietnameseTones } = require("./productTrackImportService");

const scope = "user_id = ? AND network_id = ?";
const order = "ORDER BY saved_at DESC, asset_id";

function fold(value) {
  return removeVietnameseTones(value).toLowerCase().trim();
}

// Keys are computed once when writing a snapshot. Old snippet-only rows remain
// searchable before their first explicit recheck.
function searchKeys(asset) {
  const artists = asset.artists || [];
  const contacts = (asset.owners || []).flatMap(owner => [owner.owner_id, owner.name, owner.email]);
  const fields = [asset.id, asset.title, asset.type, asset.custom_id, asset.album, asset.upc, asset.record_label,
    ...artists, ...(asset.isrcs || []), ...(asset.labels || []), ...contacts];
  return { artist: fold(artists.join("\n")), keyword: fold(fields.filter(Boolean).join("\n")) };
}

db.function("saved_asset_legacy_keywords", { deterministic: true }, snippet => searchKeys(JSON.parse(snippet)).keyword);

function searchClause(filter = {}) {
  if (!filter || typeof filter !== "object" || Array.isArray(filter) || (filter.artist !== undefined && filter.keyword !== undefined)) {
    throw Object.assign(new Error("Enter one search term (up to 200 characters)."), { status: 400 });
  }
  const byArtist = filter.artist !== undefined;
  const term = byArtist ? filter.artist : filter.keyword;
  if (term === undefined) return { sql: "", params: [] };
  if (typeof term !== "string" || term.length > 200) {
    throw Object.assign(new Error("Enter one search term (up to 200 characters)."), { status: 400 });
  }
  const needle = fold(term);
  if (!needle) return { sql: "", params: [] };
  const field = byArtist ? "json_extract(snapshot, '$.search.artist')"
    : "coalesce(json_extract(snapshot, '$.search.keyword'), saved_asset_legacy_keywords(snippet))";
  return { sql: ` AND instr(${field}, ?) > 0`, params: [needle] };
}

function listNetworks(userId) {
  return db.prepare(`SELECT n.id, n.name, COUNT(*) AS total
    FROM content_id_saved_assets s JOIN networks n ON n.id = s.network_id
    WHERE s.user_id = ? GROUP BY n.id ORDER BY n.name COLLATE NOCASE, n.id`).all(userId);
}

function existingIds(userId, networkId, items) {
  const rows = db.prepare(`SELECT asset_id FROM content_id_saved_assets WHERE ${scope}
    AND asset_id IN (SELECT value FROM json_each(?))`).all(userId, networkId, JSON.stringify(items.map(item => item.id)));
  return new Set(rows.map(row => row.asset_id));
}

function storedAsset(row) {
  if (row.snapshot) {
    const { asset, checked_at } = JSON.parse(row.snapshot);
    return { ...asset, checked_at, saved_at: row.saved_at };
  }
  return { artists: [], labels: [], owners: [], isrcs: [], ...JSON.parse(row.snippet), checked_at: null, saved_at: row.saved_at };
}

function list(userId, networkId, page, pageSize, filter) {
  if (!Number.isSafeInteger(page) || page < 1 || ![20, 50, 100].includes(pageSize)) {
    throw Object.assign(new Error("Invalid page or page size."), { status: 400 });
  }
  const search = searchClause(filter);
  const where = `FROM content_id_saved_assets WHERE ${scope}${search.sql}`;
  const params = [userId, networkId, ...search.params];
  return db.transaction(() => {
    const { total } = db.prepare(`SELECT COUNT(*) AS total ${where}`).get(...params);
    const current = Math.min(page, Math.max(1, Math.ceil(total / pageSize)));
    const rows = db.prepare(`SELECT snippet, snapshot, saved_at ${where} ${order} LIMIT ? OFFSET ?`)
      .all(...params, pageSize, (current - 1) * pageSize);
    return { total, page: current, items: rows.map(storedAsset) };
  })();
}

function querySelection(userId, networkId, selection, columns) {
  const ids = selection?.ids;
  if (!Array.isArray(ids) || ids.some(id => typeof id !== "string" || !/^[A-Za-z0-9_-]{3,64}$/.test(id))) {
    throw Object.assign(new Error("A valid asset ID is required."), { status: 400 });
  }
  const search = searchClause(selection.filter);
  const membership = selection.all === true ? "NOT IN" : "IN";
  return db.prepare(`SELECT ${columns} FROM content_id_saved_assets WHERE ${scope}${search.sql}
    AND asset_id ${membership} (SELECT value FROM json_each(?)) ${order}`)
    .all(userId, networkId, ...search.params, JSON.stringify(ids));
}

function selectedRows(userId, networkId, selection) {
  const rows = querySelection(userId, networkId, selection, "asset_id, snippet, snapshot, saved_at");
  if (!rows.length) throw Object.assign(new Error("Select at least one asset."), { status: 400 });
  return rows;
}

function deselectedAfterRecheck(userId, networkId, selection) {
  if (selection.all || !(selection.filter?.artist || selection.filter?.keyword)) return [];
  const matching = new Set(querySelection(userId, networkId, selection, "asset_id").map(row => row.asset_id));
  return selection.ids.filter(id => !matching.has(id));
}

async function* exportSaved(userId, networkId, selection, signal) {
  for (const row of selectedRows(userId, networkId, selection)) {
    signal?.throwIfAborted();
    yield storedAsset(row);
  }
}

function writeSnapshots(userId, networkId, assets, sources, recheck) {
  const statement = recheck
    ? db.prepare(`UPDATE content_id_saved_assets SET snapshot = ? WHERE ${scope} AND asset_id = ? AND snapshot IS ?`)
    : db.prepare(`INSERT INTO content_id_saved_assets(snapshot,user_id,network_id,asset_id,snippet) VALUES(?,?,?,?,?)
        ON CONFLICT(user_id, network_id, asset_id) DO NOTHING`);
  return db.transaction(() => {
    let written = 0;
    const checked_at = new Date().toISOString();
    for (const asset of assets) {
      const snapshot = JSON.stringify({ asset, checked_at, search: searchKeys(asset) });
      // On recheck, compare against the selected version so a concurrent refresh cannot be overwritten.
      const source = sources.get(asset.id);
      const previous = recheck ? source.snapshot : JSON.stringify(source);
      written += statement.run(snapshot, userId, networkId, asset.id, previous).changes;
    }
    return written;
  })();
}

module.exports = { deselectedAfterRecheck, existingIds, exportSaved, list, listNetworks, selectedRows, writeSnapshots };
