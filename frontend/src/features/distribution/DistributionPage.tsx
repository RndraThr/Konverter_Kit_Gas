import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, Circle, Clock3, FileSpreadsheet, FileText, GraduationCap, LayoutGrid, ListChecks, Lock, MousePointerClick, Plus, Route } from 'lucide-react';
import { toast } from 'sonner';
import { apiBlobRequest, apiRequest, ApiError } from '../../lib/api';
import { Button } from '@/components/ui/button';
import { useFoldedHeader, usePhoneLayout } from '../../lib/appHeader';
import { useCan } from '../../lib/permissions';
import type { DataResponse, DistributionSlot, EquipmentOption, ScheduleResponse, SlotCatalogEntry } from './types';

const MEDIA_MOVE_POLL_MS = 3000;
const MEDIA_RETRY_POLL_MS = 15000;

// Photos uploaded before the recipient and date are set wait in staging; once both are set the
// server moves them to the final folder in the background. Returns how often to re-read the slot
// so their labels update without a page reload, or false when nothing is in flight.
export function mediaPollInterval(slot: DistributionSlot | null): number | false {
  if (!slot || slot.schedule_id === PRACTICE || slot.status === 'open' || !slot.distribution_date) return false;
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
import { asksToLeave, SlotWorkspace } from './SlotWorkspace';
import { SlotCatalogGrid } from './SlotCatalogGrid';
import { SlotMesinCreate } from './SlotMesinCreate';
import { PosSectionShell } from './PosSectionShell';
import styles from './Distribution.module.css';
import { DataState } from '@/components/DataState';
import { useRealtimeSignals } from '../../lib/realtime';
import { CatalogFilter, keepsNumber, type CatalogView } from './CatalogFilter';
import { sendRequest } from '../../lib/api';
import { onSlotSynced, pullPeople, useOffline } from '../../lib/offline/offline';
import { warmParts } from '../../lib/offline/worker';
import { draftNumbers, loadDrafts } from './IdentityStepper';
import { PhotoHistory } from './PhotoHistory';
import { PRACTICE, startPractice } from '../../lib/offline/practice';
import { catalogTour, slotTour, Tour } from './Tour';
import { SlotBA, type SlotBATarget } from './SlotBA';
import { ScheduleSearch } from './ScheduleSearch';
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

/** The history entry of an opened number, on top of the router's own state. */
const onWorkEntry = () => (window.history.state as { konkitSlot?: boolean } | null)?.konkitSlot === true;
function pushWorkEntry() {
  if (!onWorkEntry()) window.history.pushState({ ...(window.history.state as object | null), konkitSlot: true }, '');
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

  // What another device changes shows up here by itself. An answer from before a
  // change of our own is older than what is shown, and left.
  const changes = useRef(0);
  // Sent meanwhile: the number may look different on the server.
  useEffect(() => onSlotSynced((next) => {
    changes.current += 1;
    setSlot((current) => current?.schedule_id === next.schedule_id && current.slot_number === next.slot_number ? next : current);
    void queryClient.invalidateQueries({ queryKey: ['distribution', 'slot-catalog', next.schedule_id] });
  }), [queryClient]);
  const { offline, ops: waitingOps, heard } = useOffline();
  // Ready for the next place without a signal.
  useEffect(() => { if (scheduleID && !offline) void pullPeople(scheduleID, sendRequest).catch(() => undefined); }, [offline, scheduleID]);
  useEffect(() => { const timer = window.setTimeout(() => void warmParts(), 4000); return () => window.clearTimeout(timer); }, []);
  const user = queryClient.getQueryData<{ data: { id: string } }>(['bootstrap'])?.data.id;
  const [, setDraftsLoaded] = useState(false);
  useEffect(() => { if (user) void loadDrafts(user).then(setDraftsLoaded); }, [user]);
  const refreshTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(refreshTimer.current), []);
  useRealtimeSignals((signal) => {
    if (signal.t !== 'slots' || signal.schedule_id !== scheduleID) return;
    window.clearTimeout(refreshTimer.current);
    refreshTimer.current = window.setTimeout(() => {
      void queryClient.invalidateQueries({ queryKey: ['distribution', 'slot-catalog', scheduleID] });
      if (!slot) return;
      const before = changes.current;
      apiRequest<DataResponse<DistributionSlot>>(`/api/v1/distribution/slots/search?schedule_id=${encodeURIComponent(scheduleID)}&q=${slot.slot_number}`)
        .then(({ data }) => { if (before === changes.current) setSlot((current) => current?.schedule_id === data.schedule_id && current.slot_number === data.slot_number ? data : current); })
        .catch(() => undefined);
    }, 1200);
  });

  const [view, setView] = useState<CatalogView>({ query: '', filter: '' });
  const drafts = draftNumbers(scheduleID);
  const keeps = (number: number, entry: SlotCatalogEntry | undefined) => keepsNumber(view, number, entry, drafts.has(number));
  const pickable = (catalog.data?.data ?? []).filter((entry) => keeps(entry.slot_number, entry)).map((entry) => entry.slot_number);
  // Mode BA: a completed number opens its BA Perorangan.
  const [baMode, setBaMode] = useState(false);
  const [ba, setBa] = useState<SlotBATarget | null>(null);
  const showBA = (of: DistributionSlot) => {
    const date = of.distribution_date ?? of.distributed_at;
    if (of.status !== 'completed' || !date || !selectedSchedule?.regency) { toast.error('BA Perorangan tersedia setelah distribusi nomor bagi ini selesai.'); return; }
    setBa({ slotId: of.id, number: of.slot_number, name: of.full_name, date, programId: selectedSchedule.program_id, regencyId: selectedSchedule.regency.id, marked: of.revision_flags?.filter((f) => f.field).map((f) => f.label) });
  };
  const findBA = useMutation({
    mutationFn: (slotNumber: number) => apiRequest<DataResponse<DistributionSlot>>(`/api/v1/distribution/slots/search?schedule_id=${encodeURIComponent(scheduleID)}&q=${slotNumber}`),
    onSuccess: ({ data }) => showBA(data),
    onError: () => toast.error('BA belum dapat dibuka.'),
  });
  const findNik = useMutation({
    mutationFn: (nik: string) => apiRequest<DataResponse<DistributionSlot>>(`/api/v1/distribution/slots/search?schedule_id=${encodeURIComponent(scheduleID)}&q=${nik}`),
    onSuccess: ({ data }) => { setView((now) => ({ ...now, query: '' })); selectExisting(data.slot_number); },
    onError: (error) => toast.error(error instanceof ApiError && error.status === 404 ? 'Tidak ada nomor bagi untuk NIK tersebut.' : 'Pencarian NIK gagal. Coba lagi.'),
  });

  const [touring, setTouring] = useState(false);
  const practising = slot?.schedule_id === PRACTICE;
  const practice = () => leave(() => { setCreating(null); setSelectedNumber(999); setSlot(startPractice()); showWork(); });

  const changeSchedule = (value: string) => { setScheduleID(value); rememberSchedule(value); setSlot(null); setCreating(null); setSelectedNumber(null); setPicked(null); setView({ query: '', filter: '' }); };
  // A remembered schedule that was closed or is out of this account's scope is forgotten.
  const scheduleList = schedules.data?.data;
  useEffect(() => {
    if (!scheduleList || !scheduleID) return;
    if (!scheduleList.some((schedule) => schedule.id === scheduleID && schedule.status === 'active')) { setScheduleID(''); rememberSchedule(''); }
  }, [scheduleList, scheduleID]);
  // A number with photos but no recipient is asked about before it is left.
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const leave = (then: () => void) => { if (slot?.schedule_id !== PRACTICE && asksToLeave(slot)) setLeaving(() => then); else then(); };
  const showWork = () => { pushWorkEntry(); window.scrollTo?.(0, 0); };
  const selectExisting = (slotNumber: number) => leave(() => { setSlot(null); setCreating(null); setSelectedNumber(slotNumber); search.mutate(slotNumber); showWork(); });
  const openNumber = (slotNumber: number) => {
    if (baMode && catalog.data?.data.find((entry) => entry.slot_number === slotNumber)?.status === 'completed') findBA.mutate(slotNumber);
    else selectExisting(slotNumber);
  };
  // The lowest number nobody used yet.
  const used = new Set(allNumbers);
  const lastNumber = selectedSchedule?.slot_quota ?? used.size + 1;
  let freeNumber = 1;
  while (used.has(freeNumber)) freeNumber += 1;
  const startCreate = (slotNumber: number) => leave(() => { setSlot(null); setCreating(slotNumber); setSelectedNumber(slotNumber); showWork(); });
  const closeWork = () => { setSlot(null); setCreating(null); setSelectedNumber(null); search.reset(); };
  const working = selectedNumber !== null;
  // On a phone a number needs all the room there is.
  useFoldedHeader(usePhoneLayout() && working);
  // The phone's own back button goes from the number to the catalog.
  const onPop = useRef(() => undefined as void);
  onPop.current = () => {
    if (!working || onWorkEntry()) return;
    if (asksToLeave(slot)) { pushWorkEntry(); setLeaving(() => goBack); } else closeWork();
  };
  useEffect(() => {
    const pop = () => onPop.current();
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, []);
  const goBack = () => { closeWork(); if (onWorkEntry()) window.history.back(); };
  const onSlotChanged = useCallback((next: DistributionSlot) => { changes.current += 1; setSlot((current) => current?.schedule_id === next.schedule_id && current.slot_number === next.slot_number ? next : current); void queryClient.invalidateQueries({ queryKey: ['distribution', 'slot-catalog', scheduleID] }); }, [queryClient, scheduleID]);
  const onCreated = (next: DistributionSlot) => { setSlot(next); setCreating(null); void queryClient.invalidateQueries({ queryKey: ['distribution'] }); };

  const notice = <>{offline || waitingOps.length ? <p role="status" className="rounded-2xl bg-accent px-4 py-2.5 text-sm font-semibold text-accent-foreground">{offline ? `Tidak ada sinyal. Isian dan foto tersimpan di perangkat ini${heard ? ` · data pukul ${new Date(heard).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}` : ''}.` : `${waitingOps.length} isian sedang dikirim.`}</p> : null}
    {practising ? <div className="flex items-center gap-3 rounded-2xl border border-[#c89b39]/50 bg-accent px-4 py-2.5 text-sm text-accent-foreground"><GraduationCap className="size-5 shrink-0" aria-hidden="true" /><p className="min-w-0 flex-1"><b>Latihan.</b> Cari penerima &quot;SITI&quot;. Tidak ada yang dikirim ke server.</p><Button type="button" size="sm" variant="ghost" onClick={() => setTouring(true)}>Tur</Button><Button type="button" size="sm" variant="outline" onClick={goBack}>Akhiri</Button></div> : null}</>;

  return <div className={`page konkit-dense ${styles.page}`} data-working={working || undefined}>
    <header className={`${styles.chooser} mb-5 flex flex-col gap-4 min-[901px]:flex-row min-[901px]:items-center min-[901px]:justify-between`}>
      <div className="min-w-0"><h1 className="text-2xl font-bold tracking-tight sm:text-[1.75rem]">Pendistribusian</h1>
        {selectedSchedule ? <Totals key={scheduleID} entries={catalog.data?.data ?? []} quota={selectedSchedule.slot_quota} /> : <p className="mt-1 text-sm text-muted-foreground">Pilih kabupaten untuk membuka nomor baginya.</p>}</div>
      <section className="w-full px-0.5 min-[901px]:max-w-md" aria-label="Pilih jadwal distribusi">
        <ScheduleSearch value={scheduleID} onChange={changeSchedule} schedules={(schedules.data?.data ?? []).filter((schedule) => schedule.status === 'active').map((schedule) => ({ id: schedule.id, code: schedule.regency?.document_code ?? '', regency: schedule.regency?.name ?? '', name: schedule.name }))} />
      </section>
    </header>
    {scheduleID && <WatermarkProgramProvider programId={selectedSchedule?.program_id}><div className={styles.workspace}>
      <aside className={styles.catalogPanel} aria-label="Katalog nomor bagi">
        <div className={styles.catalogHeader}>
          <div><span className={styles.catalogEyebrow}><LayoutGrid aria-hidden="true" />Katalog</span><strong>Nomor bagi</strong></div>
          <div className={styles.catalogHeaderActions}>
            <span className={styles.catalogCount}>{catalog.data?.data.length ?? 0}{selectedSchedule?.slot_quota ? ` / ${selectedSchedule.slot_quota}` : ''}</span>
            <button type="button" className={styles.selectToggle} aria-pressed={picked !== null} title="Mode pilih untuk export Excel"
              onClick={() => { setPicked((current) => current === null ? new Set() : null); setBaMode(false); }}><ListChecks aria-hidden="true" />Pilih</button>
            <button type="button" className={styles.selectToggle} aria-pressed={baMode} aria-label="Mode BA" title="Mode BA: nomor bagi selesai membuka BA Perorangan"
              onClick={() => { setBaMode(!baMode); setPicked(null); }}><FileText aria-hidden="true" />BA</button>
          </div>
        </div>
        {picked !== null ? <div className={styles.selectBar} aria-label="Export nomor bagi terpilih">
          <span><strong>{picked.size}</strong> dipilih</span>
          <button type="button" onClick={() => setPicked(picked.size === pickable.length ? new Set() : new Set(pickable))} disabled={pickable.length === 0}>
            {picked.size === pickable.length && pickable.length > 0 ? 'Batal semua' : 'Pilih semua'}
          </button>
          <Button size="sm" disabled={picked.size === 0 || exportExcel.isPending} onClick={() => exportExcel.mutate([...picked])}>
            <FileSpreadsheet aria-hidden="true" />{exportExcel.isPending ? 'Menyiapkan...' : 'Export Excel'}
          </Button>
        </div> : <div className={styles.catalogLegend} aria-label="Keterangan status">
          <span><Circle aria-hidden="true" />Terbuka</span><span><Clock3 aria-hidden="true" />Proses</span><span><Check aria-hidden="true" />Selesai</span>
        </div>}
        <CatalogFilter view={view} onView={setView} entries={catalog.data?.data ?? []} drafts={drafts} finding={findNik.isPending} onFindNik={(nik) => findNik.mutate(nik)} />
        {canCreateSlot && picked === null && catalog.isSuccess && freeNumber <= lastNumber ? <div className="border-b p-3"><Button type="button" variant="outline" className="w-full" onClick={() => startCreate(freeNumber)}><Plus aria-hidden="true" />Nomor bagi baru (#{freeNumber})</Button></div> : null}
        <div className={styles.catalogScroll}>
          <SlotCatalogGrid quota={selectedSchedule?.slot_quota} entries={catalog.data?.data ?? []} selectedNumber={selectedNumber} onSelect={openNumber} keeps={keeps} drafts={drafts} baMode={baMode} onCreate={startCreate} canCreate={canCreateSlot}
            picked={picked ?? undefined} onTogglePick={picked === null ? undefined : togglePick} />
        </div>
        <div className="border-t"><PhotoHistory /></div>
        <div className="grid grid-cols-2 gap-2 px-3 py-1.5"><Button type="button" size="sm" variant="ghost" onClick={practice}><GraduationCap aria-hidden="true" />Latihan</Button><Button type="button" size="sm" variant="ghost" onClick={() => setTouring(true)}><Route aria-hidden="true" />Tur halaman</Button></div>
      </aside>
      <section className={styles.workArea} aria-label="Area kerja pendistribusian">
        {slot ? null : <div className="mb-3 empty:hidden">{notice}</div>}
        {search.isPending && <DataState kind="loading" title="Membuka nomor bagi" description={`Menyiapkan data nomor ${selectedNumber ?? ''}.`} />}
        {search.isError && <DataState kind="error" title={search.error instanceof ApiError && search.error.code === 'offline' ? 'Belum ada di perangkat ini' : 'Nomor bagi tidak ditemukan'} description={search.error instanceof ApiError ? search.error.message : 'Muat ulang halaman, lalu coba lagi.'} />}
        {working && !slot && <Button type="button" variant="ghost" className="mb-2 min-[901px]:hidden" onClick={goBack}><ArrowLeft aria-hidden="true" />Kembali ke katalog</Button>}
        {slot && <SlotWorkspace key={`${slot.schedule_id}/${slot.slot_number}`} slot={slot} programType={selectedSchedule?.program?.program_type} machineOptions={machineOptions} converterOptions={converterOptions} hoseOptions={hoseOptions} onChanged={onSlotChanged}
          notice={notice} onShowBA={() => showBA(slot)} onBack={() => leave(goBack)} leaving={leaving !== null} onStay={() => setLeaving(null)} onLeave={() => { const then = leaving; setLeaving(null); then?.(); }} />}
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
    {touring ? <Tour steps={slot ? slotTour : catalogTour} onEnd={() => setTouring(false)} /> : null}
    {ba ? <SlotBA target={ba} onClose={() => setBa(null)} /> : null}
  </div>;
}

/** How far the schedule is, in one line. */
function Totals({ entries, quota }: { entries: SlotCatalogEntry[]; quota?: number | null }) {
  const count = (status: SlotCatalogEntry['status']) => entries.filter((entry) => entry.status === status).length;
  const total = Math.max(quota ?? 0, entries.length, 1);
  const parts = [['Selesai', count('completed'), 'bg-primary'], ['Proses', count('linked'), 'bg-[#d7b764]'], ['Terbuka', count('open'), 'bg-[#7fa8b8]']] as const;
  return <div className="mt-2 w-full max-w-md space-y-1.5">
    <div aria-hidden="true" className="flex h-1.5 overflow-hidden rounded-full bg-border">{parts.map(([label, n, tone]) => <span key={label} className={`konkit-grow h-full origin-left transition-[width] duration-700 ease-out ${tone}`} style={{ width: `${n / total * 100}%` }} />)}</div>
    <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">{parts.map(([label, n, tone]) => <span key={label} className="inline-flex items-center gap-1.5"><span aria-hidden="true" className={`size-2 rounded-full ${tone}`} /><b className="font-semibold text-foreground tabular-nums">{n}</b>{label}</span>)}{quota ? <span>dari <b className="font-semibold text-foreground tabular-nums">{quota}</b></span> : null}</p>
  </div>;
}
