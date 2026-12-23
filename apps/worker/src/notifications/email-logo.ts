/**
 * The ctxlayer mark as a picture inside the email. Mail apps leave out SVG, and one behind
 * a sign-in cannot be loaded. It is `BrandMark` of the web app in its orange, 54 × 54
 * pixels, shown at 18.
 */

const PNG =
  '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'

export const EMAIL_LOGO = {
  disposition: 'inline',
  contentId: 'ctxlayer-mark',
  filename: 'ctxlayer.png',
  type: 'image/png',
  content: Uint8Array.from(atob(PNG), (c) => c.charCodeAt(0))
} satisfies EmailAttachment
