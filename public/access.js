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
    overlay.className = "access-overlay";
    overlay.innerHTML = `
      <form class="access-card" autocomplete="off">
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
