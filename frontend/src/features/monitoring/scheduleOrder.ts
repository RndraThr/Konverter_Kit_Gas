import type { ScheduleRow } from './types';

// Kabupaten in the order they close by schedule: earliest Penutupan first,
// then the earliest start of distribution, the earliest day of any phase,
// and the name. One without any day goes last.
const NONE = '9999-12-31';
function firstOf(row: ScheduleRow, phase?: string) {
  return row.days.filter((d) => !phase || d.phase === phase).map((d) => d.day).sort()[0] ?? '';
}
function closingOf(row: ScheduleRow) {
  const closing = firstOf(row, 'penutupan');
  if (closing) return closing;
  const all = row.days.map((d) => d.day).sort();
  return all[all.length - 1] ?? NONE;
}
export function byClosing(a: ScheduleRow, b: ScheduleRow) {
  return closingOf(a).localeCompare(closingOf(b))
    || (firstOf(a, 'distribusi') || NONE).localeCompare(firstOf(b, 'distribusi') || NONE)
    || (firstOf(a) || NONE).localeCompare(firstOf(b) || NONE)
    || a.regency_name.localeCompare(b.regency_name, 'id');
}
