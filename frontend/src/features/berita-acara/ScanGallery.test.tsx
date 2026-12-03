import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import { apiBlobRequest, apiRequest } from '@/lib/api'
import { ScanGallery } from './ScanGallery'
import type { ScanPreview } from './fullScan'

vi.mock('@/lib/api', () => ({ apiRequest: vi.fn(), apiBlobRequest: vi.fn(), ApiError: class extends Error {} }))
vi.mock('./PdfCanvasPreview', () => ({ default: ({ label }: { label: string }) => <p>{label}</p> }))

let preview: ScanPreview

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

beforeEach(() => {
  vi.clearAllMocks()
  preview = {
    page_count: 5,
    thumbs: [1, 3, 4],
    recipients: [
      { slot_number: 12, full_name: 'SUPRIYANTO', page_start: 1, page_end: 2 },
      { slot_number: 13, full_name: 'SITI', page_start: 3, page_end: 5 },
    ],
  }
  vi.mocked(apiRequest).mockImplementation(async () => ({ data: preview }))
  vi.mocked(apiBlobRequest).mockResolvedValue(new Blob(['%PDF']))
})

const gallery = () => render(<ScanGallery scheduleID="s1" document="ba-perorangan" date="2026-11-29" label="BA Perorangan" version="2026-12-03T16:58:58Z" />, { wrapper })

test('lists each recipient with a small thumbnail of their first page, loaded lazily', async () => {
  const { container } = gallery()
  expect(await screen.findByText('#12 SUPRIYANTO')).toBeVisible()
  expect(screen.getByText('#13 SITI')).toBeVisible()
  expect(screen.getByText('3 halaman')).toBeVisible()
  const images = container.querySelectorAll('img')
  expect(images).toHaveLength(2)
  expect(images[0].getAttribute('loading')).toBe('lazy')
  expect(images[0].getAttribute('src')).toContain('/full-scan/thumb?')
  expect(images[0].getAttribute('src')).toContain('page=1')
  expect(images[0].getAttribute('src')).toContain('v=2026-12-03')
  // The whole day's PDF is never requested.
  expect(apiBlobRequest).not.toHaveBeenCalled()
})

test("opens one recipient's pages only, one at a time", async () => {
  gallery()
  await userEvent.click(await screen.findByRole('button', { name: /#13 SITI/ }))
  expect(await screen.findByText(/BA Perorangan · #13 SITI halaman 3/)).toBeInTheDocument()
  expect(screen.getByText(/Halaman 1 dari 3/)).toBeVisible()
  expect(screen.getByRole('button', { name: /Sebelumnya/ })).toBeDisabled()
  await userEvent.click(screen.getByRole('button', { name: /Berikutnya/ }))
  expect(await screen.findByText(/#13 SITI halaman 4/)).toBeInTheDocument()
  expect(vi.mocked(apiBlobRequest).mock.calls.every(([path]) => String(path).includes('/full-scan/page?'))).toBe(true)
})

test('before the pages are mapped to recipients, pages are shown by number', async () => {
  preview = { ...preview, recipients: [] }
  gallery()
  expect(await screen.findByText(/sedang disiapkan server/)).toBeVisible()
  expect(screen.getByText('Halaman 5')).toBeVisible()
  expect(screen.getByText('Hal. 2')).toBeVisible()
})
