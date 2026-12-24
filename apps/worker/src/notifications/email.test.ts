import type { AppNotification } from '@ctxlayer/shared'
import { expect, it } from 'vitest'
import { composeEmail } from './email'
import { EMAIL_LOGO } from './email-logo'

const item = (more: Partial<AppNotification> = {}): AppNotification => ({
  id: 1,
  kind: 'mention',
  artifactId: 'a1',
  title: 'Plan',
  threadId: 't1',
  actor: { id: 'u1', email: 'ben@example.com', name: 'Ben' },
  createdAt: 0,
  read: false,
  ...more
})

it('keeps names and titles as text', () => {
  const title = 'Plan\r\nBcc: x@example.com <img src=x onerror="1">\u202e'
  const { subject, html, text } = composeEmail('https://app.test/', [
    item({ title, actor: { id: 'u1', email: 'b@example.com', name: '<b>Ben</b>' } })
  ])
  expect(subject).not.toMatch(/[\r\n\u202e]/)
  expect(text).toContain('Plan Bcc: x@example.com')
  expect(html).not.toContain('<img src=x')
  expect(html.match(/<img/g)).toHaveLength(1)
  expect(html).not.toContain('<b>')
  expect(html).toContain('href="https://app.test/a/a1?thread=t1"')
})

it('lists the first 20 and says how many more there are', () => {
  const { subject, text, html } = composeEmail(
    'https://app.test',
    Array.from({ length: 23 }, (_, i) => item({ title: `Page ${i}`, actor: null }))
  )
  expect(subject).toBe('23 new notifications')
  expect(text).toContain('A former member mentioned you on Page 19')
  expect(text).not.toContain('Page 20')
  expect(text).toContain('And 3 more')
  expect(html).toContain('And 3 more')
  expect(html).toContain('Open your notifications</a>')
})

it('shows the mark from the picture that is sent along', () => {
  const { html } = composeEmail('https://app.test', [item()])
  expect(html).toContain(`src="cid:${EMAIL_LOGO.contentId}"`)
  expect([...EMAIL_LOGO.content.slice(1, 4)]).toEqual([...'PNG'].map((c) => c.charCodeAt(0)))
  expect(html).toContain('Open the page</a>')
})
