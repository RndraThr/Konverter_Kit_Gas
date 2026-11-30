import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Check, Circle, Clock3, FileSpreadsheet, LayoutGrid, ListChecks, Lock, MousePointerClick } from 'lucide-react';
import { toast } from 'sonner';
import { apiBlobRequest, apiRequest, ApiError } from '../../lib/api';
import { Button } from '@/components/ui/button';
import { useCan } from '../../lib/permissions';
import type { DataResponse, DistributionSlot, EquipmentOption, ScheduleResponse, SlotCatalogEntry } from './types';

const MEDIA_MOVE_POLL_MS = 3000;
const MEDIA_RETRY_POLL_MS = 15000;

// Photos uploaded before the recipient and date are set wait in staging; once both are set the
// server moves them to the final folder in the background. Returns how often to re-read the slot
// so their labels update without a page reload, or false when nothing is in flight.
export function mediaPollInterval(slot: DistributionSlot | null): number | false {
  if (!slot || slot.status === 'open' || !slot.distribution_date) return false;
  const states = slot.documentation.flatMap((item) => item.files ?? []).map((file) => file.storage_state);
  if (states.some((state) => state === 'moving' || state === 'staging')) return MEDIA_MOVE_POLL_MS;
  if (states.includes('move_failed')) return MEDIA_RETRY_POLL_MS;
  return false;
}

/** nomor-mesin-<kode kabupaten>-<yyyymmdd>.xlsx, the name the server also gives. */
export function exportFilename(documentCode: string | undefined, today = new Date()): string {
  const day = today.toLocaleDateString('sv-SE', { timeZone: 'Asia/Jakarta' }).replaceAll('-', '');
  return `nomor-mesin${documentCode ? `-${documentCode}` : ''}-${day}.xlsx`;
}
import { SlotMesinSection } from './SlotMesinSection';
import { SlotDokumenSection } from './SlotDokumenSection';
import { SlotPenyerahanSection } from './SlotPenyerahanSection';
import { SlotCatalogGrid } from './SlotCatalogGrid';
import { SlotMesinCreate } from './SlotMesinCreate';
import { PosSectionShell } from './PosSectionShell';
import styles from './Distribution.module.css';
import { DataState } from '@/components/DataState';
import { PageHeader } from '@/components/PageHeader';
import { Label } from '@/components/ui/label';
import { SearchableSelect } from '@/components/SearchableSelect';
import type { PackageTemplate } from '../programs/types';
import { WatermarkProgramProvider } from '../camera/WatermarkProgramContext';

const lastScheduleKey = 'konkit.distribution.schedule';

/** The schedule (kabupaten) last chosen on this browser, kept across back, other pages and reloads. */
export function readLastSchedule() {
  try {
    return window.localStorage.getItem(lastScheduleKey) ?? '';
  } catch {
    return '';
  }
}

function rememberSchedule(scheduleID: string) {
  try {
    if (scheduleID) window.localStorage.setItem(lastScheduleKey, scheduleID);
    else window.localStorage.removeItem(lastScheduleKey);
  } catch {
    // Only a convenience: the page still works without it.
  }
}

export function DistributionPage() {
  const queryClient = useQueryClient();
  const canCreateSlot = useCan('distribution.pos_mesin');
  const [scheduleID, setScheduleID] = useState(readLastSchedule);
  const [slot, setSlot] = useState<DistributionSlot | null>(null);
  const [creating, setCreating] = useState<number | null>(null);
  const [selectedNumber, setSelectedNumber] = useState<number | null>(null);

  const schedules = useQuery({ queryKey: ['program-setup', 'schedules'], queryFn: () => apiRequest<ScheduleResponse>('/api/v1/program-setup/schedules') });
  const packageTemplates = useQuery({ queryKey: ['program-setup', 'package-templates'], queryFn: () => apiRequest<DataResponse<PackageTemplate[]>>('/api/v1/program-setup/package-templates') });
  const catalog = useQuery({ queryKey: ['distribution', 'slot-catalog', scheduleID], queryFn: () => apiRequest<DataResponse<SlotCatalogEntry[]>>(`/api/v1/distribution/slots/catalog?schedule_id=${encodeURIComponent(scheduleID)}`), enabled: !!scheduleID });
  const selectedSchedule = schedules.data?.data.find((schedule) => schedule.id === scheduleID);
  const selectedPackageTemplate = selectedSchedule?.package_template ?? packageTemplates.data?.data.find((template) => template.id === selectedSchedule?.package_template_version_id);
  const machineOptions = ((selectedPackageTemplate?.values as { machine_options?: EquipmentOption[] } | undefined)?.machine_options) ?? [];
  const rawHoseOptions = ((selectedPackageTemplate?.values as { hose_options?: Array<EquipmentOption & { suction_brand?: string; suction_spec?: string; discharge_brand?: string; discharge_spec?: string }> } | undefined)?.hose_options) ?? [];
  // One option is a pair handed over together: name both hoses, suction and
  // discharge (older templates kept one brand/spec for the pair).
  const hoseOptions = rawHoseOptions.map((option) => {
    const suction = [option.suction_brand, option.suction_spec].filter(Boolean).join(' ');
    const discharge = [option.discharge_brand, option.discharge_spec].filter(Boolean).join(' ');
    return suction || discharge
      ? { code: option.code, brand: [suction && `Hisap: ${suction}`, discharge && `Buang: ${discharge}`].filter(Boolean).join(' · '), spec: '', is_default: option.is_default }
      : { code: option.code, brand: option.brand, spec: option.spec, is_default: option.is_default };
  });
  const converterOptions = ((selectedPackageTemplate?.values as { converter_options?: EquipmentOption[] } | undefined)?.converter_options) ?? [];

  const search = useMutation({
    mutationFn: (slotNumber: number) => apiRequest<DataResponse<DistributionSlot>>(`/api/v1/distribution/slots/search?schedule_id=${encodeURIComponent(scheduleID)}&q=${slotNumber}`),
    onSuccess: ({ data }) => setSlot(data),
  });

  const pollInterval = mediaPollInterval(slot);
  const mediaRefresh = useQuery({
    queryKey: ['distribution', 'slot-media', scheduleID, slot?.slot_number],
    queryFn: () => apiRequest<DataResponse<DistributionSlot>>(`/api/v1/distribution/slots/search?schedule_id=${encodeURIComponent(scheduleID)}&q=${slot?.slot_number ?? ''}`),
    enabled: pollInterval !== false,
    refetchInterval: pollInterval,
    refetchIntervalInBackground: false,
    gcTime: 0,
  });
  // Only the documentation is taken from the refresh: the sections reset their forms from the
  // other slot fields, and those have not changed while media is moving.
  useEffect(() => {
    const fresh = mediaRefresh.data?.data;
    if (!fresh) return;
    setSlot((current) => current && current.id === fresh.id ? { ...current, documentation: fresh.documentation } : current);
  }, [mediaRefresh.data]);

  // Select mode: the slot numbers chosen for the Excel export (null = off).
  const [picked, setPicked] = useState<Set<number> | null>(null);
  const allNumbers = (catalog.data?.data ?? []).map((entry) => entry.slot_number);
  const togglePick = (slotNumber: number) => setPicked((current) => {
    const next = new Set(current);
    if (!next.delete(slotNumber)) next.add(slotNumber);
    return next;
  });
  const exportExcel = useMutation({
    mutationFn: (slotNumbers: number[]) => apiBlobRequest('/api/v1/distribution/slots/export', { method: 'POST', body: JSON.stringify({ schedule_id: scheduleID, slot_numbers: slotNumbers }) }),
    onSuccess: (blob) => {
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = exportFilename(selectedSchedule?.regency?.document_code);
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast.success('Excel nomor mesin diunduh.');
    },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : 'Gagal membuat Excel.'),
  });

  const changeSchedule = (value: string) => { setScheduleID(value); rememberSchedule(value); setSlot(null); setCreating(null); setSelectedNumber(null); setPicked(null); };
  // A remembered schedule that was closed or is out of this account's scope is forgotten.
  const scheduleList = schedules.data?.data;
  useEffect(() => {
    if (!scheduleList || !scheduleID) return;
    if (!scheduleList.some((schedule) => schedule.id === scheduleID && schedule.status === 'active')) { setScheduleID(''); rememberSchedule(''); }
  }, [scheduleList, scheduleID]);
  const selectExisting = (slotNumber: number) => { setSlot(null); setCreating(null); setSelectedNumber(slotNumber); search.mutate(slotNumber); };
  const startCreate = (slotNumber: number) => { setSlot(null); setCreating(slotNumber); setSelectedNumber(slotNumber); };
  const onSlotChanged = (next: DistributionSlot) => { setSlot(next); void queryClient.invalidateQueries({ queryKey: ['distribution', 'slot-catalog', scheduleID] }); };
  const onCreated = (next: DistributionSlot) => { setSlot(next); setCreating(null); void queryClient.invalidateQueries({ queryKey: ['distribution'] }); };

  return <div className={`page ${styles.page}`}>
    <PageHeader title="Pendistribusian" description="Pilih nomor bagi dari katalog, catat mesin, hubungkan penerima, dan selesaikan serah terima." context={selectedSchedule ? <span className={styles.context}><strong>{selectedSchedule.regency?.document_code}</strong>{selectedSchedule.name}</span> : undefined} />
    <section className="max-w-md space-y-1.5 py-5" aria-label="Pilih jadwal distribusi">
      <Label id="distribution-schedule-label">Jadwal distribusi</Label>
      <SearchableSelect value={scheduleID} onValueChange={changeSchedule} aria-labelledby="distribution-schedule-label" placeholder="Cari kabupaten atau jadwal" emptyText="Jadwal tidak ditemukan." options={(schedules.data?.data ?? []).filter((schedule) => schedule.status === 'active').map((schedule) => ({ value: schedule.id, label: `${schedule.regency?.name} / ${schedule.name}` }))} />
    </section>
    {scheduleID && <WatermarkProgramProvider programId={selectedSchedule?.program_id}><div className={styles.workspace}>
      <aside className={styles.catalogPanel} aria-label="Katalog nomor bagi">
        <div className={styles.catalogHeader}>
          <div><span className={styles.catalogEyebrow}><LayoutGrid aria-hidden="true" />Katalog</span><strong>Nomor bagi</strong></div>
          <div className={styles.catalogHeaderActions}>
            <span className={styles.catalogCount}>{catalog.data?.data.length ?? 0}{selectedSchedule?.slot_quota ? ` / ${selectedSchedule.slot_quota}` : ''}</span>
            <button type="button" className={styles.selectToggle} aria-pressed={picked !== null} title="Mode pilih untuk export Excel"
              onClick={() => setPicked((current) => current === null ? new Set() : null)}><ListChecks aria-hidden="true" />Pilih</button>
          </div>
        </div>
        {picked !== null ? <div className={styles.selectBar} aria-label="Export nomor bagi terpilih">
          <span><strong>{picked.size}</strong> dipilih</span>
          <button type="button" onClick={() => setPicked(picked.size === allNumbers.length ? new Set() : new Set(allNumbers))} disabled={allNumbers.length === 0}>
            {picked.size === allNumbers.length && allNumbers.length > 0 ? 'Batal semua' : 'Pilih semua'}
          </button>
          <Button size="sm" disabled={picked.size === 0 || exportExcel.isPending} onClick={() => exportExcel.mutate([...picked])}>
            <FileSpreadsheet aria-hidden="true" />{exportExcel.isPending ? 'Menyiapkan...' : 'Export Excel'}
          </Button>
        </div> : <div className={styles.catalogLegend} aria-label="Keterangan status">
          <span><Circle aria-hidden="true" />Terbuka</span><span><Clock3 aria-hidden="true" />Proses</span><span><Check aria-hidden="true" />Selesai</span>
        </div>}
        <div className={styles.catalogScroll}>
          <SlotCatalogGrid quota={selectedSchedule?.slot_quota} entries={catalog.data?.data ?? []} selectedNumber={selectedNumber} onSelect={selectExisting} onCreate={startCreate} canCreate={canCreateSlot}
            picked={picked ?? undefined} onTogglePick={picked === null ? undefined : togglePick} />
        </div>
      </aside>
      <section className={styles.workArea} aria-label="Area kerja pendistribusian">
        {search.isPending && <DataState kind="loading" title="Membuka nomor bagi" description={`Menyiapkan data nomor ${selectedNumber ?? ''}.`} />}
        {search.isError && <DataState kind="error" title="Nomor bagi tidak ditemukan" description={search.error instanceof ApiError ? search.error.message : 'Muat ulang halaman, lalu coba lagi.'} />}
        {slot && <div className={styles.slotSections}>
          <SlotMesinSection slot={slot} machineOptions={machineOptions} converterOptions={converterOptions} hoseOptions={hoseOptions} onChanged={onSlotChanged} />
          <SlotDokumenSection slot={slot} programType={selectedSchedule?.program?.program_type} machineOptions={machineOptions} converterOptions={converterOptions} hoseOptions={hoseOptions} onChanged={onSlotChanged} />
          <SlotPenyerahanSection slot={slot} onChanged={onSlotChanged} />
        </div>}
        {!slot && creating !== null && <div className={styles.slotSections}>
          <SlotMesinCreate scheduleID={scheduleID} slotNumber={creating} machineOptions={machineOptions} hoseOptions={hoseOptions} converterOptions={converterOptions} onCreated={onCreated} />
          <PosSectionShell label="POS Dokumen" badge="POS Dokumen" icon={<Lock aria-hidden="true" />} title="Menunggu nomor bagi disimpan" state="locked" />
          <PosSectionShell label="POS Penyerahan" badge="POS Penyerahan" icon={<Lock aria-hidden="true" />} title="Menunggu nomor bagi dibuat" state="locked" />
        </div>}
        {!slot && creating === null && !search.isPending && !search.isError && <div className={styles.emptyWorkspace}>
          <span><MousePointerClick aria-hidden="true" /></span>
          <strong>Pilih nomor bagi untuk mulai bekerja</strong>
          <p>Pilih nomor yang sudah tersedia atau buat nomor baru dari katalog di sebelah kiri.</p>
        </div>}
      </section>
    </div></WatermarkProgramProvider>}
  </div>;
}
