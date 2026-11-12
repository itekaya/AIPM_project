// Provider and server settings. Model ids that start with PUT_ mark a provider as not configured.
export default {
  providers: {
    // Local model served by Ollama (OpenAI-compatible API), for testing without a hosted API.
    // Needs a dummy key line in .env (LOCAL_API_KEY_1=ollama); Ollama ignores the value.
    local: {
      label: "Local",
      endpoint: "http://127.0.0.1:11434/v1/chat/completions",
      model: "gemma3:12b",        // accepts text and images
      defaultRateLimitCooldownSeconds: 10,
      extraHeaders: {},
      extraBody: {}
    },
    openrouter: {
      label: "OpenRouter",
      endpoint: "https://openrouter.ai/api/v1/chat/completions",
      model: "google/gemma-4-31b-it:free",   // free chat model that accepts images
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
  rateLimitErrorPatterns: ["PUT_QUOTA_ERROR_TEXT_HERE"],  // extra text to treat as quota errors besides HTTP 429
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
  maxTokens: 3500,                // drawings are SVG text, so replies can be long
  requestTimeoutSeconds: 90
};
