// Reply footer bar in #overlay (document coordinates, scrolls with the page):
// - Socratic stage badge (Hint 1/3, Hint 2/3, Hint 3/3, Analogous Example, Solo Mastery Check, ...)
// - Clickable course slide grounding chips (preserved from Phase 3)
// - 1-click "⚑ Flag wrong hint" button with optional quick-reason pills & immediate TA confirmation
// - Subtle Copy button for laptop workflows
// sync() diffs by item id & state key so canvas renders stay cheap and never break canvas hit-testing.
import { S } from "./strings.js";

const CHIP_ROW = 38;   // must match canvas.js

const shorten = (s, n = 24) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function chipLabel(src) {
  if (src.level === "exercise") return src.title || "Exercise";
  return `${shorten(src.documentTitle || src.title || "Slide")} · p. ${src.page ?? "?"}`;
}

export function stageBadges(content = {}) {
  const stage = content.turnStage || content.turn_stage || "";
  const level = Number(content.hintLevel ?? content.hint_level ?? 0);
  const max = Number(content.maxHints || 3);

  if (stage === "analogous_solo_check") {
    return [
      { label: S.stages.analogous, cls: "stage-analogous" },
      { label: S.stages.soloCheck, cls: "stage-solo" }
    ];
  }
  if (stage === "analogous_example") return [{ label: S.stages.analogous, cls: "stage-analogous" }];
  if (stage === "solo_mastery_check" || stage === "mastery_check") return [{ label: S.stages.soloCheck, cls: "stage-solo" }];
  if (stage === "completed") return [{ label: S.stages.completed, cls: "stage-completed" }];
  if (stage === "out_of_scope") return [{ label: S.stages.outOfScope, cls: "stage-oos" }];
  if (stage === "hint_1" || level === 1) return [{ label: S.stages.hint(1, max), cls: "stage-hint-1" }];
  if (stage === "hint_2" || level === 2) return [{ label: S.stages.hint(2, max), cls: "stage-hint-2" }];
  if (stage === "hint_3" || level >= 3) return [{ label: S.stages.hint(Math.min(level || 3, max), max), cls: "stage-hint-3" }];
  if (stage === "concept") return [{ label: S.stages.concept, cls: "stage-concept" }];
  return [];
}

function reasonLabel(reasonId) {
  return S.flagReasons.find((r) => r.id === reasonId)?.label || "";
}

export function createSourceChips({ board, overlayEl, onOpen, onFlag = null, onCopy = null, tooltip = "" }) {
  const rows = new Map();   // item id -> { el, key }

  function buildRow(item) {
    const c = item.content || {};
    const sources = Array.isArray(c.sources) ? c.sources : [];
    const badges = stageBadges(c);
    const showFlag = c.mode === "ask" || c.callId != null || c.turnId != null;

    const el = document.createElement("div");
    el.className = "source-row";
    el.style.left = `${item.x}px`;
    el.style.width = `${Math.max(440, Math.round(item.w || 540))}px`;
    const reserved = Boolean(c.hasChipRow) || sources.length > 0;
    el.style.top = `${reserved ? item.y + item.h - CHIP_ROW + 8 : item.y + item.h + 6}px`;
    if (c.turnStage) el.dataset.turnStage = c.turnStage;
    if (c.hintLevel != null) el.dataset.hintLevel = String(c.hintLevel);
    if (c.turnId) el.dataset.turnId = String(c.turnId);
    if (c.callId != null) el.dataset.callId = String(c.callId);

    for (const badge of badges) {
      const span = document.createElement("span");
      span.className = `stage-badge ${badge.cls}`;
      span.textContent = badge.label;
      el.append(span);
    }

    for (const src of sources) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "source-chip";
      b.textContent = chipLabel(src);
      const fullTitle = src.documentTitle || src.title || "";
      b.title = fullTitle && tooltip ? `${fullTitle} — ${tooltip}` : (tooltip || fullTitle);
      b.addEventListener("click", () => onOpen(src));
      el.append(b);
    }

    if (showFlag && onFlag) {
      if (c.flagged) {
        const done = document.createElement("span");
        done.className = "flag-confirmed";
        const rLabel = reasonLabel(c.flagReason);
        done.textContent = rLabel ? `✓ ${S.flaggedForTa} · ${rLabel}` : `✓ ${S.flaggedForTa}`;
        el.append(done);

        if (item._showReasons) {
          const reasonBar = document.createElement("span");
          reasonBar.className = "flag-reasons";
          for (const reason of S.flagReasons) {
            const rb = document.createElement("button");
            rb.type = "button";
            rb.className = `flag-reason-pill${c.flagReason === reason.id ? " active" : ""}`;
            rb.textContent = reason.label;
            rb.addEventListener("click", async () => {
              c.flagReason = reason.id;
              item._showReasons = false;
              sync();
              await onFlag(item, reason.id);
              sync();
            });
            reasonBar.append(rb);
          }
          const close = document.createElement("button");
          close.type = "button";
          close.className = "flag-reason-close";
          close.setAttribute("aria-label", S.ui.close);
          close.textContent = "×";
          close.addEventListener("click", () => {
            item._showReasons = false;
            sync();
          });
          reasonBar.append(close);
          el.append(reasonBar);
        }
      } else {
        const flagBtn = document.createElement("button");
        flagBtn.type = "button";
        flagBtn.className = "flag-btn";
        flagBtn.textContent = `⚑ ${S.flagWrongHint}`;
        flagBtn.addEventListener("click", async () => {
          flagBtn.disabled = true;
          c.flagged = true;
          c.flagReason = "other";
          item._showReasons = true;
          sync();
          const ok = await onFlag(item, "other");
          if (ok === false) {
            c.flagged = false;
            c.flagReason = null;
            item._showReasons = false;
            sync();
          }
        });
        el.append(flagBtn);
      }
    }

    if (c.text && onCopy) {
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "copy-btn";
      copyBtn.textContent = item._copied ? `✓ ${S.copiedReply}` : S.copyReply;
      copyBtn.addEventListener("click", async () => {
        await onCopy(c.text);
        item._copied = true;
        sync();
        setTimeout(() => {
          item._copied = false;
          sync();
        }, 1600);
      });
      el.append(copyBtn);
    }

    return el;
  }

  function sync() {
    const live = new Set();
    for (const item of board.tutorItems) {
      if (item.kind !== "reply" || board.isWriting(item)) continue;
      const c = item.content || {};
      const sources = Array.isArray(c.sources) ? c.sources : [];
      const badges = stageBadges(c);
      const showFlag = Boolean(onFlag) && (c.mode === "ask" || c.callId != null || c.turnId != null);
      if (!sources.length && !badges.length && !showFlag) continue;

      live.add(item.id);
      const key = [
        item.x, item.y, item.w, item.h,
        c.turnStage || "", c.hintLevel ?? "", c.maxHints ?? "",
        c.flagged ? "1" : "0", c.flagReason || "", item._showReasons ? "1" : "0",
        item._copied ? "1" : "0",
        sources.map((s) => `${s.documentId}:${s.page}:${s.exerciseId}`).join(",")
      ].join("|");

      const row = rows.get(item.id);
      if (row && row.key === key) continue;
      row?.el.remove();
      const el = buildRow(item);
      overlayEl.append(el);
      rows.set(item.id, { el, key });
    }
    for (const [id, row] of rows) {
      if (!live.has(id)) {
        row.el.remove();
        rows.delete(id);
      }
    }
  }

  return { sync };
}
