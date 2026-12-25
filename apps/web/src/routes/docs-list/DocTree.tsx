import { type CSSProperties, type ReactNode, useEffect, useRef } from 'react'
import { Button, Menu, Tooltip } from '@mantine/core'
import type { DocSummary } from '@ctxlayer/shared'
import { clickableRow } from '../../lib/a11y'
import { personLabel } from '../../lib/person'
import { isGitDoc, type TreeNode } from './helpers'
import { folderKey, type TreeExpansion } from './useTreeExpansion'

export interface DocTreeProps {
  node: TreeNode
  /** The repo this tree belongs to, or null for Home. */
  sourceId: string | null
  /** The doc in the preview pane. */
  activeId?: string
  expansion: TreeExpansion
  /** While the quick filter is on, every folder is open so matches show. */
  filtering: boolean
  onOpenDoc: (id: string) => void
  onSelectFolder: (sourceId: string | null, path: string | null) => void
  // Home only: git docs and folders follow their repo.
  onMoveDoc?: (doc: DocSummary) => void
  onRenameFolder?: (path: string) => void
  onDeleteFolder?: (path: string, descendantDocCount: number) => void
}

/** Folders and the docs in them, as one tree: sub-folders first, then docs. */
export function DocTree(props: DocTreeProps) {
  return <FolderBranch {...props} depth={0} />
}

function FolderBranch({ node, depth, ...rest }: DocTreeProps & { depth: number }) {
  const { sourceId, expansion, filtering } = rest
  const isRoot = node.path === null
  // Repos hold many folders with just a README: opening one also opens it.
  const only = node.docs.length === 1 && node.children.length === 0 ? node.docs[0] : undefined
  const key = folderKey(sourceId, node.path)
  const open = filtering || expansion.isOpen(key, isRoot)
  const path = node.path
  const row = {
    ...clickableRow(() => {
      rest.onSelectFolder(sourceId, path)
      if (!filtering) expansion.setOpen(key, !open)
      if (only && !isRoot && (filtering || !open)) rest.onOpenDoc(only.id)
    }),
    'aria-expanded': open
  }
  return (
    <>
      <div
        {...row}
        className="row-clickable doc-tree-row"
        style={depthStyle(depth)}
        title={path ?? node.label}
      >
        <span className="doc-tree-caret" data-open={open} aria-hidden>
          <svg viewBox="0 0 8 8" width="8" height="8" fill="currentColor" aria-hidden="true">
            <path d="M2 0.5 6.5 4 2 7.5Z" />
          </svg>
        </span>
        <TreeIcon kind="folder" />
        <span className="doc-tree-label" style={{ fontWeight: 600 }}>
          {node.label}
        </span>
        <span className="doc-tree-count">{node.descendantDocCount}</span>
        {path && rest.onRenameFolder && (
          <RowMenu label={`Actions for folder ${node.label}`}>
            <Menu.Item onClick={() => rest.onRenameFolder?.(path)}>Rename…</Menu.Item>
            <Menu.Item
              color="red"
              onClick={() => rest.onDeleteFolder?.(path, node.descendantDocCount)}
            >
              Delete…
            </Menu.Item>
          </RowMenu>
        )}
      </div>
      {open && (
        <>
          {node.children.map((child) => (
            <FolderBranch key={child.path} node={child} depth={depth + 1} {...rest} />
          ))}
          {node.docs.map((doc) => (
            <DocRow key={doc.id} doc={doc} depth={depth + 1} {...rest} />
          ))}
        </>
      )}
    </>
  )
}

function DocRow({
  doc,
  depth,
  activeId,
  filtering,
  onOpenDoc,
  onMoveDoc
}: {
  doc: DocSummary
  depth: number
} & Pick<DocTreeProps, 'activeId' | 'filtering' | 'onOpenDoc' | 'onMoveDoc'>) {
  const active = doc.id === activeId
  const ref = useRef<HTMLDivElement | null>(null)

  // Bring the open doc into view after a deep link, and again when the filter
  // is cleared and the full tree comes back around it.
  useEffect(() => {
    if (active) ref.current?.scrollIntoView?.({ block: 'nearest' })
  }, [active, filtering])

  return (
    <div
      ref={ref}
      {...clickableRow(() => onOpenDoc(doc.id))}
      className="row-clickable doc-tree-row"
      style={depthStyle(depth)}
      aria-current={active ? 'true' : undefined}
      title={`${doc.title}\n${doc.folder ?? ''}/${doc.slug}`}
    >
      <span className="doc-tree-caret" aria-hidden />
      <TreeIcon kind="doc" />
      <span className="doc-tree-label">{doc.title}</span>
      {doc.lockedAt !== null && (
        <Tooltip label={`Locked${doc.lockedBy ? ` by ${personLabel(doc.lockedBy)}` : ''}`}>
          <span className="doc-tree-count">locked</span>
        </Tooltip>
      )}
      {onMoveDoc && !isGitDoc(doc) && (
        <RowMenu label={`Actions for ${doc.title}`}>
          <Menu.Item onClick={() => onMoveDoc(doc)}>Move to folder…</Menu.Item>
        </RowMenu>
      )}
    </div>
  )
}

function RowMenu({ label, children }: { label: string; children: ReactNode }) {
  return (
    // The menu is a child of a clickable row, also through its portal: keep its
    // clicks from opening the doc or folding the folder.
    // biome-ignore lint/a11y/useKeyWithClickEvents: stopPropagation guard, not a control
    // biome-ignore lint/a11y/noStaticElementInteractions: same
    <span className="doc-tree-menu" onClick={(e) => e.stopPropagation()}>
      <Menu shadow="md" position="bottom-end" withinPortal>
        <Menu.Target>
          <Button size="compact-xs" variant="subtle" px={4} aria-label={label}>
            ⋯
          </Button>
        </Menu.Target>
        <Menu.Dropdown>{children}</Menu.Dropdown>
      </Menu>
    </span>
  )
}

function TreeIcon({ kind }: { kind: 'folder' | 'doc' }) {
  return (
    <svg
      className="doc-tree-icon"
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {kind === 'folder' ? (
        <path d="M1.5 3.5h4.5l1.5 2h7v7.5h-13Z" />
      ) : (
        <path d="M3.5 1.5h6l3 3v10h-9ZM9.5 1.5v3h3" />
      )}
    </svg>
  )
}

/** The row's level; the stylesheet turns it into indent and guide lines. */
function depthStyle(depth: number): CSSProperties {
  return { '--depth': depth } as CSSProperties
}
