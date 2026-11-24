import { test } from "node:test";
import assert from "node:assert/strict";
import { makeStorage, TINY_PNG } from "./helpers.js";
import { putBlob } from "../lib/blobs.js";
import * as repo from "../lib/courses.js";

function setup() {
  const storage = makeStorage();
  const created = repo.createCourse(storage.db, { title: "Maths" });
  return { storage, db: storage.db, ...created };
}

test("createCourse makes one notebook with one empty page", () => {
  const { storage, db, notebook, page } = setup();
  const tree = repo.getCourseTree(db, notebook.courseId);
  assert.equal(tree.notebooks.length, 1);
  assert.equal(tree.notebooks[0].pages.length, 1);
  assert.deepEqual(repo.getPage(db, page.id).page.doc, repo.EMPTY_DOC);
  storage.cleanup();
});

test("createPage with `after` inserts at the right position; prev/next ids are right", () => {
  const { storage, db, notebook, page } = setup();
  const last = repo.createPage(db, notebook.id);
  const middle = repo.createPage(db, notebook.id, { after: page.id });
  const order = repo.getCourseTree(db, notebook.courseId).notebooks[0].pages.map((p) => p.id);
  assert.deepEqual(order, [page.id, middle.id, last.id]);
  const m = repo.getPage(db, middle.id);
  assert.equal(m.prevId, page.id);
  assert.equal(m.nextId, last.id);
  assert.equal(repo.getPage(db, page.id).prevId, null);
  assert.equal(repo.getPage(db, last.id).nextId, null);
  storage.cleanup();
});

test("savePage increments rev; a stale rev conflicts and leaves the doc alone", () => {
  const { storage, db, page } = setup();
  const doc = { v: 1, strokes: [{ id: 1, tool: "pen", width: 2, sent: false, points: [{ x: 1, y: 2, p: 0.5, t: 1 }] }], images: [], items: [] };
  assert.deepEqual(repo.savePage(db, page.id, { rev: 0, doc }), { ok: true, rev: 1 });
  const stale = repo.savePage(db, page.id, { rev: 0, doc: repo.EMPTY_DOC });
  assert.equal(stale.conflict, true);
  assert.equal(stale.rev, 1);
  assert.deepEqual(repo.getPage(db, page.id).page.doc, doc);
  storage.cleanup();
});

test("the last page and the last notebook cannot be deleted", () => {
  const { storage, db, notebook, page } = setup();
  assert.equal(repo.deletePage(db, page.id).ok, false);
  assert.equal(repo.deleteNotebook(db, notebook.id).ok, false);
  const second = repo.createPage(db, notebook.id);
  assert.equal(repo.deletePage(db, second.id).ok, true);
  const nb2 = repo.createNotebook(db, notebook.courseId, { title: "Other" });
  assert.equal(repo.deleteNotebook(db, nb2.notebook.id).ok, true);
  storage.cleanup();
});

test("validatePageDoc accepts minimal docs and history, drops unknown keys, rejects bad ones", () => {
  const { storage } = setup();
  assert.equal(repo.validatePageDoc(repo.EMPTY_DOC).ok, true);
  const withHistory = repo.validatePageDoc({ ...repo.EMPTY_DOC, extra: 1, history: [{ student: "hi", tutor: "hello", had_diagram: false }] });
  assert.equal(withHistory.ok, true);
  assert.equal("extra" in withHistory.value, false);
  assert.equal(withHistory.value.history.length, 1);

  assert.equal(repo.validatePageDoc({ ...repo.EMPTY_DOC, v: 2 }).ok, false);
  const longStroke = { points: new Array(20001).fill({ x: 0, y: 0, p: 0.5, t: 0 }) };
  assert.equal(repo.validatePageDoc({ ...repo.EMPTY_DOC, strokes: [longStroke] }).ok, false);

  const unknown = { ...repo.EMPTY_DOC, images: [{ id: 1, blob: "0".repeat(64), x: 0, y: 0, w: 10, h: 10 }] };
  assert.equal(repo.validatePageDoc(unknown, storage).ok, false);
  const { sha } = putBlob(storage, TINY_PNG, "image/png");
  const known = { ...repo.EMPTY_DOC, images: [{ id: 1, blob: sha, x: 0, y: 0, w: 10, h: 10 }] };
  assert.equal(repo.validatePageDoc(known, storage).ok, true);
  storage.cleanup();
});
