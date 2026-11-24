// Runs before `npm start`: checks the Node version and installs dependencies when any listed one is missing.
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const major = Number(process.versions.node.split(".")[0]);
if (major < 20) {
  console.error(`Node ${process.versions.node} is installed. This app needs Node 20 or newer.`);
  process.exit(1);
}

const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const missing = Object.keys(pkg.dependencies || {}).filter((name) => !existsSync(path.join(root, "node_modules", name)));

if (missing.length) {
  console.log(`Missing dependencies (${missing.join(", ")}). Running npm install.`);
  // npm sets npm_execpath when it runs this script; fall back to the npm on PATH.
  const npmCli = process.env.npm_execpath;
  const result = npmCli
    ? spawnSync(process.execPath, [npmCli, "install", "--no-audit", "--no-fund"], { cwd: root, stdio: "inherit" })
    : spawnSync("npm", ["install", "--no-audit", "--no-fund"], { cwd: root, stdio: "inherit", shell: true });
  if (result.status !== 0) {
    console.error("npm install failed. Check the network connection and run npm install manually.");
    process.exit(result.status ?? 1);
  }
}
