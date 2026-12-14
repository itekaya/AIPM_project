// HTTP server: serves the canvas UI, the tutor endpoint, the key status endpoint, and the course/page storage API.
import express from "express";
import { existsSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import defaultConfig from "./config.js";
import { KeyPool } from "./keyPool.js";
import { runTurn, checkTurnInput } from "./tutor.js";
import { createLlm, pruneCache } from "./lib/llm.js";
import { JobRunner } from "./lib/jobs.js";
import { openStorage, openTestStorage } from "./lib/storage.js";
import { coursesRouter } from "./routes/courses.js";
import { blobsRouter } from "./routes/blobs.js";
import { jobsRouter } from "./routes/jobs.js";
import { documentsRouter } from "./routes/documents.js";
import { createIngestHandler } from "./lib/ingest/extract.js";
import { createPairHandler } from "./lib/ingest/exercises.js";
import { createConsolidateHandler } from "./lib/knowledge/consolidate.js";
import { knowledgeRouter } from "./routes/knowledge.js";
import { slidesRouter } from "./routes/slides.js";
import { examsRouter } from "./routes/exams.js";
import { createExamHandler } from "./lib/exams/job.js";
import { createGradeHandler } from "./lib/exams/grade.js";
import { explainRouter } from "./routes/explain.js";
import { reviewRouter } from "./routes/review.js";
import { usageRouter } from "./routes/usage.js";
import { telemetryRouter } from "./routes/telemetry.js";
import { diagramsRouter } from "./routes/diagrams.js";
import { moodleRouter } from "./routes/moodle.js";
import { studyPlanRouter } from "./routes/studyPlan.js";
import { cardsRouter } from "./routes/cards.js";
import { debugRouter } from "./routes/debug.js";
import { problemsRouter } from "./routes/problems.js";
import { activityRouter } from "./routes/activity.js";
import { getKillSwitch, killSwitchBlock, courseIdOfPage } from "./lib/telemetry.js";
import { createDebugLog } from "./lib/debugLog.js";
import { createTerminalLogger, bannerLines, colorEnabled, notice } from "./lib/pretty.js";
import { createCardsHandler } from "./lib/cardsJob.js";
import { createCompanionManager } from "./lib/companion.js";
import { createSyncHub } from "./lib/syncHub.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

// Minimal .env parser: KEY=value per line, # comments, optional quotes.
export function parseEnv(text) {
  const out = {};
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const name = line.slice(0, eq).trim().replace(/^export\s+/, "");
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[name] = value;
  }
  return out;
}

export function loadEnvFile(file = path.join(ROOT, ".env")) {
  if (!existsSync(file)) return { found: false, values: {} };
  return { found: true, values: parseEnv(readFileSync(file, "utf8")) };
}

// Keys and settings can also come from the process environment, which is how hosts such as
// Render pass them. Only these names are read; values in .env take precedence.
const ENV_NAME = /^([A-Z0-9]+_API_KEY_\d+|PROVIDER_ORDER|ACCESS_CODE|ENABLE_FREEHAND_LLM_DIAGRAM|DISABLE_FREE_FALLBACK|EVAL_BYPASS_RATE_LIMIT|DAILY_BUDGET_CHF|DAILY_MAX_LLM_REQUESTS|MAX_IN_FLIGHT_LLM|GEMINI_MODEL|OLLAMA_MODEL|OLLAMA_ENDPOINT|REQUEST_TIMEOUT_SECONDS|BIND_ALL|HOST|PUBLIC_URL|LANGSMITH_API_KEY|LANGSMITH_ENDPOINT|LANGSMITH_PROJECT|LANGSMITH_WORKSPACE_ID|LANGSMITH_TRACING)$/;

function isCompanionAllowed(method, fullPath, pageId) {
  const m = String(method || "").toUpperCase();
  if (fullPath === "/api/blobs") return m === "POST";
  if (/^\/files\/[0-9a-f]{64}$/.test(fullPath)) return m === "GET";
  const match = /^\/api\/pages\/([^/]+)(\/stream|\/sync|\/state)?$/.exec(fullPath);
  if (!match) return false;
  let targetId;
  try {
    targetId = decodeURIComponent(match[1]);
  } catch {
    return false;
  }
  if (targetId !== pageId) return false;
  const suffix = match[2] || "";
  if (!suffix) return m === "GET" || m === "PUT" || m === "PATCH";
  if (suffix === "/stream" || suffix === "/state") return m === "GET";
  if (suffix === "/sync") return m === "POST";
  return false;
}

function isLocalIp(ip) {
  const s = String(ip || "");
  return s === "127.0.0.1" || s === "::1" || s === "::ffff:127.0.0.1";
}

export function envFromProcess(processEnv = process.env) {
  const out = {};
  for (const [name, value] of Object.entries(processEnv || {})) {
    if (ENV_NAME.test(name) && typeof value === "string" && value.trim() !== "") out[name] = value.trim();
  }
  return out;
}

function sameCode(given, expected) {
  const a = Buffer.from(String(given));
  const b = Buffer.from(String(expected));
  return a.length === b.length && timingSafeEqual(a, b);
}

// Fixed-window request counter per client IP. max = 0 turns it off.
export function rateLimiter({ max = 0, windowSeconds = 600, message, now = () => Date.now() } = {}) {
  const hits = new Map();
  return (req, res, next) => {
    if (!max) return next();
    const t = now();
    const ip = req.ip || "unknown";
    let h = hits.get(ip);
    if (!h || t >= h.resetAt) {
      h = { count: 0, resetAt: t + windowSeconds * 1000 };
      hits.set(ip, h);
    }
    h.count++;
    if (hits.size > 10000) {
      for (const [k, v] of hits) if (t >= v.resetAt) hits.delete(k);
    }
    if (h.count <= max) return next();
    const waitSeconds = Math.max(1, Math.ceil((h.resetAt - t) / 1000));
    res.set("Retry-After", String(waitSeconds));
    res.status(429).json({ error: `${message} Wait about ${Math.ceil(waitSeconds / 60)} min, then try again.`, meta: null });
  };
}

export function createApp({ config = defaultConfig, env = {}, envFileFound = true, fetchImpl, now, logger = console, trustProxy = false, storage, ingestDeps = {}, companion: companionOpt = null, syncHub: syncHubOpt = null } = {}) {
  // Tests omit storage and get a throwaway data folder; main() passes the real one.
  storage = storage || openTestStorage();
  // Resolve feature flags cleanly without mutating the caller's config object.
  const enableFreehandDiagram = env.ENABLE_FREEHAND_LLM_DIAGRAM !== undefined
    ? String(env.ENABLE_FREEHAND_LLM_DIAGRAM).toLowerCase() === "true"
    : config.enableFreehandDiagram === true;
  const disableFreeFallback = env.DISABLE_FREE_FALLBACK !== undefined
    ? String(env.DISABLE_FREE_FALLBACK).toLowerCase() !== "false"
    : Boolean(config.disableFreeFallback);
  const evalBypassRateLimit = String(env.EVAL_BYPASS_RATE_LIMIT ?? process.env.EVAL_BYPASS_RATE_LIMIT ?? "") === "1"
    || String(env.EVAL_BYPASS_RATE_LIMIT ?? process.env.EVAL_BYPASS_RATE_LIMIT ?? "").toLowerCase() === "true";
  const providersCopy = { ...(config.providers || {}) };
  if (providersCopy.gemini && env.GEMINI_MODEL) {
    providersCopy.gemini = { ...providersCopy.gemini, model: env.GEMINI_MODEL };
  }
  if (providersCopy.ollama && (env.OLLAMA_MODEL || env.OLLAMA_ENDPOINT)) {
    providersCopy.ollama = {
      ...providersCopy.ollama,
      ...(env.OLLAMA_MODEL ? { model: env.OLLAMA_MODEL } : {}),
      ...(env.OLLAMA_ENDPOINT ? { endpoint: env.OLLAMA_ENDPOINT } : {})
    };
  }
  const ollamaRequested = String(env.PROVIDER_ORDER || "").toLowerCase().split(",").map((s) => s.trim()).includes("ollama")
    || Object.keys(env || {}).some((k) => /^OLLAMA_API_KEY_\d+$/.test(k));
  const rawTimeout = Number(env.REQUEST_TIMEOUT_SECONDS ?? process.env.REQUEST_TIMEOUT_SECONDS);
  const requestTimeoutSeconds = Number.isFinite(rawTimeout) && rawTimeout > 0
    ? rawTimeout
    : ollamaRequested
      ? Math.max(Number(config.requestTimeoutSeconds) || 90, 120)
      : (config.requestTimeoutSeconds || 90);
  const rawDailyChf = env.DAILY_BUDGET_CHF ?? process.env.DAILY_BUDGET_CHF;
  const rawDailyReqs = env.DAILY_MAX_LLM_REQUESTS ?? process.env.DAILY_MAX_LLM_REQUESTS;
  const rawMaxInFlight = env.MAX_IN_FLIGHT_LLM ?? process.env.MAX_IN_FLIGHT_LLM;
  const parseNonNeg = (raw, fallback) => {
    if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  const baseBudget = config.budget || {};
  const budget = {
    dailyMaxChf: parseNonNeg(rawDailyChf, baseBudget.dailyMaxChf ?? 3.0),
    dailyMaxRequests: Math.floor(parseNonNeg(rawDailyReqs, baseBudget.dailyMaxRequests ?? 250)),
    maxInFlight: Math.floor(parseNonNeg(rawMaxInFlight, baseBudget.maxInFlight ?? 8)),
    inFlightReserveChf: parseNonNeg(baseBudget.inFlightReserveChf, 0.02)
  };
  config = { ...config, providers: providersCopy, enableFreehandDiagram, disableFreeFallback, requestTimeoutSeconds, budget };

  // Everything logged below is kept in a ring buffer for the Debug tab (and still printed).
  // The default logger (console) becomes the formatted terminal logger; tests pass their own.
  const debug = createDebugLog({ base: logger === console ? createTerminalLogger() : logger });
  logger = debug.logger;
  const pool = new KeyPool({ env, config, envFileFound, fetchImpl, now, logger });
  const llm = createLlm({ pool, storage, logger, now: now || (() => Date.now()), config });
  const runner = new JobRunner({ storage, llm, pool, logger, concurrency: config.jobs?.concurrency, maxAttempts: config.jobs?.maxAttempts, now });
  runner.register("ingest_document", createIngestHandler({ config, getRunner: () => runner, ...ingestDeps }));
  runner.register("pair_exercises", createPairHandler({ getRunner: () => runner }));
  runner.register("consolidate_course", createConsolidateHandler());
  runner.register("exam_generate", createExamHandler({ config }));
  runner.register("exam_grade", createGradeHandler({ maxAttempts: config.jobs?.maxAttempts }));
  runner.register("cards_generate", createCardsHandler({ config }));
  const app = express();
  app.disable("x-powered-by");
  // Behind a host's proxy (Render), the client IP comes from X-Forwarded-For.
  if (trustProxy) app.set("trust proxy", 1);

  // Optional access code + single-page companion pairing token auth.
  const companion = companionOpt || createCompanionManager({ now: now || (() => Date.now()) });
  const syncHub = syncHubOpt || createSyncHub();
  const accessCode = String(env.ACCESS_CODE || "").trim();
  const limits = config.rateLimit || {};
  const windowSeconds = limits.windowSeconds || 600;
  const requireCode = (req, res, next) => {
    const fullPath = `${req.baseUrl || ""}${req.path || ""}`.replace(/\/+$/, "") || "/";
    // 1. Valid master access code grants full access.
    if (accessCode && sameCode(req.get("x-access-code") || "", accessCode)) return next();
    // Allow EventSource SSE streams to pass ?accessCode= when headers cannot be set by browsers.
    if (accessCode && req.method === "GET" && /^\/api\/pages\/[^/]+\/stream$/.test(fullPath)) {
      const qCode = typeof req.query?.accessCode === "string" ? req.query.accessCode : "";
      if (qCode && sameCode(qCode, accessCode)) return next();
    }
    // 2. Companion token (X-Companion-Token or ?companion=...) strictly scoped to its single pageId (+ blob uploads).
    const compToken = req.get("x-companion-token") || (typeof req.query?.companion === "string" ? req.query.companion : "");
    if (compToken) {
      const session = companion.verify(compToken);
      if (session && isCompanionAllowed(req.method, fullPath, session.pageId)) {
        req.companion = session;
        return next();
      }
      return res.status(401).json({
        error: session ? "This companion session is restricted to one page only." : "This companion link is invalid or expired.",
        code: "companion_token",
        meta: null
      });
    }
    // 3. Open when ACCESS_CODE is unset.
    if (!accessCode) return next();
    res.status(401).json({ error: "Enter the access code to use the tutor.", code: "access_code", meta: null });
  };
  const limitAccessAttempts = rateLimiter({ max: limits.accessAttemptsPerWindow, windowSeconds, message: "Too many access code attempts.", now });
  const baseLimitTutor = rateLimiter({ max: limits.tutorPerWindow, windowSeconds, message: "Too many messages from this device.", now });
  const isInternalLocal = (req) => req.get("x-internal-run") === "1" && isLocalIp(req.ip);
  const limitTutor = (req, res, next) => {
    if (evalBypassRateLimit || isInternalLocal(req)) return next();
    return baseLimitTutor(req, res, next);
  };

  // One line per API request for the Debug tab (not the Debug tab's own polling).
  app.use("/api", (req, res, next) => {
    if (req.originalUrl.startsWith("/api/debug") || req.originalUrl.startsWith("/api/activity")) return next();
    const started = Date.now();
    res.on("finish", () => {
      const line = `[http] ${req.method} ${req.originalUrl.split("?")[0]} -> ${res.statusCode} (${Date.now() - started} ms)`;
      if (res.statusCode >= 400) logger.error(line);
      else logger.log(line);
    });
    next();
  });

  app.get("/api/access", (req, res) => {
    res.json({ required: Boolean(accessCode) });
  });

  // Public runtime flags (zero secrets) for frontend mode defaults, diagram kill-switch and hint badge UI.
  app.get("/api/config", (req, res) => {
    const tutorCandidates = pool.roles?.tutor || [];
    const primaryTutor = tutorCandidates.find((c) => pool.keysOf(c.provider).length > 0) || tutorCandidates[0];
    const b = llm.budgetStatus();
    res.json({
      enableFreehandDiagram: config.enableFreehandDiagram === true,
      disableFreeFallback: Boolean(config.disableFreeFallback),
      maxHints: config.maxHints ?? 3,
      modelLabel: primaryTutor?.label || "Unconfigured",
      modeDefault: config.modeDefault || "laptop",
      killSwitch: getKillSwitch(storage),
      budget: {
        tripped: b.tripped,
        reason: b.reason,
        dailyMaxChf: b.dailyMaxChf,
        dailyMaxRequests: b.dailyMaxRequests,
        resetAtIso: b.resetAtIso
      }
    });
  });

  app.get("/api/budget", requireCode, (req, res) => {
    res.json(llm.budgetStatus());
  });

  app.post("/api/access", limitAccessAttempts, express.json({ limit: "10kb" }), (req, res) => {
    const comp = typeof req.body?.companion === "string" ? req.body.companion.trim() : "";
    if (comp) {
      const session = companion.verify(comp);
      if (session) return res.json({ ok: true, mode: "companion", pageId: session.pageId, courseId: session.courseId });
      return res.status(401).json({ error: "This companion link is invalid or expired.", code: "companion_token" });
    }
    if (!accessCode || sameCode(req.body?.code ?? "", accessCode)) return res.json({ ok: true });
    res.status(401).json({ error: "This access code is not correct.", code: "access_code" });
  });

  app.get("/api/keys/status", requireCode, (req, res) => {
    res.json(pool.status());
  });

  app.post("/api/tutor", requireCode, limitTutor, express.json({ limit: "20mb" }), async (req, res) => {
    const blocked = killSwitchBlock(storage, courseIdOfPage(storage.db, req.body?.pageId));
    if (blocked) return res.status(503).json(blocked);

    const problem = checkTurnInput(req.body);
    if (problem) return res.status(400).json({ error: problem, meta: null });

    const internalRun = isInternalLocal(req);
    const requestedVariant = internalRun && req.body?.promptVariant === "v1" ? "v1" : "v2";
    const defaultMaxTokens = requestedVariant === "v1" || config.enableFreehandDiagram
      ? Math.max(config.maxTokens || 0, 3000)
      : Math.min(config.maxTokens || 1200, 1200);
    const started = Date.now();
    try {
      const { result, meta } = await runTurn({ llm, storage, pool, logger, config }, req.body, {
        temperature: config.temperature,
        maxTokens: defaultMaxTokens,
        promptVariant: requestedVariant,
        isInternal: internalRun
      });
      const tokens = meta.usage ? `, ${meta.usage.totalTokens} tokens (${meta.usage.promptTokens} in, ${meta.usage.completionTokens} out)` : "";
      logger.log(`[tutor] ${meta.keyLabel} (${meta.model}), ${((Date.now() - started) / 1000).toFixed(1)} s${tokens}`);
      res.json({
        result,
        meta,
        callId: meta.callId ?? null,
        turnId: meta.turnId ?? null,
        hintLevel: result.hintLevel,
        maxHints: result.maxHints,
        turnStage: result.turnStage,
        detectedLanguage: meta.detectedLanguage ?? null,
        model: meta.model ?? null,
        latencyMs: meta.latencyMs ?? (Date.now() - started),
        ttftMs: meta.ttftMs ?? null,
        estimatedCostChf: meta.estimatedCostChf ?? null
      });
    } catch (err) {
      const status = err.status || 500;
      const message = err.status ? err.message : "The server failed while handling the request. Check the server log and send again.";
      if (err?.meta?.retryAfterSeconds) res.set("Retry-After", String(err.meta.retryAfterSeconds));
      if (!err.status) logger.error("[tutor] unexpected error:", err);
      else logger.log(`[tutor] ${message}`);
      res.status(status).json({ error: message, code: err.code || null, meta: err.meta || null });
    }
  });

  // Guard heavy async job-enqueue endpoints (PDF upload, exam generation, card generation) before writing files/jobs when daily cap is tripped.
  const rejectWhenDailyBudgetTripped = (req, res, next) => {
    if (req.method !== "POST") return next();
    const b = llm.budgetStatus();
    if (!b.tripped || b.reason === "concurrency_cap") return next();
    res.set("Retry-After", String(b.resetInSeconds));
    const detail = b.reason === "daily_spend_cap"
      ? `Daily AI spend cap reached (CHF ${b.spendChf.toFixed(2)} / CHF ${b.dailyMaxChf.toFixed(2)}).`
      : `Daily AI request cap reached (${b.requests} / ${b.dailyMaxRequests} calls).`;
    return res.status(429).json({
      error: `${detail} Service resumes automatically at 00:00 UTC.`,
      code: "daily_budget_exceeded",
      meta: { budget: b, retryAfterSeconds: b.resetInSeconds }
    });
  };

  // Storage API: courses, notebooks, pages (behind the access code), blobs and /files.
  app.use(["/api/courses", "/api/notebooks", "/api/pages", "/api/jobs", "/api/documents", "/api/exams", "/api/attempts", "/api/explain", "/api/review", "/api/cards", "/api/train", "/api/usage", "/api/telemetry", "/api/admin", "/api/diagrams", "/api/debug", "/api/activity"], requireCode);
  app.post([
    "/api/courses/:id/documents",
    "/api/documents/:id/retry",
    "/api/courses/:id/exams",
    "/api/courses/:id/exam-profile",
    "/api/attempts/:id/submit",
    "/api/attempts/:id/retry",
    "/api/courses/:id/cards/generate",
    "/api/courses/:id/consolidate"
  ], rejectWhenDailyBudgetTripped);
  app.use(moodleRouter({ storage, requireCode }));
  app.use(diagramsRouter());
  app.use(studyPlanRouter({ storage }));
  app.use(jobsRouter({ runner }));
  app.use(documentsRouter({ storage, runner, config, findSoffice: ingestDeps.convert?.findSoffice }));
  app.use(slidesRouter({ storage }));
  app.use(examsRouter({ storage, runner }));
  app.use(usageRouter({ storage, config }));
  app.use(telemetryRouter({ storage, logger }));
  app.use(debugRouter({ storage, debug, runner }));
  app.use(problemsRouter({ storage }));
  app.use(activityRouter({ storage, runner }));
  app.use(reviewRouter({ storage, llm, pool, logger, config, limit: limitTutor }));
  app.use(cardsRouter({ storage, runner, llm, config }));
  app.use(explainRouter({ storage, llm, pool, logger, config }));
  app.use(knowledgeRouter({ storage, llm, pool, runner, logger }));
  app.use(coursesRouter({ storage, companion, syncHub, env }));
  app.use(blobsRouter({ storage, requireCode }));

  app.use(express.static(path.join(ROOT, "public")));

  // Malformed or oversized JSON bodies.
  app.use((err, req, res, next) => {
    if (err?.type === "entity.too.large") {
      const error = req.path.startsWith("/api/tutor")
        ? "The images are too large to send. Reduce the selection or the amount of ink and send again."
        : /\/documents$/.test(req.path)
          ? `This file is too large. The limit is ${config.ingest?.maxUploadMb || 300} MB.`
          : "The page is too large to save. Remove some images or ink.";
      return res.status(413).json({ error, meta: null });
    }
    if (err?.type === "entity.parse.failed") return res.status(400).json({ error: "Request body is not valid JSON.", meta: null });
    next(err);
  });

  return { app, pool, llm, runner, storage, debug, companion, syncHub };
}

function openBrowser(url) {
  const cmd = process.platform === "win32" ? "cmd" : process.platform === "darwin" ? "open" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
    child.on("error", () => notice("warn", `Could not open a browser. Open ${url} manually.`));
    child.unref();
  } catch {
    notice("warn", `Could not open a browser. Open ${url} manually.`);
  }
}

function main() {
  const { found, values } = loadEnvFile();
  const fromProcess = envFromProcess();
  const env = { ...fromProcess, ...values };
  const keysFromProcess = Object.keys(fromProcess).some((n) => n.includes("_API_KEY_"));
  // Hosts such as Render set PORT; BIND_ALL=1 / HOST=0.0.0.0 also listens on LAN for iPad companion pairing.
  const hosted = Boolean(process.env.PORT);
  const bindAllFlag = String(env.BIND_ALL ?? process.env.BIND_ALL ?? "").toLowerCase();
  const bindAll = hosted || bindAllFlag === "1" || bindAllFlag === "true";
  const port = Number(process.env.PORT) || Number(defaultConfig.port) || 3000;
  const host = env.HOST || process.env.HOST || (bindAll ? "0.0.0.0" : defaultConfig.host || "127.0.0.1");
  const storage = openStorage({ dataDir: path.resolve(ROOT, defaultConfig.dataDir || "data") });
  try {
    const removed = pruneCache(storage);
    if (removed) notice("info", `Removed ${removed} unused cache rows.`);
  } catch (err) {
    notice("error", `Could not prune the cache: ${err.message}`);
  }
  const { app, pool, runner } = createApp({ config: defaultConfig, env, envFileFound: found || keysFromProcess, trustProxy: hosted || Boolean(env.PUBLIC_URL), storage });
  runner.start();
  const url = hosted ? `http://${host}:${port}` : `http://localhost:${port}`;

  const server = app.listen(port, host, () => {
    const lines = bannerLines({ url, dataDir: storage.dataDir, found, keysFromProcess, accessCodeOn: Boolean(env.ACCESS_CODE), status: pool.status(), hosted: hosted || host === "0.0.0.0" }, { color: colorEnabled() });
    console.log(lines.join(String.fromCharCode(10)));
    if (defaultConfig.openBrowserOnStart && !hosted) openBrowser(url);
  });
  server.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      notice("error", `Port ${port} is already in use. Stop the other process or change port in config.js.`);
    } else {
      notice("error", `Server failed to start: ${err.message}`);
    }
    process.exit(1);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
