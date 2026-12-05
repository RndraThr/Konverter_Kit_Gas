import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Eraser, ImageUp, PenLine, Printer, RotateCcw, Save, ScanLine, Signature, Trash2, Undo2, ZoomIn, ZoomOut } from 'lucide-react';
import { lazy, Suspense, useEffect, useId, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { DataState } from '@/components/DataState';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError, apiRequest } from '@/lib/api';
import { useCan } from '@/lib/permissions';
import { uppercaseBusinessText } from '@/lib/text';
import { InlineSignatureCanvas } from './InlineSignatureCanvas';
import { SignatureTableEditor, type EditorDrawing, type EditorItem, type EditorSelection } from './SignatureTableEditor';
import { WetSignatureBar } from './WetSignatureBar';
import { inlineSignatureDocuments, useSignaturesInline } from './useSignaturesInline';

// The camera scanner loads OpenCV.js: only when a scan opens.
const DocumentScanner = lazy(() => import('../activities/DocumentScanner'));
import {
  defaultSignaturePlacement, defaultStampOpacity, defaultStampPlacement, imageFileToPNGBase64, minStampOpacity, samePlacement, signatoryHeadings, signatoryPath, sizeLimits,
  type MarkPlacement, type SignatoryCard, type SignatoryKind, type SignatoryRole, type SignatureLayout, type SignatureRule, type SignatureRules, type SignatureSettings,
} from './signatures';
import { HEIC_ACCEPT, toUploadableImage } from '../../lib/heic';

type Props = {
  scheduleID: string;
  document: string;
  documentLabel: string;
  date: string;
  /** Kunci tanda tangan basah bila berbeda dari document (Closing Titik Serah: per lokasi). */
  wetDocument?: string;
};
type DataResponse<T> = { data: T };

type PendingImage = { image: string; preview: string };
type Draft = {
  name: string;
  nip: string;
  rule: SignatureRule;
  // keep: gambar tersimpan dipertahankan; removed: dihapus saat Simpan.
  signature: 'keep' | 'removed' | PendingImage;
  stamp: 'keep' | 'removed' | PendingImage;
};

const emptyRule: SignatureRule = { signature: false, stamp: false };
const zoomSteps = [0.75, 1, 1.25, 1.5, 2];

function initialDraft(card: SignatoryCard, rule: SignatureRule | undefined): Draft {
  return { name: card.name, nip: card.nip, rule: { ...emptyRule, ...rule }, signature: 'keep', stamp: 'keep' };
}

function sameRule(a: SignatureRule, b: SignatureRule | undefined) {
  const other = { ...emptyRule, ...b };
  return a.signature === other.signature && a.stamp === other.stamp
    && (a.stamp_opacity ?? null) === (other.stamp_opacity ?? null) && Boolean(a.stamp_below) === Boolean(other.stamp_below)
    && samePlacement(a.signature_placement, other.signature_placement) && samePlacement(a.stamp_placement, other.stamp_placement);
}

/**
 * Panel "Penandatangan" di setiap BA: tabel tanda tangan BA ditampilkan
 * persis seperti cetak, setiap kolom adalah area satu pihak. Tanda tangan
 * (dicoret di popup) dan stempel diletakkan langsung di tabel: digeser,
 * diubah ukurannya, dan diputar. Nama, NIP, dan pilihan cetak diatur di panel
 * samping untuk pihak yang dipilih. Semua perubahan disimpan sekaligus.
 * Nama, tanda tangan, dan stempel berlaku untuk semua BA jadwal ini; pilihan
 * cetak dan posisi global jadwal, atau khusus BA ini bila "Atur khusus" nyala.
 */
export function SignatureSettingsPanel({ scheduleID, document, documentLabel, date, wetDocument = document }: Props) {
  const canManage = useCan('bast.manage');
  const queryClient = useQueryClient();
  const switchID = useId();
  const inlineSwitch = useSignaturesInline(scheduleID);
  const inlineSupported = inlineSignatureDocuments.has(document);
  const inline = inlineSupported && inlineSwitch.inline;
  const settings = useQuery({
    queryKey: ['bast', 'signatures', scheduleID, document],
    queryFn: () => apiRequest<DataResponse<SignatureSettings>>(`/api/v1/bast/signatures?schedule_id=${encodeURIComponent(scheduleID)}&document=${encodeURIComponent(document)}`),
  });
  const layout = useQuery({
    queryKey: ['bast', 'signatures', 'layout', 'preview', scheduleID, document, date],
    queryFn: () => apiRequest<DataResponse<SignatureLayout>>(`/api/v1/bast/signatures/layout?schedule_id=${encodeURIComponent(scheduleID)}&document=${encodeURIComponent(document)}&date=${encodeURIComponent(date)}`),
    enabled: date !== '',
    retry: false,
  });

  const data = settings.data?.data;
  // Draf disusun ulang hanya bila data tersimpan berubah, bukan setiap refetch.
  const fingerprint = data ? JSON.stringify([data.override, data.rules, data.signatories]) : '';
  const [drafts, setDrafts] = useState<Partial<Record<SignatoryRole, Draft>>>({});
  const [selection, setSelection] = useState<EditorSelection | null>(null);
  const [aspects, setAspects] = useState<Record<string, number>>({});
  const [zoom, setZoom] = useState(1);
  const [saving, setSaving] = useState(false);
  const [drawing, setDrawing] = useState<SignatoryRole | null>(null);
  useEffect(() => {
    if (!fingerprint) return;
    const saved = JSON.parse(fingerprint) as [boolean, SignatureRules, SignatoryCard[]];
    setDrafts(Object.fromEntries(saved[2].map((card) => [card.role, initialDraft(card, saved[1][card.role])])));
    setSelection((current) => current && saved[2].some((card) => card.role === current.role) ? current : saved[2][0] ? { role: saved[2][0].role } : null);
  }, [fingerprint]);

  // Preview BA mana pun bisa terpengaruh (nama, gambar, dan aturan global).
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['bast', 'signatures', scheduleID] });
    queryClient.invalidateQueries({ queryKey: ['bast', 'schedule-settings', scheduleID] });
    queryClient.invalidateQueries({ predicate: (query) => ['preview', 'summary', 'dates'].some((key) => query.queryKey.includes(key)) });
  };
  const saveRules = useMutation({
    mutationFn: (input: { override: boolean; rules: SignatureRules; wet_signature: boolean }) => apiRequest<DataResponse<SignatureSettings>>('/api/v1/bast/signatures', { method: 'PUT', body: JSON.stringify({ schedule_id: scheduleID, document, ...input }) }),
    onSuccess: refresh,
    onError: (error) => toast.error(errorMessage(error)),
  });

  const cards = useMemo(() => data?.signatories ?? [], [data]);
  const layoutData = layout.data?.data;

  const sources = (card: SignatoryCard, draft: Draft) => ({
    signature: typeof draft.signature === 'object' ? draft.signature.preview : draft.signature === 'keep' && card.signature_updated_at ? signatoryPath(scheduleID, card.role, 'signature', card.signature_updated_at) : undefined,
    stamp: typeof draft.stamp === 'object' ? draft.stamp.preview : draft.stamp === 'keep' && card.stamp_updated_at ? signatoryPath(scheduleID, card.role, 'stamp', card.stamp_updated_at) : undefined,
  });
  const placementFor = (role: SignatoryRole, kind: SignatoryKind, rule: SignatureRule): MarkPlacement => {
    if (kind === 'stamp') return rule.stamp_placement ?? defaultStampPlacement;
    if (rule.signature_placement) return rule.signature_placement;
    const box = layoutData?.boxes.find((item) => item.role === role);
    return defaultSignaturePlacement(aspects[`${role}:signature`] ?? 3, box?.w ?? 47.5, box?.h ?? 28, box?.unit || undefined);
  };

  const items: Partial<Record<SignatoryRole, EditorItem>> = {};
  for (const card of cards) {
    const draft = drafts[card.role];
    if (!draft) continue;
    const src = sources(card, draft);
    items[card.role] = {
      signature: draft.rule.signature && src.signature ? { src: src.signature, placement: placementFor(card.role, 'signature', draft.rule) } : undefined,
      stamp: draft.rule.stamp && src.stamp ? { src: src.stamp, placement: placementFor(card.role, 'stamp', draft.rule) } : undefined,
      stampOpacity: draft.rule.stamp_opacity ?? defaultStampOpacity,
      stampBelow: Boolean(draft.rule.stamp_below),
    };
  }

  if (settings.isPending) return <DataState kind="loading" title="Memuat penandatangan" description="Mengambil nama, tanda tangan, dan stempel." />;
  if (settings.isError || !data) return <DataState kind="error" title="Penandatangan belum dapat dimuat" description="Coba lagi." action={{ label: 'Coba lagi', onClick: () => settings.refetch() }} />;

  const updateDraft = (role: SignatoryRole, change: Partial<Draft>) => setDrafts((current) => {
    const draft = current[role];
    return draft ? { ...current, [role]: { ...draft, ...change } } : current;
  });
  const updateRule = (role: SignatoryRole, change: Partial<SignatureRule>) => setDrafts((current) => {
    const draft = current[role];
    return draft ? { ...current, [role]: { ...draft, rule: { ...draft.rule, ...change } } } : current;
  });
  const setPlacement = (role: SignatoryRole, kind: SignatoryKind, placement: MarkPlacement | null) =>
    updateRule(role, kind === 'signature' ? { signature_placement: placement } : { stamp_placement: placement });

  const nameChanged = (card: SignatoryCard, draft: Draft) =>
    draft.name.trim() !== card.name.trim() || (card.role === 'agriculture_office' && draft.nip.trim() !== card.nip.trim());
  const dirtyRoles = cards.filter((card) => {
    const draft = drafts[card.role];
    return Boolean(draft) && (nameChanged(card, draft!) || draft!.signature !== 'keep' || draft!.stamp !== 'keep' || !sameRule(draft!.rule, data.rules[card.role]));
  });
  const reset = () => setDrafts(Object.fromEntries(cards.map((card) => [card.role, initialDraft(card, data.rules[card.role])])));
  const save = async () => {
    setSaving(true);
    try {
      let rulesDirty = false;
      for (const card of dirtyRoles) {
        const draft = drafts[card.role];
        if (!draft) continue;
        if (nameChanged(card, draft)) await apiRequest(signatoryPath(scheduleID, card.role), { method: 'PUT', body: JSON.stringify({ name: draft.name, nip: draft.nip }) });
        for (const kind of ['signature', 'stamp'] as const) {
          const value = draft[kind];
          const stored = kind === 'signature' ? card.signature_updated_at : card.stamp_updated_at;
          if (typeof value === 'object') await apiRequest(signatoryPath(scheduleID, card.role, kind), { method: 'PUT', body: JSON.stringify({ image_png: value.image }) });
          else if (value === 'removed' && stored) await apiRequest(signatoryPath(scheduleID, card.role, kind), { method: 'DELETE' });
        }
        rulesDirty ||= !sameRule(draft.rule, data.rules[card.role]);
      }
      if (rulesDirty) {
        const rules: SignatureRules = { ...data.rules };
        for (const card of cards) {
          const draft = drafts[card.role];
          if (draft) rules[card.role] = draft.rule;
        }
        await saveRules.mutateAsync({ override: data.override, rules, wet_signature: data.wet_signature });
      }
      refresh();
      toast.success('Penandatangan tersimpan.');
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  const finishDrawing = (role: SignatoryRole, image: string, placement: MarkPlacement) => {
    updateDraft(role, { signature: { image, preview: `data:image/png;base64,${image}` } });
    // Tanda tangan ditaruh tepat di tempat dicoret.
    updateRule(role, { signature: true, signature_placement: placement });
    setSelection({ role, kind: 'signature' });
    setDrawing(null);
  };
  const editorDrawing: EditorDrawing | null = drawing
    ? { role: drawing, onDone: (image, placement) => finishDrawing(drawing, image, placement), onCancel: () => setDrawing(null) }
    : null;

  // Saat diaktifkan, aturan khusus dimulai dari aturan global; saat dimatikan
  // BA kembali memakai global (aturan khusus tetap tersimpan, tidak aktif).
  const toggleOverride = () => saveRules.mutate({ override: !data.override, rules: data.global_rules, wet_signature: data.wet_signature });
  // Under the content there is no page of its own to print and scan.
  const wetSupported = data.wet_supported && !inline;
  const mode: SigningMode = wetSupported && data.wet_signature ? 'wet' : 'digital';
  const setMode = (next: SigningMode) => { if (next !== mode) saveRules.mutate({ override: data.override, rules: data.rules, wet_signature: next === 'wet' }); };
  const wet = mode !== 'digital';

  const selectedCard = cards.find((card) => card.role === selection?.role) ?? cards[0];
  const selectedDraft = selectedCard ? drafts[selectedCard.role] : undefined;
  const dirty = dirtyRoles.length > 0;
  const zoomIndex = zoomSteps.indexOf(zoom);

  return <Card>
    <CardHeader className="border-b"><CardTitle className="flex items-center gap-2 text-base"><Signature className="size-4 text-primary" aria-hidden="true" />Penandatangan</CardTitle></CardHeader>
    <CardContent className="grid gap-4 pt-5">
      {inlineSupported && <SwitchRow
        id={`${switchID}-inline`}
        checked={inline}
        disabled={!canManage || !inlineSwitch.ready || inlineSwitch.saving}
        onToggle={() => inlineSwitch.set(!inline)}
        label="Tanda tangan menyambung dengan isi"
        description={inline
          ? 'Tabel tanda tangan dicetak tepat di bawah isi. Bila tidak muat, bagian akhir isi ikut pindah ke halaman berikutnya bersama tanda tangan. Berlaku untuk semua BA kabupaten ini yang memuat tanda tangan Pertamina. Tanda tangan basah memakai pindai lengkap.'
          : 'Tabel tanda tangan dicetak di halaman tersendiri. Nyalakan bila penandatangan meminta tanda tangan satu lembar dengan isinya. Berlaku untuk semua BA kabupaten ini yang memuat tanda tangan Pertamina.'}
      />}
      {wetSupported && <ModeTabs mode={mode} wetSupported={wetSupported} fullSupported={false} disabled={!canManage || saveRules.isPending} onChange={setMode} />}
      <SwitchRow
        id={switchID}
        checked={data.override}
        disabled={!canManage || saveRules.isPending}
        onToggle={toggleOverride}
        label={`Atur khusus untuk ${documentLabel}`}
        description={`${data.override
          ? `Cara tanda tangan, pilihan cetak, serta posisi tanda tangan dan stempel hanya berlaku untuk ${documentLabel}.`
          : 'Cara tanda tangan, pilihan cetak, serta posisi tanda tangan dan stempel mengikuti pengaturan global jadwal ini (semua BA yang tidak diatur khusus).'} Nama, tanda tangan, dan stempel selalu dipakai bersama di semua BA kabupaten ini.`}
      />

      {wet && <div className="grid gap-4">
        <ol className="grid gap-2 text-sm sm:grid-cols-3">
          {[
            [Printer, 'Cetak halaman tanda tangan', 'Nama di bawah ini ikut tercetak.'],
            [PenLine, 'Tanda tangan & stempel basah', 'Oleh semua pihak di kertas.'],
            [ImageUp, 'Unggah hasil pindai/foto', 'Menggantikan halaman tanda tangan di PDF.'],
          ].map(([Icon, title, text], index) => {
            const StepIcon = Icon as typeof Printer;
            return <li key={index} className="flex gap-3 rounded-lg border p-3">
              <span className="grid size-7 shrink-0 place-items-center rounded-full bg-primary/10 text-xs font-semibold text-primary">{index + 1}</span>
              <div className="grid gap-0.5"><span className="flex items-center gap-1.5 font-medium"><StepIcon className="size-3.5" aria-hidden="true" />{title as string}</span><span className="text-xs text-muted-foreground">{text as string}</span></div>
            </li>;
          })}
        </ol>
        {date !== '' && mode === 'wet' && <WetSignatureBar scheduleID={scheduleID} document={wetDocument} date={date} label={documentLabel} />}
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {cards.map((card) => {
            const draft = drafts[card.role];
            if (!draft) return null;
            return <div key={card.role} className="grid content-start gap-2 rounded-lg border p-3">
              <span className="text-sm font-semibold">{signatoryHeadings[card.role]}</span>
              <div className="grid gap-1">
                <Label htmlFor={`${switchID}-${card.role}-name`}>Nama</Label>
                <Input id={`${switchID}-${card.role}-name`} value={draft.name} disabled={!canManage} onChange={(event) => updateDraft(card.role, { name: uppercaseBusinessText(event.target.value) })} />
              </div>
              {card.role === 'agriculture_office' && <div className="grid gap-1">
                <Label htmlFor={`${switchID}-${card.role}-nip`}>NIP</Label>
                <Input id={`${switchID}-${card.role}-nip`} inputMode="numeric" value={draft.nip} disabled={!canManage} onChange={(event) => updateDraft(card.role, { nip: event.target.value })} />
              </div>}
            </div>;
          })}
        </div>
      </div>}

      {!wet && <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="grid min-w-0 content-start gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Pihak penandatangan">
              {cards.map((card) => <Button
                key={card.role}
                type="button"
                size="sm"
                role="tab"
                aria-selected={selectedCard?.role === card.role}
                variant={selectedCard?.role === card.role ? 'default' : 'outline'}
                onClick={() => setSelection({ role: card.role })}
              >{signatoryHeadings[card.role]}</Button>)}
            </div>
            {layoutData && <div className="flex items-center gap-1">
              <Button type="button" size="icon-sm" variant="ghost" aria-label="Perkecil" disabled={zoomIndex <= 0 || drawing !== null} onClick={() => setZoom(zoomSteps[zoomIndex - 1])}><ZoomOut aria-hidden="true" /></Button>
              <span className="w-11 text-center text-xs tabular-nums">{Math.round(zoom * 100)}%</span>
              <Button type="button" size="icon-sm" variant="ghost" aria-label="Perbesar" disabled={zoomIndex >= zoomSteps.length - 1 || drawing !== null} onClick={() => setZoom(zoomSteps[zoomIndex + 1])}><ZoomIn aria-hidden="true" /></Button>
            </div>}
          </div>
          {layoutData
            ? <SignatureTableEditor
              layout={layoutData}
              items={items}
              selection={selection}
              editable={canManage}
              zoom={zoom}
              drawing={editorDrawing}
              onSelect={setSelection}
              onPlacement={(role, kind, placement) => setPlacement(role, kind, placement)}
              onAspect={(role, kind, aspect) => setAspects((current) => current[`${role}:${kind}`] === aspect ? current : { ...current, [`${role}:${kind}`]: aspect })}
            />
            : <div className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
              {date === '' ? 'Pilih tanggal dokumen untuk menampilkan tabel tanda tangan.'
                : layout.isPending ? 'Menyiapkan tabel tanda tangan...'
                  : `Tabel tanda tangan belum dapat ditampilkan untuk tanggal ini${layout.error ? `: ${errorMessage(layout.error)}` : '.'} Nama, tanda tangan, dan stempel tetap bisa diatur di samping.`}
            </div>}
          {!layoutData && editorDrawing && <div className="relative mx-auto mb-10" style={{ width: 288, height: 181 }}>
            <InlineSignatureCanvas width={288} height={181} unit={181} label={`Kanvas tanda tangan ${signatoryHeadings[editorDrawing.role]}`} onDone={editorDrawing.onDone} onCancel={editorDrawing.onCancel} />
          </div>}
          {layoutData && canManage && <p className="text-xs text-muted-foreground">{drawing ? `Coret tanda tangan langsung di kolom ${signatoryHeadings[drawing]}, lalu klik Selesai. Tanda tangan dicetak tepat di tempat dicoret.` : <>Klik tanda tangan atau stempel untuk memilih, lalu geser, tarik sudut untuk ukuran, atau tarik tombol bulat untuk memutar. Tombol panah menggeser sedikit demi sedikit. Kolom kosong dibiarkan untuk ditandatangani basah.</>}</p>}
        </div>

        {selectedCard && selectedDraft && <SignatoryEditor
          key={selectedCard.role}
          card={selectedCard}
          draft={selectedDraft}
          sources={sources(selectedCard, selectedDraft)}
          canManage={canManage}
          placement={(kind) => placementFor(selectedCard.role, kind, selectedDraft.rule)}
          onDraft={(change) => updateDraft(selectedCard.role, change)}
          onRule={(change) => updateRule(selectedCard.role, change)}
          onPlacement={(kind, placement) => setPlacement(selectedCard.role, kind, placement)}
          drawing={drawing === selectedCard.role}
          onDraw={() => { setSelection({ role: selectedCard.role }); setDrawing(selectedCard.role); }}
          onSelectMark={(kind) => setSelection({ role: selectedCard.role, kind })}
        />}
      </div>}

      {canManage && <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
        <p className="text-xs text-muted-foreground">{dirty ? `Perubahan belum disimpan: ${dirtyRoles.map((card) => signatoryHeadings[card.role]).join(', ')}.` : 'Semua perubahan tersimpan.'}</p>
        <div className="flex gap-2">
          {dirty && <Button type="button" variant="ghost" disabled={saving} onClick={reset}><Undo2 aria-hidden="true" />Batal</Button>}
          <Button type="button" disabled={!dirty || saving} onClick={() => void save()}><Save aria-hidden="true" />{saving ? 'Menyimpan...' : 'Simpan'}</Button>
        </div>
      </div>}
    </CardContent>

  </Card>;
}

type EditorProps = {
  card: SignatoryCard;
  draft: Draft;
  sources: { signature?: string; stamp?: string };
  canManage: boolean;
  placement: (kind: SignatoryKind) => MarkPlacement;
  onDraft: (change: Partial<Draft>) => void;
  onRule: (change: Partial<SignatureRule>) => void;
  onPlacement: (kind: SignatoryKind, placement: MarkPlacement | null) => void;
  drawing: boolean;
  onDraw: () => void;
  onSelectMark: (kind: SignatoryKind) => void;
};

/** Panel samping pihak terpilih: nama, NIP, tanda tangan, stempel, dan posisinya. */
function SignatoryEditor({ card, draft, sources, canManage, placement, onDraft, onRule, onPlacement, drawing, onDraw, onSelectMark }: EditorProps) {
  const id = useId();
  const [removeWhite, setRemoveWhite] = useState(true);
  // Gambar yang sedang dipindai dengan kamera (tanda tangan atau stempel).
  const [scanning, setScanning] = useState<SignatoryKind | null>(null);
  const heading = signatoryHeadings[card.role];

  // Gambar tanda tangan atau stempel dari foto/pindaian kertas: latar putih
  // dan kertas kosong di sekitarnya dibuang, posisinya kembali bawaan.
  const chooseImage = async (kind: SignatoryKind, file: File) => {
    try {
      const image = await imageFileToPNGBase64(await toUploadableImage(file), removeWhite);
      onDraft({ [kind]: { image, preview: `data:image/png;base64,${image}` } });
      onRule({ [kind]: true });
      onPlacement(kind, null);
      onSelectMark(kind);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const whiteToggle = (kind: SignatoryKind) => <div className="flex items-center gap-2">
    <Checkbox id={`${id}-${kind}-white`} checked={removeWhite} onCheckedChange={(value) => setRemoveWhite(value === true)} />
    <Label htmlFor={`${id}-${kind}-white`} className="text-xs font-normal">Hapus latar putih hasil pindai/foto</Label>
  </div>;

  return <section aria-label={heading} className="grid content-start gap-4 rounded-lg border p-4">
    <h3 className="text-sm font-semibold">{heading}</h3>
    <div className="grid gap-2">
      <div className="grid gap-1">
        <Label htmlFor={`${id}-name`}>Nama</Label>
        <Input id={`${id}-name`} value={draft.name} disabled={!canManage} onChange={(event) => onDraft({ name: uppercaseBusinessText(event.target.value) })} />
      </div>
      {card.role === 'agriculture_office' && <div className="grid gap-1">
        <Label htmlFor={`${id}-nip`}>NIP</Label>
        <Input id={`${id}-nip`} inputMode="numeric" value={draft.nip} disabled={!canManage} onChange={(event) => onDraft({ nip: event.target.value })} />
      </div>}
    </div>

    <div className="grid gap-2 border-t pt-3">
      <div className="flex items-center gap-2">
        <Checkbox id={`${id}-signature`} checked={draft.rule.signature} disabled={!canManage} onCheckedChange={(value) => onRule({ signature: value === true })} />
        <Label htmlFor={`${id}-signature`} className="font-normal">Cetak tanda tangan digital</Label>
      </div>
      {canManage && <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" disabled={drawing} onClick={onDraw}><PenLine aria-hidden="true" />{drawing ? 'Sedang mencoret...' : sources.signature ? 'Gambar ulang' : 'Gambar tanda tangan'}</Button>
        <Button type="button" size="sm" variant="outline" disabled={drawing} onClick={() => setScanning('signature')}><ScanLine aria-hidden="true" />Pindai tanda tangan</Button>
        <Button type="button" size="sm" variant="outline" disabled={drawing} nativeButton={false} render={<label htmlFor={`${id}-signature-file`} />}><ImageUp aria-hidden="true" />Unggah gambar</Button>
        <input id={`${id}-signature-file`} type="file" accept={`image/png,image/jpeg,${HEIC_ACCEPT}`} className="sr-only" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void chooseImage('signature', file); }} />
        {sources.signature && <Button type="button" size="sm" variant="ghost" onClick={() => onDraft({ signature: card.signature_updated_at ? 'removed' : 'keep' })}><Eraser aria-hidden="true" />Hapus tanda tangan</Button>}
      </div>}
      {canManage && whiteToggle('signature')}
      {!sources.signature && <p className="text-xs text-muted-foreground">Belum ada tanda tangan digital.</p>}
      {canManage && draft.rule.signature && sources.signature && <PlacementControls kind="signature" heading={heading} placement={placement('signature')} custom={Boolean(draft.rule.signature_placement)} onChange={(value) => onPlacement('signature', value)} />}
    </div>

    <div className="grid gap-2 border-t pt-3">
      <div className="flex items-center gap-2">
        <Checkbox id={`${id}-stamp`} checked={draft.rule.stamp} disabled={!canManage} onCheckedChange={(value) => onRule({ stamp: value === true })} />
        <Label htmlFor={`${id}-stamp`} className="font-normal">Tambah stempel</Label>
      </div>
      {draft.rule.stamp && canManage && <>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => setScanning('stamp')}><ScanLine aria-hidden="true" />Pindai stempel</Button>
          <Button type="button" size="sm" variant="outline" nativeButton={false} render={<label htmlFor={`${id}-stamp-file`} />}><ImageUp aria-hidden="true" />{sources.stamp ? 'Ganti stempel' : 'Unggah stempel'}</Button>
          <input id={`${id}-stamp-file`} type="file" accept={`image/png,image/jpeg,${HEIC_ACCEPT}`} className="sr-only" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void chooseImage('stamp', file); }} />
          {sources.stamp && <Button type="button" size="sm" variant="ghost" onClick={() => onDraft({ stamp: card.stamp_updated_at ? 'removed' : 'keep' })}><Trash2 aria-hidden="true" />Hapus stempel</Button>}
        </div>
        {whiteToggle('stamp')}
        {sources.stamp && <PlacementControls kind="stamp" heading={heading} placement={placement('stamp')} custom={Boolean(draft.rule.stamp_placement)} onChange={(value) => onPlacement('stamp', value)} />}
        {sources.stamp && <StampLook heading={heading} opacity={draft.rule.stamp_opacity ?? defaultStampOpacity} below={Boolean(draft.rule.stamp_below)} onOpacity={(value) => onRule({ stamp_opacity: value })} onBelow={(value) => onRule({ stamp_below: value })} />}
      </>}
    </div>
    {scanning && <Suspense fallback={null}>
      <DocumentScanner
        title={`Pindai ${scanning === 'stamp' ? 'stempel' : 'tanda tangan'} ${heading}`}
        description={scanning === 'stamp' ? 'Cap stempel di kertas putih, arahkan kamera dari atas dengan cahaya merata.' : 'Tanda tangan di kertas putih, arahkan kamera dari atas dengan cahaya merata.'}
        maxPages={1}
        onSubmit={async ([page]) => {
          await chooseImage(scanning, new File([page], `${scanning}.jpg`, { type: 'image/jpeg' }));
          setScanning(null);
        }}
        onClose={() => setScanning(null)}
      />
    </Suspense>}
  </section>;
}

type ControlsProps = { kind: SignatoryKind; heading: string; placement: MarkPlacement; custom: boolean; onChange: (placement: MarkPlacement | null) => void };

function PlacementControls({ kind, heading, placement, custom, onChange }: ControlsProps) {
  const label = kind === 'signature' ? 'tanda tangan' : 'stempel';
  const limits = sizeLimits[kind];
  return <div className="grid gap-2 rounded-md bg-muted/40 p-2">
    <div className="grid grid-cols-[3.5rem_minmax(0,1fr)_4.5rem] items-center gap-2 text-xs">
      <span>Ukuran</span>
      <input type="range" aria-label={`Ukuran ${label} ${heading}`} min={limits.min * 100} max={limits.max * 100} step={1} value={Math.round(placement.size * 100)} onChange={(event) => onChange({ ...placement, size: Number(event.target.value) / 100 })} />
      <ExactNumber label={`Ukuran ${label} ${heading} (persen)`} unit="%" value={Math.round(placement.size * 100)} min={limits.min * 100} max={limits.max * 100} onCommit={(value) => onChange({ ...placement, size: value / 100 })} />
    </div>
    <div className="grid grid-cols-[3.5rem_minmax(0,1fr)_4.5rem] items-center gap-2 text-xs">
      <span>Putar</span>
      <input type="range" aria-label={`Putar ${label} ${heading}`} min={-180} max={180} step={1} value={Math.round(placement.rotation)} onChange={(event) => onChange({ ...placement, rotation: Number(event.target.value) })} />
      <ExactNumber label={`Putar ${label} ${heading} (derajat)`} unit="°" value={Math.round(placement.rotation)} min={-180} max={180} onCommit={(value) => onChange({ ...placement, rotation: value })} />
    </div>
    <Button type="button" size="sm" variant="ghost" className="justify-self-start" disabled={!custom} onClick={() => onChange(null)}><RotateCcw aria-hidden="true" />Posisi bawaan {label}</Button>
  </div>;
}

type StampLookProps = { heading: string; opacity: number; below: boolean; onOpacity: (value: number) => void; onBelow: (value: boolean) => void };

/** Kepekatan stempel dan letaknya di atas atau di bawah tanda tangan. */
function StampLook({ heading, opacity, below, onOpacity, onBelow }: StampLookProps) {
  const percent = Math.round(opacity * 100);
  return <div className="grid gap-2 rounded-md bg-muted/40 p-2">
    <div className="grid grid-cols-[3.5rem_minmax(0,1fr)_4.5rem] items-center gap-2 text-xs">
      <span>Pekat</span>
      <input type="range" aria-label={`Kepekatan stempel ${heading}`} min={minStampOpacity * 100} max={100} step={1} value={percent} onChange={(event) => onOpacity(Number(event.target.value) / 100)} />
      <ExactNumber label={`Kepekatan stempel ${heading} (persen)`} unit="%" value={percent} min={minStampOpacity * 100} max={100} onCommit={(value) => onOpacity(value / 100)} />
    </div>
    <div className="grid grid-cols-[3.5rem_minmax(0,1fr)] items-center gap-2 text-xs">
      <span>Letak</span>
      <div role="radiogroup" aria-label={`Letak stempel ${heading}`} className="grid grid-cols-2 gap-1 rounded-md bg-background p-0.5">
        {[{ value: false, label: 'Di atas TTD' }, { value: true, label: 'Di bawah TTD' }].map((option) => <button
          key={option.label}
          type="button"
          role="radio"
          aria-checked={below === option.value}
          onClick={() => onBelow(option.value)}
          className={`rounded px-2 py-1 font-medium ${below === option.value ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'}`}
        >{option.label}</button>)}
      </div>
    </div>
  </div>;
}

type ExactNumberProps = { label: string; unit: string; value: number; min: number; max: number; onCommit: (value: number) => void };

/** Angka slider yang bisa diketik langsung; disimpan saat Enter atau keluar dari isian, dibatasi min/max. */
function ExactNumber({ label, unit, value, min, max, onCommit }: ExactNumberProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const parsed = Number(draft.replace(',', '.'));
    if (draft.trim() !== '' && Number.isFinite(parsed)) onCommit(Math.round(Math.min(max, Math.max(min, parsed))));
    setDraft(null);
  };
  return <span className="flex items-center gap-0.5">
    <Input
      aria-label={label}
      inputMode="numeric"
      className="h-7 px-1.5 text-right text-xs tabular-nums"
      value={draft ?? String(value)}
      onFocus={(event) => { setDraft(String(value)); event.currentTarget.select(); }}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') { event.preventDefault(); commit(); }
        if (event.key === 'Escape') setDraft(null);
      }}
    />
    <span className="text-muted-foreground">{unit}</span>
  </span>;
}

type SigningMode = 'digital' | 'wet' | 'full';

type ModeTabsProps = { mode: SigningMode; wetSupported: boolean; fullSupported: boolean; disabled: boolean; onChange: (mode: SigningMode) => void };

/**
 * Pilih cara tanda tangan BA: digital (gambar tanda tangan dan stempel
 * dicetak sistem), basah (halaman tanda tangan dicetak, ditandatangani di
 * kertas, lalu hasil pindainya diunggah), atau pindai lengkap (seluruh BA
 * ditandatangani di kertas dan dipindai). Hanya satu yang berlaku.
 */
function ModeTabs({ mode, wetSupported, fullSupported, disabled, onChange }: ModeTabsProps) {
  const options: { value: SigningMode; label: string; description: string }[] = [
    { value: 'digital', label: 'Tanda tangan digital', description: 'Tanda tangan dan stempel digital dicetak langsung di BA.' },
    ...(wetSupported ? [{ value: 'wet' as const, label: 'Tanda tangan basah', description: 'Cetak halaman tanda tangan, tandatangani di kertas, lalu unggah hasil pindai.' }] : []),
    ...(fullSupported ? [{ value: 'full' as const, label: 'Pindai lengkap', description: 'Cetak seluruh BA, tandatangani dan paraf di kertas, lalu pindai semua halamannya.' }] : []),
  ];
  return <div role="tablist" aria-label="Cara tanda tangan" className={`grid gap-2 rounded-xl bg-muted p-1 ${options.length > 2 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
    {options.map((option) => {
      const active = option.value === mode;
      return <button
        key={option.label}
        type="button"
        role="tab"
        aria-selected={active}
        disabled={disabled && !active}
        onClick={() => onChange(option.value)}
        className={`grid gap-0.5 rounded-lg px-3 py-2 text-left transition-colors disabled:opacity-60 ${active ? 'bg-background shadow-sm ring-1 ring-primary/40' : 'hover:bg-background/60'}`}
      >
        <span className={`text-sm font-semibold ${active ? 'text-primary' : ''}`}>{option.label}</span>
        <span className="text-xs text-muted-foreground">{option.description}</span>
      </button>;
    })}
  </div>;
}

type SwitchRowProps = { id: string; checked: boolean; disabled: boolean; onToggle: () => void; label: string; description: string };

function SwitchRow({ id, checked, disabled, onToggle, label, description }: SwitchRowProps) {
  return <div className="flex items-start gap-3 rounded-lg border p-3">
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={onToggle}
      className="relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors disabled:opacity-50 aria-checked:bg-primary aria-[checked=false]:bg-muted"
    >
      <span className={`inline-block size-4 rounded-full bg-background shadow transition-transform ${checked ? 'translate-x-4' : 'translate-x-0.5'}`} />
    </button>
    <div className="grid gap-0.5">
      <Label htmlFor={id}>{label}</Label>
      <p className="text-xs text-muted-foreground">{description}</p>
    </div>
  </div>;
}

function errorMessage(error: unknown) {
  return error instanceof ApiError || error instanceof Error ? error.message : 'Permintaan belum dapat diproses.';
}
