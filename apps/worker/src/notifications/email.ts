/**
 * Email about notifications that stay unread (docs/plan/R-notifications.md, phase 2).
 *
 * Each event puts a delayed message on the jobs queue. When it arrives, everything that
 * still waits goes into one email, once the oldest has waited long enough. So nobody
 * gets more than one per EMAIL_DELAY_SECONDS, however much happens.
 */

import { z } from 'zod'
import {
  mentionLabel,
  NOTIFICATION_PHRASES,
  NOTIFICATIONS_PATH,
  notificationPath,
  type AppNotification
} from '@ctxlayer/shared'
import { claimForEmail, emailRecipient, releaseFromEmail } from '../db/queries/notifications'
import type { Env } from '../env'
import { notify } from '../ops/alert'
import { errMessage } from '../util/errors'
import { escapeHtml } from '../util/html'
import { EMAIL_LOGO } from './email-logo'
import { visibleNotifications } from './inbox'

export const EMAIL_DELAY_SECONDS = 10 * 60
/** Older ones are left out, such as those from before someone turned the emails on. */
const EMAIL_MAX_AGE_SECONDS = 24 * 60 * 60
const RETRY_SECONDS = 5 * 60
const LISTED_MAX = 20

export const NotificationEmailMessage = z.object({
  kind: z.literal('notification-email'),
  userId: z.string().min(1)
})
export type NotificationEmailMessage = z.infer<typeof NotificationEmailMessage>

/** Whether this deployment sends email at all. */
export const sendsEmail = (env: Env): boolean => !!env.EMAIL && !!env.EMAIL_FROM

/** After something was put in their inbox. Best effort: they have it there. */
export async function queueEmails(env: Env, userIds: string[]): Promise<void> {
  if (!sendsEmail(env)) return
  try {
    for (const userId of new Set(userIds)) {
      const message: NotificationEmailMessage = { kind: 'notification-email', userId }
      await env.JOBS_QUEUE.send(message, { delaySeconds: EMAIL_DELAY_SECONDS })
    }
  } catch (err) {
    console.error(`[notification-email] not queued: ${errMessage(err)}`)
  }
}

/** Send what waits, if it is time. Resolves to after how long to try again, if at all. */
export async function sendWaiting(env: Env, userId: string): Promise<{ retryIn?: number }> {
  if (!env.EMAIL || !env.EMAIL_FROM) return {}
  const to = await emailRecipient(env, userId)
  if (!to) return {}
  const now = Math.floor(Date.now() / 1000)
  const waiting = (await visibleNotifications(env, userId)).filter(
    (n) => !n.read && n.emailedAt === null && n.createdAt > now - EMAIL_MAX_AGE_SECONDS
  )
  // Some slack, for a message that arrives a little early.
  if (!waiting.some((n) => n.createdAt <= now - EMAIL_DELAY_SECONDS + 30)) return {}
  // Before sending, so that a second message at the same time finds nothing.
  const claimed = new Set(
    await claimForEmail(
      env,
      waiting.map((n) => n.id)
    )
  )
  const items = waiting.filter((n) => claimed.has(n.id))
  if (items.length === 0) return {}
  try {
    await env.EMAIL.send({
      from: { email: env.EMAIL_FROM, name: 'ctxlayer' },
      to,
      headers: { 'Auto-Submitted': 'auto-generated' },
      attachments: [EMAIL_LOGO],
      ...composeEmail(env.PUBLIC_BASE_URL, items)
    })
    return {}
  } catch (err) {
    // Only the code: the message can have the address in it.
    const code = String((err as { code?: unknown }).code ?? 'unknown')
    console.error(`[notification-email] not sent: ${code}`)
    if (TEMPORARY.has(code)) {
      await releaseFromEmail(env, [...claimed])
      return { retryIn: RETRY_SECONDS }
    }
    await notify(env, { level: 'error', event: 'notification_email.failed', detail: code })
    return {}
  }
}

const TEMPORARY = new Set([
  'E_RATE_LIMIT_EXCEEDED',
  'E_DAILY_LIMIT_EXCEEDED',
  'E_INTERNAL_SERVER_ERROR',
  'E_EMAIL_SENDING_NOT_READY'
])

/** Names and titles are other people's text: one line each, without direction marks. */
const oneLine = (text: string) =>
  text
    .replace(/[\p{Cc}\u2028\u2029]+/gu, ' ')
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim()

export function composeEmail(
  appUrl: string,
  items: AppNotification[]
): { subject: string; text: string; html: string } {
  const base = appUrl.replace(/\/+$/, '')
  const lines: Line[] = items.slice(0, LISTED_MAX).map((n) => {
    const who = n.actor ? oneLine(mentionLabel(n.actor)) : 'A former member'
    return {
      who,
      what: NOTIFICATION_PHRASES[n.kind],
      title: oneLine(n.title),
      url: base + notificationPath(n)
    }
  })
  const [first] = lines
  const listUrl = base + NOTIFICATIONS_PATH
  const more = items.length - lines.length
  return {
    subject:
      first && items.length === 1
        ? `${first.who} ${first.what} ${first.title}`.slice(0, 200)
        : `${items.length} new notifications`,
    text: [
      ...lines.map((l) => `${l.who} ${l.what} ${l.title}\n${l.url}`),
      ...(more > 0 ? [`And ${more} more in ctxlayer.`] : []),
      `All your notifications, where you can also turn these emails off:\n${listUrl}`
    ].join('\n\n'),
    html: htmlBody(lines, more, base, listUrl)
  }
}

type Line = { who: string; what: string; title: string; url: string }

/** Tables and inline styles, as mail apps leave out most else. Colours are the app's. */
function htmlBody(lines: Line[], more: number, base: string, listUrl: string): string {
  const [first] = lines
  const button =
    first && lines.length === 1
      ? { url: first.url, label: 'Open the page' }
      : { url: listUrl, label: 'Open your notifications' }
  const rows = lines.map(
    (l, i) => `<tr><td style="padding:14px 24px;${i > 0 ? 'border-top:1px solid #e6e3db' : ''}">
<div style="font-size:14px;color:#56534b">${escapeHtml(l.who)} ${l.what}</div>
<a href="${escapeHtml(l.url)}" style="font-size:16px;font-weight:600;color:#23211e;text-decoration:none">${escapeHtml(l.title)}</a>
</td></tr>`
  )
  return `<!doctype html>
<html lang="en"><body style="margin:0;padding:0;background:#f7f6f3">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f7f6f3;font-family:system-ui,-apple-system,'Segoe UI',Arial,sans-serif;line-height:1.5"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;text-align:left">
<tr><td style="padding:0 0 14px">
<a href="${escapeHtml(`${base}/app`)}" style="display:inline-block;padding:5px 14px 5px 10px;background:#ffffff;border:1px solid #e6e3db;border-radius:999px;font-size:14px;font-weight:600;color:#23211e;text-decoration:none"><img src="cid:${EMAIL_LOGO.contentId}" width="18" height="18" alt="" style="vertical-align:-4px;border:0;margin-right:6px">ctxlayer</a>
</td></tr>
<tr><td style="background:#ffffff;border:1px solid #e6e3db;border-radius:12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0">
<tr><td style="height:6px;font-size:0">&nbsp;</td></tr>
${rows.join('\n')}
${more > 0 ? `<tr><td style="padding:0 24px 14px;font-size:14px;color:#56534b">And ${more} more in ctxlayer.</td></tr>` : ''}
<tr><td style="padding:6px 24px 22px">
<a href="${escapeHtml(button.url)}" style="display:inline-block;padding:8px 16px;background:#2a2824;border-radius:8px;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none">${button.label}</a>
</td></tr>
</table>
</td></tr>
<tr><td style="padding:14px 4px 0;font-size:12px;color:#6f6b62">
You have not read this in ctxlayer yet. <a href="${escapeHtml(listUrl)}" style="color:#6f6b62">See all notifications, or turn these emails off</a>.
</td></tr>
</table>
</td></tr></table>
</body></html>`
}
