import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { apiRequest } from '@/lib/api';
import { fullScanPath } from './fullScan';

type Props = {
  scheduleID: string;
  /** Full-scan key of the BA (closing-titik-serah@<location> for one titik serah). */
  document: string;
  /** The date open in the panel. */
  date: string;
  onPick: (date: string) => void;
};

const formatShort = (value: string) => new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${value}T00:00:00Z`));

/**
 * Dates on which this BA is already final or scanned. A BA stored on a date
 * outside the schedule is found with one click instead of guessing the date.
 */
export function FinalDateChips({ scheduleID, document, date, onPick }: Props) {
  const path = fullScanPath(scheduleID, document, '', 'dates').replace('&date=', '');
  const dates = useQuery({
    queryKey: ['bast', 'full-scan', 'dates', scheduleID, document],
    queryFn: () => apiRequest<{ data: string[] }>(path),
    enabled: scheduleID !== '' && document !== '' && !document.endsWith('@'),
  });
  const items = dates.data?.data ?? [];
  if (items.length === 0) return null;
  return <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground" role="group" aria-label="Tanggal yang sudah final">
    <span>Sudah final/dipindai di:</span>
    {items.map((value) => <Button key={value} size="xs" variant={value === date ? 'secondary' : 'outline'} aria-pressed={value === date} onClick={() => onPick(value)}>{formatShort(value)}</Button>)}
  </div>;
}
