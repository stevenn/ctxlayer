/**
 * One Durable Object per document. Realtime collab over the standard
 * y-websocket wire protocol with the WebSocket Hibernation API.
 *
 * Wire format (matches yjs/y-websocket so clients can stay generic):
 *   [type: varUint, payload...]
 *   type=0  Sync       (delegated to y-protocols/sync)
 *   type=1  Awareness  (encoded by y-protocols/awareness)
 *   type=3  QueryAwareness  (empty payload; reply with full awareness)
 *
 * Lifecycle:
 *   - Parent worker authenticates the upgrade (session cookie +
 *     canEditDoc / open-read), then forwards to this DO. Edit rights are
 *     fixed at that point: writes from sockets tagged read-only are never
 *     applied. The session is re-checked while the socket is open, so
 *     sign-out and suspend close it (`closeEndedSessions`).
 *   - With WS Hibernation, the JS instance can be evicted between
 *     events while sockets stay open. On the next message we
 *     reconstruct, lazy-load the Y.Doc from R2, and then send a
 *     syncStep1 to every still-attached socket asking them to resync
 *     any updates they applied between the last R2 write and the
 *     eviction. This closes the "lost in-memory updates" window.
 *   - On every applied update we schedule an R2 snapshot write
 *     (coalesced: one inflight at a time, latest-wins). This means
 *     R2 always lags the live Y.Doc by at most one write latency.
 *     For our doc sizes a write is ~50-150ms and well under one cent
 *     per active hour even at heavy typing rates.
 */

import { splitFrontmatter } from '@ctxlayer/shared'
import { DurableObject } from 'cloudflare:workers'
import * as Y from 'yjs'
import * as sync from 'y-protocols/sync'
import * as awarenessProtocol from 'y-protocols/awareness'
import * as encoding from 'lib0/encoding'
import * as decoding from 'lib0/decoding'
import type { Env } from '../env'
import { isDocLocked } from '../db/queries/docs'
import { activeSessionEpochs } from '../db/queries/users'
import { getDocGitOrigin, markGitDocLocallyEdited } from '../db/queries/git-sources'
import {
  readYjsSnapshot,
  writeYjsSnapshot,
  readSnapshotHash,
  readSourceMarkdown,
  writeMaterializedSnapshot,
  hashContent
} from '../storage/docs-r2'
import { COLLAB_FRAGMENT, yDocToBlocks } from './yjs-blocks'

// How long to trust the cached lock state for. Long enough to amortise
// the D1 read across rapid Yjs frames, short enough that a lock applied
// by an admin propagates in a few seconds.
const LOCK_CACHE_TTL_MS = 5_000

// How long to trust the last session check for. Same trade-off as the lock
// cache: at most one D1 read per window for the whole room.
const SESSION_CHECK_TTL_MS = 5_000

// Application close code: the session behind this socket has ended.
const CLOSE_SESSION_ENDED = 4401

// Debounce for the DO-triggered reindex (B2 / DO-owns-current-content):
// a materialised write lands per edit-drain, and embedding every burst
// would be wasteful. Fixed-from-first-write (not sliding), so search
// lags a live typing session by at most this much.
const REINDEX_DEBOUNCE_MS = 15_000

const MESSAGE_SYNC = 0
const MESSAGE_AWARENESS = 1
const MESSAGE_QUERY_AWARENESS = 3

// Sentinel origin for the R2 → Y.Doc rehydrate. The update observer
// checks this so initial load doesn't re-broadcast or schedule a
// duplicate write of the bytes we just read.
const LOAD_ORIGIN = Symbol('doc-room-do.load')

interface SocketAttachment {
  userId: string
  epoch: number
  canEdit: boolean
  /** Set once closed by the session check; frames still in flight are dropped. */
  ended?: boolean
}

export class DocRoomDO extends DurableObject<Env> {
  private doc: Y.Doc | null = null
  private awareness: awarenessProtocol.Awareness | null = null
  private docId: string | null = null
  private loadPromise: Promise<void> | null = null

  // R2 snapshot coalescing: at most one write inflight; latest pending
  // bytes win when the current write completes.
  private writeInFlight: Promise<void> | null = null
  private writePending: Uint8Array | null = null

  // Materialised-snapshot (snapshot.json) reconciliation. The DO is the
  // authority that keeps the blocks snapshot — what MCP get_doc /
  // search / GET /content read — in step with the live Y.Doc, instead
  // of trusting the best-effort client REST autosave. We skip the write
  // when the rendered content hasn't changed.
  private lastMaterialisedHash: string | null = null
  private materialisedHashLoaded = false

  // B2 (2026-08 review): the DO owns "current content", so a
  // materialised write also flips the git local-edits flag eagerly
  // (the cron-sync clobber guard) once per DO lifetime; the alarm
  // re-flags on every fire to cover a mid-session sync reset.
  private gitFlaggedSinceLoad = false

  // Set while the first content of a git doc is being recorded as its seed.
  private seedNote: Promise<void> | null = null

  // Lock-state cache so we don't D1-read on every Yjs frame. The
  // upgrade handler already tags new sockets read-only when the doc
  // is locked, but a peer that connected pre-lock would otherwise
  // keep writing through their stale `canEdit:true` attachment until
  // they reconnect. The cache catches that case with a small TTL.
  private lockCacheUntil = 0
  private isLockedCached = false

  private sessionCheckUntil = 0
  private sessionCheck: Promise<void> | null = null

  override async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url)
    // Internal control plane — only worker code holding the DO binding can
    // reach this (external traffic only arrives via the /collab upgrade
    // handler). Drops ALL live collab state so the next open re-seeds from
    // source.md; the git revert path calls it BEFORE deleting the R2
    // snapshots so a live instance can't rewrite them from memory.
    if (req.method === 'POST' && url.pathname === '/reset-content') {
      await this.resetContent()
      return new Response(null, { status: 204 })
    }
    // Git sync, before it refreshes a clean doc: drop the live state too, but
    // only if it still holds just what the editor loaded from the old file.
    if (req.method === 'POST' && url.pathname === '/reset-if-unedited') {
      if (!(await this.holdsOnlySeed())) return new Response(null, { status: 409 })
      await this.resetContent()
      return new Response(null, { status: 204 })
    }
    if (req.headers.get('upgrade') !== 'websocket') {
      return new Response('expected websocket upgrade', { status: 426 })
    }
    const docId = url.searchParams.get('docId')
    if (!docId) return new Response('missing docId', { status: 400 })
    const userId = req.headers.get('x-ctx-user-id') ?? ''
    const canEdit = req.headers.get('x-ctx-can-edit') === '1'
    const epoch = Number(req.headers.get('x-ctx-session-epoch') ?? Number.NaN)
    if (!userId || !Number.isInteger(epoch)) return new Response('missing user', { status: 401 })

    await this.ctx.storage.put('docId', docId)
    this.docId = docId

    const pair = new WebSocketPair()
    const [client, server] = [pair[0], pair[1]]
    server.serializeAttachment({ userId, epoch, canEdit } satisfies SocketAttachment)
    this.ctx.acceptWebSocket(server)

    return new Response(null, { status: 101, webSocket: client })
  }

  override async webSocketMessage(ws: WebSocket, data: ArrayBuffer | string): Promise<void> {
    if (typeof data === 'string') return // y-websocket is binary only
    // Before anything is applied or broadcast: every broadcast of content
    // starts from a message, so checking here covers receivers too.
    await this.closeEndedSessions()
    const attachment = (ws.deserializeAttachment() ?? {}) as Partial<SocketAttachment>
    if (attachment.ended) return
    await this.ensureLoaded()
    const buf = new Uint8Array(data)
    const decoder = decoding.createDecoder(buf)
    const messageType = decoding.readVarUint(decoder)
    const canEdit = attachment.canEdit === true

    switch (messageType) {
      case MESSAGE_SYNC: {
        const peekDecoder = decoding.clone(decoder)
        const syncSubType = decoding.readVarUint(peekDecoder)
        const isWrite =
          syncSubType === sync.messageYjsSyncStep2 || syncSubType === sync.messageYjsUpdate
        if (isWrite && !canEdit) return // silently drop writes from read-only peers
        if (isWrite && (await this.isLocked())) return // doc was locked while this peer was connected
        const encoder = encoding.createEncoder()
        encoding.writeVarUint(encoder, MESSAGE_SYNC)
        const wasEmpty = this.doc!.getXmlFragment(COLLAB_FRAGMENT).length === 0
        sync.readSyncMessage(decoder, encoder, this.doc!, ws)
        // Live updates only: a sync step 2 can carry edits made offline.
        if (syncSubType === sync.messageYjsUpdate && wasEmpty) this.noteSeed()
        if (encoding.length(encoder) > 1) ws.send(encoding.toUint8Array(encoder))
        // A client that greets us may hold edits it made while disconnected.
        // Ask for them; ours alone would leave its later edits undeliverable.
        if (syncSubType === sync.messageYjsSyncStep1 && canEdit) {
          ws.send(encodeSyncStep1(this.doc!))
        }
        return
      }
      case MESSAGE_AWARENESS: {
        awarenessProtocol.applyAwarenessUpdate(
          this.awareness!,
          decoding.readVarUint8Array(decoder),
          ws
        )
        return
      }
      case MESSAGE_QUERY_AWARENESS: {
        const states = this.awareness!.getStates()
        const encoder = encoding.createEncoder()
        encoding.writeVarUint(encoder, MESSAGE_AWARENESS)
        encoding.writeVarUint8Array(
          encoder,
          awarenessProtocol.encodeAwarenessUpdate(this.awareness!, [...states.keys()])
        )
        ws.send(encoding.toUint8Array(encoder))
        return
      }
    }
  }

  override async webSocketClose(ws: WebSocket): Promise<void> {
    await this.handleClose(ws)
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    await this.handleClose(ws)
  }

  private async handleClose(ws: WebSocket): Promise<void> {
    await this.ensureLoaded()
    // Drop this user's awareness entries that have no surviving sockets
    // owning the same userId. Best effort — peers also remove their
    // own state on `beforeunload`.
    const attachment = (ws.deserializeAttachment() ?? {}) as Partial<SocketAttachment>
    if (this.awareness && attachment.userId) {
      const survivors = this.ctx
        .getWebSockets()
        .filter((s) => s !== ws)
        .map((s) => (s.deserializeAttachment() ?? {}) as Partial<SocketAttachment>)
        .map((a) => a.userId)
      if (!survivors.includes(attachment.userId)) {
        const toDrop: number[] = []
        for (const [clientID, state] of this.awareness.getStates()) {
          const owner = (state as { user?: { id?: string } }).user?.id
          if (owner === attachment.userId) toDrop.push(clientID)
        }
        if (toDrop.length > 0) {
          awarenessProtocol.removeAwarenessStates(this.awareness, toDrop, this)
        }
      }
    }
  }

  // ----- internals --------------------------------------------------------

  /**
   * The editor fills an empty room with the text of a git file. That is a
   * load, not an edit: remember the hash of what it put there, so it does not
   * mark the doc as edited and stop it from syncing. The content is read
   * before the next message can change it.
   */
  private noteSeed(): void {
    const { doc, docId } = this
    if (!doc || !docId) return
    const blocks = yDocToBlocks(doc)
    if (blocks.length === 0) return
    this.seedNote = (async () => {
      if (!(await getDocGitOrigin(this.env, docId))) return
      // An empty file has nothing to load, so this was typed.
      const source = (await readSourceMarkdown(this.env, docId)) ?? ''
      if (!splitFrontmatter(source).body.trim()) return
      await this.ctx.storage.put('seedHash', await hashContent({ blocks }))
    })().catch((err) => console.error('doc-room-do: seed note failed', err))
  }

  private async isSeed(hash: string): Promise<boolean> {
    await this.seedNote
    return hash === (await this.ctx.storage.get<string>('seedHash'))
  }

  private async holdsOnlySeed(): Promise<boolean> {
    if ((await this.ctx.storage.get('docId')) === undefined) return false
    await this.ensureLoaded()
    return this.isSeed(await hashContent({ blocks: yDocToBlocks(this.doc!) }))
  }

  /**
   * Forget everything this instance knows about the doc (git revert).
   * Ordering matters: drain the in-flight R2 write first so it can't land
   * after the caller's snapshot delete; kill the pending reindex alarm,
   * which would otherwise re-flag `local_edits` and reindex the very
   * snapshot being discarded; close every socket so clients reconnect and
   * re-seed from the (fresh) source.md.
   */
  private async resetContent(): Promise<void> {
    this.writePending = null
    await this.writeInFlight?.catch(() => {})
    this.writeInFlight = null
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(4205, 'content-reset')
      } catch {
        // already closing
      }
    }
    this.doc?.destroy()
    this.doc = null
    this.awareness = null
    this.loadPromise = null
    this.lastMaterialisedHash = null
    this.materialisedHashLoaded = false
    this.gitFlaggedSinceLoad = false
    await this.seedNote
    this.seedNote = null
    await this.ctx.storage.delete(['reindexPending', 'seedHash'])
    await this.ctx.storage.deleteAlarm()
  }

  /**
   * TTL-cached lock check. Avoids a D1 read per Yjs frame while still
   * propagating a fresh lock within `LOCK_CACHE_TTL_MS`. A peer that
   * was tagged `canEdit: true` at upgrade time will eventually see
   * its writes dropped here once an admin flips the lock.
   */
  private async isLocked(): Promise<boolean> {
    const now = Date.now()
    if (now < this.lockCacheUntil) return this.isLockedCached
    if (!this.docId) return false
    try {
      this.isLockedCached = await isDocLocked(this.env, this.docId)
    } catch {
      // On D1 error, prefer "not locked" — better to let writes
      // through than to inadvertently freeze the doc.
      this.isLockedCached = false
    }
    this.lockCacheUntil = now + LOCK_CACHE_TTL_MS
    return this.isLockedCached
  }

  /**
   * Close every socket whose session has ended since it connected: signed
   * out (epoch moved on), suspended or deleted. Messages that arrive during
   * a check wait for the same check.
   */
  private async closeEndedSessions(): Promise<void> {
    if (Date.now() < this.sessionCheckUntil) return
    this.sessionCheck ??= this.checkSessions().finally(() => {
      this.sessionCheck = null
    })
    await this.sessionCheck
  }

  private async checkSessions(): Promise<void> {
    const open = this.ctx
      .getWebSockets()
      .map((ws) => ({ ws, attachment: ws.deserializeAttachment() as SocketAttachment | null }))
    const userIds = [...new Set(open.flatMap((s) => s.attachment?.userId ?? []))]
    let epochs: Map<string, number>
    try {
      epochs = await activeSessionEpochs(this.env, userIds)
    } catch (err) {
      // Like the lock check: a D1 error must not cost live editors their
      // work. The window is not extended, so the next message retries.
      console.error('doc-room-do: session check failed', err)
      return
    }
    for (const { ws, attachment } of open) {
      if (attachment && epochs.get(attachment.userId) === attachment.epoch) continue
      ws.serializeAttachment({ ...attachment, ended: true })
      try {
        ws.close(CLOSE_SESSION_ENDED, 'session-ended')
      } catch {
        // already closing
      }
    }
    this.sessionCheckUntil = Date.now() + SESSION_CHECK_TTL_MS
  }

  /**
   * Lazy load on first message after construct (cold start OR after a
   * hibernation wake). Idempotent + concurrent-safe. After load, sends
   * syncStep1 to every still-attached socket so peers re-send any
   * updates that landed in-memory but weren't yet persisted to R2.
   */
  private async ensureLoaded(): Promise<void> {
    if (this.doc && this.awareness) return
    this.loadPromise ??= this.doLoad()
    await this.loadPromise
  }

  private async doLoad(): Promise<void> {
    if (!this.docId) {
      this.docId = (await this.ctx.storage.get<string>('docId')) ?? null
    }
    const doc = new Y.Doc()
    if (this.docId) {
      const snapshot = await readYjsSnapshot(this.env, this.docId)
      if (snapshot && snapshot.byteLength > 0) {
        Y.applyUpdate(doc, snapshot, LOAD_ORIGIN)
      }
    }
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === LOAD_ORIGIN) return
      this.scheduleSnapshotWrite()
      const msg = encodeSyncUpdate(update)
      this.broadcast(msg, origin)
    })
    const awareness = new awarenessProtocol.Awareness(doc)
    awareness.setLocalState(null)
    awareness.on(
      'update',
      (
        { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
        origin: unknown
      ) => {
        const changed = [...added, ...updated, ...removed]
        const msg = encodeAwarenessFrame(awareness, changed)
        this.broadcast(msg, origin)
      }
    )
    this.doc = doc
    this.awareness = awareness

    // Reconcile the materialised snapshot from the freshly-loaded Y.Doc.
    // Heals docs whose blocks snapshot drifted from the collab state
    // (e.g. a doc edited then locked before the client autosave flushed)
    // the next time anyone opens them. Backgrounded so it can't delay
    // the first message.
    this.ctx.waitUntil(this.materialiseSnapshot())

    // Post-eviction resync: ask each still-attached socket for any
    // updates they applied locally but never made it to R2.
    this.broadcast(encodeSyncStep1(doc), undefined)
  }

  /**
   * Render the live Y.Doc to BlockNote blocks and write `snapshot.json`
   * when it differs from what's already there. This is the server-side
   * source of truth for the materialised body — the B2 decision from
   * the 2026-08 review: the DO owns "current content", so an actual
   * write here also triggers the reindex + git-divergence side effects
   * (`afterMaterialisedWrite`), making search consistency and the
   * cron-sync clobber guard independent of the tab lifecycle. The
   * client REST autosave stays the trigger for REVISIONS only (a
   * deliberate, user-meaningful act).
   */
  private async materialiseSnapshot(): Promise<void> {
    if (!this.doc || !this.docId) return
    let blocks: unknown[]
    try {
      blocks = yDocToBlocks(this.doc)
    } catch (err) {
      console.error('doc-room-do: yjs->blocks decode failed', err)
      return
    }
    const content = { blocks }
    let hash: string
    try {
      hash = await hashContent(content)
    } catch {
      return
    }
    if (!this.materialisedHashLoaded) {
      this.lastMaterialisedHash = await readSnapshotHash(this.env, this.docId).catch(() => null)
      this.materialisedHashLoaded = true
    }
    if (hash === this.lastMaterialisedHash) return
    try {
      await writeMaterializedSnapshot(this.env, this.docId, content)
      this.lastMaterialisedHash = hash
      // Empty renders carry no side effects: the first open of a
      // never-seeded doc (git-imported, client hasn't pushed blocks yet)
      // materialises an empty snapshot, and flagging git divergence for
      // that would freeze inbound sync on a pristine doc. The consumer
      // skips empty bodies anyway. Nor does the git text the editor loads:
      // it is no edit, and search has it from source.md.
      if (blocks.length > 0 && !(await this.isSeed(hash))) await this.afterMaterialisedWrite()
    } catch (err) {
      console.error('doc-room-do: materialised snapshot write failed', err)
    }
  }

  /**
   * Side effects of an actual materialised write (B2): flag git
   * divergence eagerly — it is the guard that stops the hourly cron
   * sync from clobbering an edit whose client autosave never flushed —
   * and schedule the (debounced) reindex alarm. The pending marker
   * lives in DO storage and the alarm survives eviction, so a tab that
   * closes inside the debounce window still gets indexed.
   */
  private async afterMaterialisedWrite(): Promise<void> {
    if (!this.docId) return
    if (!this.gitFlaggedSinceLoad) {
      this.gitFlaggedSinceLoad = true
      await markGitDocLocallyEdited(this.env, this.docId).catch((err) =>
        console.error('doc-room-do: git local-edits flag failed', err)
      )
    }
    await this.ctx.storage.put('reindexPending', true)
    if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(Date.now() + REINDEX_DEBOUNCE_MS)
    }
  }

  /**
   * Debounced reindex for DO-materialised content. `source: 'snapshot'`
   * tells the consumer to read snapshot.json (there is no revision row
   * for a materialised write); the consumer's unchanged-hash check makes
   * redundant fires cheap. On failure the pending marker is restored and
   * the alarm re-armed.
   */
  override async alarm(): Promise<void> {
    const docId = this.docId ?? ((await this.ctx.storage.get<string>('docId')) ?? null)
    const pending = await this.ctx.storage.get<boolean>('reindexPending')
    if (!docId || !pending) return
    await this.ctx.storage.delete('reindexPending')
    try {
      // Re-flag on every fire: a write-back/sync may have reset the git
      // state to clean mid-session while edits continued.
      await markGitDocLocallyEdited(this.env, docId)
      await this.env.DOC_REINDEX_QUEUE.send({
        docId,
        revisionId: 'do-materialise',
        source: 'snapshot'
      })
    } catch (err) {
      console.error('doc-room-do: reindex alarm failed; re-arming', err)
      await this.ctx.storage.put('reindexPending', true)
      await this.ctx.storage.setAlarm(Date.now() + REINDEX_DEBOUNCE_MS)
    }
  }

  private broadcast(msg: Uint8Array, skip: unknown): void {
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === skip) continue
      try {
        ws.send(msg)
      } catch {
        // Socket may be in a closing state.
      }
    }
  }

  private scheduleSnapshotWrite(): void {
    if (!this.doc || !this.docId) return
    this.writePending = Y.encodeStateAsUpdate(this.doc)
    if (this.writeInFlight) return
    this.writeInFlight = this.flushSnapshotQueue()
    // Keep the DO alive until the queue drains. Without this, an
    // idle eviction between webSocketMessage events can drop the
    // R2 write that was kicked off but not awaited inline.
    this.ctx.waitUntil(this.writeInFlight)
  }

  private async flushSnapshotQueue(): Promise<void> {
    try {
      while (this.writePending && this.docId) {
        const bytes = this.writePending
        this.writePending = null
        try {
          await writeYjsSnapshot(this.env, this.docId, bytes)
        } catch (err) {
          console.error('doc-room-do: yjs snapshot write failed', err)
          if (!this.writePending) this.writePending = bytes
          await new Promise((r) => setTimeout(r, 500))
        }
      }
      // Keep the read-facing blocks snapshot in step with the Yjs state
      // we just persisted. Coalesced with the queue, so at most one
      // decode+write per drain regardless of keystroke rate.
      await this.materialiseSnapshot()
    } finally {
      this.writeInFlight = null
    }
  }
}

function encodeSyncStep1(doc: Y.Doc): Uint8Array {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, MESSAGE_SYNC)
  sync.writeSyncStep1(encoder, doc)
  return encoding.toUint8Array(encoder)
}

function encodeSyncUpdate(update: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, MESSAGE_SYNC)
  encoding.writeVarUint(encoder, sync.messageYjsUpdate)
  encoding.writeVarUint8Array(encoder, update)
  return encoding.toUint8Array(encoder)
}

function encodeAwarenessFrame(
  awareness: awarenessProtocol.Awareness,
  clients: number[]
): Uint8Array {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, MESSAGE_AWARENESS)
  encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(awareness, clients))
  return encoding.toUint8Array(encoder)
}
