import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarClock } from 'lucide-react';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError, apiRequest } from '@/lib/api';
import { useCan } from '@/lib/permissions';
import { fullScanPath } from './fullScan';

/** BA whose date is the distribution date of their recipients: never moved. */
export const datedByDistribution = new Set(['dp3', 'rekap-harian', 'ba-perorangan']);

type Props = {
  /** The current date of the BA (YYYY-MM-DD). */
  date: string;
  label: string;
  /** Sends the move; resolves when the server has moved the BA. */
  move: (to: string) => Promise<unknown>;
  onMoved?: (to: string) => void;
};

const formatDate = (value: string) => new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${value}T00:00:00Z`));

/** Move of a final BA (with or without its signed scan) through the full-scan route. */
export const moveFinal = (scheduleID: string, document: string, date: string) => (to: string) =>
  apiRequest(`${fullScanPath(scheduleID, document, date, 'move')}&to=${encodeURIComponent(to)}`, { method: 'POST' });

/**
 * "Pindah tanggal": a BA on the wrong date goes to the date written on the
 * paper (bast.manage). Opens in place, below its row, without a dialog; the
 * parent row should wrap (flex-wrap) so the panel takes the full width.
 */
export function MoveDateButton({ date, label, move, onMoved }: Props) {
  const canManage = useCan('bast.manage');
  const queryClient = useQueryClient();
  const inputID = useId();
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState(date);
  const mutation = useMutation({
    mutationFn: () => move(to),
    onSuccess: (response) => {
      setOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['bast'] });
      void queryClient.invalidateQueries({ queryKey: ['monitoring'] });
      // A moved BA that could not be finalized there says why.
      const result = (response as { data?: { finalized?: boolean; final_error?: string } } | undefined)?.data;
      if (result?.finalized === false) toast.warning(`${label} dipindah ke ${formatDate(to)}, tetapi belum final. ${result.final_error ?? ''}`.trim());
      else toast.success(`${label} dipindah ke ${formatDate(to)}.`);
      onMoved?.(to);
    },
    onError: (error) => toast.error(error instanceof ApiError || error instanceof Error ? error.message : 'Tanggal belum dapat dipindah.'),
  });
  if (!canManage || date === '') return null;
  return <>
    <Button variant={open ? 'secondary' : 'ghost'} size="sm" aria-expanded={open} onClick={() => { setTo(date); setOpen((value) => !value); }}><CalendarClock aria-hidden="true" />Pindah tanggal</Button>
    {open && <div className="grid basis-full gap-2 rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm" role="group" aria-label={`Pindah tanggal ${label}`}>
      <div className="flex flex-wrap items-end gap-2">
        <div className="grid gap-1">
          <Label htmlFor={inputID}>Tanggal baru (sesuai kertas)</Label>
          <Input id={inputID} type="date" className="w-44" value={to} onChange={(event) => setTo(event.target.value)} />
        </div>
        <Button size="sm" disabled={mutation.isPending || to === '' || to === date} onClick={() => mutation.mutate()}>{mutation.isPending ? 'Memindah...' : 'Pindah'}</Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Batal</Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {to !== '' && to !== date ? <>{formatDate(date)} → <strong className="text-foreground">{formatDate(to)}</strong>. </> : null}
        Pindaian dan final ikut pindah; versi di {formatDate(date)} beserta filenya di Drive diganti.
      </p>
    </div>}
  </>;
}
