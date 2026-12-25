# R. Notifications

Telling people what happened on hosted artifacts. One inbox is the source. The bell shows
it in the app, and email sends what is still unread. So reading something in one place is
enough.

Status: both phases are built.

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
  ones, the latest six, and a link to the page Notifications (`/app/notifications`), which
  shows the last 100. In code and in this document that list is called the inbox.
- The inbox is loaded again every minute while the tab is in view, on returning to it,
  and on opening the bell. New ones appear in a pop-up for 8 seconds. No browser
  notifications.
- Opening the comments of a page marks what is about them as read, and opening the page
  that it was shared. "Mark as read" is for one of them. "Mark all as read" goes up to
  the newest one shown.
- The page Notifications opens on what is unread. "Dismiss" deletes one, read or not, for
  that person only.
- Access is checked when the inbox is read, not when a notification is made. A `share`
  needs `view`, the others `comment`. Who gets access back sees them again.
- A deleted comment or page takes its notifications along.

Table `notifications` (migration `0050`): person, kind, artifact, comment, who did it, and
when it was read. No text and no title. Read ones are deleted after 90 days, by the nightly
job.

REST: `GET /api/notifications`, `PUT /api/notifications/read`,
`DELETE /api/notifications/:id`.

Agents have no inbox tool. `list_artifacts` gives unread mentions as `user_is_mentioned`,
and an agent that reads something does not mark it as read.

## Phase 2: Email

- What is still unread after 10 minutes goes out by email, if the person still has access.
  All that waits goes in one email, so nobody gets more than one per 10 minutes. The email
  does not mark anything as read.
- Each event puts a delayed message on the `jobs` queue (`notifications/email.ts`), so
  there is no cron. When it arrives, nothing is sent until the oldest that waits is 10
  minutes old.
- What is older than a day is left out, such as what came in while the emails were off.
- Who did what, the title of the page and a link. Never the text of a comment.
- On by default. The switch is on the page Notifications, and every email links to
  it. Only active accounts get email, also those of colleagues who have not signed in yet.
- Sent with Cloudflare Email Service: the `EMAIL` binding, and the sender in `EMAIL_FROM`.
  Without that sender there is only the inbox.
- `notifications.emailed_at` is set before sending, so that two messages at the same time
  send one email. A temporary failure clears it and is tried again after 5 minutes, up to
  three times. Another failure is logged and reported to the operator, by its code only.

Storage (migration `0051`): `notifications.emailed_at` and `users.notify_by_email`.

### The address

`users.email` is who someone is at the identity provider, and need not have a mailbox. When
Cloudflare Access passes `email` as an extra OIDC claim (`custom.email` in its token),
ctxlayer keeps that as `users.contact_email` (migration `0052`) and sends email there.

- Only for sending. It never decides which account someone has, and only they see it, in
  their inbox.
- Read at each sign-in, including that of an agent, and each time the app opens.
- A token without it changes nothing: Access leaves claims out when a token gets large.
- Neither does one that only repeats `users.email`, as for someone whose identity provider
  can't hold another address. An operator can then set `contact_email` in the database.
- Without one, email goes to `users.email`.

REST: `PUT /api/notifications/email`; `GET /api/notifications` has the setting.

## Decisions

Taken by the operator on 2026-12-23.

| Question | Decision |
|---|---|
| Events that send an email | All four |
| Email at first | On |
| Text of the comment in an email | No |
| Chat messages | Not now |
