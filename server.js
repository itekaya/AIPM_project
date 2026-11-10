// HTTP server: serves the canvas UI, the tutor endpoint, and the key status endpoint.
import express from "express";
import { existsSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import defaultConfig from "./config.js";
import { KeyPool } from "./keyPool.js";
import { runTurn, checkTurnInput } from "./tutor.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

// Minimal .env parser: KEY=value per line, # comments, optional quotes.
export function parseEnv(text) {
  const out = {};
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const name = line.slice(0, eq).trim().replace(/^export\s+/, "");
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[name] = value;
  }
  return out;
}

export function loadEnvFile(file = path.join(ROOT, ".env")) {
  if (!existsSync(file)) return { found: false, values: {} };
  return { found: true, values: parseEnv(readFileSync(file, "utf8")) };
}

export function createApp({ config = defaultConfig, env = {}, envFileFound = true, fetchImpl, now, logger = console } = {}) {
  const pool = new KeyPool({ env, config, envFileFound, fetchImpl, now, logger });
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "20mb" }));

  app.get("/api/keys/status", (req, res) => {
    res.json(pool.status());
  });

  app.post("/api/tutor", async (req, res) => {
    const problem = checkTurnInput(req.body);
    if (problem) return res.status(400).json({ error: problem, meta: null });

    const started = Date.now();
    try {
      const { result, meta } = await runTurn(pool, req.body, {
        temperature: config.temperature,
        maxTokens: config.maxTokens
      });
      const tokens = meta.usage ? `, ${meta.usage.totalTokens} tokens (${meta.usage.promptTokens} in, ${meta.usage.completionTokens} out)` : "";
      logger.log(`[tutor] ${meta.keyLabel} (${meta.model}), ${((Date.now() - started) / 1000).toFixed(1)} s${tokens}`);
      res.json({ result, meta });
    } catch (err) {
      const status = err.status || 500;
      const message = err.status ? err.message : "The server failed while handling the request. Check the server log and send again.";
      if (!err.status) logger.error("[tutor] unexpected error:", err);
      else logger.log(`[tutor] ${message}`);
      res.status(status).json({ error: message, meta: err.meta || null });
    }
  });

  app.use(express.static(path.join(ROOT, "public")));

  // Malformed or oversized JSON bodies.
  app.use((err, req, res, next) => {
    if (err?.type === "entity.too.large") return res.status(413).json({ error: "The images are too large to send. Reduce the selection or the amount of ink and send again.", meta: null });
    if (err?.type === "entity.parse.failed") return res.status(400).json({ error: "Request body is not valid JSON.", meta: null });
    next(err);
  });

  return { app, pool };
}

function openBrowser(url) {
  const cmd = process.platform === "win32" ? "cmd" : process.platform === "darwin" ? "open" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
    child.on("error", () => console.log(`Could not open a browser. Open ${url} manually.`));
    child.unref();
  } catch {
    console.log(`Could not open a browser. Open ${url} manually.`);
  }
}

function main() {
  const { found, values } = loadEnvFile();
  const { app, pool } = createApp({ config: defaultConfig, env: values, envFileFound: found });
  const port = Number(defaultConfig.port) || 3000;
  const host = process.env.HOST || defaultConfig.host || "127.0.0.1";
  const url = `http://localhost:${port}`;

  const server = app.listen(port, host, () => {
    console.log(`Server running at ${url}`);
    const status = pool.status();
    if (!found) console.log("No .env file found. Copy .env.example to .env and add keys.");
    for (const n of status.notices) console.log(`Note: ${n}`);
    if (status.keys.length) console.log(`Keys loaded: ${status.keys.map((k) => (k.model ? `${k.label} (${k.model})` : k.label)).join(", ")}`);
    if (defaultConfig.openBrowserOnStart) openBrowser(url);
  });
  server.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      console.error(`Port ${port} is already in use. Stop the other process or change port in config.js.`);
    } else {
      console.error(`Server failed to start: ${err.message}`);
    }
    process.exit(1);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
