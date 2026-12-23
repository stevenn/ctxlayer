import { z } from 'zod'
import {
  ARTIFACT_DATA_MAX_BYTES,
  ArtifactDataKey,
  type ArtifactData,
  type ArtifactDataError
} from './artifact-data-types'

/**
 * The link between the artifact viewer and the script that ctxlayer adds to a
 * hosted page (docs/plan/Q-artifact-comments-and-data.md, phases 3 and 4). For
 * comments it carries places in the text and nothing else: no comment, no name. For
 * shared data it carries the entries, with the names of those who saved them.
 *
 * The page's own script runs next to ours and can send anything we can, so a
 * `PageMessage` is untrusted input. It may propose a quote; only the person
 * posts a comment, in the app. A change of data is refused unless the person just did
 * something in the page.
 */

export const PAGE_LINK_VERSION = 2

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
  z.object({ type: z.literal('found'), ids: z.array(markId).max(1000) }),
  // The page wants its data, and from then on every change to it. `n` is for the answer.
  z.object({ type: z.literal('data-load'), n: z.number() }),
  // Save an entry; without `json`, remove it.
  z.object({
    type: z.literal('data-change'),
    n: z.number(),
    key: ArtifactDataKey,
    personal: z.boolean(),
    json: z.string().max(ARTIFACT_DATA_MAX_BYTES).optional()
  })
])
export type PageMessage = z.infer<typeof PageMessage>

/** From the app to the page. The port itself comes with `PageConnect`. */
export type AppMessage =
  // `select`: offer to comment on selected text.
  | { type: 'marks'; marks: ({ id: string } & ArtifactQuote)[]; select: boolean }
  // Scroll to this mark and make it stand out.
  | { type: 'focus'; id: string }
  // The data as it is now. Comes before the answer to the request that asked for it.
  | ({ type: 'data' } & ArtifactData)
  // The answer to request `n`.
  | { type: 'data-done'; n: number; error?: PageDataError }

/** Why a request of the page failed. PUBLIC CONTRACT: hosted pages read these. */
export type PageDataError =
  | ArtifactDataError
  // The person did nothing in the page just before.
  | 'needs_action'
  // An earlier version is being looked at.
  | 'earlier_version'
  // No access, or no connection.
  | 'unavailable'

export type PageConnect = { type: 'ctxlayer:connect'; version: typeof PAGE_LINK_VERSION }
