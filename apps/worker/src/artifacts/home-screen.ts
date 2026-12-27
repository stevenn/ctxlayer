/**
 * What lets a visitor put a public page on their home screen and open it like an app:
 * full screen, under its own name (docs/plan/P-artifacts.md, "Public links").
 *
 * There is no service worker, on purpose: a copy kept for offline use would still open
 * after the owner removed the link.
 */

import { escapeHtml } from '../util/html'

/** Below `/public`, so that whatever lets visitors reach a page lets them reach this. */
export const HOME_SCREEN_ICON_PATH = '/_artifact/public/icon.png'

/** For the head of our frame. iOS reads the `apple-` tags, other systems the manifest. */
export const homeScreenTags = (pagePath: string, title: string) => `
<link rel="manifest" href="${pagePath}/manifest.webmanifest">
<link rel="icon" type="image/png" href="${HOME_SCREEN_ICON_PATH}">
<link rel="apple-touch-icon" href="${HOME_SCREEN_ICON_PATH}">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="${escapeHtml(title)}">`

export const homeScreenManifest = (pagePath: string, title: string) => ({
  id: pagePath,
  name: title,
  short_name: title,
  start_url: pagePath,
  scope: pagePath,
  display: 'standalone',
  background_color: '#ffffff',
  icons: [{ src: HOME_SCREEN_ICON_PATH, sizes: '512x512', type: 'image/png' }]
})

/** A plain sheet of paper, 512 by 512. The same for every page, and without our name. */
export const homeScreenIcon = (): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(ICON), (char) => char.charCodeAt(0))

const ICON =
  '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'
