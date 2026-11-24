// Ordered, append-only list of schema migrations. Never edit one that has shipped; add a new one.
export const MIGRATIONS = [
  {
    id: 1,
    phase: "1",
    sql: `
CREATE TABLE courses (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, language TEXT NOT NULL DEFAULT 'auto',
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE notebooks (
  id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  title TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE pages (
  id TEXT PRIMARY KEY, notebook_id TEXT NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL DEFAULT 0,
  kind TEXT NOT NULL DEFAULT 'free',
  mode TEXT NOT NULL DEFAULT 'ask',
  doc TEXT NOT NULL DEFAULT '{"v":1,"strokes":[],"images":[],"items":[]}',
  rev INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX pages_notebook ON pages(notebook_id, position);
CREATE INDEX notebooks_course ON notebooks(course_id, position);
CREATE TABLE blobs (sha TEXT PRIMARY KEY, ext TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, created_at INTEGER NOT NULL);
`
  },
  {
    id: 2,
    phase: "1B",
    sql: `
CREATE TABLE llm_cache (key TEXT PRIMARY KEY, prompt_id TEXT NOT NULL, prompt_version INTEGER NOT NULL,
  value TEXT NOT NULL, model TEXT, created_at INTEGER NOT NULL);
CREATE TABLE llm_calls (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, feature TEXT NOT NULL,
  prompt_id TEXT, prompt_version INTEGER, role TEXT, model TEXT, key_label TEXT,
  prompt_tokens INTEGER NOT NULL DEFAULT 0, completion_tokens INTEGER NOT NULL DEFAULT 0,
  ms INTEGER NOT NULL DEFAULT 0, cached INTEGER NOT NULL DEFAULT 0, ok INTEGER NOT NULL DEFAULT 1,
  error TEXT, course_id TEXT);
CREATE INDEX llm_calls_feature ON llm_calls(feature, at);
CREATE TABLE jobs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, course_id TEXT, status TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}', result TEXT, error TEXT,
  done INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL DEFAULT 0,
  stage TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE tasks (id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  key TEXT NOT NULL, stage TEXT NOT NULL DEFAULT '', status TEXT NOT NULL,
  input TEXT NOT NULL DEFAULT '{}', result TEXT, error TEXT, attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(job_id, key));
CREATE INDEX tasks_job ON tasks(job_id, status);
`
  }
];
