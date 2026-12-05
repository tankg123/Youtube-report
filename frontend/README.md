# React + Vite

## Video Delivery uploads behind Nginx

Video Delivery sends each file as a raw binary `PUT` to
`/api/content-id/delivery/audio-uploads` (draft) or
`/api/content-id/delivery/tracks/:id/audio` (saved track). The backend streams it
to disk and defaults to **16 GiB per file**, configurable with
`CONTENT_ID_MAX_MEDIA_BYTES` (or legacy `CONTENT_ID_MAX_AUDIO_BYTES`). The
`express.json({ limit: "25mb" })` setting only applies to JSON, not video bodies.

An HTML `413 Request Entity Too Large` response signed by Nginx indicates a
proxy request-size rejection. Local development uses `http://localhost:4015/api`
by default, so it does not exercise the production Nginx configuration.

On the VPS, inspect `sudo nginx -T` and find the **API hostname used by the
production `VITE_API_URL`**, including its HTTPS `server` block and the `location`
handling these upload URLs. Do not assume the frontend hostname serves the API.
From the repository root, install the supplied snippet:

```bash
sudo install -m 644 deploy/nginx-delivery-upload.conf /etc/nginx/snippets/youtube-report-delivery-upload.conf
```

Inside the existing proxy `location`, include it:

```nginx
include /etc/nginx/snippets/youtube-report-delivery-upload.conf;
```

Merge any existing `client_max_body_size`, `proxy_request_buffering`, or
`proxy_http_version` directives at that level instead of defining them twice.
Keep the existing `proxy_pass` and URI mapping. Apply to both upload endpoints
if they use separate locations. A more specific location can override a limit
set at `http` or `server` level. Changing code or the backend environment alone
does not change Nginx's effective limit.

Validate the complete VPS configuration before reloading it:

```bash
sudo nginx -t && sudo systemctl reload nginx
```

Retry the same video and check the request in the browser Network panel; a
successful draft upload returns HTTP 200 with `success: true` and `upload.id`.
If it still returns 413, check the configured Nginx error log (commonly
`/var/log/nginx/error.log`) for `client intended to send too large body`, then
check the matching location and any additional proxy in front of the API.
The frontend now shows a readable error, but that UI change does not lift the
server limit. After reloading the page, unfinished uploads require selecting
the local file again; completed files marked "on server" can be reused.

References: [Nginx request body limit](https://nginx.org/en/docs/http/ngx_http_core_module.html#client_max_body_size)
and [request buffering](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_request_buffering).

## PDF editor (`/pdf`): files the web server must serve

The editor at `/pdf` works entirely in the browser. Besides the JavaScript bundle it fetches single static
files by name while a document is open:

| Path under the site's base URL | What it is | Where it comes from |
|---|---|---|
| `pdfjs/<version of pdfjs-dist>/` with `cmaps/`, `standard_fonts/`, `wasm/`, `iccs/` | character maps, substitute fonts, image decoders and colour profiles of pdf.js | copied from `node_modules/pdfjs-dist` to `public/pdfjs/` by `node pdfjs-assets.mjs`, which `npm run dev` and `npm run build` run first (`predev` / `prebuild`) |
| `pdf-fonts/` | the fonts of text the user adds, and `manifest.json` | committed in `public/pdf-fonts/` |

What a deployment has to get right:

- **Build with `npm run build`.** `public/pdfjs/` is ignored by git and exists only after the prebuild step.
  Calling `vite build` directly, or building from a checkout where that step never ran, gives a `dist/`
  without `dist/pdfjs/`. Deploy the whole `dist/` folder.
- **Serve both folders as real files.** They must never fall back to `index.html`. The usual rule of a
  single-page application (`try_files $uri /index.html`) answers a missing file with HTML and status 200;
  pdf.js then draws pages without some of their text or pictures and reports no error. With Nginx:

  ```nginx
  location ~ ^/(pdfjs|pdf-fonts)/ {
      try_files $uri =404;
  }
  ```

- **Serve `.js` files as JavaScript.** The pdf.js worker is a module worker
  (`assets/pdf.worker.min-<hash>.js`); browsers refuse a module with another MIME type. `.wasm`, `.bcmap`,
  `.pfb`, `.ttf` and `.icc` work with any binary type.
- **Content-Security-Policy**, when the site sends one: `connect-src 'self'` (the files above),
  `img-src blob: data:` (pictures and page previews), `frame-src blob:` (printing), and optionally
  `'wasm-unsafe-eval'` in `script-src` (the WebAssembly image decoders and colour management; without it
  JPEG 2000 pictures are decoded by a slower JavaScript fallback).

The editor checks when it opens that the pdf.js folder answers with real files (it fetches the first bytes
of `cmaps/90ms-RKSJ-H.bcmap`, `standard_fonts/FoxitSymbol.pfb` and `wasm/openjpeg.wasm`). When it does not,
a notice says "Parts of the viewer could not be loaded" and the editor refuses to convert pages to images.
After a failed check the next download, print or signing checks again first; a check that passes removes the
notice (a folder that was missing only for a moment, during a deployment, needs no reload of the page).
To check a deployment by hand:

```bash
curl -sI https://<site>/pdfjs/<version>/cmaps/90ms-RKSJ-H.bcmap   # 200, and not Content-Type: text/html
```

## E-sign: what the server needs

> **In production, set these** (backend `.env`): `PDF_SIGN_CLIENT_IP_HEADER` (the header your proxy writes,
> otherwise every certificate records the proxy's own address) and, when the frontend is not served from a
> public https `FRONTEND_URL`, `PDF_SIGN_VERIFY_URL` (otherwise the certificate prints no address at which the
> other party can verify without an account).

"E-sign" (Ký điện tử) in `/pdf` signs without a certificate: the browser sends only the SHA-256 of the document,
the backend records the signing (account email, IP address, time, the signer's consent) and answers with a
document ID that the browser prints on a "certificate of signing" page. The backend part is
`backend/src/services/pdfSignService.js` (the IP rule: `pdfSignClientIp.js` next to it).

Environment variables of the backend (`backend/.env`), all optional:

| Variable | Default | What it does |
|---|---|---|
| `PDF_SIGN_ID_PREFIX` | `DOC` | Prefix of the document IDs (`DOC-XXXXX-XXXXX-XXXXX-XXXXX`): 2 to 6 capital letters A-Z, anything else gives `DOC`. |
| `PDF_SIGN_VERIFY_URL` | unset | Base of the verification address printed on the certificate page: `<value>/<document ID>`, e.g. `https://reports.example.com/verify-signature`. Only `http(s)` values are used. **Needed for verification by the other party**: without it (and without a public https `FRONTEND_URL`) the certificate prints no address, and the only way it names is the editor, which needs an account of this application. Keep it under 200 characters: an address longer than 256 characters with the ID is not given at all (`verifyUrl` is `null`; the certificate page prints at most 256). |
| `FRONTEND_URL` | `http://localhost:5173` | Already used for CORS. Without `PDF_SIGN_VERIFY_URL`, the printed address is `FRONTEND_URL/verify-signature/<ID>`, but only when `FRONTEND_URL` is `https` on a public host (and the address is at most 256 characters); otherwise no address is printed (the editor's panel "Signatures" still verifies). |
| `PDF_SIGN_CLIENT_IP_HEADER` | unset | The one header your reverse proxy writes with the client's address: `x-real-ip` (nginx, below), `cf-connecting-ip` (Cloudflare), `x-forwarded-for` (a proxy that appends the client's address to it), `forwarded` (RFC 7239: the `for=` of its last element). Only the header's right-most entry is read, the one the proxy itself wrote; a port in it is accepted (`203.0.113.5:51000`, `[2001:db8::7]:51000`, as Azure Application Gateway and IIS ARR append it). When that entry is not an address (`unknown`, garbage), the address of the connection is recorded, never an entry further left (those came from the client). Declare only a header that the proxy always writes or appends to: a proxy that passes on the client's own header unchanged must not be declared. Believed only on a connection from a trusted proxy (`PDF_SIGN_TRUSTED_PROXY`). Unset: no header is read and the address of the connection is recorded. A value that is not a header name (letters, digits and `-`) counts as unset. |
| `PDF_SIGN_TRUSTED_PROXY` | `loopback` | Which connections come from that proxy: a comma-separated list of `loopback` (127.0.0.0/8 and ::1), `private` (loopback plus 10/8, 172.16/12, 192.168/16, fc00::/7, fe80::/10), `any`, or single IP addresses (no ranges). A value with nothing usable in it counts as `loopback`; a list replaces the default (`10.0.0.2` alone does not include loopback). Without `PDF_SIGN_CLIENT_IP_HEADER` it changes nothing. |

**The IP address on the certificate: only what you declare is believed.** Do not set Express `trust proxy` (it
changes other routes).

- Nothing declared (the default): the address of the connection to Node, always. `X-Real-IP`,
  `X-Forwarded-For`, `Forwarded` and every other header are ignored, so nobody chooses the printed address by
  sending one.
- `PDF_SIGN_CLIENT_IP_HEADER` declared: on a connection from a trusted proxy (`PDF_SIGN_TRUSTED_PROXY`, by
  default loopback), the right-most entry of that header, the one the proxy wrote (with or without the client's
  port; for `forwarded` the `for=` of its last element); when that entry is not an address, or on any other
  connection, the address of the connection. Nothing left of the proxy's entry is ever read (the client wrote it),
  and no other header is read.
- An IPv4-mapped IPv6 address is written as IPv4 and an IPv6 zone (`%eth0`) is dropped. Where the address came
  from is stored in the column `ip_source` (`connection`, or the header's name in lower case) for audit and never
  returned; so is the raw `X-Forwarded-For` (cut at 512 characters).
- The public limit (30 checks a minute per address) counts by the same rule, so a header you did not declare
  cannot reset it. Behind a proxy without the setting, every visitor has the proxy's address, so all of them
  share one budget of 30 checks a minute. An IPv6 address counts by its /64 network, because one IPv6 customer
  holds a whole /64 and can use a new address for every check (all of `2001:db8:1:2::/64` share one budget),
  while an IPv4 address, also one written IPv4-mapped (`::ffff:203.0.113.9`), counts alone; the certificate
  still records the full address.

Behind nginx on the same machine, nginx overwrites `X-Real-IP` with the address it saw, and you declare it:

```nginx
location /api/ {
    proxy_pass http://127.0.0.1:4015;
    proxy_set_header X-Real-IP $remote_addr;
}
```

```dotenv
PDF_SIGN_CLIENT_IP_HEADER=x-real-ip
```

Without that setting the backend records what it sees, the proxy's own address: every certificate then shows
`127.0.0.1`, labelled "(the server's own local address)". That is true, but it says nothing about the signer.

Behind Cloudflare, declare the header of the edge: `PDF_SIGN_CLIENT_IP_HEADER=cf-connecting-ip`. Through a
Cloudflare Tunnel (`cloudflared` on the same machine connects to Node from loopback) the default
`PDF_SIGN_TRUSTED_PROXY` is right. When Node is reached from other than loopback, say from where:
`PDF_SIGN_TRUSTED_PROXY=<address of the proxy>` (or `private` for a proxy on your LAN); when Cloudflare connects to
Node directly over the internet, `PDF_SIGN_TRUSTED_PROXY=any`, and then a firewall must let only Cloudflare's
addresses reach Node (ranges cannot be listed here). With nginx between Cloudflare and Node, nginx is the proxy
Node sees: let nginx set `X-Real-IP` to the client's address (its `real_ip` module with Cloudflare's ranges) and
declare `x-real-ip` as above.

Whoever reaches Node directly on a trusted connection can write the declared header themselves. Node listens on
every interface of its machine (the backend has no setting for its listen address), so let a firewall make sure
that only the proxy reaches its port; with the default `loopback` the programs on the server's own machine can
still write the header, with `private` every device of the LAN that reaches the port.

Without a proxy (the development setup) nothing needs to be set: the certificate shows the address Node saw.
Signed on the server's own computer that is `127.0.0.1` or `::1`, labelled "(the server's own local address)";
from another computer of the LAN it is that computer's local address, labelled
"(address on the server's local network)", the same label that the address of a proxy on that network (nginx in
another container or on another machine) gets when its header is not declared or the proxy is not in
`PDF_SIGN_TRUSTED_PROXY`.

**The table.** `pdf_sign_certificates` in the application's SQLite database (`backend/data/database.sqlite`),
with the indexes `idx_pdf_sign_certificates_user_created` and `idx_pdf_sign_certificates_signed_sha256`, created
by the service at start (`CREATE TABLE IF NOT EXISTS`). One row per signing: document ID, account, status
(`pending` until the browser confirmed the signed file, then `completed`), signer name, email and whether it
was verified, IP address and where it came from (`ip_source`), the raw `X-Forwarded-For` (stored, never
returned), user agent, how the signature was made, page, page count, language, SHA-256 before and after signing,
previous document ID and hash, and the time of the signer's consent (`consent_at`). Never the document, never its
file name. A table made before `consent_at` and `ip_source` existed gets the two columns at the next start of the
backend (`PRAGMA table_info`, then `ALTER TABLE ... ADD COLUMN`); nothing else is done to an existing table: its
rows stay as they were, without a consent time (`consentAt: null`). Back it up with the database: a certificate
whose row is lost can no longer be verified. Limits: 60 certificates an hour per account (counted in the table),
30 public checks a minute per address (per /64 network for IPv6; in memory, reset by a restart). Read-only
accounts may e-sign.

**What the record proves.** "(verified)" is printed only for an email the account proved it owns through the
email link (`users.email_verified_at`); a change of the email in the profile takes that proof away, and accounts
that never verified (older rows, the seeded `admin`) are printed without it. A pending certificate must be
confirmed within 15 minutes of its creation (the editor does it within seconds), otherwise the server answers
410 `PDF_SIGN_EXPIRED` and the signer signs again: "Signed at" is always a time at which the signed file existed.
A signed file belongs to one certificate: a second completion with the hash of a file that another certificate
already has is refused (409 `PDF_SIGN_DUPLICATE_FILE`; the partial unique index
`idx_pdf_sign_certificates_signed_sha256` backs it). The name, how the signature was made and the certificate a
signing follows are the signer's own statements; the views say so. The consent that the certificate page prints
is part of the record: `POST /api/pdf-sign/certificates` refuses a body without `consent: true` (exactly the
boolean; anything else is 400 `PDF_SIGN_INVALID` with field `consent`, and nothing is stored), and the record
keeps the server's time of it (`consent_at`, the same instant as the creation; `consentAt` in the answers).

**What a verification answers.** A lookup (`GET /api/pdf-sign/certificates/<ID>?sha256=`, signed in) and the
public check (`POST /api/public/pdf-sign/verify`) answer a match with the public form of the certificate, what
the views show and no more: `docId, status, signerName, signerEmail, emailVerified, ip, method, page, pageCount,
previousDocId, createdAt, completedAt, consentAt, signedSha256, verifyUrl`. Never the user agent, the hash before
signing, `previousSha256` (with the earlier document ID it would unlock the earlier signer's record),
`signedPages`, `signedBytes`, the language, the raw `X-Forwarded-For` or `ip_source`. The lookup's `previous`
(the certificate a signing follows) is `null` or `{ docId, status, signerName, createdAt, previousMatches }`: the
earlier signer's email and address go only to someone who checks the earlier file itself. Without a match the
answer holds `docId` and `status` (signed in, also `signerName` and `createdAt`). Only the signer's own two calls
(create and complete) answer with the whole record, which the editor needs to make the certificate page.

**What is kept, and for how long.** Completed certificates are kept for good (they are what a signed file is
verified against): the signer's name, the account's email, the IP address and where it came from, the time of
the consent, the raw `X-Forwarded-For` (up to 512 characters of whatever the client and the proxies sent), the
user agent and the hashes. Pending certificates that were never confirmed are deleted after a day (at the next
signing). To remove a certificate, delete its row (`DELETE FROM pdf_sign_certificates WHERE doc_id = '<ID>'`); a
file signed with it then answers "this server has no certificate of signing with this ID" (in the editor also as
a warning banner over the document). The request log (`morgan`) prints every URL under `/api/pdf-sign` and
`/api/public/pdf-sign` without its query (a lookup's `?sha256=`, or whatever a hand-made request adds), so no
file hash lands in the console; the size of the answer still shows whether a lookup matched.

**The public address for verification** is the page `/verify-signature/<document ID>` of this frontend (no
account needed: the other party of a contract opens it, chooses the signed file, and only its SHA-256 is sent).
It is a route of the single-page application, so the usual fallback to `index.html` must cover it. It calls
`POST /api/public/pdf-sign/verify` with the build's `VITE_BACKEND_API_KEY` like every other call, so the key
of the build must match `BACKEND_API_KEY`.

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the ESLint configuration

If you are developing a production application, we recommend using TypeScript with type-aware lint rules enabled. Check out the [TS template](https://github.com/vitejs/vite/tree/main/packages/create-vite/template-react-ts) for information on how to integrate TypeScript and [`typescript-eslint`](https://typescript-eslint.io) in your project.
