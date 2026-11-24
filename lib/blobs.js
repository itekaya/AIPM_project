// Content-addressed files: <dataDir>/files/<sha256>.<ext>, with a row in the blobs table.
import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";

export const MIME_EXT = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx"
};
export const EXT_MIME = Object.fromEntries(Object.entries(MIME_EXT).map(([mime, ext]) => [ext, mime]));
// Only images may be uploaded through POST /api/blobs; documents go through routes/documents.js.
export const IMAGE_MIMES = ["image/png", "image/jpeg", "image/webp"];

// Reads a stored blob's bytes, or null when it is missing.
export function readBlob(storage, sha) {
  const file = blobPath(storage, sha);
  return file ? fs.readFileSync(file) : null;
}
export const SHA_RE = /^[a-f0-9]{64}$/;

export function putBlob(storage, buffer, mime) {
  const ext = MIME_EXT[mime];
  if (!ext) throw new Error(`Unsupported file type: ${mime}`);
  const sha = createHash("sha256").update(buffer).digest("hex");
  const file = path.join(storage.dataDir, "files", `${sha}.${ext}`);
  if (!fs.existsSync(file)) {
    // Write to a temp file, then rename, so a crash never leaves a half-written blob.
    const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, buffer);
    fs.renameSync(tmp, file);
  }
  storage.db
    .prepare("INSERT OR IGNORE INTO blobs (sha, ext, mime, size, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(sha, ext, mime, buffer.length, Date.now());
  return { sha, ext, url: blobUrl(sha) };
}

// Returns { path, mime } for a known blob whose file exists, else null.
export function blobInfo(storage, sha) {
  if (!SHA_RE.test(String(sha))) return null;
  const row = storage.db.prepare("SELECT ext, mime FROM blobs WHERE sha = ?").get(sha);
  if (!row) return null;
  const file = path.join(storage.dataDir, "files", `${sha}.${row.ext}`);
  return fs.existsSync(file) ? { path: file, mime: row.mime } : null;
}

export function blobPath(storage, sha) {
  return blobInfo(storage, sha)?.path ?? null;
}

export function blobUrl(sha) {
  return `/files/${sha}`;
}
