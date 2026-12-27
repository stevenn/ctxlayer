-- 0056: public links to an artifact (docs/plan/P-artifacts.md, "Public links").
--
-- A table of its own, not a third value of artifacts.visibility: changing that CHECK
-- would mean rebuilding `artifacts`, which seven tables reference with a cascade
-- (G-conventions.md §G1).
--
-- What a visitor gets is copied or pointed at here, never read from the artifact:
-- its current version and title change with every publish, by anyone who may edit.

CREATE TABLE artifact_public_links (
  -- Random, and in the address. Never the artifact's id. A removed link never returns.
  id          TEXT PRIMARY KEY,
  artifact_id TEXT NOT NULL UNIQUE REFERENCES artifacts(id) ON DELETE CASCADE,
  revision_id TEXT NOT NULL REFERENCES artifact_revisions(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  created_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
