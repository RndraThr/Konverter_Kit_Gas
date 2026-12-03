import { useQuery } from '@tanstack/react-query';
import { FileText, ScanLine } from 'lucide-react';
import { useEffect, useState } from 'react';
import { DataState } from '@/components/DataState';
import { Button } from '@/components/ui/button';
import { apiBlobRequest, apiRequest } from '@/lib/api';
import { PdfPreview } from './PdfPreview';
import type { RakordaUpload } from './types';

type DataResponse<T> = { data: T };

/**
 * BA arsip (Rakorda, Sosialisasi, Training): setelah lembar bertanda tangan
 * diunggah, unggahan itulah preview utamanya; lembar kosong untuk dicetak
 * ulang tetap satu klik. Sama dengan aplikasi.
 */
export function useArchiveView(apiPath: string, scheduleID: string, date: string) {
  // Same query as the archive list below: loaded once, shared.
  const uploads = useQuery({
    queryKey: ['bast', apiPath, 'uploads', scheduleID, date],
    queryFn: () => apiRequest<DataResponse<RakordaUpload[]>>(`/api/v1/bast/${apiPath}/uploads?schedule_id=${encodeURIComponent(scheduleID)}&date=${encodeURIComponent(date)}`),
    enabled: Boolean(date),
  });
  const list = Array.isArray(uploads.data?.data) ? uploads.data.data.filter((item) => item?.id) : [];
  const latest = [...list].sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''))[0];
  const [view, setView] = useState<'uploaded' | 'blank' | null>(null);
  useEffect(() => { setView(null); }, [date]);
  const shown: 'uploaded' | 'blank' = latest ? view ?? 'uploaded' : 'blank';
  return {
    latest,
    count: list.length,
    shown,
    setView,
  };
}

type SwitchProps = { shown: 'uploaded' | 'blank'; count: number; onChange: (view: 'uploaded' | 'blank') => void };

export function ArchiveViewSwitch({ shown, count, onChange }: SwitchProps) {
  return <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Versi preview">
    <Button size="sm" variant={shown === 'uploaded' ? 'default' : 'outline'} aria-pressed={shown === 'uploaded'} onClick={() => onChange('uploaded')}><ScanLine aria-hidden="true" />Terunggah</Button>
    <Button size="sm" variant={shown === 'blank' ? 'default' : 'outline'} aria-pressed={shown === 'blank'} onClick={() => onChange('blank')}><FileText aria-hidden="true" />Lembar kosong</Button>
    <span className="text-xs text-muted-foreground">{shown === 'uploaded'
      ? (count > 1 ? `Lembar bertanda tangan terbaru (${count} arsip, lihat daftar di bawah).` : 'Lembar bertanda tangan yang diunggah.')
      : 'Lembar kosong untuk dicetak dan ditandatangani.'}</span>
  </div>;
}

type UploadedProps = { apiPath: string; upload: RakordaUpload; label: string };

/** The uploaded file itself: a PDF like any preview, a photo as is. */
export function UploadedPreview({ apiPath, upload, label }: UploadedProps) {
  const blob = useQuery({
    queryKey: ['bast', apiPath, 'upload-content', upload.id],
    queryFn: () => apiBlobRequest(`/api/v1/bast/${apiPath}/uploads/${encodeURIComponent(upload.id)}/content`),
    staleTime: Infinity,
  });
  const [url, setUrl] = useState('');
  const image = upload.mime_type !== 'application/pdf';
  useEffect(() => {
    if (!image || !blob.data) return;
    const next = URL.createObjectURL(blob.data);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob.data, image]);
  if (!image) return <PdfPreview blob={blob.data} isPending={blob.isPending} isError={blob.isError} label={label} errorDescription="Berkas terunggah belum dapat dimuat. Unduh dari daftar arsip." />;
  if (blob.isPending) return <DataState kind="loading" title="Memuat berkas" description={upload.original_name} />;
  if (blob.isError || !url) return <DataState kind="error" title="Berkas belum dapat dimuat" description="Unduh dari daftar arsip." />;
  return <div className="grid h-[75vh] place-items-center overflow-auto rounded-lg border bg-[#525659] p-3"><img src={url} alt={upload.original_name} className="max-h-full max-w-full bg-white shadow-md" /></div>;
}
