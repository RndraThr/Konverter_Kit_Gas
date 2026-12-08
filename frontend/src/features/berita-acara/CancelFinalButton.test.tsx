import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import { apiRequest } from '@/lib/api'
import { PermissionsProvider } from '@/lib/permissions'
import { CancelFinalButton } from './CancelFinalButton'

vi.mock('@/lib/api', () => ({ apiRequest: vi.fn(), ApiError: class extends Error {} }))

function wrapper(permissions: string[]) {
  return function Wrapper({ children }: { children: ReactNode }) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return <QueryClientProvider client={client}><PermissionsProvider permissions={permissions}>{children}</PermissionsProvider></QueryClientProvider>
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(apiRequest).mockResolvedValue({ data: { cancelled: true } })
})

test('a coordinator cancels the final after confirming', async () => {
  render(<CancelFinalButton id="doc-1" label="TKDN" />, { wrapper: wrapper(['bast.view', 'bast.manage']) })
  fireEvent.click(screen.getByRole('button', { name: /Hapus final/ }))
  expect(apiRequest).not.toHaveBeenCalled()
  fireEvent.click(screen.getAllByRole('button', { name: /Hapus final/ }).at(-1)!)
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/bast/full-scan/final?id=doc-1', { method: 'DELETE' }))
})

test('hidden without bast.manage', () => {
  const { container } = render(<CancelFinalButton id="doc-1" label="TKDN" />, { wrapper: wrapper(['bast.view']) })
  expect(container).toBeEmptyDOMElement()
})
