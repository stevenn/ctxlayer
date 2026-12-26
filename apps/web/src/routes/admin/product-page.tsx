import { useState } from 'react'
import { Alert, Button, Group, Stack, Text, TextInput } from '@mantine/core'
import { useNavigate, useParams } from 'react-router-dom'
import type { ProductRef } from '@ctxlayer/shared'
import { Section } from '../../components/admin-bits'
import { DetailPage, DetailPageLoading, SaveBar } from '../../components/detail-page'
import { adminDeleteProduct, adminPatchProduct, fetchProducts } from '../../lib/api'
import { useDialogs } from '../../lib/dialogs'
import { useBusyAction } from '../../lib/use-busy'
import { useListItem } from '../../lib/use-list-item'
import { explain } from './products'

const LIST = '/app/admin/products'

/** One product on its own page: `/app/admin/products/:id`. */
export function ProductPage() {
  const id = useParams().id ?? ''
  const { item, error, reload } = useListItem(fetchProducts, id, {
    explain,
    missing: 'This product does not exist (any more).'
  })
  if (!item) return <DetailPageLoading backTo={LIST} backLabel="Products" error={error} />
  return <ProductDetail product={item} reload={reload} />
}

function ProductDetail({ product, reload }: { product: ProductRef; reload: () => Promise<void> }) {
  const nav = useNavigate()
  const { confirm } = useDialogs()
  const [slug, setSlug] = useState(product.slug)
  const [displayName, setDisplayName] = useState(product.displayName)
  const [description, setDescription] = useState(product.description ?? '')
  const { busy, error, run: withBusy } = useBusyAction({ explain })

  const dirty =
    slug.trim() !== product.slug ||
    displayName.trim() !== product.displayName ||
    description.trim() !== (product.description ?? '')

  const save = () =>
    withBusy(async () => {
      const trimmedSlug = slug.trim()
      await adminPatchProduct(product.id, {
        // Send slug only when it changed, so a grandfathered (pre-prefix)
        // product can be edited without being forced to re-slug.
        ...(trimmedSlug !== product.slug ? { slug: trimmedSlug } : {}),
        displayName: displayName.trim(),
        description: description.trim() || null
      })
      await reload()
    }, 'Save')

  const remove = () =>
    withBusy(async () => {
      const ok = await confirm({
        title: 'Delete product?',
        message: `Delete product "${product.displayName}"? Its team links, and the access it grants to upstreams and tools, are removed.`,
        confirmLabel: 'Delete',
        danger: true
      })
      if (!ok) return
      await adminDeleteProduct(product.id)
      nav(LIST)
    }, 'Delete')

  return (
    <DetailPage
      backTo={LIST}
      backLabel="Products"
      title={product.displayName}
      subtitle={<code>{product.slug}</code>}
      alerts={
        error && (
          <Alert color="red" variant="light" radius="sm" mb="md">
            {error}
          </Alert>
        )
      }
      tabs={[
        {
          value: 'details',
          label: 'Details',
          content: (
            <>
              <Stack gap="xs">
                <TextInput
                  label="Display name"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.currentTarget.value)}
                />
                <TextInput
                  label="Slug"
                  value={slug}
                  onChange={(e) => setSlug(e.currentTarget.value)}
                />
                <TextInput
                  label="Description"
                  value={description}
                  onChange={(e) => setDescription(e.currentTarget.value)}
                />
                <SaveBar
                  dirty={dirty}
                  busy={busy}
                  disabled={!slug.trim() || !displayName.trim()}
                  onSave={save}
                  onReset={() => {
                    setSlug(product.slug)
                    setDisplayName(product.displayName)
                    setDescription(product.description ?? '')
                  }}
                />
              </Stack>
              <Section title="Delete">
                <Stack gap="xs">
                  <Text fz="sm">
                    Removes the product with its team links. Access rules that grant only this
                    product stop matching anyone.
                  </Text>
                  <Group>
                    <Button variant="default" color="red" disabled={busy} onClick={remove}>
                      Delete this product…
                    </Button>
                  </Group>
                </Stack>
              </Section>
            </>
          )
        }
      ]}
    />
  )
}
