import { z } from 'zod'

/**
 * The link between the artifact viewer and the script that ctxlayer adds to a
 * hosted page (docs/plan/Q-artifact-comments-and-data.md, phase 3). It carries
 * places in the text and nothing else: no comment, no name, no access level.
 *
 * The page's own script runs next to ours and can send anything we can, so a
 * `PageMessage` is untrusted input. It may propose a quote; only the person
 * posts a comment, in the app.
 */

export const PAGE_LINK_VERSION = 1

export const QUOTE_MAX_CHARS = 1000
export const QUOTE_CONTEXT_CHARS = 32

/** Text on a page, with what stands around it to tell equal texts apart. */
export const ArtifactQuote = z.object({
  text: z.string().trim().min(1).max(QUOTE_MAX_CHARS),
  prefix: z.string().max(QUOTE_CONTEXT_CHARS),
  suffix: z.string().max(QUOTE_CONTEXT_CHARS)
})
export type ArtifactQuote = z.infer<typeof ArtifactQuote>

const markId = z.string().min(1).max(64)

/** From the page to the app. */
export const PageMessage = z.discriminatedUnion('type', [
  // The person chose to comment on this text.
  z.object({ type: z.literal('select'), quote: ArtifactQuote }),
  // The person clicked a mark.
  z.object({ type: z.literal('open'), id: markId }),
  // The marks that are on the page now.
  z.object({ type: z.literal('found'), ids: z.array(markId).max(1000) })
])
export type PageMessage = z.infer<typeof PageMessage>

/** From the app to the page. The port itself comes with `PageConnect`. */
export type AppMessage =
  // `select`: offer to comment on selected text.
  | { type: 'marks'; marks: ({ id: string } & ArtifactQuote)[]; select: boolean }
  // Scroll to this mark and make it stand out.
  | { type: 'focus'; id: string }

export type PageConnect = { type: 'ctxlayer:connect'; version: typeof PAGE_LINK_VERSION }
