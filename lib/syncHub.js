// Real-time Server-Sent Events (SSE) hub per pageId for live Laptop <-> iPad canvas sync and presence.
// Also tracks short-lived polling peers (TTL 15s) so presence stays accurate behind HTTP/2 buffering proxies.
export function createSyncHub({ heartbeatMs = 20000, peerTtlMs = 15000 } = {}) {
  const pages = new Map(); // pageId -> Set<{ id, device, res, connectedAt, cleanup }>
  const polls = new Map(); // pageId -> Map<clientId, { id, device, lastSeen }>

  function prunePolls(pageId, now = Date.now()) {
    const map = polls.get(pageId);
    if (!map) return null;
    for (const [cid, entry] of map) {
      if (now - entry.lastSeen > peerTtlMs) map.delete(cid);
    }
    if (map.size === 0) {
      polls.delete(pageId);
      return null;
    }
    return map;
  }

  function touchPeer(pageId, { clientId, device = "laptop" } = {}) {
    if (!pageId || typeof clientId !== "string" || !clientId.trim()) return presence(pageId);
    const cid = clientId.trim().slice(0, 80);
    const normalizedDevice = String(device || "").trim().toLowerCase() === "ipad" ? "ipad" : "laptop";
    let map = polls.get(pageId);
    if (!map) {
      map = new Map();
      polls.set(pageId, map);
    }
    const prev = map.get(cid);
    map.set(cid, { id: cid, device: normalizedDevice, lastSeen: Date.now() });
    const snap = presence(pageId);
    if (!prev || prev.device !== normalizedDevice) {
      broadcast(pageId, "presence", snap);
    }
    return snap;
  }

  function safeWrite(res, chunk) {
    if (!res || res.writableEnded || res.destroyed) return false;
    try {
      res.write(chunk);
      return true;
    } catch {
      return false;
    }
  }

  function presence(pageId) {
    const set = pages.get(pageId);
    const pollMap = prunePolls(pageId);
    if ((!set || set.size === 0) && (!pollMap || pollMap.size === 0)) {
      return { deviceCount: 0, ipadCount: 0, devices: [] };
    }
    const merged = new Map();
    if (pollMap) {
      for (const c of pollMap.values()) merged.set(c.id, { clientId: c.id, device: c.device });
    }
    if (set) {
      for (const c of set) merged.set(c.id, { clientId: c.id, device: c.device });
    }
    const devices = [...merged.values()];
    let ipadCount = 0;
    for (const d of devices) {
      if (d.device === "ipad") ipadCount++;
    }
    return { deviceCount: devices.length, ipadCount, devices };
  }

  function broadcast(pageId, eventName, payload, { excludeClientId = null } = {}) {
    const set = pages.get(pageId);
    if (!set || set.size === 0) return 0;
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    let sent = 0;
    const dead = [];
    for (const client of set) {
      if (excludeClientId && client.id === excludeClientId) continue;
      if (safeWrite(client.res, frame)) sent++;
      else dead.push(client);
    }
    for (const client of dead) client.cleanup?.();
    return sent;
  }

  function subscribe(pageId, res, { clientId, device = "laptop" } = {}) {
    const cid = typeof clientId === "string" && clientId.trim()
      ? clientId.trim().slice(0, 80)
      : `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const normalizedDevice = String(device || "").trim().toLowerCase() === "ipad" ? "ipad" : "laptop";

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Content-Encoding", "identity");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.socket?.setNoDelay?.(true);
    if (typeof res.flushHeaders === "function") res.flushHeaders();
    // 2KB SSE comment prelude encourages reverse proxies / HTTP/2 tunnels to flush immediately.
    safeWrite(res, `: ${" ".repeat(2048)}\n\n`);

    let set = pages.get(pageId);
    if (!set) {
      set = new Set();
      pages.set(pageId, set);
    }

    let closed = false;
    let timer = null;

    const entry = {
      id: cid,
      device: normalizedDevice,
      res,
      connectedAt: Date.now(),
      cleanup() {
        if (closed) return;
        closed = true;
        if (timer) {
          clearInterval(timer);
          timer = null;
        }
        const cur = pages.get(pageId);
        if (cur) {
          cur.delete(entry);
          if (cur.size === 0) pages.delete(pageId);
        }
        broadcast(pageId, "presence", presence(pageId));
      }
    };

    set.add(entry);
    // Notify the newly connected client AND all peers on this page of the updated presence.
    broadcast(pageId, "presence", presence(pageId));

    if (heartbeatMs > 0) {
      timer = setInterval(() => {
        if (!safeWrite(res, ": ping\n\n")) entry.cleanup();
      }, heartbeatMs);
      if (typeof timer.unref === "function") timer.unref();
    }

    res.on("close", () => entry.cleanup());
    res.on("error", () => entry.cleanup());

    return { clientId: cid, device: normalizedDevice, cleanup: () => entry.cleanup() };
  }

  function closeAll() {
    for (const set of [...pages.values()]) {
      for (const client of [...set]) {
        client.cleanup();
        try {
          if (!client.res.writableEnded) client.res.end();
        } catch { /* ignore */ }
      }
    }
    pages.clear();
    polls.clear();
  }

  return { subscribe, broadcast, presence, touchPeer, closeAll };
}
