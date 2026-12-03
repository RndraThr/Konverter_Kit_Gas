import { expect, test } from 'vitest';
import { byClosing } from './scheduleOrder';
import type { ScheduleRow } from './types';

const row = (regency_name: string, days: [string, string][]) => ({ regency_name, days: days.map(([day, phase]) => ({ day, phase })) }) as unknown as ScheduleRow;

test('unfinished kabupaten go in the order they close, then by start of distribution and name', () => {
  const rows = [
    row('KAB. C', [['2026-12-04', 'distribusi'], ['2026-12-06', 'penutupan']]),
    row('KAB. A', [['2026-12-02', 'distribusi'], ['2026-12-05', 'penutupan']]),
    row('KAB. B', [['2026-12-01', 'distribusi'], ['2026-12-06', 'penutupan']]),
    row('KAB. D', []),
    row('KAB. E', [['2026-12-03', 'rakor']]),
  ];
  expect([...rows].sort(byClosing).map((r) => r.regency_name)).toEqual(['KAB. E', 'KAB. A', 'KAB. B', 'KAB. C', 'KAB. D']);
});
