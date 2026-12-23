-- 0045: sharing an artifact with named people and teams
-- (docs/plan/Q-artifact-comments-and-data.md, phase 1).
--
-- Two nullable references rather than a scope_kind/scope_id pair, so that
-- deleting a person or a team removes its grants. Exactly one is set.
-- 'comment' has no use until comments exist; it is here because changing a
-- CHECK later means rebuilding the table.

CREATE TABLE artifact_grants (
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  user_id     TEXT REFERENCES users(id) ON DELETE CASCADE,
  team_id     TEXT REFERENCES teams(id) ON DELETE CASCADE,
  level       TEXT NOT NULL CHECK (level IN ('view', 'comment', 'edit')),
  granted_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at  INTEGER NOT NULL,
  CHECK ((user_id IS NULL) <> (team_id IS NULL))
);
CREATE UNIQUE INDEX idx_artifact_grants_user
  ON artifact_grants(artifact_id, user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX idx_artifact_grants_team
  ON artifact_grants(artifact_id, team_id) WHERE team_id IS NOT NULL;
CREATE INDEX idx_artifact_grants_by_user ON artifact_grants(user_id);
CREATE INDEX idx_artifact_grants_by_team ON artifact_grants(team_id);
