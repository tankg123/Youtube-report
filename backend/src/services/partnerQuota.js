const db = require("../config/database");

const pacificDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit"
});
const HOUR = 3600000;

function quotaWindow(now) {
  const hour = process.env.CONTENT_ID_QUOTA_RESET_HOUR_GMT7;
  if (/^(?:[01]?\d|2[0-3])$/.test(hour || "")) {
    const day = new Date(now.getTime() + (7 - Number(hour)) * HOUR).toISOString().slice(0, 10);
    const next = Date.parse(day + "T00:00:00Z") + (24 + Number(hour) - 7) * HOUR;
    return { day, resets_at: new Date(next).toISOString() };
  }
  const day = pacificDay.format(now);
  // Pacific midnight is 07:00 or 08:00 UTC. Check the date at the earlier candidate
  // so the offset belongs to the next midnight even across DST transitions.
  let next = Date.parse(day + "T00:00:00Z") + 31 * HOUR;
  if (pacificDay.format(next) === day) next += HOUR;
  return { day, resets_at: new Date(next).toISOString() };
}

function projectOf(network) {
  const client = network.cms_oauth_client_id || process.env.GOOGLE_CLIENT_ID || process.env.GOOGLE_OAUTH_CLIENT_ID || "default";
  return /^(\d+)[-.]/.exec(client)?.[1] || client;
}

let statements;
function counters() {
  if (!statements) {
    db.exec(`CREATE TABLE IF NOT EXISTS content_id_quota_days (
      project TEXT NOT NULL, day TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0,
      exhausted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(project, day))`);
    statements = {
      increment: db.prepare(`INSERT INTO content_id_quota_days(project,day,used) VALUES(?,?,1)
        ON CONFLICT(project,day) DO UPDATE SET used = used + 1`),
      exhaust: db.prepare("UPDATE content_id_quota_days SET exhausted = 1 WHERE project = ? AND day = ?"),
      read: db.prepare("SELECT used, exhausted FROM content_id_quota_days WHERE project = ? AND day = ?")
    };
  }
  return statements;
}

async function trackPartnerRequest(network, send) {
  if (!network) return send();
  const project = projectOf(network);
  const day = quotaWindow(new Date()).day;
  counters().increment.run(project, day);
  try {
    return await send();
  } catch (error) {
    const upstream = error.response?.data?.error;
    if ([403, 429].includes(error.response?.status) && (
      upstream?.errors?.some(entry => entry.reason === "dailyLimitExceeded") ||
      /(?:queries|requests) per day|defaultPerDayPerProject/i.test(upstream?.message || "")
    )) counters().exhaust.run(project, day);
    throw error;
  }
}

function status(networkId) {
  const id = Number(networkId);
  if (!Number.isSafeInteger(id) || id < 1) throw Object.assign(new Error("Select a connected CMS."), { status: 400 });
  const network = db.prepare("SELECT cms_oauth_client_id FROM networks WHERE id = ?").get(id);
  if (!network) throw Object.assign(new Error("Network not found"), { status: 404 });
  const { day, resets_at } = quotaWindow(new Date());
  const project = projectOf(network);
  const row = counters().read.get(project, day);
  const configuredLimit = Number(process.env.CONTENT_ID_DAILY_QUOTA_LIMIT);
  const limit = Number.isSafeInteger(configuredLimit) && configuredLimit > 0 ? configuredLimit : 10000;
  const used = row?.used || 0;
  return { limit, used, remaining: row?.exhausted ? 0 : Math.max(0, limit - used), resets_at,
    project_number: /^\d+$/.test(project) ? project : null };
}

module.exports = { quotaWindow, status, trackPartnerRequest };
