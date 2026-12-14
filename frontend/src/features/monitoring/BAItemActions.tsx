import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { apiRequest } from '@/lib/api';
import { useCan } from '@/lib/permissions';
import { datedByDistribution, MoveDateButton } from '../berita-acara/MoveDateButton';
import { fullScanPath } from '../berita-acara/fullScan';
import type { BAItem } from './types';

/** Archive BA: the monitoring type is also the API path of its uploads. */
const archivePaths = new Set(['rakorda', 'sosialisasi', 'training-10', 'training-10-recap', 'training-100']);

type Target = { move: (to: string) => Promise<unknown>; remove: () => Promise<unknown>; movable: boolean };

/** What a BA item of the check list points to: a signed scan or an archived sheet. */
export function baItemTarget(scheduleID: string, item: BAItem): Target | null {
  if (item.key.startsWith('scan:')) {
    const rest = item.key.slice('scan:'.length);
    const document = rest.slice(0, rest.lastIndexOf(':'));
    return {
      movable: !datedByDistribution.has(document.split('@')[0]),
      move: (to) => apiRequest(`${fullScanPath(scheduleID, document, item.date, 'move')}&to=${encodeURIComponent(to)}`, { method: 'POST' }),
      remove: () => apiRequest(`${fullScanPath(scheduleID, document, item.date, 'scan')}&final=cancel`, { method: 'DELETE' }),
    };
  }
  const archive = item.archive ?? item.type;
  if (item.key.startsWith('archive:') && archivePaths.has(archive)) {
    const id = encodeURIComponent(item.key.slice('archive:'.length));
    return {
      movable: true,
      move: (to) => apiRequest(`/api/v1/bast/${archive}/uploads/${id}/date`, { method: 'PUT', body: JSON.stringify({ date: to }) }),
      remove: () => apiRequest(`/api/v1/bast/${archive}/uploads/${id}`, { method: 'DELETE' }),
    };
  }
  return null;
}

/**
 * Pindah tanggal / Hapus for one BA in Monitoring Live: the same actions as
 * on the Berita Acara page, for a BA uploaded on the wrong date or twice.
 */
export function BAItemActions({ scheduleID, item }: { scheduleID: string; item: BAItem }) {
  const canManage = useCan('bast.manage');
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const target = baItemTarget(scheduleID, item);
  const remove = useMutation({
    mutationFn: () => target!.remove(),
    onSuccess: () => {
      setConfirming(false);
      void queryClient.invalidateQueries({ queryKey: ['monitoring'] });
      void queryClient.invalidateQueries({ queryKey: ['bast'] });
      toast.success(`${item.label} dihapus.`);
    },
    onError: (error) => toast.error(error.message),
  });
  if (!canManage || !target) return null;
  return <div className="flex flex-wrap items-center gap-1 border-t pt-2">
    {target.movable && <MoveDateButton date={item.date} label={item.label} move={target.move} />}
    {confirming
      ? <span className="flex items-center gap-1 text-xs">Hapus BA ini beserta file Drive-nya?
        <Button size="sm" variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate()}>Hapus</Button>
        <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Batal</Button>
      </span>
      : <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => setConfirming(true)}><Trash2 aria-hidden="true" />Hapus</Button>}
  </div>;
}
