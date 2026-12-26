import { useState } from 'react'
import { Button, TextInput } from '@mantine/core'
import { useNavigate } from 'react-router-dom'
import { SortTh } from '../../components/admin-bits'
import { FormModalShell } from '../../components/form-modal-shell'
import { ListPageShell } from '../../components/list-page-shell'
import { ListSearch, ListToolbar, NoMatches } from '../../components/list-toolbar'
import { adminCreateProduct, fetchProducts } from '../../lib/api'
import { clickableRow } from '../../lib/a11y'
import { explain as explainBase } from '../../lib/explain'
import { useBusyAction } from '../../lib/use-busy'
import { useListSearch } from '../../lib/use-list-search'
import { useLoad } from '../../lib/use-load'
import { useSlugSuggest } from '../../lib/use-slug-suggest'
import { useTableSort } from '../../lib/use-table-sort'

/** Admin · Products. A product opens on its own page (product-page.tsx). */
export function AdminProducts() {
  const { data: products, error } = useLoad(fetchProducts, [], { explain })
  const [createOpen, setCreateOpen] = useState(false)
  const nav = useNavigate()
  const open = (id: string) => nav(`/app/admin/products/${encodeURIComponent(id)}`)
  const search = useListSearch(products, (p) => [p.displayName, p.slug, p.description])
  const sort = useTableSort(
    search.filtered,
    {
      displayName: (p) => p.displayName.toLowerCase(),
      slug: (p) => p.slug,
      description: (p) => p.description?.toLowerCase()
    },
    { key: 'displayName' }
  )
  const rows = sort.sorted

  return (
    <>
      <ListPageShell
        title="Admin · Products"
        action={<Button onClick={() => setCreateOpen(true)}>+ New product</Button>}
        toolbar={
          products && products.length > 0 ? (
            <ListToolbar shown={rows?.length} total={products.length} noun="product">
              <ListSearch
                label="Search products"
                placeholder="Search by name, slug or description…"
                value={search.query}
                onChange={search.setQuery}
              />
            </ListToolbar>
          ) : null
        }
        error={error}
        loading={!products && !error}
        empty={
          products && products.length === 0 ? (
            <>
              No products yet. Click <strong>+ New product</strong> to create the first one.
            </>
          ) : null
        }
      >
        {rows && rows.length === 0 && <NoMatches onClear={() => search.setQuery('')} />}
        {rows && rows.length > 0 && (
          <table className="data-table">
            <thead>
              <tr>
                <SortTh sort={sort} column="displayName" label="Display name" />
                <SortTh sort={sort} column="slug" label="Slug" />
                <SortTh sort={sort} column="description" label="Description" />
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id} {...clickableRow(() => open(p.id))}>
                  <td style={{ fontWeight: 500 }}>{p.displayName}</td>
                  <td className="text-muted">
                    <code>{p.slug}</code>
                  </td>
                  <td className="text-muted">{p.description ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </ListPageShell>

      {createOpen && (
        <CreateProductModal
          onClose={() => setCreateOpen(false)}
          onCreated={(id) => {
            setCreateOpen(false)
            open(id)
          }}
        />
      )}
    </>
  )
}

// Conditionally mounted by the caller, so state resets for free on close.
function CreateProductModal({
  onClose,
  onCreated
}: {
  onClose: () => void
  onCreated: (id: string) => void
}) {
  const [displayName, setDisplayName] = useState('')
  const slugField = useSlugSuggest('product', displayName)
  const [description, setDescription] = useState('')
  const { busy, error, run: withBusy } = useBusyAction({ explain })

  const submit = () =>
    withBusy(async () => {
      const created = await adminCreateProduct({
        slug: slugField.slug.trim(),
        displayName: displayName.trim(),
        description: description.trim() || null
      })
      onCreated(created.id)
    }, 'Create')

  return (
    <FormModalShell
      title="New product"
      error={error}
      busy={busy}
      submitLabel="Create"
      submitDisabled={!slugField.slug.trim() || !displayName.trim()}
      onSubmit={submit}
      onClose={onClose}
    >
      <TextInput
        label="Display name"
        value={displayName}
        onChange={(e) => setDisplayName(e.currentTarget.value)}
      />
      <TextInput
        label="Slug"
        value={slugField.slug}
        onChange={(e) => slugField.setSlug(e.currentTarget.value)}
        description="Auto-filled from the name; edit to customise. Must start with prod-."
      />
      <TextInput
        label="Description"
        placeholder="Optional"
        value={description}
        onChange={(e) => setDescription(e.currentTarget.value)}
      />
    </FormModalShell>
  )
}

export function explain(err: unknown): string {
  return explainBase(err, {
    403: 'Admin permission required.',
    409: 'That slug is already taken.'
  })
}
