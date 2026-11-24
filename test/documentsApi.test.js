// Documents API: upload, duplicates, unsupported files, type changes, retry, page images, access code.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { startApp, mockFetch, chatResponse } from "./helpers.js";
import { stopPdfWorker } from "../lib/ingest/pdf.js";

const PDF = fs.readFileSync(fileURLToPath(new URL("./fixtures/two-pages.pdf", import.meta.url)));

after(() => stopPdfWorker());

const config = {
  providers: { groq: { label: "Groq", endpoint: "https://example.invalid/groq", model: "test-model", defaultRateLimitCooldownSeconds: 60, extraHeaders: {} } },
  rateLimitErrorPatterns: [],
  ingest: { batchPages: 4, textOnlyFastPath: true, textOnlyMinChars: 200, figurePathOps: 40, renderChunk: 20, maxUploadMb: 1, libreOfficePath: "" }
};

// Answers extraction requests for whatever pages are asked.
const model = () =>
  mockFetch((url, init) => {
    const user = JSON.parse(init.body).messages[1].content;
    const text = typeof user === "string" ? user : user.map((p) => p.text || "").join("\n");
    const pages = (text.match(/Attached pages: ([\d, ]+)/)?.[1] || "").split(",").map((s) => Number(s.trim())).filter(Boolean);
    return chatResponse({ pages: pages.map((page) => ({ page, title: `P${page}`, kind: "content", text_md: `notes ${page}`, figures: [], topics: [], exercise_parts: [] })) });
  });

async function setup(opts = {}) {
  const t = await startApp({ config, fetchImpl: model(), ingestDeps: { convert: { findSoffice: () => null } }, ...opts });
  const headers = opts.env?.ACCESS_CODE ? { "X-Access-Code": opts.env.ACCESS_CODE } : {};
  const created = await (await fetch(`${t.base}/api/courses`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ title: "Analysis" }) })).json();
  const upload = (name, body = PDF, extra = {}) =>
    fetch(`${t.base}/api/courses/${created.course.id}/documents`, { method: "POST", headers: { ...headers, "X-Filename": encodeURIComponent(name), "Content-Type": "application/octet-stream", ...extra }, body });
  const json = (path, init = {}) => fetch(`${t.base}${path}`, { ...init, headers: { ...headers, "Content-Type": "application/json", ...(init.headers || {}) } });
  return { t, courseId: created.course.id, upload, json, headers };
}

test("upload a PDF: 201 with a job, listed, ingested into readable pages", async () => {
  const a = await setup();
  try {
    const res = await a.upload("Série 01.pdf");
    assert.equal(res.status, 201);
    const { document, jobId } = await res.json();
    assert.ok(jobId);
    assert.equal(document.type, "exercises");
    assert.equal(document.typeSource, "filename");
    assert.equal(document.filename, "Série 01.pdf");

    await a.t.runner.drain();
    const list = await (await a.json(`/api/courses/${a.courseId}/documents`)).json();
    assert.equal(list.documents.length, 1);
    assert.equal(list.documents[0].status, "ready");
    assert.equal(list.documents[0].pageCount, 2);
    assert.equal(list.documents[0].job, null);

    const page = await (await a.json(`/api/documents/${document.id}/pages/1`)).json();
    assert.equal(page.notes.textMd, "notes 1");
    const img = await fetch(`${a.t.base}${page.imageUrl}`);
    assert.equal(img.headers.get("content-type"), "image/jpeg");
    assert.equal((await a.json(`/api/documents/${document.id}/pages/9`)).status, 404);

    const ex = await (await a.json(`/api/courses/${a.courseId}/exercises`)).json();
    assert.deepEqual(ex.exercises, []);
  } finally {
    a.t.close();
  }
});

test("upload: the same file again is a duplicate", async () => {
  const a = await setup();
  try {
    const first = await (await a.upload("a.pdf")).json();
    const again = await a.upload("renamed.pdf");
    assert.equal(again.status, 200);
    const body = await again.json();
    assert.equal(body.duplicate, true);
    assert.equal(body.jobId, null);
    assert.equal(body.document.id, first.document.id);
  } finally {
    a.t.close();
  }
});

test("upload: unsupported files, Office files without LibreOffice, empty bodies and bad types are refused", async () => {
  const a = await setup();
  try {
    const zip = await a.upload("data.zip", Buffer.from("zip"));
    assert.equal(zip.status, 415);
    assert.match((await zip.json()).error, /Upload PDF, PNG, JPG, PPTX or DOCX/);

    const pptx = await a.upload("slides.pptx", Buffer.from("pptx"));
    assert.equal(pptx.status, 415);
    assert.match((await pptx.json()).error, /export them to PDF first/);

    assert.equal((await a.upload("empty.pdf", Buffer.alloc(0))).status, 400);
    assert.equal((await a.upload("x.pdf", PDF, { "X-Doc-Type": "banana" })).status, 400);
    const missing = await fetch(`${a.t.base}/api/courses/c_nope/documents`, { method: "POST", headers: { "X-Filename": "a.pdf" }, body: PDF });
    assert.equal(missing.status, 404);
    // limit is 1 MB in this test config
    const big = await a.upload("big.pdf", Buffer.alloc(2 * 1024 * 1024, 1));
    assert.equal(big.status, 413);
    assert.match((await big.json()).error, /too large/);
  } finally {
    a.t.close();
  }
});

test("X-Doc-Type sets a user type; PATCH changes type and title; DELETE removes the document", async () => {
  const a = await setup();
  try {
    const { document } = await (await a.upload("notes-scan.pdf", PDF, { "X-Doc-Type": "slides" })).json();
    assert.equal(document.type, "slides");
    assert.equal(document.typeSource, "user");
    await a.t.runner.drain();

    const patched = await (await a.json(`/api/documents/${document.id}`, { method: "PATCH", body: JSON.stringify({ type: "solutions", title: "Corrigés" }) })).json();
    assert.equal(patched.document.type, "solutions");
    assert.equal(patched.document.typeSource, "user");
    assert.equal(patched.document.title, "Corrigés");
    assert.equal((await a.json(`/api/documents/${document.id}`, { method: "PATCH", body: JSON.stringify({ type: "nope" }) })).status, 400);
    // changing the type queued a pairing job
    assert.equal(a.t.runner.listActive(a.courseId).filter((j) => j.kind === "pair_exercises").length, 1);

    assert.equal((await a.json(`/api/documents/${document.id}`, { method: "DELETE" })).status, 200);
    assert.equal((await a.json(`/api/documents/${document.id}`, { method: "DELETE" })).status, 404);
    const list = await (await a.json(`/api/courses/${a.courseId}/documents`)).json();
    assert.equal(list.documents.length, 0);
    assert.equal(a.t.storage.db.prepare("SELECT COUNT(*) AS c FROM doc_pages").get().c, 0);
  } finally {
    a.t.close();
  }
});

test("retry: refused while processing, allowed after a failure", async () => {
  const a = await setup();
  try {
    const { document } = await (await a.upload("serie.pdf")).json();
    assert.equal((await a.json(`/api/documents/${document.id}/retry`, { method: "POST" })).status, 409);
    await a.t.runner.drain();
    a.t.storage.db.prepare("UPDATE documents SET status = 'failed', error = 'x' WHERE id = ?").run(document.id);
    const retry = await a.json(`/api/documents/${document.id}/retry`, { method: "POST" });
    assert.equal(retry.status, 200);
    assert.ok((await retry.json()).jobId);
    await a.t.runner.drain();
    const list = await (await a.json(`/api/courses/${a.courseId}/documents`)).json();
    assert.equal(list.documents[0].status, "ready");
  } finally {
    a.t.close();
  }
});

test("documents routes need the access code", async () => {
  const a = await setup({ env: { GROQ_API_KEY_1: "k", ACCESS_CODE: "osmosis" } });
  try {
    const noCode = await fetch(`${a.t.base}/api/courses/${a.courseId}/documents`);
    assert.equal(noCode.status, 401);
    const patch = await fetch(`${a.t.base}/api/documents/d_x`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(patch.status, 401);
    assert.equal((await a.upload("serie.pdf")).status, 201);
  } finally {
    a.t.close();
  }
});
