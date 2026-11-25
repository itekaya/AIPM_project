// Provider and server settings. Model ids that start with PUT_ mark a provider as not configured.
export default {
  providers: {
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
      defaultRateLimitCooldownSeconds: 60,
      extraHeaders: {},
      extraBody: { reasoning_effort: "none" }  // answer directly, without a thinking phase
    }
  },
  // Which provider/model serves each role, in order of preference. Omit "model" to use the provider's
  // default model above; a candidate may also set "extraBody" and "maxImages". Switching to paid models
  // means setting "model" here, nothing else. A model id starting with PUT_ counts as not configured.
  models: {
    tutor: [{ provider: "groq" }, { provider: "openrouter" }],         // student-facing replies; needs image input
    vision_bulk: [{ provider: "openrouter" }, { provider: "groq" }],   // reading many slides/pages; needs image input, cheap
    reasoning: [{ provider: "openrouter" }, { provider: "groq" }],     // consolidation, exam generation/grading; needs long context and strong reasoning
    fast: [{ provider: "groq" }, { provider: "openrouter" }],          // classification and quick judgements; text only, low latency
    embed: []                                                          // optional search embeddings, e.g. [{ provider: "openrouter", model: "PUT_EMBEDDING_MODEL" }]
  },
  // Route one prompt to another role (and so to other models) without code changes, for example the three
  // independent exam solves to a cheaper model: promptRoles: { exam_solve: "fast" }. The prompt ids are in prompts/README.md.
  promptRoles: {},
  // Optional prices in USD per million tokens, used only for the Usage view. Keys are "<provider>/<model>" or just the model id;
  // free models can be left out (their cost is shown as free/unknown). Example:
  // pricing: { "groq/qwen/qwen3.8-27b": { inputPerMillion: 0.3, outputPerMillion: 0.6 } }
  pricing: {},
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

  // Request settings shared by all providers.
  temperature: 0.4,
  maxTokens: 3000,                // room for a reply plus a detailed, colored diagram
  requestTimeoutSeconds: 90
};
