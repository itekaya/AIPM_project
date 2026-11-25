// Shared error wording: a plain "what to do" for the failures people actually hit, and one way to show an error.

// Returns a short suggestion for a provider/server error message, or null when there is nothing useful to add.
export function errorHint(message = "") {
  const m = String(message);
  if (/not reachable|Failed to fetch|NetworkError/i.test(m)) return "Check that the server is still running (npm start) and reload the page.";
  if (/no longer available|HTTP 404/i.test(m)) return "A model set in config.js does not exist any more. Pick a current model for that provider.";
  if (/HTTP 413|too large|too big/i.test(m)) return "The request was too big for the provider. Try a smaller selection or file, or lower ingest.batchPages in config.js.";
  if (/HTTP 429|rate.?limit|quota|keys_unavailable|All your keys/i.test(m)) return "An API key hit its rate limit. Wait a little; the app retries by itself. The Debug button (top right) shows which key is limited.";
  if (/HTTP 40[123]|invalid api key|unauthor/i.test(m)) return "The API key was refused. Check the key in .env and restart.";
  if (/no_keys|No API keys|not_configured|No provider/i.test(m)) return "No API key is configured for this. Add one to .env and restart.";
  if (/HTTP 400/i.test(m)) return "The provider rejected the request. Often a wrong model id, or a model that does not accept images.";
  if (/HTTP 5\d\d|timed out|timeout/i.test(m)) return "The provider had a problem or was too slow. Try again in a moment.";
  if (/not valid JSON|invalid_output|could not be understood/i.test(m)) return "The AI answered in a format the app could not use. Try again; if it keeps happening, see the Debug button.";
  return null;
}

// The message plus its hint, as one string (hint on a second line).
export function explainError(e) {
  const message = e?.message || String(e);
  const hint = errorHint(message);
  return hint ? `${message}\nWhat to do: ${hint}` : message;
}

// Puts an error into a .view-error element and shows it.
export function setError(el, e) {
  el.textContent = explainError(e);
  el.hidden = false;
}
