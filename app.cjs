const http = require("node:http");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const fs = require("node:fs");
const path = require("node:path");

async function start() {
  const { authenticatedRequest } = await import("./mysql/api.mjs");
  const { pool } = await import("./mysql/database.mjs");
  const { default: app } = await import("./dist/server/server.js");
  await pool.query("SELECT 1 FROM app_accounts LIMIT 1");
  const root = path.join(__dirname, "dist/client");
  const types = {
    ".css": "text/css",
    ".js": "text/javascript",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".webmanifest": "application/manifest+json",
  };
  http
    .createServer(async (req, res) => {
      try {
        const url = new URL(req.url, "http://localhost");
        const file = path.resolve(root, "." + url.pathname);
        if (
          req.method === "GET" &&
          file.startsWith(root + path.sep) &&
          fs.statSync(file, { throwIfNoEntry: false })?.isFile()
        ) {
          res.setHeader("Content-Type", types[path.extname(file)] || "application/octet-stream");
          await pipeline(fs.createReadStream(file), res);
          return;
        }
        const init = { method: req.method, headers: req.headers };
        if (!["GET", "HEAD"].includes(req.method)) {
          init.body = req;
          init.duplex = "half";
        }
        const request = new Request(
          new URL(url.pathname + url.search, process.env.APP_ORIGIN || "http://localhost"),
          init,
        );
        const response = url.pathname.startsWith("/api/")
          ? await authenticatedRequest(request, undefined, req.socket.remoteAddress)
          : await app.fetch(request);
        res.writeHead(response.status, Object.fromEntries(response.headers));
        if (response.body) await pipeline(Readable.fromWeb(response.body), res);
        else res.end();
      } catch {
        if (!res.headersSent) res.writeHead(500);
        res.end("Request failed");
      }
    })
    .listen(process.env.PORT || 3000);
}
start().catch((error) => {
  console.error("Startup failed", error.code || error.message);
  process.exitCode = 1;
});
