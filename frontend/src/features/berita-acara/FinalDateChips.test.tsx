import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { expect, test, vi } from 'vitest'
import { apiRequest } from '@/lib/api'
import { FinalDateChips } from './FinalDateChips'

vi.mock('@/lib/api', () => ({ apiRequest: vi.fn() }))

function Wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>
}

test('a BA final outside the schedule opens with one click', async () => {
  vi.mocked(apiRequest).mockResolvedValue({ data: ['2026-10-06'] })
  const onPick = vi.fn()
  render(<FinalDateChips scheduleID="s-1" document="closing-titik-serah@loc-1" date="2026-11-28" onPick={onPick} />, { wrapper: Wrapper })
  fireEvent.click(await screen.findByRole('button', { name: /6 Okt 2026/ }))
  expect(onPick).toHaveBeenCalledWith('2026-10-06')
  expect(vi.mocked(apiRequest).mock.calls[0][0]).toBe('/api/v1/bast/full-scan/dates?schedule_id=s-1&document=closing-titik-serah&location_id=loc-1')
})
