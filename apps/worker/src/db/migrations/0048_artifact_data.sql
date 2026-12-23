-- 0048: shared data of an artifact
-- (docs/plan/Q-artifact-comments-and-data.md, phase 4).
--
-- `person` is '' for a shared entry, and the user id for a personal one. Not a
-- foreign key: a personal entry outlives its account, without a name.

CREATE TABLE artifact_data (
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  key         TEXT NOT NULL,
  person      TEXT NOT NULL DEFAULT '',
  value       TEXT NOT NULL,
  author_id   TEXT REFERENCES users(id) ON DELETE SET NULL,
  via         TEXT NOT NULL CHECK (via IN ('app', 'agent')),
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (artifact_id, key, person)
);
CREATE INDEX idx_artifact_data_author ON artifact_data(author_id);

-- How many changes a person made to an artifact's data in the last minute they did.
CREATE TABLE artifact_data_writes (
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  minute      INTEGER NOT NULL,
  changes     INTEGER NOT NULL,
  PRIMARY KEY (artifact_id, user_id)
);
CREATE INDEX idx_artifact_data_writes_user ON artifact_data_writes(user_id);

-- data_open: everyone who can view the page may change its data.
-- data_version: goes up with every change to the data.
ALTER TABLE artifacts ADD COLUMN data_open INTEGER NOT NULL DEFAULT 0 CHECK (data_open IN (0, 1));
ALTER TABLE artifacts ADD COLUMN data_version INTEGER NOT NULL DEFAULT 0;
