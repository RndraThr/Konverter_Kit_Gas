import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import { apiBlobRequest, apiRequest } from '@/lib/api'
import { ArchiveViewSwitch, UploadedPreview, useArchiveView } from './ArchivePreview'
import type { RakordaUpload } from './types'

vi.mock('@/lib/api', () => ({ apiRequest: vi.fn(), apiBlobRequest: vi.fn(), ApiError: class extends Error {} }))
vi.mock('./PdfPreview', () => ({ PdfPreview: ({ blob, label }: { blob?: Blob; label: string }) => <p>{blob ? `pdf ${label}` : 'loading'}</p> }))

const older: RakordaUpload = { id: 'u1', schedule_id: 's1', document_kind: 'rakorda', event_date: '2026-11-29', original_name: 'lama.pdf', mime_type: 'application/pdf', byte_size: 10, created_at: '2026-12-01T10:00:00Z' }
const newer: RakordaUpload = { ...older, id: 'u2', original_name: 'baru.pdf', created_at: '2026-12-02T10:00:00Z' }
let uploads: RakordaUpload[]

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

function Panel() {
  const archive = useArchiveView('rakorda', 's1', '2026-11-29')
  return <>
    {archive.latest && <ArchiveViewSwitch shown={archive.shown} count={archive.count} onChange={archive.setView} />}
    {archive.shown === 'uploaded' && archive.latest ? <UploadedPreview apiPath="rakorda" upload={archive.latest} label="Daftar Hadir RAKORDA" /> : <p>lembar kosong</p>}
  </>
}

beforeEach(() => {
  vi.clearAllMocks()
  uploads = [older, newer]
  vi.mocked(apiRequest).mockImplementation(async () => ({ data: uploads }))
  vi.mocked(apiBlobRequest).mockResolvedValue(new Blob(['%PDF']))
})

test('the newest uploaded sheet is the preview; the blank sheet is one click away', async () => {
  render(<Panel />, { wrapper })
  expect(await screen.findByRole('button', { name: 'Terunggah', pressed: true })).toBeVisible()
  expect(screen.getByText(/2 arsip/)).toBeVisible()
  await waitFor(() => expect(apiBlobRequest).toHaveBeenCalledWith('/api/v1/bast/rakorda/uploads/u2/content'))
  expect(await screen.findByText('pdf Daftar Hadir RAKORDA')).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: 'Lembar kosong' }))
  expect(screen.getByText('lembar kosong')).toBeVisible()
})

test('without an upload the blank sheet is shown, with no switch', async () => {
  uploads = []
  render(<Panel />, { wrapper })
  await waitFor(() => expect(apiRequest).toHaveBeenCalled())
  expect(screen.getByText('lembar kosong')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Terunggah' })).not.toBeInTheDocument()
})
