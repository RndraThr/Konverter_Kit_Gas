import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useObjectURL } from '@/lib/useObjectURL';
import { formatNik } from './identity';
import { IdentityAnswers } from './KtpConfirmation';
import { KtpPhoto } from './KtpPhoto';
import type { DistributionSlot } from './types';

/** The KTP of a linked recipient was photographed (again): held against the data, with its answers. */
export function KtpCheckDialog({ slot, photo, onClose, onChanged }: { slot: DistributionSlot; photo: File; onClose: () => void; onChanged: (slot: DistributionSlot) => void }) {
  const url = useObjectURL(photo);
  return <Dialog open onOpenChange={(open, details) => { if (!open && details.reason !== 'outside-press') onClose(); }}>
    <DialogContent className="max-h-[94dvh] gap-4 overflow-y-auto sm:max-w-lg">
      <div className="space-y-1 pr-8"><DialogTitle>Cek KTP · Nomor bagi #{slot.slot_number}</DialogTitle><DialogDescription>Cocokkan foto dengan data. Foto tetap dikirim di latar belakang.</DialogDescription></div>
      <KtpPhoto src={url} />
      <div><p className="text-lg font-extrabold">{slot.full_name}</p><p className="font-semibold tabular-nums">{formatNik(slot.nik)}</p><p className="text-sm text-muted-foreground">{[slot.address, slot.village, slot.district].filter(Boolean).join(', ')}</p></div>
      <IdentityAnswers key={slot.nik ?? ''} slot={slot} editable plain onSaved={onChanged} />
      <Button type="button" className="h-12 text-base font-semibold" disabled={typeof slot.confirmation?.ktp_farmer !== 'boolean'} onClick={onClose}>{typeof slot.confirmation?.ktp_farmer === 'boolean' ? 'Selesai' : 'Pilih petani atau bukan'}</Button>
    </DialogContent>
  </Dialog>;
}
