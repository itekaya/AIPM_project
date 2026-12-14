// Provider and server settings. Model ids that start with PUT_ mark a provider as not configured.
export default {
  providers: {
    gemini: {
      label: "Gemini",
      endpoint: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      model: process.env.GEMINI_MODEL || "gemini-3.5-flash",
      maxImages: 8,
      defaultRateLimitCooldownSeconds: 60,
      extraHeaders: {},
      extraBody: { reasoning_effort: "none" }
    },
    openrouter: {
      label: "OpenRouter",
      endpoint: "https://openrouter.ai/api/v1/chat/completions",
      model: "inclusionai/ling-3.2-flash:free",   // free chat model that accepts images
      defaultRateLimitCooldownSeconds: 60,
      extraHeaders: {},           // placeholder for any provider-specific headers
      extraBody: {}               // extra request fields sent only to this provider
    },
    groq: {
      label: "Groq",
      endpoint: "https://api.groq.com/openai/v1/chat/completions",
      model: "qwen/qwen3.8-27b",  // accepts text and images (max 3 per request)
      maxImages: 3,
      defaultRateLimitCooldownSeconds: 60,
      extraHeaders: {},
      extraBody: { reasoning_effort: "none" }  // answer directly, without a thinking phase
    },
    ollama: {
      label: "Ollama",
      endpoint: process.env.OLLAMA_ENDPOINT || "http://127.0.0.1:11434/v1/chat/completions",
      model: process.env.OLLAMA_MODEL || "gemma3:12b",  // local multimodal model (text + images)
      maxImages: 3,
      defaultRateLimitCooldownSeconds: 5,
      extraHeaders: {},
      extraBody: {}
    }
  },
  // Which provider/model serves each role, in order of preference. Omit "model" to use the provider's
  // default model above; a candidate may also set "extraBody" and "maxImages". Switching to paid models
  // means setting "model" here, nothing else. A model id starting with PUT_ counts as not configured.
  models: {
    tutor: [{ provider: "gemini" }, { provider: "gemini", model: "gemini-3.5-flash-lite", extraBody: {} }, { provider: "groq" }, { provider: "openrouter" }, { provider: "ollama" }], // student-facing replies; needs image input
    vision_bulk: [{ provider: "gemini" }, { provider: "gemini", model: "gemini-3.5-flash-lite", extraBody: {} }, { provider: "openrouter" }, { provider: "groq" }, { provider: "ollama" }], // reading many slides/pages; fast & reliable
    reasoning: [{ provider: "gemini", model: "gemini-3.5-flash", extraBody: { reasoning_effort: "low" } }, { provider: "gemini", model: "gemini-3.5-flash-lite", extraBody: {} }, { provider: "groq" }, { provider: "openrouter" }, { provider: "ollama" }], // consolidation, exam generation/grading; strong reasoning
    fast: [{ provider: "gemini" }, { provider: "gemini", model: "gemini-3.5-flash-lite", extraBody: {} }, { provider: "groq" }, { provider: "openrouter" }, { provider: "ollama" }], // classification and quick judgements; low latency
    embed: []                                                                                                                                // optional search embeddings, e.g. [{ provider: "openrouter", model: "PUT_EMBEDDING_MODEL" }]
  },
  // Route one prompt to another role (and so to other models) without code changes, for example the three
  // independent exam solves to a cheaper model: promptRoles: { exam_solve: "fast" }. The prompt ids are in prompts/README.md.
  promptRoles: {},
  // Optional prices in USD per million tokens, used by the legacy Usage view. Keys are "<provider>/<model>" or "<model>".
  pricing: {},
  // CHF per million tokens for live telemetry cost estimates (estimated_cost_chf).
  // Free-tier models are 0; paid models reflect published rates converted at ~0.88 CHF/USD.
  usdToChf: 0.88,
  pricingChfPer1M: {
    "gemini/gemini-3.5-flash": { input: 1.32, output: 7.92 },
    "gemini-3.5-flash": { input: 1.32, output: 7.92 },
    "gemini/gemini-3.5-flash-lite": { input: 0.22, output: 1.32 },
    "gemini-3.5-flash-lite": { input: 0.22, output: 1.32 },
    "gemini/gemini-2.5-flash": { input: 0.26, output: 2.20 },
    "gemini-2.5-flash": { input: 0.26, output: 2.20 },
    "gemini/gemini-2.5-pro": { input: 1.15, output: 9.00 },
    "gemini-2.5-pro": { input: 1.15, output: 9.00 },
    "groq/qwen/qwen3.8-27b": { input: 0.26, output: 0.52 },
    "qwen/qwen3.8-27b": { input: 0.26, output: 0.52 },
    "groq/meta-llama/llama-4-scout-17b-16e-instruct": { input: 0.10, output: 0.30 },
    "openrouter/inclusionai/ling-3.2-flash:free": { input: 0, output: 0 },
    "inclusionai/ling-3.2-flash:free": { input: 0, output: 0 },
    "ollama/gemma3:12b": { input: 0, output: 0 },
    "gemma3:12b": { input: 0, output: 0 },
    "openai/gpt-4o-mini": { input: 0.13, output: 0.53 },
    "google/gemini-2.5-flash": { input: 0.26, output: 2.20 },
    "anthropic/claude-3.5-haiku": { input: 0.70, output: 3.50 }
  },
  // Crossover MVP v2 safety & pedagogy flags:
  // - enableFreehandDiagram: hard kill-switch for broken LLM freehand coordinate drawings (default false).
  // - disableFreeFallback: prevents OpenRouter ":free" data-logging endpoints from firing in FADP pilots (default true).
  enableFreehandDiagram: process.env.ENABLE_FREEHAND_LLM_DIAGRAM === "true",
  disableFreeFallback: process.env.DISABLE_FREE_FALLBACK !== "false",
  maxHints: 3,
  modeDefault: "laptop",
  exams: { solves: 3, maxRegenerations: 2, duplicateJaccard: 0.6, duplicateCosine: 0.92 },   // mock exam generation and checking
  tutor: { contextChars: 9000, maxSources: 8 },   // course excerpts given to the tutor per message
  cards: { newPerDay: 20, retention: 0.9, maxIntervalDays: 365, perTopic: 8 },   // flashcards: new cards per day, FSRS target retention, cards per topic
  jobs: { concurrency: 2, maxAttempts: 3 },   // background jobs: tasks in flight at once, attempts per task
  // Course file ingestion (Phase 2A). batchPages = pages per vision request (capped by the model's maxImages);
  // pages with a good text layer and no figures skip the vision model when textOnlyFastPath is on.
  ingest: { batchPages: 4, textOnlyFastPath: true, textOnlyMinChars: 200, figurePathOps: 40, renderChunk: 20, maxUploadMb: 300, libreOfficePath: "" },
  rateLimitErrorPatterns: ["PUT_QUOTA_ERROR_TEXT_HERE"],  // extra text to treat as quota errors besides HTTP 429
  dataDir: "data",                // database and uploaded files (relative to the project folder)
  openBrowserOnStart: false,
  port: 3000,
  host: "127.0.0.1",              // listen on this machine only

  // Limits per visitor (IP address) within a time window. 0 turns a limit off.
  rateLimit: {
    windowSeconds: 600,
    tutorPerWindow: 60,           // tutor messages per visitor per window
    accessAttemptsPerWindow: 10   // access code attempts per visitor per window
  },

  // Hard global daily circuit breaker across ALL non-cached LLM endpoints and background jobs.
  // Persisted in SQLite llm_calls (survives restarts). Overridable via DAILY_BUDGET_CHF / DAILY_MAX_LLM_REQUESTS.
  budget: {
    dailyMaxChf: 3.0,             // Hard daily spend cap in CHF (UTC day); 0 disables
    dailyMaxRequests: 250,        // Hard cap on non-cached provider calls per UTC day; 0 disables
    maxInFlight: 8,               // Max simultaneous live provider calls across all visitors; 0 disables
    inFlightReserveChf: 0.02      // Conservative CHF reserved per in-flight call so parallel bursts cannot overshoot
  },

  // Request settings shared by all providers.
  temperature: 0.4,
  maxTokens: process.env.ENABLE_FREEHAND_LLM_DIAGRAM === "true" ? 3000 : 1200,
  requestTimeoutSeconds: Number(process.env.REQUEST_TIMEOUT_SECONDS) || 90
};
