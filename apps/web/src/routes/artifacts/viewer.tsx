import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { Alert, Text } from '@mantine/core'
import { ARTIFACT_SANDBOX, artifactPath, THREAD_PARAM, type ArtifactQuote } from '@ctxlayer/shared'
import {
  ApiError,
  deleteArtifact,
  fetchArtifact,
  fetchArtifactComments,
  fetchArtifactViewUrl,
  revertArtifact
} from '../../lib/api'
import { markRead, refreshInbox, useInbox } from '../../lib/inbox'
import { signInPath } from '../../lib/return-to'
import { useDialogs } from '../../lib/dialogs'
import { useBusyAction } from '../../lib/use-busy'
import { useLoad } from '../../lib/use-load'
import { DocPathRedirect } from '../doc-path-redirect'
import { ArtifactBar } from './ArtifactBar'
import { CommentsPanel } from './CommentsPanel'
import { explain } from './helpers'
import { SharingDialog } from './SharingDialog'
import { usePageData } from './use-page-data'
import { usePageLink } from './use-page-link'
import { isPrivate } from './VisibilityBadge'

/**
 * One artifact at its permanent address (`artifactPath`), below a slim bar.
 * Mounted outside the app Shell on purpose: the page is the content, and the only
 * ctxlayer UI is the bar and, when opened, the comments.
 *
 * The page is untrusted script, so it runs in a sandboxed iframe on another
 * host. It is told only its own shared data and, when the reader may comment, which
 * of its texts have a comment (use-page-link.ts). Who published it is stated in the
 * bar's menu, outside the frame.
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
  // A link from a notification opens that thread.
  const [linked] = useState(() => new URLSearchParams(window.location.search).get(THREAD_PARAM))
  const [commenting, setCommenting] = useState(linked !== null)
  // Once opened, the comments stay, for text that was not sent (CommentsPanel).
  const opened = useRef(false)
  opened.current ||= commenting
  // The text a new comment is about, and the thread that was last pointed at.
  const [quote, setQuote] = useState<ArtifactQuote | null>(null)
  // Whether a new comment is being written. The page must not change what it is about.
  const drafting = useRef(false)
  const [active, setActive] = useState<{ id: string } | null>(linked ? { id: linked } : null)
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

  const canComment = !!artifact && artifact.level !== 'view'
  const comments = useLoad(
    async (signal) => (canComment ? await fetchArtifactComments(id, signal) : null),
    [id, canComment],
    { explain, onError: setError }
  )
  const threads = comments.data?.threads
  const marks = useMemo(
    () =>
      (threads ?? []).flatMap((t) => (t.quote && !t.resolvedAt ? [{ id: t.id, ...t.quote }] : [])),
    [threads]
  )
  const pageData = usePageData({
    artifactId: id,
    earlierVersion: previewRev !== null,
    onData: (data) => page.sendData(data)
  })
  const page = usePageLink({
    comments: canComment,
    marks,
    // A comment is stored with the published version, so not on an earlier one.
    select: previewRev === null,
    onSelect: (selected) => {
      if (drafting.current) {
        setCommenting(true)
        setError('First post or clear the comment you are writing.')
        return
      }
      setQuote(selected)
      setCommenting(true)
    },
    onOpen: (threadId) => {
      setActive({ id: threadId })
      setCommenting(true)
    },
    onData: pageData.handle
  })

  // Such a link can also be followed from the bell above this same page.
  const location = useLocation()
  const shownLocation = useRef(location.key)
  useEffect(() => {
    if (shownLocation.current === location.key) return
    shownLocation.current = location.key
    const threadId = new URLSearchParams(location.search).get(THREAD_PARAM)
    if (!threadId) return
    setActive({ id: threadId })
    setCommenting(true)
    void comments.reload()
  }, [location, comments.reload])

  // Opening the page is reading that it was shared.
  const loadedId = artifact?.id
  const inbox = useInbox()
  const shareIsNew = !!inbox?.items.some(
    (n) => n.kind === 'share' && n.artifactId === loadedId && !n.read
  )
  useEffect(() => {
    if (loadedId && shareIsNew) void markRead({ openedArtifact: loadedId }).catch(() => {})
  }, [loadedId, shareIsNew])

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
        : `The link stops working for everyone it is shared with${artifact?.isPublic ? ', and so does the public link' : ''}.`,
      confirmLabel: 'Delete',
      danger: true
    })
    if (!ok) return
    await run(async () => {
      await deleteArtifact(id)
      nav('/app/artifacts', { replace: true })
    }, 'Delete')
  }

  function closeComments() {
    setCommenting(false)
    if (!drafting.current) setQuote(null)
    setActive(null)
  }

  const revisionId = previewRev ?? artifact.currentRevId
  return (
    <div className="artifact-stage">
      <ArtifactBar
        artifact={artifact}
        previewRev={previewRev}
        busy={busy}
        commentsOpen={commenting}
        mentioned={(comments.data?.newMentions ?? 0) > 0}
        savesData={!!pageData.used?.canWrite}
        onComments={() => (commenting ? closeComments() : setCommenting(true))}
        onPreview={setPreviewRev}
        onRestore={restore}
        onShare={() => {
          setSharing(true)
          // Whether there is any data may have changed since.
          if (pageData.used) void reload()
        }}
        onDelete={remove}
      />
      <div className="artifact-page">
        {/* Keyed: a frame that changes src would add browser history entries. */}
        <ArtifactFrame
          key={revisionId}
          id={id}
          title={artifact.title}
          revisionId={revisionId}
          onLoad={(frame) => {
            pageData.reset()
            page.connect(frame)
          }}
        />
      </div>
      {opened.current && canComment && (
        <CommentsPanel
          artifactId={id}
          open={commenting}
          data={comments.data}
          reload={comments.reload}
          quote={quote}
          onQuote={setQuote}
          onDraft={(writing) => {
            drafting.current = writing
          }}
          active={active}
          found={page.found}
          onShow={(threadId) => {
            setActive({ id: threadId })
            page.focus(threadId)
            // On a phone the card covers the page.
            if (window.matchMedia('(max-width: 720px)').matches) closeComments()
          }}
          onSeen={() => Promise.all([reload(), refreshInbox()])}
          onClose={closeComments}
        />
      )}
      {sharing && (
        <SharingDialog
          artifact={artifact}
          usesData={pageData.used !== null}
          onChanged={() => {
            void pageData.refresh()
            return reload()
          }}
          onClose={() => setSharing(false)}
        />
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
  revisionId,
  onLoad
}: {
  id: string
  title: string
  revisionId: string
  onLoad: (frame: HTMLIFrameElement) => void
}) {
  const { data: view, error } = useLoad(
    (s) => fetchArtifactViewUrl(id, revisionId, s),
    [id, revisionId],
    { explain }
  )
  if (error) return <Unavailable message={error} />
  if (!view) return null
  return (
    <iframe
      src={view.url}
      title={title}
      sandbox={ARTIFACT_SANDBOX}
      referrerPolicy="no-referrer"
      onLoad={(e) => onLoad(e.currentTarget)}
    />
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
