import { ArtifactData, type ChangeArtifactDataRequest } from '@ctxlayer/shared'
import { request } from './core'

// One that hangs would hold up those after it.
const timeout = () => AbortSignal.timeout(20_000)

const path = (id: string, rest = '') => `/api/artifacts/${encodeURIComponent(id)}/data${rest}`

/** Null when `version` is still what the server has. */
export function fetchArtifactData(id: string, version?: string): Promise<ArtifactData | null> {
  const query = version ? `?version=${encodeURIComponent(version)}` : ''
  return request(path(id, query), (b) => (b === undefined ? null : ArtifactData.parse(b)), {
    signal: timeout()
  })
}

/** Without a `value`, this removes the entry. */
export function changeArtifactData(
  id: string,
  change: Omit<ChangeArtifactDataRequest, 'value'> & { value?: unknown }
): Promise<void> {
  return request(path(id), () => undefined, {
    method: 'PUT',
    body: JSON.stringify(change),
    signal: timeout()
  })
}

export function clearArtifactData(id: string): Promise<void> {
  return request(path(id), () => undefined, { method: 'DELETE' })
}

/** Let everyone who can view the page change its data, or only from comment on. */
export function setArtifactDataAccess(id: string, open: boolean): Promise<void> {
  return request(path(id, '/access'), () => undefined, {
    method: 'PUT',
    body: JSON.stringify({ open })
  })
}
