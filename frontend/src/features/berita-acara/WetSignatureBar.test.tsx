import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, renderHook, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import { apiRequest } from '@/lib/api'
import { PermissionsProvider } from '@/lib/permissions'
import { useWetSignatureBlocked, WetSignatureBar } from './WetSignatureBar'
import type { WetSignatureStatus } from './wetScan'

vi.mock('@/lib/api', () => ({ apiRequest: vi.fn(), apiBlobRequest: vi.fn(), ApiError: class extends Error {} }))

let status: WetSignatureStatus

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return <QueryClientProvider client={client}><PermissionsProvider permissions={['bast.view', 'bast.manage']}>{children}</PermissionsProvider></QueryClientProvider>
}

function renderBar() {
  return render(<WetSignatureBar scheduleID="schedule-1" document="dp3" date="2026-10-12" label="DP3" />, { wrapper })
}

beforeEach(() => {
  vi.clearAllMocks()
  status = { supported: true, enabled: true, code: 'ABCD1234' }
  // Pindai lengkap tidak aktif: hanya status tanda tangan basah yang berlaku.
  vi.mocked(apiRequest).mockImplementation(async (path: string) => ({ data: path.includes('/full-scan') ? { supported: true } : status }))
})

test('renders nothing while wet-signature mode is off', async () => {
  status = { supported: true, enabled: false }
  const { container } = renderBar()
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/bast/wet-signature?schedule_id=schedule-1&document=dp3&date=2026-10-12'))
  expect(container).toBeEmptyDOMElement()
})

// The upload of the signed page is hidden (2026-12-08): the BA is printed
// with the signatory names and signed on paper.
test('shows nothing to upload while there is no scan', async () => {
  const { container } = renderBar()
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/bast/wet-signature?schedule_id=schedule-1&document=dp3&date=2026-10-12'))
  expect(container).toBeEmptyDOMElement()
})

test('an earlier scan can still be seen and deleted', async () => {
  status = { ...status, scan: { uploaded_at: '2026-10-12T01:00:00Z', valid: false } }
  renderBar()
  expect(await screen.findByText('Perlu ditandatangani ulang')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Lihat' })).toBeVisible()
  expect(screen.getByRole('button', { name: 'Hapus' })).toBeVisible()
  expect(screen.queryByText('Unggah ulang')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Cetak halaman tanda tangan' })).not.toBeInTheDocument()
})

test('finalizing never waits for a wet-signature scan', async () => {
  const blocked = renderHook(() => useWetSignatureBlocked('schedule-1', 'dp3', '2026-10-12'), { wrapper })
  await waitFor(() => expect(apiRequest).toHaveBeenCalled())
  expect(blocked.result.current).toBe(false)
})
