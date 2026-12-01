import { useEffect, useState } from 'react';
import { CheckCircle2, Circle, FileText, Link2, PackageCheck, Pencil, TriangleAlert } from 'lucide-react';
import { useMutation } from '@tanstack/react-query';
import { apiRequest } from '../../lib/api';
import { useCan } from '../../lib/permissions';
import type { DataResponse, DistributionSlot } from './types';
import { DocumentationSlot } from './DocumentationSlot';
import { failedMove, handoverChecks, hasEquipment, messageOf, movingMedia, readyToComplete } from './identity';
import { photoNote, photoState, PosGroup } from './PosGroup';
import { PosSectionShell } from './PosSectionShell';
import { RevisionDialog } from './RevisionDialog';
import { photoFlags } from './revisionFlags';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { cn } from '@/lib/utils';

/** Asks before the handover is completed. */
export function CompleteDialog({ slot, open, onOpenChange, onCompleted }: { slot: DistributionSlot; open: boolean; onOpenChange: (open: boolean) => void; onCompleted: (slot: DistributionSlot) => void }) {
  const complete = useMutation({
    mutationFn: () => apiRequest<DataResponse<DistributionSlot>>(`/api/v1/distribution/slots/${slot.slot_number}/complete?schedule_id=${encodeURIComponent(slot.schedule_id)}`, { method: 'POST' }),
    onSuccess: ({ data }) => { onOpenChange(false); onCompleted(data); },
  });
  return <AlertDialog open={open} onOpenChange={onOpenChange}><AlertDialogContent aria-label="Konfirmasi distribusi">
    <AlertDialogHeader><AlertDialogTitle>Konfirmasi distribusi</AlertDialogTitle><AlertDialogDescription>Pastikan penerima dan bukti penyerahan sudah benar. Aksi ini tidak dapat dibatalkan dari halaman ini.</AlertDialogDescription></AlertDialogHeader>
    {complete.isError ? <p className="text-sm text-destructive" role="alert">{messageOf(complete.error, 'Distribusi belum dapat diselesaikan.')}</p> : null}
    <AlertDialogFooter><AlertDialogCancel>Periksa lagi</AlertDialogCancel><Button disabled={complete.isPending} onClick={() => complete.mutate()}>{complete.isPending ? 'Menyelesaikan...' : 'Konfirmasi Penyerahan'}</Button></AlertDialogFooter>
  </AlertDialogContent></AlertDialog>;
}

/** POS Penyerahan: the photos, what has to be true first, and completing. */
export function SlotPenyerahanSection({ slot, onChanged, onLink, onShowBA }: { slot: DistributionSlot; onChanged: (slot: DistributionSlot) => void; /** To the recipient, for those who may link. */ onLink?: () => void; onShowBA?: () => void }) {
  const canComplete = useCan('distribution.pos_penyerahan');
  const [current, setCurrent] = useState(slot);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [revisionOpen, setRevisionOpen] = useState(false);
  useEffect(() => setCurrent(slot), [slot]);

  const publish = (next: DistributionSlot) => { setCurrent(next); onChanged(next); };
  const documentation = current.documentation.filter((item) => item.stage === 'penyerahan');
  const completed = current.status === 'completed';
  const open = current.status === 'open';
  const editable = canComplete && !completed;
  const checks = handoverChecks(current);
  const ready = readyToComplete(current);
  const hint = open ? 'Foto penyerahan boleh diambil dulu. Distribusi bisa diselesaikan setelah POS Dokumen menghubungkan penerima.'
    : !hasEquipment(current) ? 'Pilih mesin, konkit/reducer, dan selang di "Data peralatan" pada POS Dokumen.'
      : failedMove(current) ? 'Pemindahan foto gagal. Coba lagi dari foto terkait di POS Dokumen.'
        : movingMedia(current) ? 'Foto masih dipindahkan ke folder final setelah tanggal dan penerima diatur. Tunggu sebentar.' : '';

  return <PosSectionShell id="pos-penyerahan" label="POS Penyerahan" badge="POS Penyerahan" icon={<PackageCheck aria-hidden="true" />} title={completed ? 'Distribusi selesai' : open ? 'Foto penyerahan' : ready ? 'Siap diserahkan' : 'Lengkapi foto dan syarat'}
    state={completed ? 'done' : 'active'} status={completed ? 'Selesai' : undefined}>
    {current.needs_recompletion ? <Alert variant="destructive"><TriangleAlert aria-hidden="true" /><AlertDescription>Perlu diselesaikan ulang</AlertDescription></Alert> : null}
    {open ? <div className="space-y-2 rounded-xl bg-accent p-3 text-sm font-semibold text-accent-foreground sm:flex sm:items-center sm:justify-between sm:gap-3 sm:space-y-0"><p>Belum terhubung ke penerima. Foto boleh diambil, tetapi distribusi belum bisa selesai.</p>
      {onLink ? <Button type="button" variant="outline" size="sm" onClick={onLink}><Link2 aria-hidden="true" />Hubungkan</Button> : null}</div> : null}
    {documentation.length ? <PosGroup title="Foto penyerahan" state={photoState(documentation)} note={photoNote(documentation)}>
      <div className="grid gap-2.5">{documentation.map((item) => <div key={item.code} id={`doc-${item.code}`} className="scroll-mt-[calc(var(--app-header)+5rem)]"><DocumentationSlot slot={item} canManage={editable} flags={photoFlags(current)} canReplace={canComplete}
        onChanged={(next) => publish({ ...current, documentation: current.documentation.map((d) => d.code === next.code ? next : d) })} /></div>)}</div>
    </PosGroup> : null}
    {completed ? <>
      <p className="flex items-center gap-2 text-sm font-semibold text-primary"><CheckCircle2 className="size-5" aria-hidden="true" />Diserahkan {current.distributed_at ? new Date(current.distributed_at).toLocaleString('id-ID') : ''}</p>
      {onShowBA && current.distribution_date ? <Button type="button" variant="outline" className="w-full" onClick={onShowBA}><FileText aria-hidden="true" />Lihat BA Perorangan</Button> : null}
      {canComplete ? <Button type="button" variant="outline" className="w-full" onClick={() => setRevisionOpen(true)}><Pencil aria-hidden="true" />Buka revisi POS Penyerahan</Button> : null}
    </> : <>
      <PosGroup title="Syarat penyerahan" state={checks.every(([, ok]) => ok) ? 'done' : 'partial'} note={`${checks.filter(([, ok]) => ok).length} dari ${checks.length}`}>
        <ul className="grid gap-x-5 gap-y-1.5 @xl:grid-cols-2">{checks.map(([label, ok]) => <li key={label} className={cn('flex items-center gap-2 text-sm', !ok && 'text-muted-foreground')}>
          {ok ? <CheckCircle2 className="size-5 shrink-0 text-primary" aria-hidden="true" /> : <Circle className="size-5 shrink-0 text-input" aria-hidden="true" />}{label}<span className="sr-only">{ok ? ': sudah' : ': belum'}</span></li>)}</ul>
      </PosGroup>
      {hint ? <p className="text-xs font-medium text-accent-foreground">{hint}</p> : null}
      <div id="slot-complete" className="scroll-mt-[calc(var(--app-header)+5rem)]">{canComplete ? <Button className="h-12 w-full text-base font-semibold" disabled={!ready} onClick={() => setConfirmOpen(true)}><PackageCheck aria-hidden="true" />Selesaikan Distribusi</Button>
        : <p className="text-sm text-muted-foreground">Penyerahan diselesaikan oleh petugas POS Penyerahan.</p>}</div>
    </>}
    <CompleteDialog slot={current} open={confirmOpen} onOpenChange={setConfirmOpen} onCompleted={publish} />
    <RevisionDialog slot={current} stage="penyerahan" open={revisionOpen} onOpenChange={setRevisionOpen} onReopened={publish} />
  </PosSectionShell>;
}
