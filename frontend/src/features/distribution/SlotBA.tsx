import { useQuery } from '@tanstack/react-query';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { apiBlobRequest } from '@/lib/api';
import { PdfPreview } from '../berita-acara/PdfPreview';
import { messageOf } from './identity';

export type SlotBATarget = { slotId: string; number: number; name?: string; date: string; programId: string; regencyId: string; /** Data on it that is still marked wrong. */ marked?: string[] };

/** The BA Perorangan of one number, made by the server from its data now. */
export function SlotBA({ target, onClose }: { target: SlotBATarget; onClose: () => void }) {
  const file = useQuery({
    queryKey: ['distribution', 'slot-ba', target.slotId, target.date], gcTime: 0, retry: false,
    queryFn: () => apiBlobRequest('/api/v1/bast/individual/bundles/preview', { method: 'POST', body: JSON.stringify({ program_id: target.programId, regency_id: target.regencyId, local_date: target.date.slice(0, 10), slot_id: target.slotId }) }),
  });
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="flex h-[94dvh] max-w-[calc(100%-1rem)] flex-col gap-3 sm:max-w-4xl">
      <div className="pr-8"><DialogTitle>BA Perorangan · {target.name || `Nomor bagi #${target.number}`}</DialogTitle>
        <DialogDescription>{target.marked?.length ? `Masih revisi pusat: ${target.marked.join(', ')}. Setelah dibetulkan, cetak ulang BA ini.` : `Nomor bagi #${target.number}`}</DialogDescription></div>
      <div className="min-h-0 flex-1 overflow-auto"><PdfPreview blob={file.data} isPending={file.isPending} isError={file.isError} label={`BA Perorangan nomor bagi ${target.number}`} errorDescription={file.isError ? messageOf(file.error, 'BA belum dapat dibuka.') : undefined} /></div>
    </DialogContent>
  </Dialog>;
}
