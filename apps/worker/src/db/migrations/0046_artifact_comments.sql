-- 0046: comments on an artifact
-- (docs/plan/Q-artifact-comments-and-data.md, phase 2).
--
-- `seq` gives the order and is what "new to me" compares with, so it must never
-- be handed out twice: AUTOINCREMENT, because comments can be deleted. A comment
-- without a parent starts a thread; replies go one level deep. `body` is emptied
-- when a comment is deleted but its thread stays.

CREATE TABLE artifact_comments (
  seq         INTEGER PRIMARY KEY AUTOINCREMENT,
  id          TEXT NOT NULL UNIQUE,
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  parent_id   TEXT REFERENCES artifact_comments(id) ON DELETE CASCADE,
  revision_id TEXT REFERENCES artifact_revisions(id) ON DELETE SET NULL,
  author_id   TEXT REFERENCES users(id) ON DELETE SET NULL,
  via         TEXT NOT NULL CHECK (via IN ('app', 'agent')),
  body        TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  edited_at   INTEGER,
  deleted_at  INTEGER,
  resolved_at INTEGER,
  resolved_by TEXT REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX idx_artifact_comments_artifact ON artifact_comments(artifact_id, seq);
CREATE INDEX idx_artifact_comments_parent ON artifact_comments(parent_id);
CREATE INDEX idx_artifact_comments_revision ON artifact_comments(revision_id);
CREATE INDEX idx_artifact_comments_author ON artifact_comments(author_id);

-- The highest `seq` a person has seen on an artifact.
CREATE TABLE artifact_comment_reads (
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_seq    INTEGER NOT NULL,
  PRIMARY KEY (artifact_id, user_id)
);
CREATE INDEX idx_artifact_comment_reads_user ON artifact_comment_reads(user_id);
