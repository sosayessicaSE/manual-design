# Capture format and API

Every way into Manual Design produces the same thing: a **capture** (one `Snapshot` JSON document),
stored by the server under an id, plus an **edits** document next to it. The editor only reads this
format, so it doesn't matter who made the capture.

| Producer | How it captures | Then |
| --- | --- | --- |
| Web app, paste a URL (cloud) | `POST /api/captures {url}`: server's headless Chromium | opens `editorUrl` |
| Local dev server (`npm run dev`) | same call, with your installed Chrome/Edge, may reach localhost | opens `editorUrl` |
| Browser extension | runs `flattenInPage()` in the user's tab, then `POST /api/captures {snapshot}` | opens `editorUrl` |
| MCP server (Claude) | `POST /api/captures {url}` or `{snapshot}` from any HTTP client | reads `GET .../edits` back |

Types live in `src/capture/format.ts` (`Snapshot`, `EditsDoc`, `toSnapshot()`, `validateSnapshot()`).

## Snapshot (format `manual-design-snapshot`, version 1)

```jsonc
{
  "format": "manual-design-snapshot", "version": 1,
  "url": "https://getcultiva.com/", "title": "Cultiva", "capturedAt": "2026-12-01T15:21:28.000Z",
  "viewport": { "w": 1440, "h": 900 },        // the editor shows the page at exactly this width
  "docWidth": 1440, "docHeight": 5120,
  "html": "<!doctype html>…",                  // static page: no scripts, styles inlined, data-md-id on every element
  "elements": [{ "id": 12, "parent": 3, "tag": "h1", "x": 120, "y": 240, "w": 640, "h": 72, "label": "Grow with Cultiva", "display": "block" }],
  "source": "cloud"                            // cloud | local | extension | mcp | cli (informational)
}
```

Build one with `toSnapshot(flattenInPage(), { url, viewport, source })`. The server re-validates
uploads and drops unknown fields. Limit: 25 MB per snapshot (inlined images count), viewport up to 4096 px.

## Edits document

Stored as sent, so producers can add fields (for example the MCP server adds per-edit `source`
locators). Required: `edits`, an array whose items have an integer `id` matching `data-md-id`.

```jsonc
{ "snapshot": "getcultiva.com-k3j9x2q8m4abq7", "url": "https://getcultiva.com/", "updatedAt": "…",
  "source": "editor",                       // or "claude"
  "edits": [{ "id": 12, "before": { "x": 120, "y": 240, "w": 640, "h": 72 }, "after": { "x": 160, "y": 200, "w": 640, "h": 72 } }] }
```

## HTTP API (v1)

Base URL: `http://localhost:5173` for `npm run dev`, or wherever the cloud server runs.
All bodies are JSON. Errors are `{ "error": "readable message" }`.

| Method & path | Body | Answer |
| --- | --- | --- |
| `GET /api/config` | | `{ mode: "local" \| "cloud", version: 1, limits, features }` |
| `GET /api/info` | | `{ app: "manual-design", apiVersion: 1, mode, writable, root }` (`root` = server's folder, local mode only) |
| `POST /api/captures` | `{ url, width?, height? }` | `201 { id, title, url, elements, capturedAt, source, editorUrl }` |
| `POST /api/captures` | `{ snapshot }` | same, for a capture made elsewhere |
| `GET /api/captures/:id` | | the Snapshot |
| `GET /api/captures/:id/edits` | | the EditsDoc, or `{ snapshot: id, edits: [] }` |
| `PUT /api/captures/:id/edits` | EditsDoc | `{ ok: true, updatedAt }` (404 if the capture doesn't exist) |
| `GET /api/captures` | | list (local mode only) |
| `POST /api/capture/open`, `/take`, `/close` | | visible-browser sign-in capture (local mode only) |

`url` may omit the scheme (`getcultiva.com` means `https://getcultiva.com`). `width` 320 to 2560,
`height` 320 to 2000, default 1440 x 900. PR #4's paths still work: `POST /api/capture`,
`GET /api/snapshots[/:id]`, `GET/PUT /api/edits/:id`.

Status codes: `400` bad input or blocked address, `403` caller not allowed, `404` unknown capture,
`413` body too large, `422` the site couldn't be captured (didn't load, HTTP error, too big, timed out),
`429` rate limited (see `Retry-After`), `503` capture queue full.

### Who may call it

- **No `Origin` header** (MCP server, CLI, scripts): allowed.
- **Same origin** as the server: allowed. In local mode only from `localhost` (and the `Host` header must be localhost, which stops DNS rebinding).
- **Browser extensions** (`chrome-extension://…`, `moz-extension://…`): may upload snapshots, read captures and read/write edits, but not start a server capture or the sign-in flow. Pin ids with `MD_EXTENSION_IDS`.
- **Origins in `MD_ALLOWED_ORIGINS`**: allowed with CORS (for a web app hosted on another domain).
- Anything else: `403`.

In the cloud there is no listing: a capture id like `getcultiva.com-k3j9x2q8m4abq7` carries ~70 random
bits and works like a private link. The home page remembers your recent ids in your browser.

## Running the cloud server

```bash
npm run build && npm start        # http://localhost:8080, cloud mode
docker build -t manual-design . && docker run -p 8080:8080 -v md-data:/data manual-design
```

| Variable | Default | |
| --- | --- | --- |
| `PORT`, `HOST` | `8080`, `0.0.0.0` | |
| `MD_MODE` | `cloud` | `local` allows private addresses, listing and the sign-in window |
| `MD_SNAPSHOT_DIR` | `./snapshots` | where captures and edits are stored |
| `MD_RETENTION_DAYS` | `30` (cloud) | delete captures not edited for this long |
| `MD_CAPTURES_PER_HOUR` | `30` | per client IP, URL captures and uploads together |
| `MD_CONCURRENCY` | `2` | captures running at once (8 more can queue) |
| `MD_PUBLIC_URL` | | makes `editorUrl` absolute, e.g. `https://manual.design` |
| `MD_TRUST_PROXY` | | `1` to rate-limit by `X-Forwarded-For` behind a load balancer |
| `MD_ALLOWED_ORIGINS`, `MD_EXTENSION_IDS` | | comma-separated |
| `MD_CHROMIUM_PATH`, `MD_CHROMIUM_ARGS` | installed Chrome | browser binary and extra flags |

### Safety of the cloud capture

The server opens arbitrary URLs for strangers, so it must not become a door into its own network.

- All browser traffic (page, redirects, images, iframes, fetches, websockets) goes through a local
  egress proxy (`src/capture/egressProxy.ts`) that resolves each host itself, refuses loopback, private,
  link-local (cloud metadata at 169.254.169.254), CGNAT and reserved addresses, allows only ports 80 and 443,
  and connects to the vetted IP, so DNS rebinding can't swap the address afterwards. QUIC and non-proxied WebRTC are off.
- Each capture gets a fresh browser context (no shared cookies), service workers and downloads are blocked,
  popups are closed, and the whole capture is limited to 60 s.
- The captured HTML has its scripts removed and is shown in a sandboxed iframe without `allow-scripts`.
  The API serves captures as JSON only, never as HTML on the app's origin.
- Defence in depth for a real deployment: also block private egress at the network level (VPC firewall
  or egress rules), run the container as a non-root user (the Dockerfile does), and put the server behind
  HTTPS.
