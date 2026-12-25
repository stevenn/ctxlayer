-- Single-flight lease for git OAuth token refresh, mirroring
-- user_credentials.refresh_lock_until (0020). Absolute unix seconds; NULL or
-- past = free. Plain ADD COLUMN on a leaf table — no rebuild.
ALTER TABLE git_user_credentials ADD COLUMN refresh_lock_until INTEGER;
