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
  },
  {
    id: 3,
    phase: "2A",
    sql: `
CREATE TABLE documents (
  id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  filename TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
  blob_sha TEXT NOT NULL,
  pdf_sha TEXT,
  mime TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'other', type_source TEXT NOT NULL DEFAULT 'auto',
  status TEXT NOT NULL DEFAULT 'queued',
  page_count INTEGER NOT NULL DEFAULT 0, error TEXT, job_id TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX documents_course ON documents(course_id);
CREATE UNIQUE INDEX documents_course_blob ON documents(course_id, blob_sha);
CREATE TABLE doc_pages (
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, page INTEGER NOT NULL,
  image_sha TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,
  text_layer TEXT NOT NULL DEFAULT '', has_images INTEGER NOT NULL DEFAULT 0, path_ops INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (document_id, page));
CREATE TABLE slide_notes (
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, page INTEGER NOT NULL,
  title TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'content',
  text_md TEXT NOT NULL DEFAULT '', figures TEXT NOT NULL DEFAULT '[]', topics TEXT NOT NULL DEFAULT '[]',
  exercise_parts TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL,
  model TEXT, prompt_version INTEGER, created_at INTEGER NOT NULL,
  PRIMARY KEY (document_id, page));
CREATE TABLE exercises (
  id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL,
  label TEXT NOT NULL, label_key TEXT NOT NULL, position INTEGER NOT NULL,
  statement_md TEXT NOT NULL, pages TEXT NOT NULL DEFAULT '[]',
  solution_md TEXT, solution_document_id TEXT, solution_pages TEXT NOT NULL DEFAULT '[]',
  pair_method TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX exercises_course ON exercises(course_id);
`
  },
  {
    id: 4,
    phase: "2B",
    sql: `
CREATE TABLE lecture_notes (
  document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  overview_md TEXT NOT NULL, sections TEXT NOT NULL, key_points TEXT NOT NULL,
  source_hash TEXT NOT NULL, prompt_version TEXT NOT NULL, model TEXT, updated_at INTEGER NOT NULL);
CREATE TABLE course_maps (
  course_id TEXT PRIMARY KEY REFERENCES courses(id) ON DELETE CASCADE,
  map TEXT NOT NULL, version INTEGER NOT NULL, source_hash TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE chunks (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  level TEXT NOT NULL,
  document_id TEXT, page INTEGER, page_to INTEGER, exercise_id TEXT,
  title TEXT NOT NULL DEFAULT '', text TEXT NOT NULL, topic_ids TEXT NOT NULL DEFAULT '[]',
  content_hash TEXT NOT NULL, embedding BLOB, embed_model TEXT, updated_at INTEGER NOT NULL);
CREATE INDEX chunks_course ON chunks(course_id, level);
ALTER TABLE exercises ADD COLUMN knowledge TEXT;
ALTER TABLE exercises ADD COLUMN knowledge_hash TEXT;
ALTER TABLE exercises ADD COLUMN topic_id TEXT;
`
  },
  {
    id: 5,
    phase: "3",
    sql: `
CREATE TABLE turns (
  id TEXT PRIMARY KEY, notebook_id TEXT NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
  page_id TEXT REFERENCES pages(id) ON DELETE SET NULL, mode TEXT NOT NULL DEFAULT 'ask',
  student TEXT NOT NULL, tutor TEXT NOT NULL, had_diagram INTEGER NOT NULL DEFAULT 0,
  sources TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL);
CREATE INDEX turns_notebook ON turns(notebook_id, mode, created_at);
`
  },
  {
    id: 6,
    phase: "4A",
    sql: `
CREATE TABLE exam_profiles (course_id TEXT PRIMARY KEY REFERENCES courses(id) ON DELETE CASCADE,
  profile TEXT NOT NULL, source_hash TEXT NOT NULL, prompt_version INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE exams (id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  title TEXT NOT NULL, preset TEXT NOT NULL, options TEXT NOT NULL, slots TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL,
  job_id TEXT, total_points REAL NOT NULL DEFAULT 0, minutes INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE exam_questions (id TEXT PRIMARY KEY, exam_id TEXT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  position INTEGER NOT NULL, slot TEXT NOT NULL, topic_id TEXT, topic_name TEXT NOT NULL DEFAULT '',
  points REAL NOT NULL, minutes INTEGER NOT NULL, type TEXT NOT NULL, difficulty INTEGER NOT NULL,
  statement_md TEXT NOT NULL, subparts TEXT NOT NULL DEFAULT '[]', solution_md TEXT NOT NULL,
  final_answers TEXT NOT NULL DEFAULT '[]', marking_scheme TEXT NOT NULL DEFAULT '[]',
  verification TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL);
CREATE INDEX exam_questions_exam ON exam_questions(exam_id, position);
`
  },
  {
    id: 7,
    phase: "4B",
    sql: `
CREATE TABLE exam_attempts (id TEXT PRIMARY KEY, exam_id TEXT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE, page_id TEXT REFERENCES pages(id) ON DELETE SET NULL,
  status TEXT NOT NULL,
  timed INTEGER NOT NULL DEFAULT 0, minutes INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL, submitted_at INTEGER, graded_at INTEGER,
  score REAL, max_score REAL, job_id TEXT);
CREATE TABLE attempt_answers (id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL REFERENCES exam_attempts(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL, ink_shas TEXT NOT NULL DEFAULT '[]', reading TEXT, awarded REAL, max_points REAL NOT NULL,
  criteria TEXT NOT NULL DEFAULT '[]', feedback TEXT, mistakes TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending',
  UNIQUE(attempt_id, question_id));
CREATE TABLE topic_mastery (course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE, topic_id TEXT NOT NULL,
  topic_name TEXT NOT NULL, score REAL NOT NULL, evidence INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL,
  PRIMARY KEY (course_id, topic_id));
`
  },
  {
    id: 8,
    phase: "5",
    sql: `
CREATE TABLE explain_sessions (id TEXT PRIMARY KEY, page_id TEXT REFERENCES pages(id) ON DELETE SET NULL,
  notebook_id TEXT NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE, course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  topic_id TEXT, topic_text TEXT NOT NULL, language TEXT NOT NULL DEFAULT 'auto',
  state TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'active',
  summary TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
ALTER TABLE turns ADD COLUMN session_id TEXT;
`
  }  ,
  {
    id: 9,
    phase: "6",
    sql: `
CREATE TABLE cards (id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  topic_id TEXT, topic_name TEXT NOT NULL DEFAULT '', front TEXT NOT NULL, back TEXT NOT NULL,
  kind TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'en', origin TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '{}',
  suspended INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'new',
  stability REAL, difficulty REAL, due_at INTEGER, last_review_at INTEGER,
  reps INTEGER NOT NULL DEFAULT 0, lapses INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX cards_due ON cards(course_id, suspended, due_at);
CREATE TABLE card_reviews (id INTEGER PRIMARY KEY AUTOINCREMENT, card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  at INTEGER NOT NULL, rating INTEGER NOT NULL, elapsed_days REAL NOT NULL, stability REAL NOT NULL, difficulty REAL NOT NULL,
  mode TEXT NOT NULL, answer TEXT);
`
  }
  ,
  {
    id: 10,
    phase: "7",
    sql: `
CREATE TABLE reviews (id TEXT PRIMARY KEY, page_id TEXT REFERENCES pages(id) ON DELETE SET NULL,
  course_id TEXT, input TEXT NOT NULL, result TEXT NOT NULL, created_at INTEGER NOT NULL);
`
  }
  ,
  {
    id: 11,
    phase: "8",
    sql: `
ALTER TABLE llm_cache ADD COLUMN last_used_at INTEGER;
UPDATE llm_cache SET last_used_at = created_at;
`
  },
  {
    id: 12,
    phase: "crossover-v2",
    sql: `
ALTER TABLE llm_calls ADD COLUMN ttft_ms INTEGER;
ALTER TABLE llm_calls ADD COLUMN estimated_cost_chf REAL;
ALTER TABLE llm_calls ADD COLUMN hint_level INTEGER;
ALTER TABLE llm_calls ADD COLUMN turn_stage TEXT;
ALTER TABLE llm_calls ADD COLUMN input_mode TEXT;
ALTER TABLE llm_calls ADD COLUMN flagged INTEGER NOT NULL DEFAULT 0;
ALTER TABLE llm_calls ADD COLUMN flag_reason TEXT;
ALTER TABLE llm_calls ADD COLUMN flag_note TEXT;
ALTER TABLE llm_calls ADD COLUMN is_internal INTEGER NOT NULL DEFAULT 0;
ALTER TABLE turns ADD COLUMN hint_level INTEGER NOT NULL DEFAULT 0;
ALTER TABLE turns ADD COLUMN turn_stage TEXT;
ALTER TABLE turns ADD COLUMN input_mode TEXT;
ALTER TABLE turns ADD COLUMN call_id INTEGER;
`
  },
  {
    id: 13,
    phase: "demo-day-v3",
    sql: `
ALTER TABLE llm_calls ADD COLUMN flag_resolved INTEGER NOT NULL DEFAULT 0;
ALTER TABLE llm_calls ADD COLUMN flag_resolved_at INTEGER;
ALTER TABLE llm_calls ADD COLUMN flagged_at INTEGER;
CREATE TABLE admin_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE moodle_weeks (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  week_num INTEGER NOT NULL,
  title TEXT NOT NULL,
  topics_json TEXT NOT NULL DEFAULT '[]',
  items_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  UNIQUE(course_id, week_num)
);
CREATE INDEX moodle_weeks_course ON moodle_weeks(course_id, week_num);
CREATE TABLE study_plan_items (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  week_num INTEGER NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL,
  est_minutes INTEGER NOT NULL DEFAULT 15,
  priority INTEGER NOT NULL DEFAULT 50,
  completed INTEGER NOT NULL DEFAULT 0,
  action_tab TEXT NOT NULL DEFAULT 'notebooks',
  created_at INTEGER NOT NULL
);
CREATE INDEX study_plan_course ON study_plan_items(course_id, week_num, priority);
`
  }
];
