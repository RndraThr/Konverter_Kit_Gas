import { CheckCircle2, CircleAlert, LoaderCircle } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Badge } from '../../components/ui/badge';
import { useJobs } from './api';
import type { Job } from './types';
import { jobOpen } from './types';

const kindLabel = { sync_sheet: 'Sinkron sheet', copy_files: 'Salin ke Drive' } as const;

function progress(job: Job) {
  if (!job.total) return jobOpen(job) ? 5 : 100;
  return Math.min(100, Math.round(((job.done + job.failed) / job.total) * 100));
}

function JobLine({ job }: { job: Job }) {
  const open = jobOpen(job);
  return <li className="space-y-1.5 rounded-md border p-3 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="flex items-center gap-2 font-medium">
        {open ? <LoaderCircle className="size-4 animate-spin text-primary" aria-hidden="true" />
          : job.status === 'failed' ? <CircleAlert className="size-4 text-destructive" aria-hidden="true" />
            : <CheckCircle2 className="size-4 text-primary" aria-hidden="true" />}
        {kindLabel[job.kind]}
      </span>
      <span className="text-xs text-muted-foreground">{job.created_by_name || 'Sistem'} · {new Date(job.created_at).toLocaleString('id-ID')}</span>
    </div>
    {open ? <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress(job)} aria-label={`Progres ${kindLabel[job.kind]}`}>
      <div className="h-full bg-primary transition-all" style={{ width: `${progress(job)}%` }} />
    </div> : null}
    <p className="text-muted-foreground">{job.status === 'pending' ? 'Menunggu antrean…' : job.message || '—'}</p>
    {job.error ? <p className="text-destructive">{job.error}</p> : null}
  </li>;
}

/** Recent jobs of a workbook; refreshes the given queries when a job finishes. */
export function JobStatus({ targetID, kind, limit = 3, onFinished }: { targetID: string; kind?: Job['kind']; limit?: number; onFinished?: (job: Job) => void }) {
  const jobs = useJobs(targetID);
  const client = useQueryClient();
  const seenOpen = useRef(new Set<string>());
  const list = (jobs.data?.data ?? []).filter((job) => !kind || job.kind === kind);

  useEffect(() => {
    for (const job of list) {
      if (jobOpen(job)) {
        seenOpen.current.add(job.id);
      } else if (seenOpen.current.has(job.id)) {
        seenOpen.current.delete(job.id);
        void client.invalidateQueries({ queryKey: ['pertamina', 'rows', targetID] });
        if (job.status === 'failed') toast.error(`${kindLabel[job.kind]} gagal: ${job.error || job.message}`);
        else toast.success(`${kindLabel[job.kind]} selesai: ${job.message}`);
        onFinished?.(job);
      }
    }
  }, [list, client, targetID, onFinished]);

  if (!list.length) return null;
  return <section aria-label="Riwayat proses" className="space-y-2">
    <div className="flex items-center gap-2"><h3 className="text-sm font-semibold">Proses terakhir</h3>{list.some(jobOpen) ? <Badge variant="secondary">Berjalan</Badge> : null}</div>
    <ul className="space-y-2">{list.slice(0, limit).map((job) => <JobLine key={job.id} job={job} />)}</ul>
  </section>;
}
