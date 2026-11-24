import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, TINY_PNG } from "./helpers.js";

const json = (base, path, method = "GET", body, headers = {}) =>
  fetch(`${base}${path}`, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });

test("course CRUD: create, list notebook and page, rename, delete", async () => {
  const t = await startApp();
  try {
    const created = await (await json(t.base, "/api/courses", "POST", { title: "  Physics  " })).json();
    assert.equal(created.course.title, "Physics");
    const tree = await (await json(t.base, `/api/courses/${created.course.id}`)).json();
    assert.equal(tree.notebooks.length, 1);
    assert.equal(tree.notebooks[0].pages[0].id, created.page.id);
    assert.equal((await json(t.base, "/api/courses", "POST", { title: "  " })).status, 400);
    assert.equal((await json(t.base, "/api/courses/c_missing")).status, 404);
    await json(t.base, `/api/courses/${created.course.id}`, "PATCH", { title: "Chem" });
    const list = await (await json(t.base, "/api/courses")).json();
    assert.deepEqual(list.courses.map((c) => [c.title, c.notebookCount, c.pageCount]), [["Chem", 1, 1]]);
    assert.equal((await json(t.base, `/api/courses/${created.course.id}`, "DELETE")).status, 200);
    assert.equal((await json(t.base, `/api/courses/${created.course.id}`)).status, 404);
  } finally {
    t.close();
  }
});

test("PUT page saves a stroke, GET returns it, a stale rev gets 409", async () => {
  const t = await startApp();
  try {
    const { page } = await (await json(t.base, "/api/courses", "POST", { title: "Maths" })).json();
    const doc = { v: 1, strokes: [{ id: 1, tool: "pen", width: 2.6, sent: false, points: [{ x: 1, y: 2, p: 0.5, t: 3 }] }], images: [], items: [], history: [] };
    const put = await json(t.base, `/api/pages/${page.id}`, "PUT", { rev: 0, doc });
    assert.deepEqual(await put.json(), { rev: 1 });
    const got = await (await json(t.base, `/api/pages/${page.id}`)).json();
    assert.deepEqual(got.page.doc, doc);
    assert.equal(got.page.rev, 1);
    assert.equal(got.page.courseTitle, "Maths");
    const stale = await json(t.base, `/api/pages/${page.id}`, "PUT", { rev: 0, doc });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).rev, 1);
    const bad = await json(t.base, `/api/pages/${page.id}`, "PUT", { rev: 1, doc: { v: 9 } });
    assert.equal(bad.status, 400);
  } finally {
    t.close();
  }
});

test("blobs: upload, fetch, dedupe, reject other types", async () => {
  const t = await startApp();
  try {
    const up = () => fetch(`${t.base}/api/blobs`, { method: "POST", headers: { "Content-Type": "image/png" }, body: TINY_PNG });
    const a = await (await up()).json();
    const b = await (await up()).json();
    assert.equal(a.sha, b.sha);
    assert.equal(a.url, `/files/${a.sha}`);
    assert.equal(t.storage.db.prepare("SELECT COUNT(*) AS c FROM blobs").get().c, 1);
    const file = await fetch(`${t.base}${a.url}`);
    assert.equal(file.status, 200);
    assert.equal(file.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), TINY_PNG);
    const wrong = await fetch(`${t.base}/api/blobs`, { method: "POST", headers: { "Content-Type": "text/plain" }, body: "hello" });
    assert.equal(wrong.status, 415);
    assert.equal((await fetch(`${t.base}/files/${"0".repeat(64)}`)).status, 404);
    assert.equal((await fetch(`${t.base}/files/..%2Fapp.db`)).status, 404);
  } finally {
    t.close();
  }
});

test("with ACCESS_CODE, storage routes need the code but /files does not", async () => {
  const t = await startApp({ env: { GROQ_API_KEY_1: "dummy", ACCESS_CODE: "osmosis" } });
  try {
    assert.equal((await json(t.base, "/api/courses")).status, 401);
    assert.equal((await json(t.base, "/api/courses", "GET", undefined, { "X-Access-Code": "osmosis" })).status, 200);
    const up = await fetch(`${t.base}/api/blobs`, { method: "POST", headers: { "Content-Type": "image/png" }, body: TINY_PNG });
    assert.equal(up.status, 401);
    const ok = await fetch(`${t.base}/api/blobs`, { method: "POST", headers: { "Content-Type": "image/png", "X-Access-Code": "osmosis" }, body: TINY_PNG });
    const { url } = await ok.json();
    assert.equal((await fetch(`${t.base}${url}`)).status, 200);
  } finally {
    t.close();
  }
});
