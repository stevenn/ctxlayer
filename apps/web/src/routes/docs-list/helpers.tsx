import { personLabel } from '../../lib/person'
import type { DocSummary } from '@ctxlayer/shared'
import { explain as explainBase } from '../../lib/explain'

export const EMPTY_DOCS: DocSummary[] = []

export const isGitDoc = (d: DocSummary): boolean => d.gitSourceId != null

export interface TreeNode {
  // Just the leaf segment, e.g. "v2" within "/specs/api/v2".
  label: string
  // Absolute path; null only for the root (Home, or a repo).
  path: string | null
  // Docs directly in this folder, by title.
  docs: DocSummary[]
  // Docs here and in every folder below. Also the delete gate's count.
  descendantDocCount: number
  children: TreeNode[]
}

/**
 * Build the folder tree of one group of docs. Folders only exist through the
 * docs in them, so the docs list is a complete source; ancestors that hold no
 * docs of their own are filled in on the way.
 */
export function buildTree(docs: DocSummary[], rootLabel: string): TreeNode {
  const newNode = (label: string, path: string | null): TreeNode => ({
    label,
    path,
    docs: [],
    descendantDocCount: 0,
    children: []
  })
  const root = newNode(rootLabel, null)
  const byPath = new Map<string, TreeNode>()
  for (const doc of docs) {
    let node = root
    node.descendantDocCount++
    let path = ''
    for (const segment of doc.folder?.slice(1).split('/') ?? []) {
      path += `/${segment}`
      let child = byPath.get(path)
      if (!child) {
        child = newNode(segment, path)
        byPath.set(path, child)
        node.children.push(child)
      }
      child.descendantDocCount++
      node = child
    }
    node.docs.push(doc)
  }
  for (const node of [root, ...byPath.values()]) {
    node.children.sort((a, b) => a.label.localeCompare(b.label))
    node.docs.sort((a, b) => a.title.localeCompare(b.title))
  }
  return root
}

export interface RepoGroup {
  sourceId: string
  tree: TreeNode
}

/** One tree per git source, sorted by repo name. */
export function groupCodeDocsByRepo(docs: DocSummary[]): RepoGroup[] {
  const bySource = new Map<string, DocSummary[]>()
  for (const d of docs) {
    if (!d.gitSourceId) continue
    const arr = bySource.get(d.gitSourceId)
    if (arr) arr.push(d)
    else bySource.set(d.gitSourceId, [d])
  }
  return [...bySource]
    .map(([sourceId, repoDocs]) => {
      const first = repoDocs[0]
      const label = first?.gitSourceName || first?.gitSourceSlug || 'Unknown repo'
      return { sourceId, tree: buildTree(repoDocs, label) }
    })
    .sort((a, b) => a.tree.label.localeCompare(b.tree.label))
}

/** Whether a folder and a title say the same thing ("aws-mail-job", "AwsMailJob"). */
export function isSameName(a: string, b: string): boolean {
  const key = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  return key(a) === key(b)
}

export function filterDocs(docs: DocSummary[], query: string): DocSummary[] {
  const q = query.trim().toLowerCase()
  if (!q) return docs
  return docs.filter((d) => {
    if (d.title.toLowerCase().includes(q)) return true
    if (d.slug.toLowerCase().includes(q)) return true
    if (d.folder?.toLowerCase().includes(q)) return true
    const creator = personLabel(d.createdBy).toLowerCase()
    if (creator.includes(q)) return true
    const editor = personLabel(d.updatedBy ?? d.createdBy).toLowerCase()
    if (editor.includes(q)) return true
    return false
  })
}

export function explain(err: unknown): string {
  return explainBase(err, {
    413: 'The markdown file is too large (max 2 MB).'
  })
}

export function formatRelative(ts: number): string {
  const diff = Math.floor(Date.now() / 1000) - ts
  if (diff < 60) return 'just now'
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)}d ago`
  return new Date(ts * 1000).toLocaleDateString()
}
