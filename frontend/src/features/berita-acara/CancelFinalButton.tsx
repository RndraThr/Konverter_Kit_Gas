import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ApiError, apiRequest } from '@/lib/api';
import { useCan } from '@/lib/permissions';

type Props = { id: string; label: string };

function errorMessage(error: unknown) {
  return error instanceof ApiError ? error.message : 'Final belum dapat dihapus.';
}

/**
 * Cancels a final BA (kept in the history) and deletes the signed scan of its
 * date, so the BA can be uploaded again. Coordinators may do it (bast.manage).
 */
export function CancelFinalButton({ id, label }: Props) {
  const canManage = useCan('bast.manage');
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const cancel = useMutation({
    mutationFn: () => apiRequest(`/api/v1/bast/full-scan/final?id=${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => {
      setOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['bast'] });
      toast.success(`Final ${label} dihapus. BA bisa diunggah lagi.`);
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  if (!canManage) return null;
  return <>
    <Button variant="ghost" className="text-destructive hover:text-destructive" onClick={() => setOpen(true)}><Trash2 aria-hidden="true" />Hapus final</Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Hapus final {label}?</DialogTitle>
          <DialogDescription>Semua versi final dan pindaian tanggal ini dibatalkan, dan file PDF-nya dihapus dari Google Drive (tercatat di riwayat). BA kembali belum final dan bisa diunggah lagi. Untuk BA dobel di tanggal yang salah, pakai Pindah tanggal di kartu Pindai lengkap.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>Batal</Button>
          <Button variant="destructive" disabled={cancel.isPending} onClick={() => cancel.mutate()}>{cancel.isPending ? 'Menghapus...' : 'Hapus final'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
