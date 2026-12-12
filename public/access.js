import { S } from "./strings.js";

// Access code: asked once when the server requires one, kept in this browser, and sent with each API request.
const STORAGE_KEY = "tutor-access-code";

let code = readStored();
let pending = null;

function readStored() {
  try {
    return localStorage.getItem(STORAGE_KEY) || "";
  } catch {
    return "";
  }
}

function store(value) {
  code = value;
  try {
    if (value) localStorage.setItem(STORAGE_KEY, value);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage can be blocked (private window); the code then lasts until the page is closed.
  }
}

// Headers to add to every API request.
export function accessHeaders() {
  return code ? { "X-Access-Code": code } : {};
}

// Returns true when the code is accepted, or an error message.
async function check(value) {
  try {
    const res = await fetch("/api/access", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: value })
    });
    if (res.ok) return true;
    const data = await res.json().catch(() => null);
    return data?.error || `The server returned HTTP ${res.status}.`;
  } catch {
    return S.access.unreachable;
  }
}

function showDialog(message) {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.id = "access-overlay";
    overlay.className = "access-overlay";
    overlay.innerHTML = `
      <form class="access-card" autocomplete="off">
        <div class="access-brand">
          <span class="prof-hoo-badge access-owl" aria-hidden="true">
            <svg xmlns="http://www.w3.org/2000/svg" width="38" height="38" viewBox="0 0 48 48" class="prof-hoo-svg" style="width:38px;height:38px;display:block;flex:none;" aria-hidden="true" focusable="false">
              <path d="M6 8.5 L16.5 15 H31.5 L42 8.5 V36 A8 8 0 0 1 34 44 H14 A8 8 0 0 1 6 36 Z" fill="#E60000" stroke="#C80000" stroke-width="0.75"/>
              <path d="M42 32.5 V36 A8 8 0 0 1 34 44 H14 A8 8 0 0 1 6 36 V32.5 Q24 38.5 42 32.5 Z" fill="#C80000" opacity="0.45" stroke="none"/>
              <circle cx="17.25" cy="27" r="7.25" fill="#FFFFFF" stroke="none"/>
              <circle cx="30.75" cy="27" r="7.25" fill="#FFFFFF" stroke="none"/>
              <circle cx="17.25" cy="27" r="3" fill="#1E1D1A" stroke="none"/>
              <circle cx="30.75" cy="27" r="3" fill="#1E1D1A" stroke="none"/>
              <circle cx="18.35" cy="25.8" r="0.9" fill="#FFFFFF" opacity="0.92" stroke="none"/>
              <circle cx="31.85" cy="25.8" r="0.9" fill="#FFFFFF" opacity="0.92" stroke="none"/>
              <path d="M21.6 35.2 H26.4 L24 39.2 Z" fill="#C8A27A" stroke="none"/>
            </svg>
          </span>
          <div class="access-brand-copy">
            <span class="access-brand-name"><span class="brand-leman">Leman</span><b class="brand-think">Think</b></span>
            <span class="access-brand-meta mono">EPFL STUDY STUDIO · PROF HOO</span>
          </div>
        </div>
        <h2></h2>
        <p class="access-sub"></p>
        <input class="access-input" type="password" name="code" required>
        <p class="access-error" role="alert"></p>
        <button class="access-btn" type="submit"></button>
      </form>`;
    overlay.querySelector("h2").textContent = S.access.title;
    overlay.querySelector(".access-sub").textContent = S.access.sub;
    overlay.querySelector("input").setAttribute("aria-label", S.access.codeLabel);
    overlay.querySelector("input").setAttribute("placeholder", S.access.placeholder);
    overlay.querySelector("button").textContent = S.access.submit;
    const form = overlay.querySelector("form");
    const input = overlay.querySelector("input");
    const errorEl = overlay.querySelector(".access-error");
    const button = overlay.querySelector("button");
    errorEl.textContent = message || "";
    // Keep shortcuts and paste handling from reaching the canvas while typing the code.
    overlay.addEventListener("keydown", (e) => e.stopPropagation());
    overlay.addEventListener("paste", (e) => e.stopPropagation());

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const value = input.value.trim();
      if (!value) return;
      button.disabled = true;
      errorEl.textContent = "";
      const result = await check(value);
      button.disabled = false;
      if (result === true) {
        store(value);
        overlay.remove();
        resolve();
      } else {
        errorEl.textContent = result;
        input.select();
      }
    });

    document.body.appendChild(overlay);
    input.focus();
  });
}

// Opens the code dialog (only one at a time) and resolves once a valid code is stored.
export function askForCode(message) {
  if (!pending) pending = showDialog(message).finally(() => (pending = null));
  return pending;
}

// Called when the server answers 401: forget the stored code and ask again.
export function onAccessDenied() {
  store("");
  return askForCode(S.access.again);
}

// At startup: ask for a code only if the server requires one and the stored code is missing or wrong.
export async function ensureAccess() {
  let required = false;
  try {
    const res = await fetch("/api/access", { cache: "no-store" });
    required = Boolean((await res.json())?.required);
  } catch {
    return; // The other panels report an unreachable server.
  }
  if (!required) return;
  if (code && (await check(code)) === true) return;
  store("");
  await askForCode();
}
