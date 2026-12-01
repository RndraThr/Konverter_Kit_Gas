import { CloudOff, RefreshCw, TriangleAlert, UploadCloud } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { renewSession, sendRequest } from '@/lib/api';
import { actionLabels, resolve, sync, useOffline, type Op } from '@/lib/offline/offline';
import { startWorker } from '@/lib/offline/worker';
import { uploadQueue } from '@/lib/uploadQueue';
import { cn } from '@/lib/utils';

/** Whether the server is heard, and what waits on this device; it also sends it. */
export function OfflineIndicator() {
  const { offline, ops, syncing } = useOffline();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState('');
  const troubled = ops.filter((op) => op.status !== 'queued');
  const waiting = ops.length > 0;
  useEffect(() => { void startWorker(); }, []);
  useEffect(() => {
    const run = () => { void sync(sendRequest, renewSession); };
    run();
    window.addEventListener('online', run);
    // Without a word from the browser: the signal often comes back silently.
    const timer = window.setInterval(() => { if (waiting || offline) run(); }, 20_000);
    return () => { window.removeEventListener('online', run); window.clearInterval(timer); };
  }, [offline, waiting]);
  useEffect(() => {
    if (!offline) return;
    const timer = window.setInterval(() => { void renewSession().then(() => sync(sendRequest)).catch(() => undefined); }, 15_000);
    return () => window.clearInterval(timer);
  }, [offline]);
  useEffect(() => { if (!offline) uploadQueue.signalBack(); }, [offline]);
  useEffect(() => { if (!waiting) setOpen(false); }, [waiting]);
  const answer = async (op: Op, choice: 'mine' | 'server' | 'retry') => {
    setBusy(op.id);
    await resolve(op, choice, sendRequest).catch(() => toast.error('Belum berhasil. Coba lagi saat ada sinyal.'));
    setBusy('');
  };
  if (!offline && !waiting) return null;
  const label = troubled.length ? `${troubled.length} isian perlu dicek` : waiting ? `${ops.length} isian belum terkirim` : 'Tidak ada sinyal';
  return <Sheet open={open} onOpenChange={setOpen}>
    <Button type="button" variant="outline" size="sm" aria-label={label} title={label} className={cn('gap-1.5', troubled.length && 'border-destructive/50 text-destructive')} onClick={() => setOpen(true)}>
      {troubled.length ? <TriangleAlert aria-hidden="true" /> : offline ? <CloudOff aria-hidden="true" /> : <UploadCloud className="animate-pulse" aria-hidden="true" />}{waiting ? <span className="tabular-nums">{ops.length}</span> : null}<span className="hidden sm:inline">{troubled.length ? 'cek' : offline ? 'offline' : 'mengirim'}</span>
    </Button>
    <SheetContent className="w-full max-w-full gap-0 sm:max-w-md" aria-label="Isian di perangkat ini">
      <SheetHeader className="border-b p-5 pr-14"><SheetTitle>Isian di perangkat ini</SheetTitle>
        <SheetDescription>{offline ? 'Tidak ada sinyal. Isian tersimpan di sini dan dikirim otomatis saat online.' : syncing ? 'Sedang dikirim.' : 'Dikirim otomatis, berurutan.'} Jangan hapus data browser sebelum semuanya terkirim.</SheetDescription></SheetHeader>
      <ul className="min-h-0 flex-1 divide-y overflow-y-auto">{ops.map((op) => <li key={op.id} className="space-y-2 p-4">
        <p className="text-sm"><b>Nomor bagi #{op.number}</b> · {actionLabels[op.action]}</p>
        <p className={cn('text-xs', op.status === 'queued' ? 'text-muted-foreground' : 'font-semibold text-destructive')}>{op.status === 'queued' ? `Menunggu sejak ${new Date(op.created).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}` : op.message}</p>
        {op.status === 'conflict' ? <div className="grid grid-cols-2 gap-2">{op.action === 'link' || op.message?.includes('selesai') ? <span /> : <Button type="button" size="sm" variant="outline" disabled={busy !== ''} onClick={() => void answer(op, 'mine')}>Pakai isian saya</Button>}<Button type="button" size="sm" disabled={busy !== ''} onClick={() => void answer(op, 'server')}>Pakai data server</Button></div> : null}
        {op.status === 'failed' ? <div className="grid grid-cols-2 gap-2"><Button type="button" size="sm" variant="outline" disabled={busy !== ''} onClick={() => void answer(op, 'server')}>Buang</Button><Button type="button" size="sm" disabled={busy !== ''} onClick={() => void answer(op, 'retry')}><RefreshCw aria-hidden="true" />Coba lagi</Button></div> : null}
      </li>)}</ul>
      {!ops.length ? <p className="p-5 text-sm text-muted-foreground">Tidak ada yang menunggu.</p> : null}
    </SheetContent>
  </Sheet>;
}
