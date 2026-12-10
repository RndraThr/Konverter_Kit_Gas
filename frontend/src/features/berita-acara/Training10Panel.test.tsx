import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, test, vi } from 'vitest'
import { apiBlobRequest, apiRequest } from '@/lib/api'
import { PermissionsProvider } from '@/lib/permissions'
import { Training10Panel } from './Training10Panel'

vi.mock('@/lib/api', () => ({ apiRequest: vi.fn(), apiBlobRequest: vi.fn() }))

const settings = { schedule_id: 'schedule-1', training_10_location: 'Aula Kecamatan Tempe', training_10_row_count: 51, training_100_location: 'Balai Desa', training_100_row_count: 51 }

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(apiRequest).mockImplementation(async (path) => {
    if (path.includes('/settings')) return { data: settings }
    if (path.includes('/uploads')) return { data: [] }
    if (path.includes('/training-10/dates')) return { data: [{ local_date: '2026-10-05', recipient_count: 23, participant_count: 3 }] }
    throw new Error(`unexpected ${path}`)
  })
  vi.mocked(apiBlobRequest).mockResolvedValue(new Blob(['%PDF-preview'], { type: 'application/pdf' }))
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:preview') })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
})

test('uses the Training 10% endpoints and shows the first ten percent of the day', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><PermissionsProvider permissions={['bast.view', 'bast.manage']}>
    <Training10Panel scheduleID="schedule-1" regencyName="Wajo" programType="farmer" defaultDate="2026-10-03" />
  </PermissionsProvider></QueryClientProvider>)
  expect(await screen.findByTitle('Preview BA Training 10%')).toBeVisible()
  expect(screen.getByText('3 dari 23 penerima')).toBeVisible()
  expect(screen.getByLabelText('Lokasi kegiatan')).toHaveValue('Aula Kecamatan Tempe')
  await waitFor(() => expect(apiBlobRequest).toHaveBeenCalledWith('/api/v1/bast/training-10/preview', expect.objectContaining({ method: 'POST' })))
})

test('previews the recap of every distribution, dated on the last day', async () => {
  vi.mocked(apiRequest).mockImplementation(async (path) => {
    if (path.includes('/settings')) return { data: settings }
    if (path.includes('/uploads')) return { data: [] }
    if (path.includes('/training-10/dates')) return { data: [
      { local_date: '2026-12-05', recipient_count: 106, participant_count: 11 },
      { local_date: '2026-11-28', recipient_count: 70, participant_count: 7 },
      { local_date: '2026-11-27', recipient_count: 49, participant_count: 5 },
    ] }
    throw new Error(`unexpected ${path}`)
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><PermissionsProvider permissions={['bast.view', 'bast.manage']}>
    <Training10Panel scheduleID="schedule-1" regencyName="Banyumas" programType="farmer" defaultDate="2026-12-05" />
  </PermissionsProvider></QueryClientProvider>)
  const recap = await screen.findByRole('button', { name: /Rekap semua pembagian/ })
  expect(recap).toHaveTextContent('23 dari total 225 penerima')
  fireEvent.click(recap)
  expect(recap).toHaveAttribute('aria-pressed', 'true')
  expect(await screen.findByText(/BA Training 10% rekap · tertanggal Sabtu, 05 Desember 2026/)).toBeVisible()
  await waitFor(() => expect(apiBlobRequest).toHaveBeenCalledWith('/api/v1/bast/training-10/preview', expect.objectContaining({ body: JSON.stringify({ schedule_id: 'schedule-1', date: '2026-12-05', recap: true }) })))
  // The recap has its own archive: its signed scan is final apart from the dates.
  expect(screen.getByText('Arsip daftar hadir terisi')).toBeVisible()
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/bast/training-10-recap/uploads?schedule_id=schedule-1&date=2026-12-05'))
})

test('prints a blank manual sheet for any date, also before any distribution', async () => {
  vi.mocked(apiRequest).mockImplementation(async (path) => {
    if (path.includes('/settings')) return { data: settings }
    if (path.includes('/uploads')) return { data: [] }
    if (path.includes('/training-10/dates')) return { data: [] }
    throw new Error(`unexpected ${path}`)
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><PermissionsProvider permissions={['bast.view', 'bast.manage']}>
    <Training10Panel scheduleID="schedule-1" regencyName="Wajo" programType="farmer" defaultDate="2026-10-03" />
  </PermissionsProvider></QueryClientProvider>)
  const date = await screen.findByLabelText('Tanggal pelaksanaan')
  expect(screen.getByRole('button', { name: 'Manual (kosong)' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByText('Daftar kosong')).toBeVisible()
  await waitFor(() => expect(apiBlobRequest).toHaveBeenCalledWith('/api/v1/bast/training-10/preview',
    expect.objectContaining({ body: JSON.stringify({ schedule_id: 'schedule-1', date: (date as HTMLInputElement).value, blank: true }) })))

  // Per distribusi stays available: any date, the server prints the blank format.
  fireEvent.click(screen.getByRole('button', { name: 'Per distribusi' }))
  expect(screen.getByRole('button', { name: 'Per distribusi' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByLabelText('Tanggal pelaksanaan')).toBeVisible()
  await waitFor(() => expect(apiBlobRequest).toHaveBeenCalledWith('/api/v1/bast/training-10/preview',
    expect.objectContaining({ body: JSON.stringify({ schedule_id: 'schedule-1', date: (date as HTMLInputElement).value }) })))
})

test('sets the rows of the blank manual sheet', async () => {
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path.includes('/settings')) return { data: init?.method === 'PUT' ? { ...settings, ...JSON.parse(String(init.body)) } : settings }
    if (path.includes('/uploads')) return { data: [] }
    if (path.includes('/training-10/dates')) return { data: [] }
    throw new Error(`unexpected ${path}`)
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><PermissionsProvider permissions={['bast.view', 'bast.manage']}>
    <Training10Panel scheduleID="schedule-1" regencyName="Wajo" programType="farmer" defaultDate="2026-10-03" />
  </PermissionsProvider></QueryClientProvider>)
  const rows = await screen.findByLabelText('Jumlah baris')
  expect(rows).toHaveValue(51)
  fireEvent.change(rows, { target: { value: '3' } })
  expect(screen.getByText('Isi 5 sampai 500 baris.')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Simpan' })).toBeDisabled()
  fireEvent.change(rows, { target: { value: '30' } })
  fireEvent.click(screen.getByRole('button', { name: 'Simpan' }))
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/bast/schedules/schedule-1/settings',
    expect.objectContaining({ method: 'PUT', body: expect.stringContaining('"training_10_row_count":30') })))
})
