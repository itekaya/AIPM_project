// Courses, notebooks and pages. Thin: validate input, call lib/courses.js, respond.
import express from "express";
import * as repo from "../lib/courses.js";

export function coursesRouter({ storage }) {
  const { db } = storage;
  const r = express.Router();
  r.use(express.json({ limit: "8mb" }));

  const bad = (res, error, status = 400) => res.status(status).json({ error });
  const notFound = (res, what) => bad(res, `${what} not found. Go back to the course list and open it again.`, 404);
  const title = (res, value, opts) => {
    const t = repo.cleanTitle(value, opts);
    if (t === null) bad(res, "The title must be 1 to 120 characters.");
    return t;
  };

  r.get("/api/courses", (req, res) => res.json({ courses: repo.listCourses(db) }));

  r.post("/api/courses", (req, res) => {
    const t = title(res, req.body?.title);
    if (t === null) return;
    res.status(201).json(repo.createCourse(db, { title: t }));
  });

  // What the student has done in this course, for the "Set up your course" guide.
  r.get("/api/courses/:id/progress", (req, res) => {
    if (!repo.getCourse(db, req.params.id)) return notFound(res, "Course");
    const one = (sql) => db.prepare(sql).get(req.params.id).n;
    const base = {
      documents: one("SELECT COUNT(*) AS n FROM documents WHERE course_id = ?"),
      hasMap: Boolean(db.prepare("SELECT 1 FROM course_maps WHERE course_id = ?").get(req.params.id)),
      turns: one("SELECT COUNT(*) AS n FROM turns WHERE notebook_id IN (SELECT id FROM notebooks WHERE course_id = ?)"),
      explainSessions: one("SELECT COUNT(*) AS n FROM explain_sessions WHERE course_id = ?"),
      gradedAttempts: one("SELECT COUNT(*) AS n FROM exam_attempts WHERE course_id = ? AND status = 'graded'"),
      cardReviews: one("SELECT COUNT(*) AS n FROM card_reviews WHERE card_id IN (SELECT id FROM cards WHERE course_id = ?)")
    };
    // The bare response keeps exactly these 6 keys; the shell asks for ?extended=1 to get a few more.
    if (req.query.extended !== "1") return res.json(base);
    const safe = (sql) => {
      try {
        return one(sql);
      } catch {
        return 0;
      }
    };
    res.json({
      ...base,
      moodleWeeks: safe("SELECT COUNT(*) AS n FROM moodle_weeks WHERE course_id = ?"),
      activeJobs: safe("SELECT COUNT(*) AS n FROM jobs WHERE course_id = ? AND status IN ('queued', 'running')"),
      cards: safe("SELECT COUNT(*) AS n FROM cards WHERE course_id = ?"),
      exams: safe("SELECT COUNT(*) AS n FROM exams WHERE course_id = ?")
    });
  });

  r.get("/api/courses/:id", (req, res) => {
    const tree = repo.getCourseTree(db, req.params.id);
    if (!tree) return notFound(res, "Course");
    res.json(tree);
  });

  r.patch("/api/courses/:id", (req, res) => {
    const t = title(res, req.body?.title);
    if (t === null) return;
    if (!repo.renameCourse(db, req.params.id, t)) return notFound(res, "Course");
    res.json({ course: repo.getCourse(db, req.params.id) });
  });

  r.delete("/api/courses/:id", (req, res) => {
    if (!repo.deleteCourse(db, req.params.id)) return notFound(res, "Course");
    res.json({ ok: true });
  });

  r.post("/api/courses/:id/notebooks", (req, res) => {
    const t = title(res, req.body?.title);
    if (t === null) return;
    const created = repo.createNotebook(db, req.params.id, { title: t });
    if (!created) return notFound(res, "Course");
    res.status(201).json(created);
  });

  r.patch("/api/notebooks/:id", (req, res) => {
    const t = title(res, req.body?.title);
    if (t === null) return;
    if (!repo.renameNotebook(db, req.params.id, t)) return notFound(res, "Notebook");
    res.json({ notebook: repo.getNotebook(db, req.params.id) });
  });

  r.delete("/api/notebooks/:id", (req, res) => {
    const out = repo.deleteNotebook(db, req.params.id);
    if (out.notFound) return notFound(res, "Notebook");
    if (!out.ok) return bad(res, out.error, 409);
    res.json({ ok: true });
  });

  r.post("/api/notebooks/:id/pages", (req, res) => {
    const page = repo.createPage(db, req.params.id, { after: typeof req.body?.after === "string" ? req.body.after : undefined });
    if (!page) return notFound(res, "Notebook");
    res.status(201).json({ page });
  });

  r.get("/api/pages/:id", (req, res) => {
    const out = repo.getPage(db, req.params.id);
    if (!out) return notFound(res, "Page");
    res.json(out);
  });

  r.put("/api/pages/:id", (req, res) => {
    const { rev, doc } = req.body || {};
    if (!Number.isInteger(rev)) return bad(res, "The page revision is missing.");
    let pageTitle;
    if (req.body.title !== undefined) {
      pageTitle = title(res, req.body.title, { allowEmpty: true });
      if (pageTitle === null) return;
    }
    const kind = db.prepare("SELECT kind FROM pages WHERE id = ?").get(req.params.id)?.kind || "free";
    const checked = repo.validatePageDoc(doc, storage, { kind });
    if (!checked.ok) return bad(res, checked.error);
    const out = repo.savePage(db, req.params.id, { rev, doc: checked.value, title: pageTitle });
    if (out.notFound) return notFound(res, "Page");
    if (out.conflict) return res.status(409).json({ error: "This page was changed somewhere else. Reload it to continue.", rev: out.rev });
    res.json({ rev: out.rev });
  });

  r.patch("/api/pages/:id", (req, res) => {
    const meta = {};
    if (req.body?.title !== undefined) {
      meta.title = title(res, req.body.title, { allowEmpty: true });
      if (meta.title === null) return;
    }
    if (req.body?.mode !== undefined) {
      if (!["ask", "explain"].includes(req.body.mode)) return bad(res, "The mode must be ask or explain.");
      meta.mode = req.body.mode;
    }
    if (!repo.updatePageMeta(db, req.params.id, meta)) return notFound(res, "Page");
    res.json({ ok: true });
  });

  r.delete("/api/pages/:id", (req, res) => {
    const out = repo.deletePage(db, req.params.id);
    if (out.notFound) return notFound(res, "Page");
    if (!out.ok) return bad(res, out.error, 409);
    res.json({ ok: true });
  });

  return r;
}
