-- 0052: where to send someone email (docs/plan/R-notifications.md, "The address").
--
-- `users.email` is who they are at the identity provider, and that name need not have a
-- mailbox. This is the address the provider gives for mail. Only for sending: never for
-- recognizing an account, and never shown to others. Null: use `email`.
ALTER TABLE users ADD COLUMN contact_email TEXT;
