import { Stack, Text, Title } from '@mantine/core'
import { Mascot } from '../components/mascot'
import { SearchPanel } from '../components/search/doc-search'

/**
 * The app home: search front-and-center over the whole doc library
 * (authored + git-synced) and shared artifacts. The browseable library lives at /app/docs.
 */
export function SearchHome() {
  return (
    <Stack gap="lg" maw={820} mx="auto" w="100%" pt="lg">
      <div style={{ textAlign: 'center' }}>
        <Title order={1}>
          Search
        </Title>
        <Text c="dimmed" fz="sm" mt={6}>
          Ask in plain language — results link straight to the relevant page or section.
        </Text>
      </div>
      {/* The mascot sits on the search box: this page waits on a question. */}
      <div className="mascot-perch">
        <Mascot size={32} mood="waiting" className="mascot-perched" />
        <SearchPanel />
      </div>
    </Stack>
  )
}
