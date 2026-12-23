-- 0051: email for notifications that stay unread (docs/plan/R-notifications.md, phase 2).

-- When it went out by email, so that it does so once.
ALTER TABLE notifications ADD COLUMN emailed_at INTEGER;

-- Whether the person wants these emails.
ALTER TABLE users ADD COLUMN notify_by_email INTEGER NOT NULL DEFAULT 1
  CHECK (notify_by_email IN (0, 1));
