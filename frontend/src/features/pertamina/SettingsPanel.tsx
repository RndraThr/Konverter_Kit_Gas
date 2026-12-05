import { CheckCircle2, CircleAlert, Copy, ExternalLink, FileSpreadsheet, KeyRound, Link2, LogOut, RefreshCw, Save, ShieldAlert, UserRoundCheck } from 'lucide-react';
import { FormEvent, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { DataState } from '../../components/DataState';
import { FormField } from '../../components/FormField';
import { Alert, AlertDescription, AlertTitle } from '../../components/ui/alert';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../components/ui/table';
import { ApiError } from '../../lib/api';
import { useCan } from '../../lib/permissions';
import { cn } from '../../lib/utils';
import { useGoogleStatus, useSettingsMutations, useTarget, useZones } from './api';
import { Panel } from './parts';
import type { Zone, ZoneAccount } from './types';
import { reportTypes, zoneAccount } from './types';

function errorMessage(error: unknown) {
  return error instanceof ApiError ? error.message : 'Permintaan gagal. Coba lagi.';
}

function GoogleCard({ canManage }: { canManage: boolean }) {
  const status = useGoogleStatus();
  const { saveClient } = useSettingsMutations();
  const [clientID, setClientID] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const data = status.data?.data;

  useEffect(() => {
    if (data) setClientID(data.client_id);
  }, [data]);

  if (status.isPending) return <DataState kind="loading" title="Memuat koneksi Google" description="Membaca pengaturan." />;
  if (status.isError || !data) return <DataState kind="error" title="Koneksi Google belum dapat dimuat" description={errorMessage(status.error)} action={{ label: 'Coba lagi', onClick: () => status.refetch() }} />;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    saveClient.mutate({ client_id: clientID, client_secret: clientSecret }, {
      onSuccess: () => { setClientSecret(''); toast.success('Client Google tersimpan.'); },
      onError: (error) => toast.error(errorMessage(error)),
    });
  };

  return <Panel labelledBy="pertamina-google-title" icon={<KeyRound />} title="1. Aplikasi Google (OAuth client)"
    description="Satu client untuk semua zona. Akun Google tiap zona dihubungkan di kartu zonanya di bawah."
    actions={data.has_client_secret
      ? <Badge className="gap-1"><CheckCircle2 className="size-3.5" aria-hidden="true" />Tersimpan</Badge>
      : <Badge variant="secondary">Belum diisi</Badge>}>
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
      <div className="space-y-4">
        <form className="grid items-start gap-4 sm:grid-cols-2" onSubmit={submit}>
          <FormField className="content-start" label="Client ID" name="client_id" value={clientID} disabled={!canManage} onChange={(event) => setClientID(event.target.value)} placeholder="xxxx.apps.googleusercontent.com" autoComplete="off" />
          <FormField className="content-start" label="Client Secret" name="client_secret" type="password" value={clientSecret} disabled={!canManage} onChange={(event) => setClientSecret(event.target.value)}
            placeholder={data.has_client_secret ? 'Tersimpan, isi untuk mengganti' : 'GOCSPX-…'} autoComplete="new-password" />
          {data.has_client_secret ? <p className="-mt-2 text-xs text-muted-foreground sm:col-span-2">Secret tersimpan terenkripsi dan tidak ditampilkan. Mengganti client atau secret memutus akun Google semua zona.</p> : null}
          <div className="flex flex-wrap gap-2 sm:col-span-2">
            <Button type="submit" variant="outline" disabled={!canManage || saveClient.isPending || !clientID.trim()}><KeyRound aria-hidden="true" />{saveClient.isPending ? 'Menyimpan…' : 'Simpan client'}</Button>
          </div>
        </form>
      </div>

      <aside className="space-y-3 rounded-xl border bg-muted/30 p-4 text-sm" aria-label="Cara menyiapkan Google Cloud">
        <p className="font-semibold">Redirect URI untuk Google Cloud</p>
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 truncate rounded-lg border bg-background px-2.5 py-2 text-xs" title={data.redirect_uri}>{data.redirect_uri}</code>
          <Button type="button" size="sm" variant="outline" onClick={() => { void navigator.clipboard?.writeText(data.redirect_uri); toast.success('Redirect URI disalin.'); }}><Copy aria-hidden="true" />Salin</Button>
        </div>
        <ol className="space-y-1.5 text-muted-foreground">
          {[
            <>Aktifkan <strong className="text-foreground">Google Drive API</strong> dan <strong className="text-foreground">Google Sheets API</strong>.</>,
            <>Google Auth Platform: External, lalu <strong className="text-foreground">Publish app</strong>.</>,
            <>Clients &gt; <strong className="text-foreground">Web application</strong>, isi redirect URI di atas.</>,
            <>Tempel Client ID dan Secret, simpan, lalu hubungkan akun Google di kartu tiap zona.</>,
          ].map((step, index) => <li key={index} className="flex gap-2.5"><span className="grid size-5 shrink-0 place-items-center rounded-full bg-primary/10 text-[11px] font-bold text-primary">{index + 1}</span><span>{step}</span></li>)}
        </ol>
      </aside>
    </div>
  </Panel>;
}

function TargetRegions({ targetID }: { targetID: string }) {
  const target = useTarget(targetID);
  const data = target.data?.data;
  if (!data || !data.verified_at) return null;
  const regions = data.regions ?? [];
  const unmatched = regions.filter((region) => !region.sheet_name);
  const differ = regions.filter((region) => region.sheet_name && region.system_target && region.system_target !== region.sheet_target);
  return <div className="space-y-3">
    {unmatched.length ? <Alert variant="destructive"><CircleAlert aria-hidden="true" /><AlertTitle>{unmatched.length} Kab/Kota tidak ada di Master_KabKota</AlertTitle><AlertDescription>{unmatched.map((region) => region.regency_name).join(', ')}</AlertDescription></Alert> : null}
    {differ.length ? <Alert><ShieldAlert aria-hidden="true" /><AlertTitle>Target berbeda dengan kuota jadwal Konkit</AlertTitle><AlertDescription>{differ.map((region) => `${region.sheet_name} (sheet ${region.sheet_target}, Konkit ${region.system_target})`).join('; ')}</AlertDescription></Alert> : null}
    <div className="overflow-x-auto rounded-xl border">
      <Table>
        <TableHeader><TableRow><TableHead>Kab/Kota Konkit</TableHead><TableHead>Nama di sheet</TableHead><TableHead className="text-right">Target sheet</TableHead><TableHead>Leader (pelapor)</TableHead>{reportTypes.map((type) => <TableHead key={type.value}>Folder {type.label.slice(0, 2)}</TableHead>)}</TableRow></TableHeader>
        <TableBody>
          {regions.map((region) => <TableRow key={region.regency_id}>
            <TableCell>{region.regency_name}</TableCell>
            <TableCell>{region.sheet_name || <span className="text-destructive">Tidak cocok</span>}</TableCell>
            <TableCell className="text-right tabular-nums">{region.sheet_target || '—'}</TableCell>
            <TableCell>{region.leader_name || <span className="text-muted-foreground">— (pakai pelapor bawaan)</span>}</TableCell>
            {reportTypes.map((type) => <TableCell key={type.value}>{region.folder_ids?.[type.value]
              ? <a className="inline-flex items-center gap-1 text-primary hover:underline" href={`https://drive.google.com/drive/folders/${region.folder_ids[type.value]}`} target="_blank" rel="noreferrer">Buka<ExternalLink className="size-3" aria-hidden="true" /></a>
              : <span className="text-muted-foreground">—</span>}</TableCell>)}
          </TableRow>)}
        </TableBody>
      </Table>
    </div>
  </div>;
}

/** The Google account a zone writes its sheet and Drive with. */
function ZoneAccountRow({ zone, account, hasClient, canManage }: { zone: Zone; account: ZoneAccount; hasClient: boolean; canManage: boolean }) {
  const { connect, disconnect } = useSettingsMutations();
  const startConnect = () => connect.mutate(zone.zone_id, {
    onSuccess: (response) => window.location.assign(response.data.auth_url),
    onError: (error) => toast.error(errorMessage(error)),
  });
  return <div className="space-y-3">
    <div className={cn('flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3', account.connected ? 'bg-primary/5' : 'border-dashed bg-muted/30')}>
      <div className="flex min-w-0 items-center gap-3">
        <span className={cn('grid size-10 shrink-0 place-items-center rounded-full text-sm font-bold', account.connected ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground')} aria-hidden="true">
          {account.connected ? (account.account_email || 'G').slice(0, 1).toUpperCase() : <UserRoundCheck className="size-5" />}
        </span>
        <div className="min-w-0 text-sm">
          <p className="truncate font-semibold">{account.connected ? (account.account_email || 'Akun Google') : 'Akun Google belum terhubung'}</p>
          <p className="text-muted-foreground">{account.connected
            ? `Sheet dan Drive ${zone.zone_name} ditulis atas nama akun ini${account.connected_at ? ` · sejak ${new Date(account.connected_at).toLocaleString('id-ID')}` : ''}`
            : `Login dengan akun Google milik ${zone.zone_name} yang menjadi Editor sheet dan folder Drive-nya.`}</p>
        </div>
      </div>
      {canManage ? <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant={account.connected ? 'outline' : 'default'} disabled={!hasClient || connect.isPending} onClick={startConnect}
          title={hasClient ? undefined : 'Isi OAuth client dulu'}><Link2 aria-hidden="true" />{account.connected ? 'Ganti akun' : `Hubungkan akun ${zone.zone_name}`}</Button>
        {account.connected ? <Button type="button" size="sm" variant="ghost" disabled={disconnect.isPending}
          onClick={() => disconnect.mutate(zone.zone_id, { onSuccess: () => toast.success(`Akun Google ${zone.zone_name} diputus.`), onError: (error) => toast.error(errorMessage(error)) })}><LogOut aria-hidden="true" />Putuskan</Button> : null}
      </div> : null}
    </div>
    {account.last_error ? <Alert variant="destructive"><CircleAlert aria-hidden="true" /><AlertTitle>Perlu dihubungkan ulang</AlertTitle><AlertDescription>{account.last_error}</AlertDescription></Alert> : null}
  </div>;
}

function ZoneCard({ zone, canManage, account, hasClient }: { zone: Zone; canManage: boolean; account: ZoneAccount; hasClient: boolean }) {
  const connected = account.connected;
  const { saveTarget, verifyTarget } = useSettingsMutations();
  const target = zone.target;
  const [spreadsheet, setSpreadsheet] = useState(target?.spreadsheet_url ?? '');
  const [reporter, setReporter] = useState(target?.default_reporter_name ?? '');
  useEffect(() => {
    setSpreadsheet(target?.spreadsheet_url ?? '');
    setReporter(target?.default_reporter_name ?? '');
  }, [target?.spreadsheet_url, target?.default_reporter_name]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    saveTarget.mutate({ zone_id: zone.zone_id, spreadsheet, default_reporter_name: reporter }, {
      onSuccess: (response) => {
        if (response.data.verified_at) toast.success('Sheet tersimpan dan terverifikasi.');
        else toast.success(`Sheet tersimpan. Hubungkan akun Google ${zone.zone_name} lalu klik Verifikasi.`);
      },
      onError: (error) => toast.error(errorMessage(error)),
    });
  };

  return <div className="space-y-4 rounded-xl border bg-background p-4">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div><p className="font-medium">{zone.zone_name}</p><p className="text-sm text-muted-foreground">{zone.program_name} · {zone.regency_count} Kab/Kota</p></div>
      {target?.verified_at
        ? <Badge className="gap-1"><CheckCircle2 className="size-3.5" aria-hidden="true" />Terverifikasi</Badge>
        : target ? <Badge variant="secondary">Belum diverifikasi</Badge> : <Badge variant="outline">Belum ada sheet</Badge>}
    </div>
    <ZoneAccountRow zone={zone} account={account} hasClient={hasClient} canManage={canManage} />
    <form className="grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]" onSubmit={submit}>
      <FormField className="content-start" label="Link Google Sheet monitoring Pertamina" name={`sheet-${zone.zone_id}`} value={spreadsheet} disabled={!canManage} onChange={(event) => setSpreadsheet(event.target.value)} placeholder="https://docs.google.com/spreadsheets/d/…" />
      <FormField className="content-start" label="Pelapor cadangan (opsional)" name={`reporter-${zone.zone_id}`} value={reporter} disabled={!canManage} onChange={(event) => setReporter(event.target.value)} placeholder="Boleh dikosongkan" />
      <p className="-mt-2 text-xs text-muted-foreground lg:col-span-2">Nama pelapor otomatis diisi leader Kab/Kota (Monitoring &gt; Jadwal &gt; Pemeriksa). Pelapor cadangan hanya dipakai bila Kab/Kota belum punya leader.</p>
      <div className="flex flex-wrap gap-2 lg:col-span-2">
        <Button type="submit" variant="outline" disabled={!canManage || saveTarget.isPending || !spreadsheet.trim()}><Save aria-hidden="true" />{saveTarget.isPending ? 'Menyimpan…' : 'Simpan sheet'}</Button>
        {target ? <Button type="button" variant="outline" disabled={!canManage || !connected || verifyTarget.isPending} onClick={() => verifyTarget.mutate(target.id, { onSuccess: () => toast.success('Sheet terverifikasi.'), onError: (error) => toast.error(errorMessage(error)) })}><RefreshCw aria-hidden="true" />{verifyTarget.isPending ? 'Memverifikasi…' : 'Verifikasi'}</Button> : null}
        {target?.spreadsheet_url ? <Button nativeButton={false} variant="ghost" render={<a href={target.spreadsheet_url} target="_blank" rel="noreferrer" />}><ExternalLink aria-hidden="true" />Buka sheet</Button> : null}
      </div>
    </form>
    {target?.spreadsheet_title ? <p className="text-sm text-muted-foreground">Sheet: <strong className="text-foreground">{target.spreadsheet_title}</strong>{target.verified_at ? ` · diverifikasi ${new Date(target.verified_at).toLocaleString('id-ID')}` : ''}</p> : null}
    {target?.verify_error ? <Alert variant="destructive"><CircleAlert aria-hidden="true" /><AlertTitle>Verifikasi gagal</AlertTitle><AlertDescription>{target.verify_error}</AlertDescription></Alert> : null}
    {target ? <TargetRegions targetID={target.id} /> : null}
  </div>;
}

export function SettingsPanel() {
  const canManage = useCan('pertamina.manage');
  const zones = useZones();
  const status = useGoogleStatus();
  return <div className="space-y-5">
    {!canManage ? <Alert><ShieldAlert aria-hidden="true" /><AlertTitle>Akses hanya baca</AlertTitle><AlertDescription>Perubahan memerlukan izin Kelola Laporan Pertamina.</AlertDescription></Alert> : null}
    <GoogleCard canManage={canManage} />
    <Panel labelledBy="pertamina-target-title" icon={<FileSpreadsheet />} title="2. Akun Google dan sheet per zona"
      description="Tiap zona memakai akun Google-nya sendiri. Tempel link sheet dari Pertamina; Verifikasi membaca Master_KabKota dan Folder_Dokumentasi, jadi nama Kab/Kota dan folder Drive mengikuti sheet.">
      <div className="space-y-4">
        {zones.isPending ? <DataState kind="loading" title="Memuat zona" description="Membaca program." />
          : zones.isError ? <DataState kind="error" title="Zona belum dapat dimuat" description={errorMessage(zones.error)} action={{ label: 'Coba lagi', onClick: () => zones.refetch() }} />
            : (zones.data?.data ?? []).map((zone) => <ZoneCard key={zone.zone_id} zone={zone} canManage={canManage}
              account={zoneAccount(status.data?.data, zone.zone_id)} hasClient={Boolean(status.data?.data.has_client_secret)} />)}
      </div>
    </Panel>
  </div>;
}
