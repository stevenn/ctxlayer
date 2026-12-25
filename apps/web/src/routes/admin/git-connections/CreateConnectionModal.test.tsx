import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MantineProvider } from '@mantine/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// A connection can be made before any repository: name, provider and how to
// sign in. Nothing else is asked, and nothing is contacted.

const { api } = vi.hoisted(() => ({ api: { adminCreateGitConnection: vi.fn() } }))
vi.mock('../../../lib/api', () => api)

import { CreateConnectionModal } from './CreateConnectionModal'

function open() {
  const onCreated = vi.fn()
  render(
    <MantineProvider>
      <CreateConnectionModal onClose={() => {}} onCreated={onCreated} />
    </MantineProvider>
  )
  return onCreated
}

describe('CreateConnectionModal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.adminCreateGitConnection.mockResolvedValue({ id: 'conn9' })
  })

  it('creates with the defaults once it has a name', async () => {
    const onCreated = open()
    const create = screen.getByRole('button', { name: 'Create' })
    expect(create).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: ' Acme on GitHub ' } })
    fireEvent.click(create)
    await waitFor(() =>
      expect(api.adminCreateGitConnection).toHaveBeenCalledWith({
        displayName: 'Acme on GitHub',
        provider: 'github',
        baseUrl: undefined,
        readStrategy: 'shared_bearer',
        writeStrategy: 'user_bearer'
      })
    )
    expect(onCreated).toHaveBeenCalledWith('conn9')
  })

  it('refuses a host that is not https', () => {
    open()
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Acme' } })
    fireEvent.change(screen.getByLabelText('Host (optional)'), {
      target: { value: 'http://git.example.com' }
    })
    expect(screen.getByText('Must be an https:// address')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled()
  })
})
