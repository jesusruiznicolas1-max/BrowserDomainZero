import http from "node:http";
import express from "express";

import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

// ---- config ----
const PORT = Number(process.env.PORT || 3030);
const HOST = process.env.HOST || "0.0.0.0";
const ROOT = path.dirname(fileURLToPath(import.meta.url));

// Vercel (and most serverless platforms) set VERCEL / VERCEL_ENV.
// On serverless there is no long-lived process: no server.listen(),
// no "upgrade" event, so WebSockets (Wisp) cannot work there.
// We detect that case and run in "serverless mode": export the Express
// app, lazily boot the proxy, and fail Wisp with a clear JSON message
// instead of crashing the whole function (which is what produces
// `500 FUNCTION_INVOCATION_FAILED`).
const IS_SERVERLESS =
  !!process.env.VERCEL ||
  !!process.env.VERCEL_ENV ||
  process.env.VERCEL === "1";

const app = express();
app.disable("x-powered-by");

// ---- health checks (never touch the proxy bootstrap, so they work
// even when the proxy itself is broken — useful to tell "function
// crashed" apart from "proxy failed to boot") ----
function healthPayload() {
  return {
    ok: true,
    serverless: IS_SERVERLESS,
    time: new Date().toISOString(),
    node: process.version,
  };
}
app.get("/api/health", (req, res) => res.json(healthPayload()));
app.get("/health", (req, res) => res.json(healthPayload()));

// ---- lazy proxy bootstrap ----
// The old code did `await bootstrap()` at module top-level. On Vercel
// that means: any throw during import = the whole function crashes with
// FUNCTION_INVOCATION_FAILED and zero useful logs. Lazy + cached boot
// fixes that: static routes (/, images, favicon) serve without waiting
// for the proxy, and dynamic-route failures become a normal 500 JSON
// response with the real error message.
let bootstrapPromise = null;
function getBootstrap() {
  if (!bootstrapPromise) {
    bootstrapPromise = (async () => {
      const mod = await import("@mercuryworkshop/proxy-bootstrap");
      return await mod.bootstrap();
    })().catch((err) => {
      // Allow a later request to retry instead of caching rejection forever.
      bootstrapPromise = null;
      throw err;
    });
  }
  return bootstrapPromise;
}
// Pre-warm on long-lived hosts only (local Node, Render, Railway, Fly...).
// On serverless every invocation is short-lived, so don't pay boot cost
// unless a dynamic route actually needs it.
if (!IS_SERVERLESS) {
  getBootstrap().catch((err) =>
    console.error("[proxy] bootstrap pre-warm failed:", err),
  );
}

// Epoxy client is served from our own node_modules: proxy-bootstrap only
// bundles the libcurl client, so without this the "Epoxy" transport option
// in the UI would 404 and silently fall back to libcurl.
let epoxyClientFile = null;
try {
  const epoxyMain = require.resolve("@mercuryworkshop/epoxy-transport");
  epoxyClientFile = path.join(path.dirname(epoxyMain), "index.js");
} catch {
  epoxyClientFile = null;
}

function isDynamicProxyPath(p) {
  // Must match what @mercuryworkshop/proxy-bootstrap actually serves:
  // /bootstrap-init.js, /sw.js, /scram/*, /controller/*, /clients/*.
  return (
    p === "/bootstrap-init.js" ||
    p === "/sw.js" ||
    p.startsWith("/scram/") ||
    p.startsWith("/controller/") ||
    p.startsWith("/clients/")
  );
}

// Let scramjet/wisp handle their own routes first — but ONLY for those
// paths, so static serving never waits on (or crashes from) bootstrap.
app.use(async (req, res, next) => {
  if (!isDynamicProxyPath(req.path)) return next();
  if (req.path === "/clients/epoxy-client.js" && epoxyClientFile) {
    return res.sendFile(epoxyClientFile, (err) => {
      if (err) {
        if (err.status === 404) return next();
        next(err);
      }
    });
  }
  try {
    const boot = await getBootstrap();
    if (boot.routeRequest(req, res)) return;
    next();
  } catch (err) {
    next(err);
  }
});

// Proxied content (/~/sj/<controller>/<frame>/<encodedUrl>) is served by
// the service worker in the browser (Wisp runs client-side) — Express has
// no handler for it. When such a request reaches the server, the SW didn't
// intercept it: almost always the first-visit race where the worker is
// active but not yet controlling the page, so the iframe's navigation goes
// to the network and Express answers the raw "Cannot GET /~/sj/...".
// Return a tiny self-retrying page instead of that raw 404, so the frame
// heals itself once the worker takes control (usually well under a second).
// The client (checkServiceWorkerError) ignores this placeholder while it
// retries and only shows an error if the retries give up.
app.use((req, res, next) => {
  if (!req.path.startsWith("/~/")) return next();
  res
    .status(503)
    .set("Content-Type", "text/html; charset=utf-8")
    .send(
      "<!doctype html><html><head><meta charset=\"utf-8\">" +
        "<title>Proxy worker starting...</title></head>" +
        '<body data-sw-retry="1"><p style="font:14px sans-serif;color:#888">Proxy worker starting&hellip; retrying&hellip;</p>' +
        "<script>(function(){try{var k='swretry:'+location.pathname;var n=parseInt(sessionStorage.getItem(k)||'0',10)||0;if(n<8){sessionStorage.setItem(k,String(n+1));setTimeout(function(){location.reload();},600);}else{document.title='Cannot GET '+location.pathname;document.body.removeAttribute('data-sw-retry');document.body.innerHTML='<pre>Cannot GET '+location.pathname+'</pre>';}}catch(e){setTimeout(function(){location.reload();},1000);}})();</script>" +
        "</body></html>",
    );
});

// The browser UI is index.html at the project root.
app.get("/", (req, res) => {
  res.sendFile(path.join(ROOT, "index.html"));
});

// Root-level assets (favicon, icons).
app.get("/favicon.ico", (req, res) => {
  res.sendFile(path.join(ROOT, "favicon.ico"));
});
app.get("/apple-touch-icon.png", (req, res) => {
  res.sendFile(path.join(ROOT, "apple-touch-icon.png"));
});
app.use("/images", express.static(path.join(ROOT, "images")));

// Compat: the hosted (Perchance) UI references project files as src/*,
// so map those onto the project root. This keeps index.html identical
// in both places and makes the in-UI server.js/package.json download
// buttons work locally too.
app.use("/src", express.static(ROOT, { index: false }));

// Wisp is a persistent WebSocket endpoint. Serverless functions have no
// upgrade event, so it can never connect there. Return a clear message
// instead of hanging or crashing.
if (IS_SERVERLESS) {
  app.use("/wisp", (req, res) => {
    res.status(426).json({
      error: "wisp_unsupported_on_serverless",
      message:
        "Wisp is a persistent WebSocket endpoint and Vercel serverless " +
        "functions cannot hold WebSocket upgrades. The UI and /scramjet/* " +
        "assets work on Vercel, but live proxying needs a long-lived Node " +
        "host (Render, Railway, Fly.io, or `node server.js` locally). " +
        "See README.md “Deploying to Vercel”.",
    });
  });
}

// JSON error handler: never let a proxy boot failure become an
// opaque FUNCTION_INVOCATION_FAILED. This returns the real message
// (visible in the browser + Vercel function logs).
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(`[proxy] ${req.method} ${req.path} failed:`, err);
  if (res.headersSent) return next(err);
  res.status(500).json({
    error: "proxy_error",
    message: err && err.message ? err.message : String(err),
  });
});

// Vercel (@vercel/node) uses the default export as the function handler.
export default app;

// Long-lived hosts only: real HTTP server + WebSocket upgrade for Wisp.
// Vercel manages its own server — calling listen() there crashes the
// function (another classic FUNCTION_INVOCATION_FAILED cause).
if (!IS_SERVERLESS) {
  const server = http.createServer(app);
  server.on("upgrade", async (req, socket, head) => {
    try {
      const boot = await getBootstrap();
      boot.routeUpgrade(req, socket, head);
    } catch (err) {
      console.error("[proxy] upgrade failed:", err);
      try {
        socket.destroy();
      } catch {}
    }
  });

  server.listen(PORT, HOST, () => {
    const url = `http://localhost:${PORT}/`;
    console.log(`\n  scramjet proxy running`);
    console.log(`  -> ${url}`);
    console.log(`  Wisp endpoint: ws://localhost:${PORT}/wisp/`);
    console.log(`\n  NOTE: service workers require a secure context.`);
    console.log(`  Use http://localhost (allowed) or serve behind HTTPS.\n`);
  });
}
