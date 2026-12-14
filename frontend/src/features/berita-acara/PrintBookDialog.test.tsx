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

test('lists the dates with their BA and makes the PDF of one date', async () => {
  vi.mocked(apiRequest).mockImplementation(async (path: string) => {
    if (path.includes('/print/plan')) return { data: { regency_name: 'Deli Serdang', days: [{ date: '2026-11-30', items: [{ label: 'Rakorda', files: 1 }, { label: 'BA Gas LPG', files: 1 }] }] } }
    return { data: { id: 'job-1', status: 'done', done: 2, total: 2, filename: 'CETAK.pdf' } }
  })
  vi.mocked(apiBlobRequest).mockResolvedValue(new Blob(['%PDF']))
  render(<PrintBookDialog scheduleID="s-1" regencyName="Deli Serdang" onClose={() => {}} />, { wrapper: Wrapper })
  expect(await screen.findByText('BA Gas LPG')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Cetak' }))
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/bast/print?schedule_id=s-1&date=2026-11-30&part=full', { method: 'POST' }))
  await waitFor(() => expect(apiBlobRequest).toHaveBeenCalledWith('/api/v1/bast/print/job-1/file'))
  expect(await screen.findByTitle('PDF cetak')).toHaveAttribute('src', 'blob:cetak')
})

test('covers alone and the kabupaten cover are printed apart', async () => {
  vi.mocked(apiRequest).mockImplementation(async (path: string) => {
    if (path.includes('/print/plan')) return { data: { regency_name: 'Deli Serdang', days: [{ date: '2026-11-30', items: [{ label: 'Rakorda', files: 1 }] }] } }
    return { data: { id: 'job-2', status: 'done', done: 1, total: 1, filename: 'COVER.pdf' } }
  })
  vi.mocked(apiBlobRequest).mockResolvedValue(new Blob(['%PDF']))
  render(<PrintBookDialog scheduleID="s-1" regencyName="Deli Serdang" onClose={() => {}} />, { wrapper: Wrapper })
  expect(await screen.findByText('Rakorda')).toBeVisible()
  fireEvent.click(screen.getByRole('radio', { name: /Cover saja/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Cetak cover saja' }))
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/bast/print?schedule_id=s-1&date=2026-11-30&part=covers', { method: 'POST' }))
  await screen.findByText(/siap/)
  fireEvent.click(screen.getByRole('button', { name: /Cover kabupaten/ }))
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/bast/print?schedule_id=s-1&date=all&part=regency', { method: 'POST' }))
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
