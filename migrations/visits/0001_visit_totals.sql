-- D1 `mamoru-visits`, owned by this repo and used for nothing else. Applied with
-- `wrangler d1 migrations apply mamoru-visits --remote`.
-- Daily visit totals of the public pages (src/visits.ts). Written only by the mamoru-lol Worker.
--
-- One row per day and per thing counted, never per visit. The kinds are not crossed with each other on purpose: no row
-- describes a visitor.
--   kind   page | source | country | device
--   value  a public path | a host, "direct" or "other" | a country code or "unknown" | phone, tablet or computer
CREATE TABLE IF NOT EXISTS visit_totals (
  day TEXT NOT NULL, site TEXT NOT NULL, kind TEXT NOT NULL, value TEXT NOT NULL, n INTEGER NOT NULL,
  PRIMARY KEY (day, site, kind, value)
) WITHOUT ROWID;
