import { Alert, Anchor } from '@mantine/core'

/**
 * Shown while the session behind an open doc has ended. The link opens a new
 * tab on purpose: unsent edits live only in this one. It goes to the app, not
 * to /sign-in, because the app sends people there only when it is needed.
 */
export function SignedOutNotice({ email, canEdit }: { email: string; canEdit: boolean }) {
  return (
    <Alert color="red" variant="light" radius="sm" title="You are signed out" role="alert">
      <Anchor href="/app/docs" target="_blank" rel="noopener" inherit>
        Sign in again
      </Anchor>{' '}
      as {email}.{' '}
      {canEdit
        ? 'Keep this tab open: it reconnects by itself, and then sends any changes that were not saved yet.'
        : 'This tab then reconnects by itself.'}
    </Alert>
  )
}
