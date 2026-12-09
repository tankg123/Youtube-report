const { compactOwnershipRights } = require("../services/ownershipTerritories");

function migrateSavedAssetTerritories(db) {
  db.transaction(() => {
    db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY)");
    const migration = "content_id_saved_assets_worldwide";
    if (db.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get(migration)) return;
    const page = db.prepare(`SELECT rowid AS id, snapshot FROM content_id_saved_assets
      WHERE rowid > ? AND snapshot IS NOT NULL AND json_valid(snapshot) ORDER BY rowid LIMIT 100`);
    const update = db.prepare("UPDATE content_id_saved_assets SET snapshot = ? WHERE rowid = ?");
    let after = 0;
    for (let rows = page.all(after); rows.length; rows = page.all(after)) {
      for (const row of rows) {
        after = row.id;
        const snapshot = JSON.parse(row.snapshot);
        let changed = false;
        for (const owner of snapshot.asset?.owners || []) {
          if (!Array.isArray(owner.rights)) continue;
          const rights = compactOwnershipRights(owner.rights);
          if (rights !== owner.rights) {
            owner.rights = rights;
            changed = true;
          }
        }
        if (changed) update.run(JSON.stringify(snapshot), row.id);
      }
    }
    db.prepare("INSERT INTO schema_migrations(name) VALUES (?)").run(migration);
  }).immediate();
}

module.exports = { migrateSavedAssetTerritories };
