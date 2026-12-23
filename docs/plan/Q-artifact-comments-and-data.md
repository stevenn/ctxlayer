# Q — Artifact access, comments and shared data

Status: phase 1 is built. Phases 2 to 4 are an
outline, and their open decisions are settled before each one starts. Checked
against `35ddd37` before phase 1. Extends [P-artifacts.md](P-artifacts.md).

## Phases

Each phase is its own PR.

| Phase | Adds | Before it ships |
|---|---|---|
| 1. Access | Sharing with people and teams, levels, ownership transfer | – |
| 2. Comments | Comment threads on an artifact | – |
| 3. Shared data | Data that a page reads and writes through ctxlayer | Security review of the page bridge |
| 4. Pinned comments | Comments attached to a place in the page | – |

## Rules for all phases

- ctxlayer has its own small, versioned page contract. It does not imitate
  `window.claude.*`.
- An agent or a page script never gets more than its user's own level on that
  artifact. An admin's agent, and a page an admin opens, get the level that person
  would have as a plain member.
- An artifact the caller cannot open gives the same answer as one that does not
  exist.

## Phase 1: Access

### Levels

Each level includes the ones before it.

| Level | Allows |
|---|---|
| `view` | Open the current version, read it through `get_artifact`, see it in lists |
| `comment` | Comment, from phase 2 |
| `edit` | Publish a version, change title, description and tags through publishing, list, open and restore versions |
| `owner` | Share, transfer, delete |

A person's level is the highest of:

| Source | Level |
|---|---|
| Owner (`created_by`) | `owner` |
| Admin, in the app only | `owner` |
| Grant to the person | As granted |
| Grant to a team the person is in | As granted |
| `visibility = 'org'` | `view` |

- `owner` is never granted. It moves by transfer.
- `comment` is in the table from the start. The API, the dialog and the tool
  refuse it until phase 2.
- Team membership is read on each request, so joining or leaving a team takes effect
  at once. A view URL that was already issued works for up to 60 seconds more.
- Team and product tags still organize only. Tagging a page with a team does not
  share it.

### Storage

Migration `0045_artifact_grants.sql`:

```sql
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
```

Two nullable references instead of a `scope_kind` and `scope_id` pair: deleting a
person or team then removes its grants, with no extra statement.
`artifacts` is unchanged. `visibility` keeps its two values.

### Level resolution

`artifactLevel` in `artifacts/artifact-access.ts` is the only place that decides.
It is a pure function of the row, the caller's highest grant and the caller. REST,
the MCP tools, the upload route and the artifact list all use it. The list query
narrows the candidates; the function then decides on each row and labels it
(`artifacts/artifact-lookup.ts`).

MCP and upload callers pass the role `user`, which is how the admin rule is kept.

### Transfer

- In the app only. The owner can transfer, and an admin can for any artifact,
  including one whose owner's account was deleted.
- The new owner is an active member. The transfer takes effect at once.
- The previous owner, if any, gets `edit`. The new owner's own grant is removed.
- The author of each version does not change.

### Agents

- `share_artifact` works on artifacts the user owns. It sets organization-wide view,
  and adds, changes and removes people and teams. It cannot transfer.
- `visibility: "private"` ends organization-wide access and leaves the named people
  and teams. The result states who can open the page.
- People are given by exact email address, teams by slug or name. If one is unknown,
  nothing changes.
- `publish_artifact` accepts an artifact the user can edit.
- Each change is audited with `via: agent`.

### Search

Only organization-wide artifacts are indexed, as before. A page shared with some
people or teams appears for them in the app's list and in `list_artifacts`.

### Acceptance tests

1. For each source of access, and for combinations of them, the level is the highest
   one. The app, the MCP tools and both lists agree on it.
2. A person without access gets the same answer as for an artifact that does not
   exist, from every REST route and tool.
3. `view` cannot list or open versions, publish, restore, share, transfer or delete.
   `edit` can do the first four of these, and not the rest.
4. Leaving a team, losing a grant, and deletion of the team or person each end access
   on the next request.
5. An admin's agent gets only that admin's own grants. It cannot read, publish to or
   share another person's private artifact.
6. An upload link stops working when its user loses `edit`.
7. `share_artifact` is refused to editors and to admins who are not the owner. An
   unknown person or team leaves all grants unchanged. It has no way to transfer.
8. After a transfer the new owner can share and delete, and the previous owner can
   edit and cannot share. An admin can transfer an artifact without an owner. A
   suspended or unknown recipient is refused.
9. A page shared with some people or teams is absent from `search_docs` and
   `/api/search`, also for those people.
10. `comment` and `owner` are refused as a grant level by REST and by the tool.
11. Every grant, change, removal and transfer writes an audit row.
12. Both MCP lanes give the same results.
13. "My private" leaves out pages that are shared with people or teams.

## Phases 2 to 4: open decisions

| Phase | Question |
|---|---|
| 2 | May an agent post comments, or only read them? |
| 2 | Who may resolve a thread, and delete someone else's comment? |
| 2 | Do comments stay with the artifact, or with the version they were made on? |
| 2 | How do people learn of a new comment? |
| 3 | Which level may write shared data? |
| 3 | Do viewers' names reach the page script? |
| 3 | What are the size and rate limits, and does a restore also restore data? |
| 4 | What happens to a pin when a new version removes its place? |

Comment text and shared data are written by other people. Every path that returns
them to an agent uses the sanitizers in `mcp/provenance.ts`.

## Decisions

Taken by the operator on 2026-12-23.

| Question | Decision |
|---|---|
| Sharing with named people and teams | Yes, with the levels view, comment and edit. This replaces the audience decision in P |
| Level for the whole organization | View only |
| What an agent may share | Everything the owner can, at all levels, except transfer |
| Previous owner after a transfer | Keeps edit |
| Search for pages shared with some people or teams | Not indexed. They appear in lists only |
