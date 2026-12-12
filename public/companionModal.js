// iPad Companion QR Modal: mints a page-scoped companion token, renders a zero-dep scannable
// SVG QR code, shows live SSE iPad presence, and supports LAN/Public URL switching, copy, and revoke/refresh.
import { api } from "./api.js";
import { qrSvg } from "./qrcode.js";
import { bus } from "./deskBus.js";
import { S } from "./strings.js";
import { h } from "./ui.js";

let activeModal = null;

function normalizeBase(url) {
  return String(url || "").trim().replace(/\/+$/, "");
}

function buildCompanionUrl(baseOrFull, token, pageId) {
  const raw = String(baseOrFull || "").trim();
  if (raw.includes("?companion=") || raw.includes("&companion=")) return raw;
  const base = normalizeBase(raw) || (typeof location !== "undefined" ? location.origin : "");
  return `${base}/?companion=${encodeURIComponent(token)}#/p/${encodeURIComponent(pageId)}?canvasOnly=1`;
}

function isLocalhostUrl(url) {
  try {
    const host = new URL(url).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch {
    return false;
  }
}

async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below for non-HTTPS LAN origins.
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export function closeCompanionModal() {
  activeModal?.close?.();
}

export function updateCompanionPresence(presence) {
  activeModal?.updatePresence?.(presence);
}

/**
 * Opens the iPad Companion QR pairing modal for the active canvas page.
 * @param {{ pageId: string, pageTitle?: string, presence?: { deviceCount?: number, ipadCount?: number }, onPresence?: (p: { deviceCount: number, ipadCount: number }) => void }} opts
 */
export function openCompanionModal({ pageId, pageTitle = "", presence = null, onPresence = null } = {}) {
  if (!pageId) return null;
  activeModal?.close?.();

  const L = S.lt.companion;
  const state = {
    pageId,
    token: "",
    expiresAt: null,
    urls: { preferred: "", lan: "", origin: "" },
    selectedKey: "preferred",
    presence: {
      deviceCount: Number(presence?.deviceCount) || 0,
      ipadCount: Number(presence?.ipadCount) || 0
    },
    revoked: false,
    loading: true,
    error: ""
  };

  let closed = false;
  let copyTimer = 0;

  const backdrop = h("div", { class: "modal-backdrop companion-modal-backdrop" });
  const dialog = h("div", {
    class: "companion-modal",
    role: "dialog",
    "aria-modal": "true",
    "aria-labelledby": "companion-modal-title"
  });

  const closeBtn = h("button", {
    type: "button",
    class: "icon-btn small companion-close-btn",
    "aria-label": L.close,
    onclick: () => close()
  }, "×");

  const statusDot = h("span", { class: "companion-status-dot", "aria-hidden": "true" });
  const statusText = h("span", { class: "companion-status-text" });
  const statusBadge = h("div", { class: "companion-status", role: "status", "aria-live": "polite" }, statusDot, statusText);

  const qrHost = h("div", { class: "companion-qr-frame" });
  const switcherHost = h("div", { class: "companion-url-switch", hidden: true });
  const urlCode = h("code", { class: "companion-url-text mono" });
  const urlHint = h("p", { class: "companion-url-hint", hidden: true });
  const expiryEl = h("span", { class: "companion-expiry mono", hidden: true });

  const copyBtn = h("button", { type: "button", class: "btn primary companion-copy-btn" }, L.copyLink);
  const refreshBtn = h("button", { type: "button", class: "btn companion-refresh-btn" }, L.refreshQr);
  const revokeBtn = h("button", { type: "button", class: "btn ghost small companion-revoke-btn" }, L.revoke);
  const actionsRow = h("div", { class: "companion-actions" }, copyBtn, refreshBtn);
  const subActionsRow = h("div", { class: "companion-sub-actions" }, expiryEl, revokeBtn);

  const noteEl = h("p", { class: "companion-note" }, L.note);

  dialog.append(
    h("header", { class: "companion-modal-head" },
      h("div", { class: "companion-modal-titles" },
        h("span", { class: "eyebrow companion-eyebrow" }, L.eyebrow),
        h("h2", { id: "companion-modal-title", class: "companion-title" }, L.title),
        pageTitle ? h("p", { class: "companion-subtitle" }, pageTitle) : null),
      closeBtn),
    statusBadge,
    qrHost,
    switcherHost,
    h("div", { class: "companion-url-preview" }, urlCode),
    urlHint,
    actionsRow,
    subActionsRow,
    noteEl
  );
  backdrop.append(dialog);

  // Isolate keyboard & paste shortcuts from the underlying whiteboard/stage while open.
  const stopProp = (e) => e.stopPropagation();
  backdrop.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    e.stopPropagation();
  });
  backdrop.addEventListener("paste", stopProp);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });

  function currentBase() {
    if (state.selectedKey === "lan" && state.urls.lan) return state.urls.lan;
    if (state.selectedKey === "origin" && state.urls.origin) return state.urls.origin;
    return state.urls.preferred || state.urls.lan || state.urls.origin || location.origin;
  }

  function currentPairUrl() {
    if (!state.token) return "";
    return buildCompanionUrl(currentBase(), state.token, state.pageId);
  }

  function renderPresence() {
    const ipadCount = Math.max(0, Number(state.presence?.ipadCount) || 0);
    const deviceCount = Math.max(0, Number(state.presence?.deviceCount) || 0);
    const connected = !state.revoked && ipadCount > 0;
    statusBadge.classList.toggle("is-connected", connected);
    statusBadge.classList.toggle("is-revoked", state.revoked);
    if (state.revoked) {
      statusText.textContent = L.revoked;
    } else if (connected) {
      statusText.textContent = deviceCount > 2 ? L.connectedDevices(deviceCount) : L.connected;
    } else {
      statusText.textContent = L.waiting;
    }
  }

  function renderSwitcher() {
    const lan = normalizeBase(state.urls.lan);
    const pub = normalizeBase(state.urls.preferred || state.urls.origin);
    const showSwitch = !state.revoked && !state.loading && Boolean(lan && pub && lan !== pub);
    switcherHost.hidden = !showSwitch;
    if (!showSwitch) {
      switcherHost.replaceChildren();
      return;
    }
    const pubKey = state.urls.preferred && state.urls.preferred !== state.urls.lan ? "preferred" : "origin";
    const makeTab = (key, label) => h("button", {
      type: "button",
      class: `companion-url-tab${state.selectedKey === key ? " is-active" : ""}`,
      "aria-pressed": String(state.selectedKey === key),
      onclick: () => {
        state.selectedKey = key;
        renderQrAndLink();
      }
    }, label);
    switcherHost.replaceChildren(
      makeTab(pubKey, L.originLabel),
      makeTab("lan", L.lanLabel)
    );
  }

  function renderQrAndLink() {
    renderPresence();
    renderSwitcher();

    if (state.loading) {
      qrHost.replaceChildren(h("div", { class: "companion-qr-loading mono" }, L.loading));
      urlCode.textContent = "…";
      urlHint.hidden = true;
      expiryEl.hidden = true;
      copyBtn.disabled = true;
      refreshBtn.disabled = true;
      revokeBtn.disabled = true;
      return;
    }

    if (state.error) {
      qrHost.replaceChildren(
        h("div", { class: "companion-qr-error" },
          h("p", {}, state.error),
          h("button", { type: "button", class: "btn primary small", onclick: () => mintToken() }, L.generateAgain))
      );
      urlCode.textContent = "";
      urlHint.hidden = true;
      expiryEl.hidden = true;
      copyBtn.disabled = true;
      refreshBtn.disabled = false;
      revokeBtn.disabled = true;
      return;
    }

    if (state.revoked) {
      qrHost.replaceChildren(
        h("div", { class: "companion-qr-revoked" },
          h("p", {}, L.revoked),
          h("button", { type: "button", class: "btn primary", onclick: () => mintToken() }, L.generateAgain))
      );
      urlCode.textContent = "—";
      urlHint.hidden = true;
      expiryEl.hidden = true;
      copyBtn.disabled = true;
      refreshBtn.disabled = false;
      revokeBtn.disabled = true;
      return;
    }

    const pairUrl = currentPairUrl();
    try {
      qrHost.innerHTML = qrSvg(pairUrl, { size: 220, fg: "#1F1E1B", bg: "#FFFFFF", quiet: 4 });
    } catch {
      qrHost.replaceChildren(h("div", { class: "companion-qr-error" }, L.error));
    }
    urlCode.textContent = pairUrl;
    urlCode.title = pairUrl;

    const localOnly = isLocalhostUrl(pairUrl);
    urlHint.hidden = !localOnly;
    if (localOnly) urlHint.textContent = L.localhostHint;

    if (state.expiresAt) {
      const mins = Math.max(1, Math.round((Number(state.expiresAt) - Date.now()) / 60000));
      expiryEl.textContent = L.expiresIn(mins);
      expiryEl.hidden = !Number.isFinite(mins);
    } else {
      expiryEl.hidden = true;
    }

    copyBtn.disabled = false;
    refreshBtn.disabled = false;
    revokeBtn.disabled = false;
  }

  async function mintToken({ revokeFirst = false } = {}) {
    state.loading = true;
    state.error = "";
    state.revoked = false;
    renderQrAndLink();
    try {
      if (revokeFirst) {
        await api(`/api/pages/${encodeURIComponent(state.pageId)}/companion-token`, { method: "DELETE" }).catch(() => {});
      }
      const res = await api(`/api/pages/${encodeURIComponent(state.pageId)}/companion-token`, { method: "POST" });
      if (closed) return;
      state.token = String(res?.token || "");
      state.expiresAt = res?.expiresAt ?? null;
      const urls = res?.urls || {};
      state.urls = {
        preferred: normalizeBase(urls.preferred || urls.lan || urls.origin || location.origin),
        lan: normalizeBase(urls.lan || ""),
        origin: normalizeBase(urls.origin || location.origin)
      };
      if (state.urls.preferred && state.urls.preferred !== state.urls.lan) state.selectedKey = "preferred";
      else if (state.urls.lan) state.selectedKey = "lan";
      else state.selectedKey = "origin";

      if (res?.presence && typeof res.presence === "object") {
        state.presence = {
          deviceCount: Number(res.presence.deviceCount) || 0,
          ipadCount: Number(res.presence.ipadCount) || 0
        };
        onPresence?.(state.presence);
      }
      if (!state.token) throw new Error(L.error);
      state.loading = false;
      renderQrAndLink();
    } catch (err) {
      if (closed) return;
      state.loading = false;
      state.error = err?.message || L.error;
      renderQrAndLink();
    }
  }

  async function revokeToken() {
    revokeBtn.disabled = true;
    refreshBtn.disabled = true;
    try {
      await api(`/api/pages/${encodeURIComponent(state.pageId)}/companion-token`, { method: "DELETE" });
      if (closed) return;
      state.token = "";
      state.revoked = true;
      state.presence = { deviceCount: Math.max(0, (state.presence.deviceCount || 1) - (state.presence.ipadCount || 0)), ipadCount: 0 };
      onPresence?.(state.presence);
      renderQrAndLink();
    } catch (err) {
      if (closed) return;
      state.error = err?.message || L.error;
      renderQrAndLink();
    }
  }

  copyBtn.addEventListener("click", async () => {
    const url = currentPairUrl();
    if (!url) return;
    const ok = await copyText(url);
    if (!ok || closed) return;
    clearTimeout(copyTimer);
    copyBtn.textContent = L.copied;
    copyBtn.classList.add("is-copied");
    copyTimer = setTimeout(() => {
      if (closed) return;
      copyBtn.textContent = L.copyLink;
      copyBtn.classList.remove("is-copied");
    }, 2000);
  });

  refreshBtn.addEventListener("click", () => mintToken({ revokeFirst: !state.revoked }));
  revokeBtn.addEventListener("click", () => revokeToken());

  const updatePresence = (next) => {
    if (closed || !next || typeof next !== "object") return;
    state.presence = {
      deviceCount: Number(next.deviceCount) || 0,
      ipadCount: Number(next.ipadCount) || 0
    };
    renderPresence();
  };

  const offBus = bus.on("companion:presence", updatePresence);

  const onWindowKey = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  };
  window.addEventListener("keydown", onWindowKey, true);

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(copyTimer);
    offBus();
    bus.emit("companion:modal", { open: false, pageId: state.pageId });
    window.removeEventListener("keydown", onWindowKey, true);
    backdrop.remove();
    if (activeModal === handle) activeModal = null;
  }

  const handle = { close, updatePresence };
  activeModal = handle;

  document.body.append(backdrop);
  bus.emit("companion:modal", { open: true, pageId: state.pageId });
  closeBtn.focus();
  mintToken();

  return handle;
}
