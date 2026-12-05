import { ExternalLink, FileSpreadsheet, HardDriveUpload, Settings2, type LucideIcon } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { DataState } from '../../components/DataState';
import { SearchableSelect } from '../../components/SearchableSelect';
import { Button } from '../../components/ui/button';
import { cn } from '../../lib/utils';
import { useGoogleStatus, useZones } from './api';
import { zoneAccount } from './types';
import { ReportsPanel } from './ReportsPanel';
import { SettingsPanel } from './SettingsPanel';
import { TransferPanel } from './TransferPanel';

type Tab = 'laporan' | 'drive' | 'pengaturan';

const tabs: { value: Tab; label: string; hint: string; icon: LucideIcon }[] = [
  { value: 'laporan', label: 'Laporan', hint: 'Isi dan sinkron sheet Pertamina', icon: FileSpreadsheet },
  { value: 'drive', label: 'Transfer Drive', hint: 'Dokumentasi Konkit ke Drive Pertamina', icon: HardDriveUpload },
  { value: 'pengaturan', label: 'Pengaturan', hint: 'Akun Google dan link sheet', icon: Settings2 },
];

function StatusPill({ ok, label, title }: { ok: boolean; label: string; title?: string }) {
  return <span title={title ?? label} className="inline-flex h-9 max-w-72 items-center gap-2 rounded-full border bg-card px-3 text-sm shadow-[0_4px_14px_#173d2b0d]">
    <span className={cn('size-2 shrink-0 rounded-full', ok ? 'bg-emerald-500' : 'bg-amber-500')} aria-hidden="true" />
    <span className="truncate">{label}</span>
  </span>;
}

export function PertaminaPage() {
  const [params, setParams] = useSearchParams();
  const zones = useZones();
  const google = useGoogleStatus();
  const targets = useMemo(() => (zones.data?.data ?? []).filter((zone) => zone.target), [zones.data]);
  const [targetID, setTargetID] = useState('');
  const tab = (params.get('tab') as Tab) || 'laporan';

  useEffect(() => {
    const result = params.get('google');
    if (!result) return;
    if (result === 'connected') toast.success('Akun Google terhubung.');
    else toast.error(params.get('message') || 'Akun Google belum terhubung.');
    const next = new URLSearchParams(params);
    next.delete('google');
    next.delete('message');
    next.set('tab', 'pengaturan');
    setParams(next, { replace: true });
  }, [params, setParams]);

  useEffect(() => {
    if (!targetID && targets.length) setTargetID(targets[0].target!.id);
  }, [targetID, targets]);

  const connection = google.data?.data;
  const currentZone = targets.find((zone) => zone.target?.id === targetID);
  const current = currentZone?.target;
  const account = zoneAccount(connection, currentZone?.zone_id);
  const ready = Boolean(account.connected && current?.verified_at);
  const setTab = (value: Tab) => {
    const next = new URLSearchParams(params);
    next.set('tab', value);
    setParams(next, { replace: true });
  };

  return <div className="space-y-6">
    <header className="flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between">
      <div className="min-w-0 space-y-1">
        <p className="text-xs font-semibold tracking-wide text-primary uppercase">Pelaporan Pertamina</p>
        <h1 className="text-2xl font-bold tracking-tight sm:text-[1.75rem]">Laporan Pertamina</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">Isi sheet Monitoring Konversi BBM-BBG Petani dan kirim dokumentasi ke Drive Pertamina langsung dari data Konkit.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {connection && currentZone ? <StatusPill ok={account.connected} label={account.connected ? (account.account_email || 'Google terhubung') : `Akun Google ${currentZone.zone_name} belum terhubung`} /> : null}
        {zones.data ? <StatusPill ok={Boolean(current?.verified_at)} label={current ? `${currentZone?.zone_name} · ${current.verified_at ? 'sheet terverifikasi' : 'sheet belum diverifikasi'}` : 'Sheet belum diatur'} title={current?.spreadsheet_title} /> : null}
        {targets.length > 1 ? <SearchableSelect aria-label="Sheet zona" className="w-44" value={targetID} onValueChange={setTargetID} options={targets.map((zone) => ({ value: zone.target!.id, label: zone.zone_name }))} /> : null}
        {current?.spreadsheet_url ? <Button nativeButton={false} variant="outline" render={<a href={current.spreadsheet_url} target="_blank" rel="noreferrer" />}><ExternalLink aria-hidden="true" />Buka sheet</Button> : null}
      </div>
    </header>

    <div role="tablist" aria-label="Bagian Laporan Pertamina" className="grid gap-2 sm:grid-cols-3">
      {tabs.map((item) => {
        const active = tab === item.value;
        const Icon = item.icon;
        return <button key={item.value} type="button" role="tab" aria-selected={active} onClick={() => setTab(item.value)}
          className={cn('group flex items-center gap-3 rounded-xl border p-3 text-left transition',
            active ? 'border-primary bg-primary text-primary-foreground shadow-md shadow-primary/20' : 'bg-card hover:border-primary/40 hover:shadow-sm')}>
          <span className={cn('flex size-10 shrink-0 items-center justify-center rounded-lg', active ? 'bg-primary-foreground/15' : 'bg-primary/10 text-primary')}>
            <Icon className="size-5" aria-hidden="true" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-semibold">{item.label}</span>
            <span className={cn('block truncate text-xs', active ? 'text-primary-foreground/80' : 'text-muted-foreground')}>{item.hint}</span>
          </span>
          {item.value === 'pengaturan' && !ready && zones.data && google.data ? <span className={cn('size-2.5 shrink-0 rounded-full', active ? 'bg-primary-foreground' : 'bg-amber-500')} aria-label="Perlu diatur" /> : null}
        </button>;
      })}
    </div>

    {tab === 'pengaturan' ? <SettingsPanel />
      : zones.isPending || google.isPending ? <DataState kind="loading" title="Memuat" description="Membaca pengaturan Laporan Pertamina." />
        : !ready || !current ? <DataState kind="empty" title="Belum siap" description={`Hubungkan akun Google ${currentZone?.zone_name ?? 'zona ini'}, lalu simpan dan verifikasi link sheet di tab Pengaturan.`} action={{ label: 'Buka Pengaturan', onClick: () => setTab('pengaturan') }} />
          : tab === 'drive' ? <TransferPanel targetID={current.id} /> : <ReportsPanel targetID={current.id} />}
  </div>;
}
