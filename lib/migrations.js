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
  }
];
