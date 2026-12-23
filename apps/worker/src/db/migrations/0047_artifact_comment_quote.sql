-- 0047: the text on the page that a comment is about
-- (docs/plan/Q-artifact-comments-and-data.md, phase 3).
--
-- JSON {text, prefix, suffix}: the selected text, and a little of what stands
-- around it to find the same place again in a later version. NULL for a comment on
-- the whole page and for every reply. Emptied together with `body`.

ALTER TABLE artifact_comments ADD COLUMN quote TEXT;
