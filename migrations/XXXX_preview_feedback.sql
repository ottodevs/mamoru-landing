-- otto/mamoru-astro#66: reviewer feedback pinned to a staged preview. Reference copy only, same convention
-- as 0004_experiments.sql and XXXX_lab_bench.sql in this directory: the canonical file to apply lives at
-- migrations/d1/XXXX_preview_feedback.sql in ottodevs/mamoru, which owns D1 `mamoru`. Additive: a new table,
-- nothing existing is touched. Apply it BEFORE the Worker that writes it is deployed. Without the table the
-- /ops/feedback endpoints answer 503; nothing else in the console is affected.
--
-- rect_json     {x,y,w,h} in document coordinates (px) at capture time.
-- viewport_json {w,h,dpr,scrollY} at capture time.
-- author        the server session's address, never a client field.
-- status        open | resolved | ticketed; ticket_ref is a free-form reference (e.g. otto/mamoru-astro#70).
CREATE TABLE IF NOT EXISTS preview_feedback (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  author TEXT NOT NULL,
  alias TEXT NOT NULL,
  sha TEXT NOT NULL,
  path TEXT NOT NULL,
  selector TEXT NOT NULL,
  snippet TEXT NOT NULL,
  rect_json TEXT NOT NULL,
  viewport_json TEXT NOT NULL,
  category TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  ticket_ref TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS preview_feedback_by_page ON preview_feedback (alias, path, created_at);
CREATE INDEX IF NOT EXISTS preview_feedback_by_status ON preview_feedback (status, created_at);
