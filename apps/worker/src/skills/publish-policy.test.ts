import { describe, expect, it } from 'vitest'
import { metadataLocked, parsePublishPolicy, publishNeedsReview } from './publish-policy'

const open = { SKILL_PUBLISH_POLICY: undefined }
const review = { SKILL_PUBLISH_POLICY: ' Review ' }
const live = { status: 'published', visibility: 'org', review_state: '' }
const draft = { status: 'draft', visibility: 'private', review_state: '' }

describe('publish policy', () => {
  it('defaults to open, and anything but "review" is open', () => {
    expect(parsePublishPolicy(open)).toBe('open')
    expect(parsePublishPolicy({ SKILL_PUBLISH_POLICY: 'strict' })).toBe('open')
    expect(parsePublishPolicy(review)).toBe('review')
  })

  it('only a non-admin under the review policy needs review', () => {
    expect(publishNeedsReview(open, 'user')).toBe(false)
    expect(publishNeedsReview(review, 'user')).toBe(true)
    expect(publishNeedsReview(review, 'admin')).toBe(false)
  })

  it('freezes metadata for a non-admin while live or in review, under review only', () => {
    expect(metadataLocked(review, live, 'user')).toBe(true)
    expect(metadataLocked(review, { ...draft, review_state: 'pending' }, 'user')).toBe(true)
    expect(metadataLocked(review, draft, 'user')).toBe(false)
    expect(metadataLocked(review, { ...draft, review_state: 'rejected' }, 'user')).toBe(false)
    expect(metadataLocked(review, live, 'admin')).toBe(false)
    expect(metadataLocked(open, live, 'user')).toBe(false)
    // A private-but-"published" legacy row is not live.
    expect(metadataLocked(review, { ...live, visibility: 'private' }, 'user')).toBe(false)
  })
})
