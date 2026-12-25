-- 0054 — the git CONNECTION becomes the one place that says how a repo
-- authenticates.
--
-- Since 0030 `git_connections.read_strategy` / `write_strategy` were only
-- attach-time defaults; sync and write-back consulted the copies on
-- `git_sources`, which a per-repo edit could change. From this migration on
-- the code reads them from the connection (the repo query joins it), so
-- bring each connection in line with what its repos actually use today.
--
-- Where repos on one connection disagree, the oldest repo wins: it is the
-- one the connection was made for. The copies on `git_sources` stay as
-- unread columns — `git_sources` is a referenced parent table and must not
-- be rebuilt (see docs/plan/G-conventions.md §G1).

UPDATE git_connections
   SET read_strategy = (
         SELECT s.read_strategy FROM git_sources s
          WHERE s.connection_id = git_connections.id
          ORDER BY s.created_at, s.id LIMIT 1),
       write_strategy = (
         SELECT s.write_strategy FROM git_sources s
          WHERE s.connection_id = git_connections.id
          ORDER BY s.created_at, s.id LIMIT 1)
 WHERE EXISTS (SELECT 1 FROM git_sources s WHERE s.connection_id = git_connections.id);
