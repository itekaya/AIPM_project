// "Materials" panel of the course view: drop files, see their type and reading progress.
import { setError, errorHint } from "./errors.js";
import { api } from "./api.js";
import { S } from "./strings.js";

const TYPES = ["slides", "exercises", "solutions", "exercises_with_solutions", "past_exam", "past_exam_solutions", "notes", "other"];
const POLL_MS = 2000;

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;   // conditional children: cond ? el : null
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

// One line describing where a document is.
function statusText(d) {
  if (d.status === "ready") return S.docReady(d.pageCount);
  if (d.status === "failed") return S.docFailed(d.error || "");
  const j = d.job;
  const pages = d.pagesDone ?? 0;
  if (j?.stage === "prepare" || !j) return S.stagePrepare;
  if (j.stage === "render") return S.stageRender(pages, d.pageCount);
  if (j.stage === "classify") return S.stageClassify;
  if (j.stage === "extract") return S.stageExtract(pages, d.pageCount);
  return S.stagePrepare;
}

export function renderMaterials(courseId) {
  const root = h("section", { class: "materials" });
  const errorEl = h("p", { class: "view-error", hidden: true });
  const list = h("ul", { class: "doc-list" });
  const note = h("p", { class: "view-note" });
  let timer = null;
  let uploading = 0;

  const showError = (e) => {
    setError(errorEl, e);
  };

  async function refresh() {
    clearTimeout(timer);
    if (!root.isConnected) return;   // the course view was re-rendered: stop polling
    let docs;
    try {
      ({ documents: docs } = await api(`/api/courses/${courseId}/documents`));
    } catch (e) {
      showError(e);
      timer = setTimeout(refresh, POLL_MS * 3);
      return;
    }
    draw(docs);
    note.hidden = docs.length > 0;
    if (uploading || docs.some((d) => d.status === "queued" || d.status === "processing")) timer = setTimeout(refresh, POLL_MS);
  }

  function row(d) {
    const typeSelect = h("select", {
      class: "doc-type",
      "aria-label": S.docType,
      onchange: async (e) => {
        try {
          await api(`/api/documents/${d.id}`, { method: "PATCH", body: { type: e.target.value } });
          refresh();
        } catch (err) {
          showError(err);
        }
      }
    }, TYPES.map((t) => h("option", { value: t, selected: t === d.type }, S.docTypes[t])));

    const del = h("span", { class: "more" });
    const delBtn = h("button", { type: "button", class: "icon-btn small", "aria-label": S.delete, onclick: () => {
      del.replaceChildren(
        h("span", { class: "confirm" }, S.confirmDeleteDoc(d.title || d.filename), " ",
          h("button", { type: "button", class: "btn danger", onclick: async () => {
            try {
              await api(`/api/documents/${d.id}`, { method: "DELETE" });
              refresh();
            } catch (err) {
              showError(err);
            }
          } }, S.delete),
          h("button", { type: "button", class: "btn", onclick: () => del.replaceChildren(delBtn) }, S.cancel))
      );
    } }, "×");
    del.append(delBtn);

    const retry = h("button", { type: "button", class: "btn small", onclick: async () => {
      try {
        await api(`/api/documents/${d.id}/retry`, { method: "POST" });
        refresh();
      } catch (err) {
        showError(err);
      }
    } }, S.retry);
    const busy = d.status === "queued" || d.status === "processing";
    // Typographic "paper" badge with the file extension (PDF, PPTX, PNG …).
    const ext = (String(d.filename || "").match(/\.([a-z0-9]{2,5})$/i)?.[1] || "doc").toUpperCase();
    return h("li", { class: `doc-row ${d.status}` },
      h("span", { class: "doc-badge", "aria-hidden": "true" }, ext),
      h("div", { class: "doc-main" },
        h("span", { class: "doc-name", title: d.filename }, d.title || d.filename),
        h("span", { class: "doc-status" }, statusText(d)),
        d.status === "failed" && errorHint(d.error) ? h("span", { class: "doc-warn" }, "What to do: ", errorHint(d.error)) : null,
        d.status === "ready" && d.unreadPages ? h("span", { class: "doc-warn" },
          `⚠ ${d.unreadPages} of ${d.pageCount} pages could not be read by the AI; only their plain text is used.`,
          d.readError ? ` Reason: ${d.readError}` : "") : null,
        busy ? h("progress", { max: d.pageCount || 1, value: d.pagesDone ?? 0, hidden: !d.pageCount }) : null),
      typeSelect, d.status === "failed" || (d.status === "ready" && d.unreadPages) ? retry : null, del);
  }

  function draw(docs) {
    list.replaceChildren(...docs.map(row));
  }

  async function upload(files) {
    errorEl.hidden = true;
    for (const file of files) {
      uploading++;
      try {
        await api(`/api/courses/${courseId}/documents`, {
          method: "POST", raw: file, headers: { "X-Filename": encodeURIComponent(file.name), "Content-Type": file.type || "application/octet-stream" }
        });
      } catch (e) {
        showError(new Error(`${file.name}: ${e.message}`));
      } finally {
        uploading--;
      }
      await refresh();
    }
  }

  const input = h("input", { type: "file", multiple: true, hidden: true, accept: ".pdf,.png,.jpg,.jpeg,.pptx,.docx,.ppt,.doc,.odp,.odt", onchange: () => {
    upload([...input.files]);
    input.value = "";
  } });
  const drop = h("div", { class: "drop-zone" },
    h("span", {}, S.dropFiles),
    h("button", { type: "button", class: "btn", onclick: () => input.click() }, S.chooseFiles),
    input);
  for (const ev of ["dragenter", "dragover"]) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); });
  for (const ev of ["dragleave", "drop"]) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("over"); });
  drop.addEventListener("drop", (e) => upload([...(e.dataTransfer?.files || [])]));

  note.textContent = S.noMaterials;
  root.append(h("h2", {}, S.materials), drop, errorEl, list, note);
  setTimeout(refresh, 0);   // after the caller has attached the panel (refresh stops when it is detached)
  return root;
}
