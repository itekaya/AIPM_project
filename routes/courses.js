// Courses, notebooks and pages. Thin: validate input, call lib/courses.js, respond.
import express from "express";
import * as repo from "../lib/courses.js";
import { getLanIps } from "../lib/companion.js";

function parseHostParts(rawHost) {
  const host = String(rawHost || "").trim();
  if (!host) return { hostname: "localhost", port: "" };
  if (host.startsWith("[")) {
    const end = host.indexOf("]");
    if (end > 0) {
      return { hostname: host.slice(0, end + 1), port: host.slice(end + 1).replace(/^:/, "") };
    }
  }
  const colon = host.lastIndexOf(":");
  if (colon > 0) {
    return { hostname: host.slice(0, colon), port: host.slice(colon + 1) };
  }
  return { hostname: host, port: "" };
}

function resolveCompanionUrls(req, env = {}) {
  const forwardedProto = String(req.get("x-forwarded-proto") || "").split(",")[0].trim().toLowerCase();
  const proto = forwardedProto === "https" || forwardedProto === "http" ? forwardedProto : (req.protocol || "http");
  const reqHost = String(req.get("x-forwarded-host") || req.get("host") || "").split(",")[0].trim() || "localhost:3000";
  const { hostname, port } = parseHostParts(reqHost);
  const isLocal = /^(?:localhost|127\.0\.0\.1|\[::1\]|::1)$/i.test(hostname);

  const origin = `${proto}://${reqHost}`.replace(/\/+$/, "");
  const publicUrl = typeof env?.PUBLIC_URL === "string" && env.PUBLIC_URL.trim()
    ? env.PUBLIC_URL.trim().replace(/\/+$/, "")
    : null;

  const lanIps = getLanIps();
  const lanIp = lanIps[0] || null;
  const localPort = req.socket?.localPort ? String(req.socket.localPort) : (port || "3000");
  const lanPortSuffix = localPort && localPort !== "80" && localPort !== "443" ? `:${localPort}` : "";

  const lan = lanIp ? `http://${lanIp}${lanPortSuffix}` : (lanIps.includes(hostname) ? origin : null);
  const preferred = publicUrl || (!isLocal ? origin : (lan || origin));
  return { preferred, lan, origin };
}

export function coursesRouter({ storage, companion = null, syncHub = null, env = {} }) {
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
    if (syncHub) {
      const sourceClientId = req.get("x-client-id") || (typeof req.body?.clientId === "string" && req.body.clientId.trim()) || null;
      const curTitle = pageTitle !== undefined
        ? pageTitle
        : (db.prepare("SELECT title FROM pages WHERE id = ?").get(req.params.id)?.title ?? "");
      syncHub.broadcast(
        req.params.id,
        "doc",
        { rev: out.rev, doc: checked.value, title: curTitle, sourceClientId },
        { excludeClientId: sourceClientId }
      );
    }
    res.json({ rev: out.rev });
  });

  // Real-time live sync save: validates doc, merges concurrent edits cleanly (never 409), bumps rev, and broadcasts SSE doc event.
  r.post("/api/pages/:id/sync", (req, res) => {
    const row = db.prepare("SELECT kind FROM pages WHERE id = ?").get(req.params.id);
    if (!row) return notFound(res, "Page");
    let pageTitle;
    if (req.body?.title !== undefined) {
      pageTitle = title(res, req.body.title, { allowEmpty: true });
      if (pageTitle === null) return;
    }
    const checked = repo.validatePageDoc(req.body?.doc, storage, { kind: row.kind || "free" });
    if (!checked.ok) return bad(res, checked.error);
    const baseRev = Number.isInteger(req.body?.rev) ? req.body.rev : null;
    const out = repo.syncPage(db, req.params.id, { doc: checked.value, title: pageTitle, baseRev });
    if (out.notFound) return notFound(res, "Page");
    const sourceClientId = (typeof req.body?.clientId === "string" && req.body.clientId.trim()) || req.get("x-client-id") || null;
    if (syncHub) {
      syncHub.broadcast(
        req.params.id,
        "doc",
        { rev: out.rev, doc: out.doc, title: out.title, sourceClientId, merged: out.merged },
        { excludeClientId: sourceClientId }
      );
    }
    const presence = syncHub ? syncHub.presence(req.params.id) : { deviceCount: 0, ipadCount: 0, devices: [] };
    res.json({ ok: true, rev: out.rev, doc: out.doc, merged: out.merged, presence });
  });

  // SSE stream per page for live Laptop <-> iPad presence and document updates.
  r.get("/api/pages/:id/stream", (req, res) => {
    const found = repo.getPage(db, req.params.id);
    if (!found) return notFound(res, "Page");
    if (!syncHub) return bad(res, "Live sync is not enabled.", 503);
    const clientId = typeof req.query?.clientId === "string" ? req.query.clientId : undefined;
    const device = typeof req.query?.device === "string" ? req.query.device : "laptop";
    syncHub.subscribe(found.page.id, res, { clientId, device });
  });

  // Lightweight live sync state endpoint: keeps presence & doc updates sub-second even behind SSE-buffering proxies.
  r.get("/api/pages/:id/state", (req, res) => {
    const found = repo.getPage(db, req.params.id);
    if (!found) return notFound(res, "Page");
    const clientId = typeof req.query?.clientId === "string" ? req.query.clientId : undefined;
    const device = typeof req.query?.device === "string" ? req.query.device : "laptop";
    const presence = syncHub
      ? (clientId ? syncHub.touchPeer(found.page.id, { clientId, device }) : syncHub.presence(found.page.id))
      : { deviceCount: 0, ipadCount: 0, devices: [] };
    const sinceRev = req.query?.sinceRev !== undefined ? Number(req.query.sinceRev) : NaN;
    const changed = !Number.isFinite(sinceRev) || found.page.rev !== sinceRev;
    res.setHeader("Cache-Control", "no-store");
    res.json({
      rev: found.page.rev,
      title: found.page.title,
      presence,
      changed,
      ...(changed ? { doc: found.page.doc } : {})
    });
  });

  // Issues an ephemeral single-page companion pairing token + QR URLs for iPad handoff.
  r.post("/api/pages/:id/companion-token", (req, res) => {
    const found = repo.getPage(db, req.params.id);
    if (!found) return notFound(res, "Page");
    if (!companion) return bad(res, "Companion pairing is not enabled.", 503);
    const issued = companion.issue({ pageId: found.page.id, courseId: found.page.courseId });
    const urls = resolveCompanionUrls(req, env);
    const presence = syncHub ? syncHub.presence(found.page.id) : { deviceCount: 0, ipadCount: 0, devices: [] };
    res.json({
      token: issued.token,
      pageId: issued.pageId,
      courseId: issued.courseId,
      expiresAt: issued.expiresAt,
      urls,
      presence
    });
  });

  // Revokes all active companion tokens for this page and notifies connected companion listeners.
  r.delete("/api/pages/:id/companion-token", (req, res) => {
    const found = repo.getPage(db, req.params.id);
    if (!found) return notFound(res, "Page");
    const revoked = companion ? companion.revokeForPage(found.page.id) : 0;
    if (syncHub) syncHub.broadcast(found.page.id, "revoked", { pageId: found.page.id });
    res.json({ ok: true, revoked });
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
