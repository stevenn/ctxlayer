-- 0055_git_repo_discovery.sql
--
-- Repo discovery on a git connection: list what the connection's token can
-- reach, let an admin pick from that list, and (opt-in) look every hour for
-- repositories that were not there before.
--
--   git_connections.org_scope      — the one account discovery is limited to
--                                    (GitHub owner/org, GitLab group path,
--                                    Azure organization[/project]). '' = none.
--   git_connections.discover_new   — 1 ⇒ the hourly job checks this connection.
--   git_connections.discovered_at / discovery_error — last stored run.
--   git_discovered_repos           — what a stored run saw. A row that is not
--                                    acknowledged and is not yet a git_sources
--                                    row is a "new repository" to offer.
--
-- G1-safe: ADD COLUMN on git_connections (no rebuild of a referenced parent)
-- plus one new leaf table.

ALTER TABLE git_connections ADD COLUMN org_scope TEXT NOT NULL DEFAULT '';
ALTER TABLE git_connections ADD COLUMN discover_new INTEGER NOT NULL DEFAULT 0
  CHECK (discover_new IN (0, 1));
ALTER TABLE git_connections ADD COLUMN discovered_at INTEGER;
ALTER TABLE git_connections ADD COLUMN discovery_error TEXT;

CREATE TABLE git_discovered_repos (
  connection_id   TEXT NOT NULL REFERENCES git_connections(id) ON DELETE CASCADE,
  owner           TEXT NOT NULL DEFAULT '',
  project         TEXT NOT NULL DEFAULT '',
  repo            TEXT NOT NULL,
  default_branch  TEXT NOT NULL DEFAULT '',
  first_seen_at   INTEGER NOT NULL,
  last_seen_at    INTEGER NOT NULL,
  -- Set when an admin dismisses it, and on everything the FIRST run sees
  -- (that run is the baseline: what already existed is not "new").
  acknowledged_at INTEGER,
  PRIMARY KEY (connection_id, owner, project, repo)
);
