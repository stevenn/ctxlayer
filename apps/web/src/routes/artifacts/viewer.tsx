import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Alert, Text } from '@mantine/core'
import { ARTIFACT_SANDBOX, artifactPath } from '@ctxlayer/shared'
import {
  ApiError,
  deleteArtifact,
  fetchArtifact,
  fetchArtifactViewUrl,
  revertArtifact
} from '../../lib/api'
import { signInPath } from '../../lib/return-to'
import { useDialogs } from '../../lib/dialogs'
import { useBusyAction } from '../../lib/use-busy'
import { useLoad } from '../../lib/use-load'
import { DocPathRedirect } from '../doc-path-redirect'
import { ArtifactBar } from './ArtifactBar'
import { CommentsPanel } from './CommentsPanel'
import { explain } from './helpers'
import { SharingDialog } from './SharingDialog'
import { isPrivate } from './VisibilityBadge'

/**
 * One artifact at its permanent address (`artifactPath`), below a slim bar.
 * Mounted outside the app Shell on purpose: the page is the content, and the only
 * ctxlayer UI is the bar and, when opened, the comments.
 *
 * The page is untrusted script, so it runs in a sandboxed iframe on another
 * host, and nothing is exchanged with the frame: no postMessage in either
 * direction. Who published it is stated in the bar's menu, outside the frame.
 */
export function ArtifactViewer() {
  const { id = '' } = useParams()
  // A document in a root folder named "a" has the address /a/<slug>.md.
  if (id.endsWith('.md')) return <DocPathRedirect />
  // Remount per artifact, so no state carries over between two of them.
  return <Viewer key={id} id={id} />
}

function Viewer({ id }: { id: string }) {
  const nav = useNavigate()
  const dialogs = useDialogs()
  const [error, setError] = useState<string | null>(null)
  // An earlier version being looked at; null = the published one.
  const [previewRev, setPreviewRev] = useState<string | null>(null)
  const [sharing, setSharing] = useState(false)
  const [commenting, setCommenting] = useState(false)
  const { busy, run } = useBusyAction({ explain, setError })
  const { data: artifact, reload } = useLoad(
    async (signal) => {
      try {
        return await fetchArtifact(id, signal)
      } catch (err) {
        // No Shell around this route to send a signed-out visitor to sign-in.
        if (err instanceof ApiError && err.status === 401) {
          nav(signInPath(artifactPath(id)), { replace: true })
        }
        throw err
      }
    },
    [id],
    { explain, onError: setError }
  )

  const title = artifact?.title
  useEffect(() => {
    if (!title) return
    const before = document.title
    document.title = title
    return () => {
      document.title = before
    }
  }, [title])

  if (!artifact) return error ? <Unavailable message={error} /> : null

  const onlyTheirs = isPrivate(artifact)

  async function restore(revisionId: string) {
    await run(async () => {
      await revertArtifact(id, revisionId)
      setPreviewRev(null)
      await reload()
    }, 'Restore')
  }

  async function remove() {
    const ok = await dialogs.confirm({
      title: 'Delete this artifact?',
      message: onlyTheirs
        ? 'The link stops working.'
        : 'The link stops working for everyone it is shared with.',
      confirmLabel: 'Delete',
      danger: true
    })
    if (!ok) return
    await run(async () => {
      await deleteArtifact(id)
      nav('/app/artifacts', { replace: true })
    }, 'Delete')
  }

  const revisionId = previewRev ?? artifact.currentRevId
  return (
    <div className="artifact-stage">
      <ArtifactBar
        artifact={artifact}
        previewRev={previewRev}
        busy={busy}
        commentsOpen={commenting}
        onComments={() => setCommenting(!commenting)}
        onPreview={setPreviewRev}
        onRestore={restore}
        onShare={() => setSharing(true)}
        onDelete={remove}
      />
      <div className="artifact-page">
        {/* Keyed: a frame that changes src would add browser history entries. */}
        <ArtifactFrame key={revisionId} id={id} title={artifact.title} revisionId={revisionId} />
      </div>
      {commenting && (
        <CommentsPanel artifactId={id} onSeen={reload} onClose={() => setCommenting(false)} />
      )}
      {sharing && (
        <SharingDialog artifact={artifact} onChanged={reload} onClose={() => setSharing(false)} />
      )}
      {error && (
        <Alert
          className="artifact-error"
          color="red"
          radius="sm"
          withCloseButton
          onClose={() => setError(null)}
        >
          {error}
        </Alert>
      )}
    </div>
  )
}

function ArtifactFrame({
  id,
  title,
  revisionId
}: {
  id: string
  title: string
  revisionId: string
}) {
  const { data: view, error } = useLoad(
    (s) => fetchArtifactViewUrl(id, revisionId, s),
    [id, revisionId],
    { explain }
  )
  if (error) return <Unavailable message={error} />
  if (!view) return null
  return (
    <iframe src={view.url} title={title} sandbox={ARTIFACT_SANDBOX} referrerPolicy="no-referrer" />
  )
}

function Unavailable({ message }: { message: string }) {
  return (
    <div className="auth-shell">
      <div>
        <Text role="alert">{message}</Text>
        <Link to="/app/artifacts">All artifacts</Link>
      </div>
    </div>
  )
}
