// Uploaded images (pasted pictures) and the public /files/:sha route.
import express from "express";
import { putBlob, blobInfo, MIME_EXT } from "../lib/blobs.js";

export function blobsRouter({ storage, requireCode }) {
  const r = express.Router();

  r.post("/api/blobs", requireCode, express.raw({ type: Object.keys(MIME_EXT), limit: "15mb" }), (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) {
      return res.status(415).json({ error: "Only PNG, JPEG or WebP images can be stored." });
    }
    const mime = String(req.get("content-type") || "").split(";")[0].trim();
    const { sha, url } = putBlob(storage, req.body, mime);
    res.json({ sha, url });
  });

  // Public on purpose: <img> and Image() cannot send the access header, and shas are unguessable.
  r.get("/files/:sha", (req, res) => {
    const info = blobInfo(storage, req.params.sha);
    if (!info) return res.status(404).json({ error: "File not found." });
    res.set("Content-Type", info.mime);
    res.set("Cache-Control", "public, max-age=31536000, immutable");
    res.sendFile(info.path);
  });

  return r;
}
