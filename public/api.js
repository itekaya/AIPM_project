// Fetch wrapper for the JSON API: adds the access code header, throws ApiError on failures,
// and asks for the code again (once) when the server answers 401.
import { accessHeaders, onAccessDenied } from "./access.js";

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
  const init = { method, headers: { ...accessHeaders(), ...headers }, keepalive };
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
  if (res.status === 401 && data?.code === "access_code" && !retried) {
    await onAccessDenied();
    return api(path, { method, body, raw, headers, keepalive }, true);
  }
  if (!res.ok) throw new ApiError(res.status, data?.error || `The server returned HTTP ${res.status}.`, data?.code, data);
  return data;
}

// Uploads a pasted image; resolves to { sha, url }.
export function uploadBlob(blob) {
  return api("/api/blobs", { method: "POST", raw: blob, headers: { "Content-Type": blob.type || "image/png" } });
}

export const blobUrl = (sha) => `/files/${sha}`;
