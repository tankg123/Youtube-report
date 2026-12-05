// The facts of a certificate of signing in the form they are printed: the two forms of the signing time and a
// short readable form of the user agent. Pure functions, no text for the user (product names are data).

const pad = (value, width = 2) => String(value).padStart(width, "0");

/** "+07:00" / "-03:30" / "+00:00" for an offset in minutes east of UTC. */
export function formatOffset(minutes) {
  const sign = minutes < 0 ? "-" : "+";
  const absolute = Math.abs(minutes);
  return `${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`;
}

/** "YYYY-MM-DD HH:MM:SS" of the UTC fields of a Date. */
function stamp(date) {
  return `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
}

/** The largest offset a time zone has (UTC-12 .. UTC+14), in minutes. */
export const MAX_UTC_OFFSET = 14 * 60;

/** True for an offset in minutes that a time zone can have. */
export const isUtcOffset = (minutes) => Number.isInteger(minutes) && Math.abs(minutes) <= MAX_UTC_OFFSET;

/**
 * The offset (minutes east of UTC) of the platform's time zone at `date`: the browser's own, as the signer saw
 * the clock. Used when the caller passes none.
 */
export function platformOffset(date) {
  const value = -date.getTimezoneOffset();
  return isUtcOffset(value) ? value : 0;
}

/**
 * The two printed forms of a signing time.
 * @param {Date} date
 * @param {number} offsetMinutes  minutes east of UTC (Viet Nam: 420)
 * @returns {{ local: string, utc: string }}  local "2026-12-02 18:46:05 (UTC+07:00)", utc "2026-12-02 11:46:05 UTC"
 */
export function formatSigningTime(date, offsetMinutes) {
  const local = new Date(date.getTime() + offsetMinutes * 60000);
  return { local: `${stamp(local)} (UTC${formatOffset(offsetMinutes)})`, utc: `${stamp(date)} UTC` };
}

// --- the IP address the server saw ---

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/**
 * What kind of address the server saw (review of 2026-12-02: without a proxy, a signing on the server's own
 * computer is recorded as "::1", which means nothing to the other party unless the page says so):
 *   "loopback"  127.0.0.0/8, ::1: the server's own address: the signing device is the computer the server runs on,
 *               or a proxy on that computer did not pass the address of the device on
 *   "private"   10/8, 172.16/12, 192.168/16, 169.254/16, 100.64/10 (carrier-grade NAT), fc00::/7, fe80::/10: an
 *               address on the server's local network: the signing device's on that network, OR the address of a
 *               proxy on that network (nginx in another container or on another machine) that did not pass the
 *               address of the device on (BRIEF-ROUND3 E1). Either way it is not the device's address on the internet,
 *               and which of the two it is cannot be told from the address
 *   "public"    any other valid-looking address
 *   null        not an address
 * An IPv4-mapped IPv6 address (::ffff:a.b.c.d) is judged as its IPv4 address.
 * @param {string} ip
 */
export function ipScope(ip) {
  if (typeof ip !== "string") return null;
  let text = ip.trim().toLowerCase();
  if (!text) return null;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (mapped) text = mapped[1];
  const v4 = IPV4.exec(text);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if ([a, b, Number(v4[3]), Number(v4[4])].some((part) => part > 255)) return null;
    if (a === 127) return "loopback";
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127)) return "private";
    return "public";
  }
  if (!/^[0-9a-f:]+$/.test(text) || !text.includes(":")) return null;
  if (text === "::1" || /^(0{1,4}:){7}0{0,3}1$/.test(text)) return "loopback";
  const first = parseInt(text.startsWith(":") ? "0" : text.split(":")[0], 16);
  if (!Number.isFinite(first)) return null;
  if ((first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80) return "private";
  return "public";
}

// --- the user agent ---

const firstMatch = (text, pattern) => {
  const match = pattern.exec(text);
  return match ? match[1] : null;
};
const major = (version) => (version ? String(version).split(/[._]/)[0] : null);
const withVersion = (name, version) => (version ? `${name} ${version}` : name);

// Most specific first: Edge, Opera, Samsung, Coc Coc and others carry "Chrome/" too; Chrome on iOS carries
// "Safari/" and no "Chrome/".
const BROWSERS = [
  [/\bEdg(?:e|A|iOS)?\/(\d+)/, "Edge"],
  [/\bOPR\/(\d+)/, "Opera"],
  [/\bOPiOS\/(\d+)/, "Opera"],
  [/\bcoc_coc_browser\/(\d+)/i, "Cốc Cốc"],
  [/\bSamsungBrowser\/(\d+)/, "Samsung Internet"],
  [/\bYaBrowser\/(\d+)/, "Yandex Browser"],
  [/\bVivaldi\/(\d+)/, "Vivaldi"],
  [/\bZalo(?:Theme)?\/?(\d+)?/i, "Zalo"],
  [/\bFBAV\/(\d+)/, "Facebook"],
  [/\bFirefox\/(\d+)/, "Firefox"],
  [/\bFxiOS\/(\d+)/, "Firefox"],
  [/\bCriOS\/(\d+)/, "Chrome"],
  [/\bHeadlessChrome\/(\d+)/, "HeadlessChrome"],
  [/\bChrome\/(\d+)/, "Chrome"],
  [/\bChromium\/(\d+)/, "Chromium"],
  [/\bVersion\/(\d+(?:\.\d+)?).*\bSafari\//, "Safari"]
];

const WINDOWS = { "10.0": "Windows", "6.3": "Windows 8.1", "6.2": "Windows 8", "6.1": "Windows 7", "6.0": "Windows Vista", "5.1": "Windows XP" };

function systemOf(ua) {
  const windows = firstMatch(ua, /\bWindows NT (\d+\.\d+)/);
  if (windows) return WINDOWS[windows] || "Windows";
  if (/\bWindows\b/.test(ua)) return "Windows";
  const iphone = firstMatch(ua, /\biPhone OS (\d+(?:_\d+)?)/);
  if (iphone || /\biPhone\b/.test(ua)) return withVersion("iOS", iphone ? iphone.replace("_", ".") : null);
  if (/\biPad\b/.test(ua)) return withVersion("iPadOS", (firstMatch(ua, /\bCPU OS (\d+(?:_\d+)?)/) || "").replace("_", ".") || null);
  const android = firstMatch(ua, /\bAndroid (\d+(?:\.\d+)?)/);
  if (android || /\bAndroid\b/.test(ua)) return withVersion("Android", android);
  if (/\bCrOS\b/.test(ua)) return "ChromeOS";
  if (/\bMac OS X\b|\bMacintosh\b/.test(ua)) return "macOS";
  if (/\bLinux\b|\bX11\b/.test(ua)) return "Linux";
  return null;
}

/**
 * A short readable form of a user agent: { browser: "Chrome 142" | null, system: "Windows" | null }. Only
 * names and major versions: the raw string is never printed (it is long, and it says more about the device
 * than the certificate needs).
 * @param {string | null | undefined} userAgent
 */
export function describeUserAgent(userAgent) {
  const ua = typeof userAgent === "string" ? userAgent.slice(0, 1024) : "";
  if (!ua.trim()) return { browser: null, system: null };
  let browser = null;
  for (const [pattern, name] of BROWSERS) {
    const match = pattern.exec(ua);
    if (match) {
      browser = withVersion(name, major(match[1]));
      break;
    }
  }
  return { browser, system: systemOf(ua) };
}
