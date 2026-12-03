import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { apiBlobRequest, apiRequest } from '@/lib/api'
import { ScanPdfViewer } from './ScanPdfViewer'

vi.mock('@/lib/api', () => ({ apiRequest: vi.fn(), apiBlobRequest: vi.fn(), ApiError: class extends Error {} }))
vi.mock('./scanPageRender', () => ({ renderScanPage: vi.fn(async () => {}) }))

// Only the pages the test says are near the screen intersect.
let near = new Set<number>()
class FakeObserver {
  constructor(private readonly callback: IntersectionObserverCallback) {}
  observe(target: Element) {
    const page = Number((target as HTMLElement).dataset.scanPage)
    if (near.has(page)) this.callback([{ isIntersecting: true, target } as IntersectionObserverEntry], this as unknown as IntersectionObserver)
  }
  disconnect() {}
}

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

beforeEach(() => {
  vi.clearAllMocks()
  near = new Set([1, 2])
  vi.stubGlobal('IntersectionObserver', FakeObserver)
  vi.mocked(apiRequest).mockResolvedValue({ data: { page_count: 145, thumbs: [1, 2, 3], recipients: [] } })
  vi.mocked(apiBlobRequest).mockResolvedValue(new Blob(['%PDF']))
})
afterEach(() => vi.unstubAllGlobals())

const viewer = () => render(<ScanPdfViewer scheduleID="s1" document="ba-perorangan" date="2026-11-29" label="BA Perorangan" version="v1" pageCount={145} />, { wrapper })

test('lays out every page like a PDF but fetches only the pages near the screen', async () => {
  const { container } = viewer()
  expect(container.querySelectorAll('[data-scan-page]')).toHaveLength(145)
  expect(screen.getByText('1 / 145')).toBeVisible()
  await waitFor(() => expect(apiBlobRequest).toHaveBeenCalledTimes(2))
  const pages = vi.mocked(apiBlobRequest).mock.calls.map(([path]) => String(path))
  expect(pages.every((path) => path.includes('/full-scan/page?'))).toBe(true)
  expect(pages.some((path) => path.endsWith('&page=1'))).toBe(true)
  expect(pages.some((path) => path.endsWith('&page=2'))).toBe(true)
  // Never the whole scan.
  expect(pages.some((path) => path.includes('/full-scan/scan'))).toBe(false)
})

test('shows the small thumbnail of a near page while the sharp page loads', async () => {
  vi.mocked(apiBlobRequest).mockReturnValue(new Promise(() => {}))
  const { container } = viewer()
  await waitFor(() => expect(container.querySelectorAll('img')).toHaveLength(2))
  expect(container.querySelector('img')?.getAttribute('src')).toContain('/full-scan/thumb?')
})

test('zooms in and out', async () => {
  viewer()
  await userEvent.click(screen.getByRole('button', { name: 'Perbesar' }))
  expect(screen.getByText('125%')).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: 'Perkecil' }))
  await userEvent.click(screen.getByRole('button', { name: 'Perkecil' }))
  expect(screen.getByText('75%')).toBeVisible()
})
