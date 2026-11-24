// Optional PowerPoint/Word -> PDF conversion through LibreOffice (only when it is installed).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";

const WINDOWS = "C:\\Program Files\\LibreOffice\\program\\soffice.exe";
const MAC = "/Applications/LibreOffice.app/Contents/MacOS/soffice";

function onPath(name) {
  const dirs = String(process.env.PATH || "").split(path.delimiter).filter(Boolean);
  const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const d of dirs) {
    for (const e of exts) {
      const p = path.join(d, name + e);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

// Path of the soffice executable, or null. config is the `ingest` section.
export function findSoffice(config = {}) {
  if (config.libreOfficePath && fs.existsSync(config.libreOfficePath)) return config.libreOfficePath;
  return onPath("soffice") || (fs.existsSync(WINDOWS) ? WINDOWS : null) || (fs.existsSync(MAC) ? MAC : null);
}

export async function officeToPdf(buffer, ext, soffice) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tutor-office-"));
  try {
    const input = path.join(dir, `input.${ext}`);
    fs.writeFileSync(input, buffer);
    await new Promise((resolve, reject) => {
      execFile(soffice, ["--headless", "--convert-to", "pdf", "--outdir", dir, input], { timeout: 120_000, windowsHide: true }, (err) => (err ? reject(err) : resolve()));
    });
    const out = path.join(dir, "input.pdf");
    if (!fs.existsSync(out)) throw new Error("LibreOffice did not produce a PDF.");
    return fs.readFileSync(out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
