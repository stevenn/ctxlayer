-- Skill publishing: separate "saved" from "live", plus an optional review gate.
--
-- Additive columns only (same shape as 0031 `visibility`): ADD COLUMN with a
-- constant default does not rebuild the table, so it dodges the
-- parent-rebuild landmine (skills is a referenced parent of skill_revisions /
-- skill_attachments).
--
-- published_hash / published_at
--   Agents no longer read the working snapshot. Publishing copies the working
--   copy to an R2 sidecar (skills/{id}/published.json) and stamps its content
--   hash + time here; "unpublished changes" = the head revision's hash differs
--   from published_hash. A published skill with published_at NULL predates
--   this migration: it keeps serving its snapshot until its next content
--   write, which first pins the snapshot as the published copy (R2 can't be
--   backfilled from SQL).
--
-- review_state / review_hash / review_requested_at / review_note
--   Under SKILL_PUBLISH_POLICY=review a non-admin's publish becomes a request:
--   the candidate is copied to skills/{id}/pending.json and an admin approves
--   (promotes it to published) or rejects (with a note).
ALTER TABLE skills ADD COLUMN published_hash TEXT;
ALTER TABLE skills ADD COLUMN published_at INTEGER;
ALTER TABLE skills ADD COLUMN review_state TEXT NOT NULL DEFAULT ''
  CHECK (review_state IN ('', 'pending', 'rejected'));
ALTER TABLE skills ADD COLUMN review_hash TEXT;
ALTER TABLE skills ADD COLUMN review_requested_at INTEGER;
ALTER TABLE skills ADD COLUMN review_note TEXT NOT NULL DEFAULT '';
