import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, Download, MapPin, Printer, Save, Signature } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { DataState } from '@/components/DataState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { ApiError, apiBlobRequest, apiRequest } from '@/lib/api';
import { useCan } from '@/lib/permissions';
import { uppercaseBusinessText } from '@/lib/text';
import type { ProgramType } from '../programs/types';
import { PdfPreview } from './PdfPreview';
import { SignatureSettingsPanel } from './SignatureSettingsPanel';
import { WetSignatureHint } from './WetSignatureBar';
import { ArchiveViewSwitch, UploadedPreview, useArchiveView } from './ArchivePreview';
import { RakordaArchive } from './RakordaArchive';
import type { ScheduleSettings, TrainingDate } from './types';

export type TrainingConfig = {
  apiPath: 'training-10' | 'training-100';
  name: string;
  documentTitle: string;
  locationKey: 'training_10_location' | 'training_100_location';
  /** Rows of the blank attendance list. */
  rowCountKey: 'training_10_row_count' | 'training_100_row_count';
  folder: string;
  filenamePrefix: string;
  /** Penjelasan cara peserta dipilih untuk tanggal tersebut. */
  participantRule: string;
  /** Boleh dicetak manual: daftar kosong untuk tanggal bebas (mis. sebelum distribusi), diisi dan ditandatangani basah. */
  manual?: boolean;
  /** Rekap seluruh pembagian di bawah daftar tanggal (Training 10%). */
  recap?: boolean;
};

type Props = { config: TrainingConfig; scheduleID: string; regencyName: string; programType: ProgramType };
type DataResponse<T> = { data: T };

const formatLocalDate = (value: string) => new Intl.DateTimeFormat('id-ID', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${value}T00:00:00Z`));

/** BA Training per tanggal distribusi (pola Rekap Harian): daftar tanggal di kiri, dokumen tanggal terpilih di kanan. */
export function TrainingPanel({ config, scheduleID, regencyName, programType }: Props) {
  const canManage = useCan('bast.manage');
  const queryClient = useQueryClient();
  const [chosenDate, setChosenDate] = useState('');
  const [location, setLocation] = useState('');
  const [showSignatures, setShowSignatures] = useState(false);
  const [manualChoice, setManualChoice] = useState<boolean | null>(null);
  const [recapChosen, setRecapChosen] = useState(false);
  const [manualDate, setManualDate] = useState(() => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' }));
  const apiBase = `/api/v1/bast/${config.apiPath}`;
  const enabled = programType === 'farmer';

  const settings = useQuery({ queryKey: ['bast', 'schedule-settings', scheduleID], queryFn: () => apiRequest<DataResponse<ScheduleSettings>>(`/api/v1/bast/schedules/${encodeURIComponent(scheduleID)}/settings`), enabled });
  const savedLocation = settings.data?.data[config.locationKey] ?? '';
  useEffect(() => setLocation(savedLocation), [savedLocation]);
  const savedRowCount = settings.data?.data[config.rowCountKey] ?? 0;
  const [rowCount, setRowCount] = useState(0);
  useEffect(() => setRowCount(savedRowCount), [savedRowCount]);
  const dates = useQuery({ queryKey: ['bast', config.apiPath, 'dates', scheduleID], queryFn: () => apiRequest<DataResponse<TrainingDate[]>>(`${apiBase}/dates?schedule_id=${encodeURIComponent(scheduleID)}`), enabled });
  const dateItems = dates.data?.data ?? [];
  // Manual: daftar kosong untuk tanggal bebas (Training sebelum distribusi).
  // Per distribusi tanpa distribusi selesai: tanggal bebas, server mencetak
  // format kosong sampai peserta tanggal itu ada.
  const noDistribution = dates.isSuccess && dateItems.length === 0;
  const manual = Boolean(config.manual && (manualChoice ?? noDistribution));
  const freeDate = manual || noDistribution;
  // Rekap: 10% dari total semua pembagian, peserta dari tanggal terakhir dulu
  // (server memilih), bertanggal distribusi terakhir.
  const recapTotal = dateItems.reduce((sum, item) => sum + item.recipient_count, 0);
  const recapCount = Math.ceil(recapTotal / 10);
  const lastDate = dateItems.reduce((last, item) => (item.local_date > last ? item.local_date : last), '');
  const recap = Boolean(config.recap && recapChosen && !manual && lastDate);
  const distributionDate = dateItems.some((item) => item.local_date === chosenDate) ? chosenDate : dateItems[0]?.local_date ?? '';
  const selectedDate = recap ? lastDate : freeDate ? manualDate : distributionDate;
  const selected = manual || recap ? undefined : dateItems.find((item) => item.local_date === selectedDate);
  // Lokasi boleh kosong: dicetak kosong.
  const ready = /^\d{4}-\d{2}-\d{2}$/.test(selectedDate);
  const preview = useQuery({
    queryKey: ['bast', config.apiPath, 'preview', scheduleID, selectedDate, savedLocation, savedRowCount, manual, recap],
    queryFn: () => apiBlobRequest(`${apiBase}/preview`, { method: 'POST', body: JSON.stringify({ schedule_id: scheduleID, date: selectedDate, ...(manual ? { blank: true } : {}), ...(recap ? { recap: true } : {}) }) }),
    enabled: enabled && ready,
  });
  // Once the signed sheets are uploaded, they are the preview (blank sheet on request).
  // The recap has its own archive (its signed scan is final apart from the dates).
  const archivePath = recap ? `${config.apiPath}-recap` : config.apiPath;
  const archive = useArchiveView(archivePath, scheduleID, selectedDate);
  const saveLocation = useMutation({
    mutationFn: async () => {
      const current = settings.data?.data;
      if (!current) throw new Error('Pengaturan belum dimuat');
      return apiRequest<DataResponse<ScheduleSettings>>(`/api/v1/bast/schedules/${encodeURIComponent(scheduleID)}/settings`, { method: 'PUT', body: JSON.stringify({ ...current, [config.locationKey]: uppercaseBusinessText(location), updated_at: undefined }) });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['bast', 'schedule-settings', scheduleID] }); toast.success(`Lokasi ${config.name} tersimpan.`); },
    onError: (error) => toast.error(error instanceof ApiError || error instanceof Error ? error.message : 'Permintaan belum dapat diproses.'),
  });
  const saveRowCount = useMutation({
    mutationFn: async () => {
      const current = settings.data?.data;
      if (!current) throw new Error('Pengaturan belum dimuat');
      return apiRequest<DataResponse<ScheduleSettings>>(`/api/v1/bast/schedules/${encodeURIComponent(scheduleID)}/settings`, { method: 'PUT', body: JSON.stringify({ ...current, [config.rowCountKey]: rowCount, updated_at: undefined }) });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['bast', 'schedule-settings', scheduleID] }); toast.success(`Jumlah baris ${config.name} tersimpan.`); },
    onError: (error) => toast.error(error instanceof ApiError || error instanceof Error ? error.message : 'Permintaan belum dapat diproses.'),
  });
  const rowCountValid = Number.isInteger(rowCount) && rowCount >= 5 && rowCount <= 500;

  if (programType === 'fisherman') return <DataState kind="empty" title={`${config.name} Nelayan belum tersedia`} description="Format daftar hadir saat ini mengikuti program Petani." />;
  if (dates.isPending || settings.isPending) return <DataState kind="loading" title={`Memuat ${config.name}`} description="Menyiapkan tanggal distribusi selesai." />;
  if (dates.isError || settings.isError) return <DataState kind="error" title={`${config.name} belum dapat dimuat`} description="Periksa koneksi lalu coba kembali." action={{ label: 'Coba lagi', onClick: () => { dates.refetch(); settings.refetch(); } }} />;

  const fileName = `${config.filenamePrefix}${manual ? '-MANUAL' : recap ? '-REKAP' : ''}-${regencyName}-${selectedDate}.pdf`;
  const downloadPreview = () => {
    if (!preview.data) return;
    const url = URL.createObjectURL(preview.data); const anchor = document.createElement('a'); anchor.href = url; anchor.download = fileName; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const printPreview = () => {
    if (!preview.data) return;
    const url = URL.createObjectURL(preview.data); const frame = document.createElement('iframe'); frame.style.display = 'none'; frame.src = url; document.body.appendChild(frame); frame.onload = () => { frame.contentWindow?.print(); setTimeout(() => { frame.remove(); URL.revokeObjectURL(url); }, 1000); };
  };
  const locationDirty = uppercaseBusinessText(location).trim() !== savedLocation.trim();

  return <div className="grid gap-5">
    {showSignatures && <SignatureSettingsPanel scheduleID={scheduleID} date={selectedDate} document={config.apiPath} documentLabel={config.name} />}

    <div className="grid gap-5 xl:grid-cols-[19rem_minmax(0,1fr)]">
      <Card className="self-start">
        <CardHeader><CardTitle className="flex items-center gap-2 text-base"><CalendarDays className="size-4 text-primary" />{manual ? 'Tanggal kegiatan' : 'Tanggal distribusi'}</CardTitle></CardHeader>
        <CardContent className="grid gap-2">
          {config.manual && <div role="group" aria-label="Cara cetak" className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1 text-sm">
            <button type="button" aria-pressed={!manual} onClick={() => setManualChoice(false)} className="rounded-md px-2 py-1.5 font-medium text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs">Per distribusi</button>
            <button type="button" aria-pressed={manual} onClick={() => setManualChoice(true)} className="rounded-md px-2 py-1.5 font-medium text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs">Manual (kosong)</button>
          </div>}
          {freeDate && <div className="grid gap-2">
            <label className="grid gap-1.5 text-sm font-medium">Tanggal pelaksanaan
              <Input type="date" aria-label="Tanggal pelaksanaan" value={manualDate} onChange={(e) => setManualDate(e.target.value)} />
            </label>
            <div className="grid gap-1.5">
              <label htmlFor={`${config.apiPath}-rows`} className="text-sm font-medium">Jumlah baris</label>
              <div className="flex gap-2">
                <Input id={`${config.apiPath}-rows`} type="number" inputMode="numeric" min={5} max={500} value={rowCount || ''} disabled={!canManage} aria-invalid={!rowCountValid}
                  onChange={(e) => setRowCount(Math.trunc(Number(e.target.value)))} onKeyDown={(e) => { if (e.key === 'Enter' && rowCountValid && rowCount !== savedRowCount) saveRowCount.mutate(); }} />
                {canManage && <Button variant="outline" disabled={!rowCountValid || rowCount === savedRowCount || saveRowCount.isPending} onClick={() => saveRowCount.mutate()}><Save aria-hidden="true" />{saveRowCount.isPending ? 'Menyimpan...' : 'Simpan'}</Button>}
              </div>
              {!rowCountValid && <p className="text-xs text-destructive">Isi 5 sampai 500 baris.</p>}
            </div>
            {manual
              ? <p className="text-xs leading-5 text-muted-foreground">Daftar hadir kosong {savedRowCount} baris untuk Training yang dilakukan sebelum distribusi. Cetak, isi dan tanda tangan basah, lalu unggah hasil scan di arsip di bawah dengan tanggal yang sama.</p>
              : <p className="text-xs leading-5 text-muted-foreground">Belum ada distribusi selesai di {regencyName}: preview berupa format kosong. Peserta terisi otomatis setelah penyerahan diselesaikan.</p>}
          </div>}
          {!manual && dateItems.map((item) => <button key={item.local_date} type="button" aria-pressed={!recap && item.local_date === selectedDate} onClick={() => { setChosenDate(item.local_date); setRecapChosen(false); }}
            className="flex min-h-16 w-full items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left transition-colors hover:bg-muted aria-pressed:border-primary aria-pressed:bg-primary/5">
            <span><strong className="block text-sm">{formatLocalDate(item.local_date)}</strong><span className="text-xs text-muted-foreground">{item.participant_count === item.recipient_count ? `${item.recipient_count} penerima` : `${item.participant_count} dari ${item.recipient_count} penerima`}</span></span>
            <Badge variant="secondary" className="shrink-0">{item.participant_count} peserta</Badge>
          </button>)}
          {config.recap && !manual && dateItems.length > 0 && <button type="button" aria-pressed={recap} onClick={() => setRecapChosen(true)}
            className="mt-1 flex min-h-16 w-full items-center justify-between gap-3 rounded-lg border border-dashed px-3 py-2 text-left transition-colors hover:bg-muted aria-pressed:border-solid aria-pressed:border-primary aria-pressed:bg-primary/5">
            <span><strong className="block text-sm">Rekap semua pembagian</strong><span className="text-xs text-muted-foreground">{recapCount} dari total {recapTotal} penerima</span></span>
            <Badge variant="secondary" className="shrink-0">{recapCount} peserta</Badge>
          </button>}
          {!manual && <p className="pt-1 text-xs leading-5 text-muted-foreground">{config.participantRule}</p>}
          {config.recap && !manual && dateItems.length > 0 && <p className="text-xs leading-5 text-muted-foreground">Rekap: 10% dari total semua pembagian, diambil dari tanggal distribusi terakhir mulai dari atas; bila belum cukup ditambah dari tanggal sebelumnya. Nomor dimulai dari 1.</p>}
        </CardContent>
      </Card>

      <div className="grid min-w-0 gap-4">
        <Card>
          <CardHeader className="border-b"><div className="flex flex-wrap items-center justify-between gap-3"><div><CardTitle>{recap ? 'Rekap semua pembagian' : ready ? formatLocalDate(selectedDate) : config.documentTitle}</CardTitle><p className="mt-1 text-sm text-muted-foreground">{config.documentTitle}{manual ? ' manual' : recap ? ` rekap · tertanggal ${formatLocalDate(selectedDate)}` : ''} · {regencyName} · disimpan ke {config.folder}</p></div><Badge variant="outline">{manual ? 'Daftar kosong' : `${recap ? recapCount : selected?.participant_count ?? 0} peserta`}</Badge></div></CardHeader>
          <CardContent className="grid gap-4 pt-5">
            <div className="flex flex-wrap items-end gap-2">
              <div className="grid min-w-64 flex-1 gap-1.5 sm:max-w-md">
                <span className="flex items-center gap-1.5 text-sm font-medium"><MapPin className="size-3.5 text-primary" aria-hidden="true" />Lokasi kegiatan</span>
                {recap
                  ? <p className="rounded-md border px-3 py-2 text-sm text-muted-foreground">Otomatis dari titik serah peserta rekap (POS Dokumen).</p>
                  : selected?.handover_location
                  ? <p className="rounded-md border px-3 py-2 text-sm"><strong>{selected.handover_location}</strong><span className="block text-xs text-muted-foreground">Otomatis dari titik serah peserta (POS Dokumen).</span></p>
                  : <Input id={`${config.apiPath}-location`} aria-label="Lokasi kegiatan" value={location} disabled={!canManage} placeholder="Peserta belum punya titik serah; isi lokasi" onChange={(e) => setLocation(uppercaseBusinessText(e.target.value))} />}
              </div>
              {canManage && !recap && !selected?.handover_location && <Button variant="outline" disabled={!location.trim() || !locationDirty || saveLocation.isPending} onClick={() => saveLocation.mutate()}><Save aria-hidden="true" />{saveLocation.isPending ? 'Menyimpan...' : 'Simpan lokasi'}</Button>}
              <div className="flex flex-wrap gap-2 sm:ml-auto">
                <Button variant="outline" disabled={!preview.data} onClick={printPreview}><Printer aria-hidden="true" />Cetak</Button>
                <Button variant="outline" disabled={!preview.data} onClick={downloadPreview}><Download aria-hidden="true" />Unduh PDF</Button>
              <Button variant="ghost" onClick={() => setShowSignatures((value) => !value)}><Signature />{showSignatures ? 'Tutup penandatangan' : 'Penandatangan'}</Button>
              </div>
            </div>
            {!recap && !selected?.handover_location && !savedLocation.trim() && <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">Lokasi belum diisi: dicetak kosong.</p>}
            {selectedDate !== '' && !recap && <WetSignatureHint scheduleID={scheduleID} document={config.apiPath} date={selectedDate} open={showSignatures} onOpen={() => setShowSignatures(true)} />}
            {ready && archive.latest && <ArchiveViewSwitch shown={archive.shown} count={archive.count} onChange={archive.setView} />}
            {ready && (archive.shown === 'uploaded' && archive.latest
              ? <UploadedPreview apiPath={archivePath} upload={archive.latest} label={config.documentTitle} />
              : <PdfPreview blob={preview.data} isPending={preview.isPending} isError={preview.isError} label={config.documentTitle} />)}
          </CardContent>
        </Card>

        <RakordaArchive key={archivePath} apiPath={archivePath} name={recap ? `${config.name} rekap` : config.name} scheduleID={scheduleID} date={selectedDate} />
      </div>
    </div>
  </div>;
}
