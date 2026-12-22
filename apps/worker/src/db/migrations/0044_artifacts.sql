-- 0044: hosted artifacts — single-file HTML pages (docs/plan/P-artifacts.md).
--
-- User references are nullable with ON DELETE SET NULL on purpose: deleteUser
-- needs no extra statement, and these tables add no NOT NULL / NO ACTION child
-- of `users` (see G-conventions.md §G1 on parent rebuilds).

CREATE TABLE artifacts (
  id             TEXT PRIMARY KEY,
  slug           TEXT NOT NULL UNIQUE,
  title          TEXT NOT NULL,
  description    TEXT NOT NULL,
  visibility     TEXT NOT NULL DEFAULT 'private'
                 CHECK (visibility IN ('private', 'org')),
  -- The served version. NULL until the first upload lands.
  current_rev_id TEXT,
  -- Vectors in the search index. 0 until search indexing exists.
  chunk_count    INTEGER NOT NULL DEFAULT 0,
  created_by     TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  deleted_at     INTEGER
);
CREATE INDEX idx_artifacts_updated ON artifacts(updated_at DESC)
  WHERE deleted_at IS NULL;

CREATE TABLE artifact_revisions (
  id           TEXT PRIMARY KEY,
  artifact_id  TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  author_id    TEXT REFERENCES users(id) ON DELETE SET NULL,
  byte_size    INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  -- NULL while the R2 write is in flight; such a row is never listed or served.
  stored_at    INTEGER
);
CREATE INDEX idx_artifact_revs ON artifact_revisions(artifact_id, created_at DESC);

CREATE TABLE artifact_tags (
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  tag_kind    TEXT NOT NULL CHECK (tag_kind IN ('team', 'product', 'tag')),
  tag_value   TEXT NOT NULL,
  PRIMARY KEY (artifact_id, tag_kind, tag_value)
);
CREATE INDEX idx_artifact_tags_lookup ON artifact_tags(tag_kind, tag_value);
