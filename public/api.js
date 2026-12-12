// Fetch wrapper for the JSON API: adds the access code header (or paired iPad companion token),
// throws ApiError on failures, and asks for the access code again (once) when the server answers 401.
import { accessHeaders, onAccessDenied } from "./access.js";

const COMPANION_KEY = "lt-companion-token";
let companionTokenMem = "";

function readStoredCompanionToken() {
  if (companionTokenMem) return companionTokenMem;
  try {
    if (typeof sessionStorage !== "undefined") {
      companionTokenMem = sessionStorage.getItem(COMPANION_KEY) || "";
    }
  } catch {
    // Storage blocked (private window); memory fallback still keeps the token for this tab.
  }
  return companionTokenMem;
}

export function setCompanionToken(token) {
  const clean = String(token || "").trim();
  companionTokenMem = clean;
  try {
    if (typeof sessionStorage !== "undefined") {
      if (clean) sessionStorage.setItem(COMPANION_KEY, clean);
      else sessionStorage.removeItem(COMPANION_KEY);
    }
  } catch {
    // Ignore storage errors.
  }
}

export function clearCompanionToken() {
  setCompanionToken("");
}

export function getCompanionToken() {
  return readStoredCompanionToken();
}

export function companionHeaders() {
  const token = getCompanionToken();
  return token ? { "X-Companion-Token": token } : {};
}

// Capture ?companion=<token> on initial page load (from search or hash query), persist in
// sessionStorage, and immediately strip it from the visible URL via history.replaceState.
function captureCompanionTokenFromUrl() {
  if (typeof location === "undefined") return;
  try {
    const u = new URL(location.href);
    let captured = "";
    let changed = false;

    if (u.searchParams.has("companion")) {
      captured = (u.searchParams.get("companion") || "").trim();
      u.searchParams.delete("companion");
      changed = true;
    }

    const hash = u.hash || "";
    const qIdx = hash.indexOf("?");
    if (qIdx >= 0) {
      const hashPath = hash.slice(0, qIdx);
      const hashParams = new URLSearchParams(hash.slice(qIdx + 1));
      if (hashParams.has("companion")) {
        if (!captured) captured = (hashParams.get("companion") || "").trim();
        hashParams.delete("companion");
        const rest = hashParams.toString();
        u.hash = rest ? `${hashPath}?${rest}` : hashPath;
        changed = true;
      }
    }

    if (captured) setCompanionToken(captured);
    if (changed && typeof history !== "undefined" && typeof history.replaceState === "function") {
      const qs = u.searchParams.toString();
      history.replaceState(null, "", `${u.pathname}${qs ? `?${qs}` : ""}${u.hash}`);
    }
  } catch {
    // Ignore malformed URLs in non-browser environments.
  }
}

captureCompanionTokenFromUrl();

export class ApiError extends Error {
  constructor(status, message, code, data) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

// api("/api/courses") or api(path, { method, body, raw, headers, keepalive }).
// `body` is JSON-encoded unless `raw` is given (a Blob/Buffer sent as is with its own Content-Type).
export async function api(path, { method = "GET", body, raw, headers = {}, keepalive = false } = {}, retried = false) {
  const init = { method, headers: { ...accessHeaders(), ...companionHeaders(), ...headers }, keepalive };
  if (raw !== undefined) init.body = raw;
  else if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiError(0, "The server is not reachable. Check that npm start is still running.", "network");
  }
  const data = await res.json().catch(() => null);
  if (res.status === 401 && data?.code === "access_code" && !retried && !getCompanionToken()) {
    await onAccessDenied();
    return api(path, { method, body, raw, headers, keepalive }, true);
  }
  if (res.status === 401 && getCompanionToken()) {
    throw new ApiError(
      401,
      data?.error || "Pairing link expired or revoked. Scan the QR code on your laptop again.",
      data?.code || "companion_token",
      data
    );
  }
  if (!res.ok) throw new ApiError(res.status, data?.error || `The server returned HTTP ${res.status}.`, data?.code, data);
  return data;
}

// Uploads a pasted image; resolves to { sha, url }.
export function uploadBlob(blob) {
  return api("/api/blobs", { method: "POST", raw: blob, headers: { "Content-Type": blob.type || "image/png" } });
}

export const blobUrl = (sha) => `/files/${sha}`;
