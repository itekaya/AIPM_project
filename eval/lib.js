// Shared helpers for the manual evaluations (real keys, real data). None of them is part of `npm test`.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import config from "../config.js";
import { createApp, loadEnvFile, envFromProcess } from "../server.js";
import { openStorage } from "../lib/storage.js";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const arg = (name, fallback = null) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
};

// Opens the data folder (default config.dataDir, or --data <dir>) and builds the same deps as createApp.
// `configOverride` lets an eval change settings, for example to disable the embed role.
export function openDeps({ configOverride = {} } = {}) {
  const { found, values } = loadEnvFile(path.join(ROOT, ".env"));
  const fromProcess = envFromProcess();
  const env = { ...fromProcess, ...values };
  const dataDir = path.resolve(ROOT, arg("--data", config.dataDir || "data"));
  const storage = openStorage({ dataDir });
  const cfg = { ...config, ...configOverride };
  const quiet = { log() {}, error: console.error };
  const app = createApp({ config: cfg, env, envFileFound: found || Object.keys(fromProcess).length > 0, logger: quiet, storage });
  return { ...app, config: cfg, dataDir, logger: quiet };
}

export function printTable(head, rows) {
  const all = [head, ...rows].map((r) => r.map((c) => String(c ?? "")));
  const widths = head.map((_, i) => Math.max(...all.map((r) => r[i].length)));
  for (const [n, r] of all.entries()) {
    console.log(r.map((c, i) => c.padEnd(widths[i])).join("  "));
    if (n === 0) console.log(widths.map((w) => "-".repeat(w)).join("  "));
  }
}

// Writes eval/results/<name>-<date>.json (gitignored) and returns the path.
export function saveResults(name, data) {
  const dir = path.join(ROOT, "eval", "results");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}-${new Date().toISOString().slice(0, 10)}.json`);
  writeFileSync(file, JSON.stringify(data, null, 2));
  return file;
}
