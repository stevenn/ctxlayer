-- 0049: people mentioned in a comment on an artifact
-- (docs/plan/Q-artifact-comments-and-data.md, phase 5).
--
-- `label` is how the text names the person after the `@`: names change, texts do
-- not. `seen_at` is per mention, because one added to an old comment by editing it
-- is new although the comment is not.

CREATE TABLE artifact_comment_mentions (
  comment_id TEXT NOT NULL REFERENCES artifact_comments(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label      TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  seen_at    INTEGER,
  PRIMARY KEY (comment_id, user_id)
);
CREATE INDEX idx_artifact_comment_mentions_user ON artifact_comment_mentions(user_id, seen_at);
