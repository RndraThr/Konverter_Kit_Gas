import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import { apiBlobRequest, apiRequest } from '@/lib/api'
import { PermissionsProvider } from '@/lib/permissions'
import { FullScanCard, ScanPagesDialog } from './FullScanBar'
import type { FullScanStatus } from './fullScan'
import { useWetSignatureBlocked } from './WetSignatureBar'

vi.mock('@/lib/api', () => ({ apiRequest: vi.fn(), apiBlobRequest: vi.fn(), ApiError: class extends Error {} }))
vi.mock('./PdfCanvasPreview', () => ({ default: ({ label }: { label: string }) => <p>{label}</p> }))

let full: FullScanStatus

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return <QueryClientProvider client={client}><PermissionsProvider permissions={['bast.view', 'bast.manage']}>{children}</PermissionsProvider></QueryClientProvider>
}

beforeEach(() => {
  vi.clearAllMocks()
  full = { supported: true, code: 'ABCD1234', page_count: 3 }
  vi.mocked(apiRequest).mockImplementation(async (path: string) => ({ data: path.includes('/full-scan') ? full : { supported: true, enabled: false } }))
})

// Uploads are hidden (2026-12-08): without a scan the card is not shown.
test('shows nothing while there is no scan', async () => {
  const { container } = render(<FullScanCard scheduleID="schedule-1" document="dp3" date="2026-10-12" label="DP3" />, { wrapper })
  await waitFor(() => expect(apiRequest).toHaveBeenCalled())
  expect(container).toBeEmptyDOMElement()
})

test('a scan is listed with its pages and whether it is ready', async () => {
  full = { ...full, scan: { uploaded_at: '2026-10-12T01:00:00Z', page_count: 3, valid: false } }
  render(<FullScanCard scheduleID="schedule-1" document="dp3" date="2026-10-12" label="DP3" />, { wrapper })
  expect(await screen.findByText('Pindaian DP3')).toBeVisible()
  expect(screen.getByText('Perlu dipindai ulang')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Hapus pindaian DP3' })).toBeVisible()
})

test('shows the split progress while the server works, and the failure when it fails', async () => {
  full = { ...full, processing: { status: 'processing', pages_done: 120, total_pages: 480, dates: ['2026-10-12', '2026-10-13'] } }
  const { unmount } = render(<FullScanCard scheduleID="schedule-1" document="ba-perorangan" date="2026-10-12" label="BA Perorangan" />, { wrapper })
  expect(await screen.findByText(/120 dari 480 halaman · 2 tanggal/)).toBeVisible()
  unmount()
  full = { ...full, processing: { status: 'failed', pages_done: 0, total_pages: 480, dates: ['2026-10-12'], error: 'PDF rusak' } }
  render(<FullScanCard scheduleID="schedule-1" document="ba-perorangan" date="2026-10-12" label="BA Perorangan" />, { wrapper })
  expect(await screen.findByRole('alert')).toHaveTextContent('PDF rusak')
})

test('a scan is viewed one page at a time', async () => {
  vi.mocked(apiBlobRequest).mockResolvedValue(new Blob(['%PDF']))
  render(<ScanPagesDialog scheduleID="schedule-1" document="ba-perorangan" date="2026-10-12" label="BA Perorangan" pageCount={3} onClose={() => {}} />, { wrapper })
  expect(await screen.findByText('Pindaian BA Perorangan halaman 1')).toBeInTheDocument()
  expect(vi.mocked(apiBlobRequest).mock.calls[0][0]).toContain('/full-scan/page?')
  expect(vi.mocked(apiBlobRequest).mock.calls[0][0]).toContain('&page=1')
  // The next page is fetched ahead, so turning the page is instant.
  await waitFor(() => expect(vi.mocked(apiBlobRequest).mock.calls.some(([path]) => String(path).includes('&page=2'))).toBe(true))
  await userEvent.click(screen.getByRole('button', { name: /Berikutnya/ }))
  expect(await screen.findByText('Pindaian BA Perorangan halaman 2')).toBeInTheDocument()
  expect(screen.getByText('Halaman 2 dari 3')).toBeVisible()
})

test('finalize waits only when the scan is for older content', async () => {
  // No scan: the system makes the BA, nothing to wait for.
  const none = renderHook(() => useWetSignatureBlocked('schedule-1', 'dp3', '2026-10-12'), { wrapper })
  await waitFor(() => expect(apiRequest).toHaveBeenCalled())
  expect(none.result.current).toBe(false)
  full = { ...full, scan: { uploaded_at: '2026-10-12T01:00:00Z', page_count: 3, valid: false } }
  const stale = renderHook(() => useWetSignatureBlocked('schedule-1', 'dp3', '2026-10-12'), { wrapper })
  await waitFor(() => expect(stale.result.current).toBe(true))
  full = { ...full, scan: { uploaded_at: '2026-10-12T01:00:00Z', page_count: 3, valid: true } }
  const ready = renderHook(() => useWetSignatureBlocked('schedule-1', 'dp3', '2026-10-12'), { wrapper })
  await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(6))
  expect(ready.result.current).toBe(false)
})

