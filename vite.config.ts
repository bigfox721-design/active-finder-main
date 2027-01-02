import { defineConfig } from "@lovable.dev/vite-tanstack-config";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Plugin } from "vite";

// Use the existing Windows development instance only when no database was configured.
async function localDatabase() {
  if (
    process.platform !== "win32" ||
    !process.env.TEMP ||
    Object.keys(process.env).some((key) => key.startsWith("MYSQL_"))
  )
    return;
  const data = join(process.env.TEMP, "bigfox-mysql-development");
  const config = join(data, "my.ini");
  const binary = join(process.env.TEMP, "mariadb-11.4.5-winx64", "bin", "mariadbd.exe");
  if (!existsSync(config) || !existsSync(binary) || !existsSync(join(data, "bigfox_pulse_dev")))
    return;
  Object.assign(process.env, {
    MYSQL_HOST: "127.0.0.1",
    MYSQL_PORT: "34078",
    MYSQL_DATABASE: "bigfox_pulse_dev",
    MYSQL_USER: "root",
    BIGFOX_LOCAL_RECOVERY: "1",
  });
  const { createConnection } = await import("node:net");
  const listening = () =>
    new Promise<boolean>((resolve) => {
      const socket = createConnection(34078, "127.0.0.1");
      socket.once("connect", () => {
        socket.destroy();
        resolve(true);
      });
      socket.once("error", () => resolve(false));
    });
  if (await listening()) return;
  const child = spawn(
    binary,
    ["--defaults-file=" + config, "--bind-address=127.0.0.1", "--event-scheduler=OFF"],
    { windowsHide: true, detached: true, stdio: "ignore" },
  );
  child.on("error", () => console.error("Could not start local MariaDB."));
  child.unref();
  for (let attempt = 0; attempt < 40; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    if (await listening()) return;
  }
  console.error("Local MariaDB did not open port 34078.");
}

const developmentApi: Plugin = {
  name: "bigfox-local-api",
  apply: "serve",
  async configureServer(server) {
    await localDatabase();
    if (process.env.BIGFOX_LOCAL_RECOVERY === "1" && !process.env.APP_ORIGIN) {
      server.httpServer?.once("listening", () => {
        const address = server.httpServer?.address();
        if (address && typeof address !== "string" && address.address === "127.0.0.1")
          process.env.APP_ORIGIN = "http://127.0.0.1:" + address.port;
      });
    }
    const { authenticatedRequest } = await import("./mysql/api.mjs");
    server.middlewares.use(async (req, res, next) => {
      if (!req.url?.startsWith("/api/")) return next();
      try {
        const init: RequestInit & { duplex?: "half" } = {
          method: req.method,
          headers: new Headers(req.headers as Record<string, string>),
        };
        if (req.method !== "GET" && req.method !== "HEAD") {
          init.body = Readable.toWeb(req) as ReadableStream<Uint8Array>;
          init.duplex = "half";
        }
        const request = new Request("http://localhost" + req.url, init);
        const response = await authenticatedRequest(request, undefined, req.socket.remoteAddress);
        res.writeHead(response.status, Object.fromEntries(response.headers));
        if (response.body) {
          const stream = response.body as Parameters<typeof Readable.fromWeb>[0];
          await pipeline(Readable.fromWeb(stream), res);
        } else res.end();
      } catch {
        if (!res.headersSent) res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ message: "Local database service unavailable." }));
      }
    });
  },
};

export default defineConfig({
  tanstackStart: {
    server: { entry: "server" },
  },

  plugins: [developmentApi],
  vite: {
    server: { host: "127.0.0.1" },
    preview: {
      host: true,
      allowedHosts: true,
    },
  },
});
