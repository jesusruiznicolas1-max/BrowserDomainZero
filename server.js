import http from "node:http";
import express from "express";
import { bootstrap } from "@mercuryworkshop/proxy-bootstrap";

import path from "node:path";
import { fileURLToPath } from "node:url";

// ---- config ----
const PORT = Number(process.env.PORT || 3030);
const HOST = process.env.HOST || "0.0.0.0";
const ROOT = path.dirname(fileURLToPath(import.meta.url));

// bootstrap() wires up everything Scramjet needs on the server side:
//   GET  /scramjet/*         -> scramjet client + wasm
//   GET  /controller/*      -> tab/frame controller
//   GET  /bootstrap-init.js -> one-line client boot (initBootstrap + $scramjetUtils)
//   WS   /wisp/             -> Wisp TCP/UDP transport (the actual proxy traffic)
// Private-network destinations are blocked by default. Do NOT enable
// allow_private_ips / allow_loopback_ips on a public deployment.
const { routeRequest, routeUpgrade } = await bootstrap();

const app = express();
app.disable("x-powered-by");

// Let scramjet/wisp handle their own routes first.
app.use((req, res, next) => {
  if (routeRequest(req, res)) return;
  next();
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

const server = http.createServer(app);
server.on("upgrade", routeUpgrade);

server.listen(PORT, HOST, () => {
  const url = `http://localhost:${PORT}/`;
  console.log(`\n  scramjet proxy running`);
  console.log(`  -> ${url}`);
  console.log(`  Wisp endpoint: ws://localhost:${PORT}/wisp/`);
  console.log(`\n  NOTE: service workers require a secure context.`);
  console.log(`  Use http://localhost (allowed) or serve behind HTTPS.\n`);
});
