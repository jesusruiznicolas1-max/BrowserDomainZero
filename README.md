# Scramjet Proxy Browser

Tabbed proxy browser UI (matches the `New Tab` screenshot) powered by the
**latest Scramjet** (`@mercuryworkshop/scramjet`) with **Wisp** transport,
served by **Node.js + Express** via `@mercuryworkshop/proxy-bootstrap`.

## Quick start (Node 18+)

```bash
npm install
npm run dev
# open http://localhost:3030/
```

Service workers require a secure context: `http://localhost` works as-is.
For LAN / public hosting you must serve behind **HTTPS** (otherwise the
proxy will not initialise and the UI shows "Node backend required").

## Settings (gear button, top-right)

Stored per-browser in `localStorage` (`proxyBrowser.settings.v1`):

| Setting | Options | Notes |
|---|---|---|
| Transport | Libcurl (default) / Epoxy | Which Wisp transport the proxy uses. Switching reloads the page to reconnect. The frontend boots with your choice by reading the server-baked config from `/bootstrap-init.js` and constructing that transport (same flow as the stock client). |
| Theme | Slate Indigo (default) / Ocean Blue / Emerald Green / Crimson Rose | Recolors accents instantly, no reload needed. |
| Open new tab links inside the Browser | On (default) / Off | On: `target=_blank` links, middle-clicks, ctrl/cmd/shift-clicks and `window.open` popups open in the browser tabs. Off: links behave natively. |
| Page theme | Dark mode (default) / Light mode | Drives both the browser interface and what proxied sites see for `prefers-color-scheme`: JS matchMedia is spoofed (with live change events) and CSS `@media (prefers-color-scheme)` rules + media attributes are rewritten to match (originals restored on flip). Native controls follow via color-scheme. Independent of the UI accent Theme below. |
| Cache | Clear cache button | Deletes cached page content (CacheStorage). Settings and open tabs stay. |
| Data | Clear data button + type-`yes` confirm | Erases settings, cache, cookies, IndexedDB and service-worker registrations on this device, then reloads. Cannot be undone. |

## How it works

| Piece | File | Notes |
|---|---|---|
| Backend | `server.js` | Express + `bootstrap()` from `@mercuryworkshop/proxy-bootstrap`. Serves `/scramjet/*`, `/controller/*`, `/bootstrap-init.js` and the Wisp endpoint `/wisp/`. Serves `index.html` at `/`, root assets, and maps `/src/*` onto the project root for compat with the hosted copy. |
| Frontend | `index.html` | The tabbed browser UI (mirror of the generator's `index.html`, kept identical). Calls `initBootstrap()` (provided by the backend), creates one Scramjet `Frame` per tab, navigates with `frame.go(url)`. |
| Favicon | `favicon.ico`, `apple-touch-icon.png`, `images/icon.jpg` | Globe icon. The HTML references `src/images/icon.jpg` (Perchance serves `src/`; locally `/src/*` is mapped to the project root) with an absolute-URL fallback; `favicon.ico` covers automatic browser requests. |
| Transport | Wisp | Same-origin `/wisp/`. Private-network destinations are blocked by default. |

To use this UI, take the `src/` folder as your project root
(`index.html` is already at the top level — it's the same file as the
generator's `index.html`), then run the server above.

## Versions

`package.json` pins `latest` for all `@mercuryworkshop/*` packages, so
`npm install` always pulls the newest Scramjet release (2.x at time of writing).

## Troubleshooting

- **"Node backend required"** — you opened the HTML file directly or on a
  host without the Node server. Run `node server.js` and use
  `http://localhost:3030/`.
- **Blank page after navigation** — check the terminal for Wisp errors and
  the browser console for service-worker errors. HTTPS (or localhost) is required.
- **Deep links (`/?goto=https://example.com`)** — the tab waits for the
  Scramjet engine to connect (one shared boot, no race) and only shows the
  "backend isn't connected" error if boot genuinely fails. If you see that
  error, the backend really is unreachable; check the server terminal.
- **Private IP blocked** — intentional. The proxy refuses RFC1918 / loopback
  destinations to prevent SSRF against your LAN.
