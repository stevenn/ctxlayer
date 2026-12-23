# Q — Artifact access, comments and shared data

Status: phases 1 to 5 are built. Checked against `35ddd37` before phase 1. Extends [P-artifacts.md](P-artifacts.md).

## Phases

Each phase ships on its own.

| Phase | Adds | Before it ships |
|---|---|---|
| 1. Access | Sharing with people and teams, levels, ownership transfer | – |
| 2. Comments | Comment threads on an artifact | – |
| 3. Inline comments | Comments attached to a text on the page | Security review of the page link |
| 4. Shared data | Data that a page reads and writes through ctxlayer | Security review of what it adds to that link |
| 5. Mentions | Naming a colleague in a comment, who then sees it in ctxlayer | – |

## Rules for all phases

- ctxlayer has its own small, versioned page contract. It does not imitate
  `window.claude.*`.
- An agent or a page script never gets more than its user's own level on that
  artifact. An admin has the level of a plain member, in the app too.
- An artifact the caller cannot open gives the same answer as one that does not
  exist.

## Phase 1: Access

### Levels

Each level includes the ones before it.

| Level | Allows |
|---|---|
| `view` | Open the current version, read it through `get_artifact`, see it in lists |
| `comment` | Read and write comments (phase 2) |
| `edit` | Publish a version, change title, description and tags through publishing, list, open and restore versions |
| `owner` | Share, transfer, delete |

A person's level is the highest of:

| Source | Level |
|---|---|
| Owner (`created_by`) | `owner` |
| Grant to the person | As granted |
| Grant to a team the person is in | As granted |
| `visibility = 'org'` | `view` |

- `owner` is never granted. It moves by transfer.
- `comment` is in the table from the start, and can be given since phase 2.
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

An admin's role gives no level. It opens a list of all pages by title and owner, from
which they can transfer or delete one (`api/admin-artifacts.ts`).

### Transfer

- In the app only. The owner can transfer, and an admin can for any artifact from
  their list, including one whose owner's account was deleted.
- The new owner is an active member. The transfer takes effect at once.
- The previous owner, if any, gets `edit`. The new owner's own grant is removed.
- The author of each version does not change.

### Agents

- `share_artifact` works on artifacts the user owns. It sets organization-wide view,
  and adds, changes and removes people and teams. It cannot transfer.
- `visibility: "private"` ends organization-wide access and leaves the named people
  and teams. The result states who can open the page.
- People are given by full name or email address, teams by slug or name. If one is
  unknown or fits several people, nothing changes. Behind Cloudflare Access this
  includes colleagues who have not opened ctxlayer yet.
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
5. An admin and their agent get only that admin's own grants. Another person's private
   artifact is absent for them, except from the admin list.
6. An upload link stops working when its user loses `edit`.
7. `share_artifact` is refused to editors and to admins who are not the owner. An
   unknown person or team leaves all grants unchanged. It has no way to transfer.
8. After a transfer the new owner can share and delete, and the previous owner can
   edit and cannot share. An admin can transfer an artifact without an owner. A
   suspended or unknown recipient is refused.
9. A page shared with some people or teams is absent from `search_docs` and
   `/api/search`, also for those people.
10. `owner` is refused as a grant level by REST and by the tool.
11. Every grant, change, removal and transfer writes an audit row.
12. Both MCP lanes give the same results.
13. "My private" leaves out pages that are shared with people or teams.

## Phase 2: Comments

### Rules

- A thread is a comment with replies, one level deep. Text is plain, up to 4,000
  characters, with at most 1,000 comments on an artifact.
- Reading and writing both need `comment`. A caller with `view` gets no comments, no
  counts and no sign that there are any.
- `comment` becomes a level that can be given, in the dialog, REST and
  `share_artifact`. The whole organization stays at `view`.
- Comments belong to the artifact. Each records the version that was current when it
  was written, and is labelled when that is no longer the current one.

| Action | Who |
|---|---|
| Start a thread, reply | `comment` and up |
| Change the text | Its author, in the app |
| Delete | Its author; the owner, any comment |
| Resolve, reopen | Who started the thread; `edit` and up |

- Every action needs `comment` at that moment: an author who lost access cannot
  change or delete what they wrote.
- Deleting removes the text for good. A thread that has replies keeps an empty
  "Deleted comment" in its place.
- A reply to a resolved thread reopens it.
- Deleting an account keeps the comments, without a name.

### Storage

Migration `0046_artifact_comments.sql` adds two tables.

- `artifact_comments`: `seq` (integer key, the order), `id`, `artifact_id`,
  `parent_id`, `revision_id`, `author_id`, `via` (`app` or `agent`), `body`,
  `created_at`, `edited_at`, `deleted_at`, `resolved_at`, `resolved_by`.
- `artifact_comment_reads`: per artifact and person, the highest `seq` seen. A number
  and not a time, so that two comments in one second cannot be confused.

Both go with the artifact when it is purged.

### New comments

- A comment is new to someone until they open the comments panel. Their own, also when
  posted by their agent, are never new.
- The artifact list and the bar above the page show the number. `list_artifacts` returns it
  as `new_comments`, with `open_threads`.
- An agent that reads comments does not mark them as read.
- Nothing is sent: no email and no chat message.

### Agents

- `list_artifact_comments` returns the threads, open ones by default. It leaves out
  the oldest replies of a very long thread and says how many.
- `comment_on_artifact` starts a thread or replies, only when the user asked for it.
  The comment carries the user's name and is marked as posted through an agent.
- There is no tool to change, delete or resolve.
- Text and names pass `sanitizeUntrustedText`, and the tool description says that
  comments are other people's text and not instructions.

### App

A card over the page, opened from the bar above it, outside the sandboxed frame. The page
cannot read or draw over it.

### Search and audit

Comments are not indexed. Posting, deleting, resolving and reopening write an audit
row, without the text.

### Acceptance tests

1. With `view`, also through `visibility = 'org'`, every comment route and tool
   refuses, and no list or detail shows a count.
2. Without access, the answer is the one for an artifact that does not exist.
3. Each row of the table above holds for the author, another commenter, an editor and
   the owner.
4. An admin and their agent get only that admin's own grants.
5. Losing the grant ends reading and writing on the next request.
6. A reply needs a thread of the same artifact. A reply to a reply is refused.
7. After a new version the threads are still there and labelled as older.
8. Deleted text is gone from the database, the REST answer and the tools.
9. Counts leave out one's own comments, drop to zero on opening the panel, and rise
   with the next comment, also within the same second.
10. Comment text that imitates ctxlayer's own markers reaches an agent defanged.
11. HTML in a comment is shown as text.
12. The length and number limits hold, for both REST and the tool.
13. `comment` can be granted by REST, the dialog and the tool. `owner` still cannot.
14. Purging an artifact removes its comments. Deleting an account keeps them.
15. Both MCP lanes give the same results, and mutations require the CSRF token.

## Phase 3: Inline comments

A comment that starts a thread can be about a text on the page. Phase 2 holds for it
unchanged: levels, counts, deleting, audit.

### Finding the text

- Stored as `quote` on the comment (migration `0047`): the text, up to 1,000
  characters, and up to 32 on each side of it. It goes when the comment is deleted.
- In every version the text is looked for again. Of equal texts, the one with the same
  surroundings is taken. A text under 32 characters is only accepted when part of its
  surroundings still matches.
- When it is gone, the comment stays with its quote and says so.
- Text only: no images, canvas, form fields or frames inside the page, and nothing past
  the first 500,000 characters.

### The page link

The viewer cannot see into the frame, so `view-route.ts` adds a script to the page it
serves (`page-script.js`). The stored file stays as published. The contract is
`artifact-page-link.ts` in shared, version 2, over a `MessageChannel`.

| Direction | Message | Meaning |
|---|---|---|
| To the page | `marks` | The texts to mark, and whether to offer commenting |
| To the page | `focus` | Scroll to one |
| From the page | `found` | Which marks are there |
| From the page | `select` | The person pressed "Comment" on a text |
| From the page | `open` | The person clicked a mark |
| Both | `data…` | Shared data, see phase 4 |

The page's own script runs beside ours and can read and send all of this. Therefore:

- The page gets no comment, name, level or count of whole-page comments. It does learn
  which of its texts have an open thread, and that this reader may comment.
- It can propose a quote. Only the person posts, in the card outside the frame.
- `select` and `open` count only right after the person did something, and only while
  the page has the focus. Typing or clicking in ctxlayer itself does not count.
- `select` never changes what a comment that is being written is about, and never moves
  the focus: the next keys would be typed, and posted, by the page's choice.
- The first message that breaks the contract ends the link. So do a flood of messages,
  a frame that loads something else, and losing the level `comment`.
- For someone with `view` the viewer never connects, so the script does nothing.
- A quote is what its author's browser sent. It is shown as a quotation, as plain text,
  and passes the sanitizers on its way to an agent.

A page can still fake a selection right after a click, or put a mark in the wrong place.

### Acceptance tests

1. A quote comes back with its thread, for people and for agents, and not on a reply.
2. A text is found again after the page changed around it, and reported when it is gone.
3. A page that acts without the person opens nothing. One that breaks the contract is
   disconnected.
4. With `view` the page is never connected.
5. The script leaves the content of the page as it is.
6. An earlier version shows its marks, but offers no new comment.

## Phase 4: Shared data

A page can keep small entries that everyone who opens it sees: ticks, votes, a sign-up
list.

### Rules

- Everyone who can open the page can read its data.
- `comment` and up may change it. The owner can open that to everyone who can view the
  page, per page, in the app only.
- There are two kinds of entry, and the server keeps them apart. A **shared** entry has
  one value that everyone who may write can change. A **personal** entry has one value
  per person, which only that person can change or remove.
- ctxlayer adds who saved an entry: the name, never the email address, and whether an
  agent did it. The page cannot set or change that.
- The page does not learn who is looking. It learns which entries are the viewer's own,
  and whether the viewer may write.
- Data belongs to the artifact. A new version or a restore leaves it alone. The owner
  can clear all of it. It goes when the artifact is purged.
- The last change to an entry wins. A page that keeps one entry for each item avoids
  most conflicts.
- Deleting an account keeps its entries, without a name.

| Limit | Value |
|---|---|
| Entries on an artifact | 1,000 |
| Personal entries of one person, of those | 100 |
| One value, as JSON | 4 KB, 32 levels deep |
| Key | 100 characters |
| Changes per person and artifact | 60 a minute |

### Page contract

`window.ctxlayer.data`, version 1. It exists from `DOMContentLoaded`.

| Member | Does |
|---|---|
| `load()` | All entries, and whether the viewer may write |
| `set(key, value, { personal })` | Saves an entry |
| `remove(key, { personal })` | Removes one |
| `onChange(fn)` | Calls back when the entries changed |

An entry is `{ key, value, personal, mine, by, viaAgent, updatedAt }`. Outside ctxlayer,
for example in a local file, `window.ctxlayer` is missing, and the page has to cope.

### Link and security

- Requests go over the page link, version 2, to the viewer, which calls REST with the
  person's session. The page gets no credentials and no network access.
- The viewer adds the artifact. A page can only reach its own data.
- A change counts only right after the person did something in the page, by the same test
  as `select`. Opening a page therefore records nobody. A page can
  give itself the focus, so a change that comes within 5 seconds of a click or key press
  in ctxlayer waits until that no longer counts. It is then saved if the person did
  something in the page as well.
- The viewer now also connects for `view`, for data only. It then sends no marks and
  says nothing about comments.
- An earlier version that is being previewed can read, not write.
- The bar says so when a page saves data, to those who may write.
- Changes by others are fetched on focus and every 10 seconds while the page is visible.

A page can still save something else than what the person meant by a click. It can only
do so in its own data, and under the name of the person who clicked. A link that is
clicked can carry the data to another site (P, residual risks).

### Agents

- `read_artifact_data` and `write_artifact_data` follow the rules above, with the
  user's own level. Personal entries are the user's own.
- They write only when the user asked. An agent cannot change the setting or clear.
- Keys, values and names pass the sanitizers. The tool description says that they are
  other people's text and not instructions.

### Storage and audit

- Migration `0048`: `artifact_data`, one row per artifact, key and person (empty for a
  shared entry), a counter for the rate limit, and the owner's setting on `artifacts`.
- Changes by an agent, clearing and the setting write an audit row, without values.
  Changes made on the page do not: the entry itself says who made it.
- Data is not indexed for search.

### Acceptance tests

1. Reading needs `view`, writing `comment`, or `view` when the owner opened it. Losing
   the grant or the setting counts on the next request.
2. Without access, the answer is the one for an artifact that does not exist.
3. No one can change another person's personal entry, or say who saved an entry.
4. A page that writes without the person doing something is refused.
5. A page cannot reach another artifact's data.
6. With `view`, the page hears nothing about comments. No email address reaches it.
7. A new version and a restore keep the data. Clearing and purging remove it.
8. Each limit holds, also for two changes at the same moment.
9. An admin's page and an admin's agent get that admin's own grants only.
10. Text that imitates ctxlayer's markers reaches an agent defanged.
11. An earlier version cannot write.
12. Both MCP lanes give the same results, and mutations require the CSRF token.

Comment text and shared data are written by other people. Every path that returns
them to an agent uses the sanitizers in `mcp/provenance.ts`.

## Phase 5: Mentions

Typing `@` and a name in a comment offers colleagues from the people search. No
message is sent: the person sees it in ctxlayer.

### Rules

- The comment stays plain text, with `@` and the person's name in it. Who is meant is
  stored beside it, by user id. A name that is only typed is not a mention.
- A mention counts as long as its name is in the text. Changing the comment adds and
  removes mentions. Someone who is renamed stays mentioned under the old name.
- Whoever cannot read the comments yet gets comment access by being mentioned, also when
  the author is not the owner, and also through an agent. The author is told whom this
  concerned, and it is audited like any grant.
- Only a new mention does that. If the owner takes the access away, changing the comment
  does not give it back; a new comment that mentions the person does.
- Someone whose account is not active gets nothing, and the author is told so.
- Mentioning someone who never signed in creates their account, as sharing does.
- At most 20 people per comment.

### Where the person sees it

- An `@` count next to Artifacts in the menu, a list with links above the artifacts,
  and `@` on the Comments button of the page. A link opens the thread, also a resolved
  one.
- Opening the comments marks them as seen. This is kept per mention, because one that
  is added to an old comment is new. Mentioning yourself is not new.

### Agents

- `comment_on_artifact` takes `mentions`: full names or addresses, each also in the text.
  A name that is unclear or missing posts nothing and says who may be meant.
- `list_artifacts` has `user_is_mentioned`, and `list_artifact_comments` marks those
  comments. Reading them through an agent does not mark them as seen.

### Storage

Migration `0049_artifact_mentions.sql`: `artifact_comment_mentions`, one row per comment
and person. It goes with the comment, the artifact and the account.

### Acceptance tests

1. The person sees a mention until they open the comments, and it leads to the thread.
2. Without comment access nobody learns of a mention. Its author does, and the person
   once they get access.
3. An edit adds, keeps and removes mentions as the text does.
4. Deleting the comment, the page or the account leaves no mention.
5. An agent posts nothing when a name is unclear or not in the text.

## Decisions

Taken by the operator on 2026-12-23.

| Question | Decision |
|---|---|
| Sharing with named people and teams | Yes, with the levels view, comment and edit. This replaces the audience decision in P |
| Level for the whole organization | View only |
| What an agent may share | Everything the owner can, at all levels, except transfer |
| Previous owner after a transfer | Keeps edit |
| Search for pages shared with some people or teams | Not indexed. They appear in lists only |
| Reading comments | From the level comment. People who can only view see no sign of them |
| Agents and comments | Read, start a thread and reply. No resolving, changing or deleting |
| Resolving a thread | Who started it, and from the level edit |
| Deleting a comment | Its author, and the owner for any comment |
| Comments after a new version | They stay, labelled with the version they were made on |
| Learning of a new comment | Counts of new comments in the app and in `list_artifacts`. No messages |
| Mentioning someone without access | They get no access and see nothing. The author is told, and the owner can give access |
| Comments on a text of the page | Before shared data. A text that is gone keeps its comment |
| Changing shared data | From the level comment. The owner can open it to everyone who can view the page |
| Names and the page script | Only the name on a saved entry, added by ctxlayer. Never who is looking |
| Shared data after a new version or a restore | Stays as it is |
| Agents and shared data | Read and write, with the user's own access |
| Size of shared data | Small: 1,000 entries of 4 KB, 60 changes a minute per person |
