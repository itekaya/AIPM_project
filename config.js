// Provider and server settings. Model ids that start with PUT_ mark a provider as not configured.
export default {
  providers: {
    openrouter: {
      label: "OpenRouter",
      endpoint: "https://openrouter.ai/api/v1/chat/completions",
      model: "poolside/laguna-xs-2.1:free",   // free chat model that accepts images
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

  // Request settings shared by all providers.
  temperature: 0.4,
  maxTokens: 1500,
  requestTimeoutSeconds: 90
};
