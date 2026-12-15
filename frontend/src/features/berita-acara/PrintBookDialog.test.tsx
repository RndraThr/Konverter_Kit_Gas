import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import { apiBlobRequest, apiRequest } from '@/lib/api'
import { PermissionsProvider } from '@/lib/permissions'
import { MoveDateButton } from './MoveDateButton'
import { PrintBookDialog } from './PrintBookDialog'

vi.mock('@/lib/api', () => ({ apiRequest: vi.fn(), apiBlobRequest: vi.fn(), ApiError: class extends Error {} }))

function Wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return <QueryClientProvider client={client}><PermissionsProvider permissions={['bast.view', 'bast.manage']}>{children}</PermissionsProvider></QueryClientProvider>
}

beforeEach(() => {
  vi.clearAllMocks()
  URL.createObjectURL = vi.fn(() => 'blob:cetak')
  URL.revokeObjectURL = vi.fn()
})

const plan = {
  regency_name: 'Deli Serdang',
  sections: [
    { key: 'rakorda', label: 'Rakorda', number: 1, per_date: false, files: 1, dates: [{ date: '2026-11-27', files: 1 }] },
    { key: 'gas_lpg', label: 'BA Gas LPG', number: 2, per_date: false, files: 2, dates: [{ date: '2026-11-30', files: 1 }, { date: '2026-12-01', files: 1 }] },
    {
      key: 'ba_per_tanggal', label: 'BA per tanggal', number: 0, per_date: true, files: 3, dates: [{ date: '2026-11-30', files: 2 }, { date: '2026-12-01', files: 1 }],
      days: [
        { date: '2026-11-30', items: [{ label: 'DP3', number: 3, files: 1 }, { label: 'BA Perorangan', number: 4, files: 1 }] },
        { date: '2026-12-01', items: [{ label: 'DP3', number: 3, files: 1 }] },
      ],
    },
    { key: 'dokumen_pendukung', label: 'Dokumen Pendukung', number: 5, per_date: false, files: 3, dates: [{ date: '2026-11-29', files: 3 }] },
  ],
}

test('lists the BA sections in print order, dates only for per-date sections', async () => {
  vi.mocked(apiRequest).mockImplementation(async (path: string) => {
    if (path.includes('/print/plan')) return { data: plan }
    return { data: { id: 'job-1', status: 'done', done: 2, total: 2, filename: 'CETAK.pdf' } }
  })
  vi.mocked(apiBlobRequest).mockResolvedValue(new Blob(['%PDF']))
  render(<PrintBookDialog scheduleID="s-1" regencyName="Deli Serdang" onClose={() => {}} />, { wrapper: Wrapper })
  const list = await screen.findByRole('list', { name: 'Bagian BA' })
  expect([...list.querySelectorAll(':scope > li strong')].map((el) => el.textContent)).toEqual(['Rakorda', 'BA Gas LPG', 'BA per tanggal', 'Dokumen Pendukung'])
  expect(screen.getByRole('list', { name: 'Tanggal BA per tanggal' }).children).toHaveLength(2)
  expect(screen.getByText('4. BA Perorangan')).toBeVisible()
  expect(screen.queryByRole('list', { name: 'Tanggal BA Gas LPG' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Cetak BA Gas LPG' }))
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/bast/print?schedule_id=s-1&section=gas_lpg&part=full', { method: 'POST' }))
  await waitFor(() => expect(apiBlobRequest).toHaveBeenCalledWith('/api/v1/bast/print/job-1/file'))
  expect(await screen.findByTitle('PDF cetak')).toHaveAttribute('src', 'blob:cetak')
  fireEvent.click(screen.getByRole('button', { name: /^Cetak BA per tanggal Selasa, 1 Desember 2026$/ }))
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/bast/print?schedule_id=s-1&section=ba_per_tanggal&date=2026-12-01&part=full', { method: 'POST' }))
})

test('covers alone, the whole book and the kabupaten cover are printed apart', async () => {
  vi.mocked(apiRequest).mockImplementation(async (path: string) => {
    if (path.includes('/print/plan')) return { data: plan }
    return { data: { id: 'job-2', status: 'done', done: 1, total: 1, filename: 'COVER.pdf' } }
  })
  vi.mocked(apiBlobRequest).mockResolvedValue(new Blob(['%PDF']))
  render(<PrintBookDialog scheduleID="s-1" regencyName="Deli Serdang" onClose={() => {}} />, { wrapper: Wrapper })
  await screen.findByRole('list', { name: 'Bagian BA' })
  fireEvent.click(screen.getByRole('radio', { name: /Cover saja/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Cetak cover saja Rakorda' }))
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/bast/print?schedule_id=s-1&section=rakorda&part=covers', { method: 'POST' }))
  await screen.findByText(/siap/)
  fireEvent.click(screen.getByRole('button', { name: /Cetak semua/ }))
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/bast/print?schedule_id=s-1&part=covers', { method: 'POST' }))
  await screen.findByText(/cover semua BA siap/)
  fireEvent.click(screen.getByRole('checkbox', { name: /Copy/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Cetak cover saja Rakorda' }))
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/bast/print?schedule_id=s-1&section=rakorda&part=covers&copy=1', { method: 'POST' }))
  await screen.findByText(/cover Rakorda \(COPY\) siap/)
  fireEvent.click(screen.getByRole('button', { name: /Cover kabupaten/ }))
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/bast/print?schedule_id=s-1&part=regency&copy=1', { method: 'POST' }))
})

test('moving a BA sends the new date', async () => {
  const move = vi.fn().mockResolvedValue({})
  render(<MoveDateButton date="2026-12-02" label="BA Gas LPG" move={move} />, { wrapper: Wrapper })
  fireEvent.click(screen.getByRole('button', { name: /Pindah tanggal/ }))
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.change(screen.getByLabelText('Tanggal baru (sesuai kertas)'),{ target: { value: '2026-11-30' } })
  fireEvent.click(screen.getByRole('button', { name: 'Pindah' }))
  await waitFor(() => expect(move).toHaveBeenCalledWith('2026-11-30'))
})
