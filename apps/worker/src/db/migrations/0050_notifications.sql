-- 0050: notifications (docs/plan/R-notifications.md).
--
-- One row per person per comment, and one per person for a page that was shared with
-- them. `id` is the order, and what "newer than" compares with: AUTOINCREMENT, so that
-- it is never handed out twice. The row holds no text and no title: who may see it is
-- decided when it is shown.

CREATE TABLE notifications (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('mention', 'reply', 'comment', 'share')),
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  comment_id  TEXT REFERENCES artifact_comments(id) ON DELETE CASCADE,
  actor_id    TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at  INTEGER NOT NULL,
  read_at     INTEGER,
  CHECK ((kind = 'share') = (comment_id IS NULL))
);
CREATE UNIQUE INDEX idx_notifications_comment ON notifications(comment_id, user_id)
  WHERE comment_id IS NOT NULL;
CREATE UNIQUE INDEX idx_notifications_share ON notifications(artifact_id, user_id)
  WHERE comment_id IS NULL;
CREATE INDEX idx_notifications_user ON notifications(user_id, read_at);
CREATE INDEX idx_notifications_artifact ON notifications(artifact_id);
CREATE INDEX idx_notifications_actor ON notifications(actor_id);

-- Mentions that were not seen yet move here. `artifact_comment_mentions.seen_at` is no
-- longer used; it stays, because the previous version of the Worker still writes it
-- while this one is being released.
INSERT INTO notifications (user_id, kind, artifact_id, comment_id, actor_id, created_at)
SELECT m.user_id, 'mention', c.artifact_id, c.id, c.author_id, m.created_at
FROM artifact_comment_mentions m
JOIN artifact_comments c ON c.id = m.comment_id
WHERE m.seen_at IS NULL AND c.deleted_at IS NULL
ORDER BY m.created_at, c.seq;
