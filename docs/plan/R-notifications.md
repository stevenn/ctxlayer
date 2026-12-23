# R. Notifications

Telling people what happened on hosted artifacts. One inbox is the source. The bell shows
it in the app, and email sends what is still unread. So reading something in one place is
enough.

Status: phase 1 is built. Phase 2 is not.

## Who is told

| Event | Kind | Who |
|---|---|---|
| A comment mentions someone | `mention` | That person |
| A reply in a thread | `reply` | Whoever started it or replied in it |
| A comment on a page | `comment` | The owner of the page |
| A page is shared by name | `share` | That person |

- At most one per comment. The first kind in this table that fits counts.
- Never for one's own actions, also when one's agent did them.
- Not for a share with a team or the organization, a higher level, or an ownership
  transfer.
- A mention that gives access is a `mention`, not also a `share`.
- Others with comment access see the count of new comments, as before (Q, phase 2).
- An edit that adds a mention tells that person, also when they had seen the comment.

## Phase 1: Inbox and bell

- The bell is in the header of the app and in the bar above a page: the number of unread
  ones, the latest six, and a link to the inbox (`/app/inbox`), which shows the last 100.
- The inbox is loaded again every minute while the tab is in view, on returning to it,
  and on opening the bell. New ones appear in a pop-up for 8 seconds. No browser
  notifications.
- Opening the comments of a page marks what is about them as read, and opening the page
  that it was shared. "Mark all as read" goes up to the newest one shown.
- Access is checked when the inbox is read, not when a notification is made. A `share`
  needs `view`, the others `comment`. Who gets access back sees them again.
- A deleted comment or page takes its notifications along.

Table `notifications` (migration `0050`): person, kind, artifact, comment, who did it, and
when it was read. No text and no title. Read ones are deleted after 90 days, by the nightly
job.

REST: `GET /api/notifications`, `PUT /api/notifications/read`.

Agents have no inbox tool. `list_artifacts` gives unread mentions as `user_is_mentioned`,
and an agent that reads something does not mark it as read.

## Phase 2: Email

- Sent 10 minutes after the event, when it is still unread and the person still has
  access. All that waits goes in one email. A delayed message on the `jobs` queue does
  this, not a cron.
- Who did what, the title of the page and a link. Never the text of a comment.
- On by default, with a switch in the inbox and a link to it in every email.
- Cloudflare's email service, through a `send_email` binding. Without the binding there is
  only the inbox. A failed email changes nothing in the inbox.

## Decisions

Taken by the operator on 2026-12-23.

| Question | Decision |
|---|---|
| Events that send an email | All four |
| Email at first | On |
| Text of the comment in an email | No |
| Chat messages | Not now |
