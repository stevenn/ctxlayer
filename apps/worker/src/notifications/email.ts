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
  notificationPath,
  type AppNotification
} from '@ctxlayer/shared'
import { claimForEmail, emailRecipient, releaseFromEmail } from '../db/queries/notifications'
import type { Env } from '../env'
import { notify } from '../ops/alert'
import { errMessage } from '../util/errors'
import { escapeHtml } from '../util/html'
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
  const lines = items.slice(0, LISTED_MAX).map((n) => {
    const who = n.actor ? oneLine(mentionLabel(n.actor)) : 'A former member'
    return {
      who,
      what: NOTIFICATION_PHRASES[n.kind],
      title: oneLine(n.title),
      url: base + notificationPath(n)
    }
  })
  const [first] = lines
  const inbox = `${base}/app/inbox`
  const more = items.length - lines.length
  return {
    subject:
      first && items.length === 1
        ? `${first.who} ${first.what} ${first.title}`.slice(0, 200)
        : `${items.length} new notifications`,
    text: [
      ...lines.map((l) => `${l.who} ${l.what} ${l.title}\n${l.url}`),
      ...(more > 0 ? [`And ${more} more in your inbox.`] : []),
      `Your inbox, where you can also turn these emails off:\n${inbox}`
    ].join('\n\n'),
    html: `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5;color:#0f172a">
${lines
  .map(
    (l) =>
      `<p>${escapeHtml(l.who)} ${l.what}<br><a href="${escapeHtml(l.url)}">${escapeHtml(l.title)}</a></p>`
  )
  .join('\n')}
${more > 0 ? `<p>And ${more} more in your inbox.</p>` : ''}
<p style="font-size:13px;color:#64748b">You have not read this in ctxlayer yet. <a href="${escapeHtml(inbox)}" style="color:#64748b">Open your inbox, or turn these emails off</a>.</p>
</div>`
  }
}
