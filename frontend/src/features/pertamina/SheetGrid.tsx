import { useQuery } from '@tanstack/react-query';
import { ChevronRight, CornerDownLeft, ExternalLink, FileText, Folder, Link2, Plus, Trash2 } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import { ApiError, apiRequest } from '../../lib/api';
import { cn } from '../../lib/utils';
import { useDrive, usePertaminaMutations } from './api';
import { rowInput } from './InlineEdit';
import type { DriveItem, ReportRow, ReportType, RowInput, Target } from './types';
import { formatDate, sheetFields } from './types';

type Kind = 'region' | 'readonly' | 'date' | 'text' | 'number' | 'doc' | 'photo_1' | 'photo_2' | 'status';
type Column = { letter: string; title: string; kind: Kind; width: string; field?: keyof RowInput; gray?: boolean; value?: (row: ReportRow) => string };

type DocNumber = { media_id: string; kategori: string; nomor: string; tanggal: string; total: number | null; name: string };

const kategoriLabel: Record<string, string> = {
  mesin: 'Mesin', konverter_kit_oli_bracket: 'Konkit/Oli/Bracket', selang_buang: 'Selang buang', selang_hisap: 'Selang hisap', gas_lpg: 'LO Gas', tabung_gas: 'SPP Tabung', lainnya: 'Lainnya',
};

/**
 * A dropdown under the cell being edited, drawn on top of the page so the
 * grid's scroll area never clips it. It follows the cell while scrolling.
 */
function Floating({ children, width, onDismiss }: { children: ReactNode; width: number; onDismiss: () => void }) {
  const probe = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const dismiss = useRef(onDismiss);
  useEffect(() => { dismiss.current = onDismiss; });
  // A click anywhere outside the panel and its cell closes it, like a sheet's dropdown.
  useEffect(() => {
    const outside = (event: MouseEvent) => {
      const node = event.target as Node;
      const cell = probe.current?.closest('td');
      if (panel.current?.contains(node) || cell?.contains(node)) return;
      dismiss.current();
    };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, []);
  const [box, setBox] = useState<{ top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const cell = probe.current?.closest('td');
      if (!cell) return;
      const rect = cell.getBoundingClientRect();
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
      setBox({ top: rect.bottom + 4, left });
    };
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => { window.removeEventListener('scroll', place, true); window.removeEventListener('resize', place); };
  }, [width]);
  return <>
    <span ref={probe} className="hidden" aria-hidden="true" />
    {box ? createPortal(<div ref={panel} style={{ position: 'fixed', top: box.top, left: box.left, width }} className="z-50 rounded-lg border bg-white p-1 text-foreground shadow-xl dark:bg-popover"
      // A portal still bubbles React events to the cell: stop them, or the cell's
      // click handler reopens the editor right after Batal/Simpan closes it.
      onMouseDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>{children}</div>, document.body) : null}
  </>;
}

function columnsFor(type: ReportType, target: Target, terms: Map<string, number>): Column[] {
  const f = sheetFields[type];
  const region = (row: ReportRow) => (target.workbook_map.regions ?? []).find((item) => item.sheet_name === (row.sheet_name || ''));
  const base: Column[] = [
    { letter: 'A', title: 'Kab/Kota', kind: 'region', width: 'w-44', field: 'regency_id' },
    { letter: 'B', title: 'Provinsi', kind: 'readonly', width: 'w-28', gray: true, value: (row) => region(row)?.province ?? '' },
    { letter: 'C', title: 'Target', kind: 'readonly', width: 'w-16', gray: true, value: (row) => String(region(row)?.target ?? '') },
    { letter: 'D', title: 'Termin', kind: 'readonly', width: 'w-14', gray: true, value: (row) => String(terms.get(row.id) ?? '') },
    { letter: 'E', title: f.date, kind: 'date', width: 'w-36', field: 'event_date' },
  ];
  const middle: Column[] = f.document
    ? [{ letter: 'F', title: f.document, kind: 'doc', width: 'w-64', field: 'document_number' }, { letter: 'G', title: f.quantity, kind: 'number', width: 'w-24', field: 'quantity' }]
    : [{ letter: 'F', title: f.quantity, kind: 'number', width: 'w-24', field: 'quantity' }];
  const next = (offset: number) => String.fromCharCode(70 + middle.length + offset);
  return [
    ...base, ...middle,
    { letter: next(0), title: f.photo1, kind: 'photo_1', width: 'w-52' },
    { letter: next(1), title: f.photo2, kind: 'photo_2', width: 'w-52' },
    { letter: next(2), title: 'Catatan', kind: 'text', width: 'w-48', field: 'note' },
    { letter: next(3), title: 'Nama pelapor', kind: 'text', width: 'w-36', field: 'reporter_name' },
    { letter: '', title: 'Status Konkit', kind: 'status', width: 'w-44' },
  ];
}

function editable(kind: Kind) {
  return !['readonly', 'status'].includes(kind);
}

/** The SJ/DO cell editor: free text plus the numbers read from the Kab/Kota's scans. */
function DocEditor({ targetID, row, onCommit, onCancel }: { targetID: string; row: ReportRow; onCommit: (value: string) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState(row.document_number);
  const numbers = useQuery({
    queryKey: ['pertamina', 'doc-numbers', targetID, row.regency_id],
    queryFn: () => apiRequest<{ data: DocNumber[] }>(`/api/v1/pertamina/targets/${targetID}/doc-numbers?regency_id=${row.regency_id}`),
  });
  const options = useMemo(() => {
    const seen = new Set<string>();
    return (numbers.data?.data ?? []).filter((item) => !seen.has(item.nomor) && seen.add(item.nomor));
  }, [numbers.data]);
  const add = (nomor: string) => {
    const parts = draft.split(';').map((part) => part.trim()).filter(Boolean);
    if (!parts.includes(nomor)) parts.push(nomor);
    setDraft(parts.join('; '));
  };
  return <div className="relative">
    <input autoFocus value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={300}
      onKeyDown={(event) => { if (event.key === 'Enter') onCommit(draft.trim()); if (event.key === 'Escape') onCancel(); }}
      className="h-8 w-full bg-background px-2 text-sm outline-none" placeholder="Ketik atau pilih dari scan…" />
    <Floating width={340} onDismiss={() => onCommit(draft.trim())}>
      <p className="px-2 py-1 text-[11px] font-semibold text-muted-foreground uppercase">Terbaca dari scan DO/SJ</p>
      {numbers.isPending ? <p className="px-2 py-1.5 text-xs text-muted-foreground">Memuat…</p>
        : !options.length ? <p className="px-2 py-1.5 text-xs text-muted-foreground">Belum ada nomor terbaca untuk Kab/Kota ini.</p>
          : <ul className="max-h-56 overflow-y-auto">{options.map((item) => <li key={item.media_id}>
            <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => add(item.nomor)}
              className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-muted">
              <span className="min-w-0"><span className="block truncate font-medium">{item.nomor}</span>
                <span className="text-muted-foreground">{kategoriLabel[item.kategori] ?? item.kategori}{item.tanggal ? ` · ${formatDate(item.tanggal)}` : ''}{item.total != null ? ` · ${item.total}` : ''}</span></span>
              <Plus className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
            </button>
          </li>)}</ul>}
      <div className="mt-1 flex justify-end gap-1 border-t pt-1">
        <button type="button" onClick={onCancel} className="rounded-md px-2 py-1 text-xs hover:bg-muted">Batal</button>
        <button type="button" onClick={() => onCommit(draft.trim())} className="inline-flex items-center gap-1 rounded-md bg-primary px-2 py-1 text-xs text-primary-foreground"><CornerDownLeft className="size-3" aria-hidden="true" />Simpan</button>
      </div>
    </Floating>
  </div>;
}

/** The Link Foto cell editor: a small browser of the Pertamina Drive, opened at the Kab/Kota folder of this activity. */
function DrivePicker({ target, type, row, onPick, onClear, onCancel }: {
  target: Target; type: ReportType; row: ReportRow; onPick: (item: DriveItem) => void; onClear: () => void; onCancel: () => void;
}) {
  const start = (target.regions ?? []).find((region) => region.regency_id === row.regency_id)?.folder_ids?.[type] || target.workbook_map.activity_folder_ids?.[type] || '';
  const [folder, setFolder] = useState(start);
  const listing = useDrive(target.id, folder, true);
  const data = listing.data?.data;
  return <Floating width={400} onDismiss={onCancel}><div className="p-1">
    <div className="mb-1 flex flex-wrap items-center gap-0.5 text-[11px] text-muted-foreground">
      {(data?.breadcrumb ?? []).slice(-3).map((crumb, index) => <span key={crumb.id} className="flex items-center gap-0.5">
        {index > 0 ? <ChevronRight className="size-3" aria-hidden="true" /> : null}
        <button type="button" className="max-w-32 truncate hover:text-foreground" onClick={() => setFolder(crumb.id)}>{crumb.name}</button>
      </span>)}
    </div>
    {listing.isPending ? <p className="px-2 py-3 text-xs text-muted-foreground">Membuka Drive…</p>
      : listing.isError || !data ? <p className="px-2 py-3 text-xs text-destructive">{listing.error instanceof ApiError ? listing.error.message : 'Drive belum dapat dibuka.'}</p>
        : <ul className="max-h-64 overflow-y-auto">
          {!(data.items ?? []).length ? <li className="px-2 py-2 text-xs text-muted-foreground">Folder kosong. Unggah dulu ke Drive, lalu pilih di sini.</li> : null}
          {(data.items ?? []).map((item) => <li key={item.id} className="flex items-center gap-1 rounded-md hover:bg-muted">
            <button type="button" className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-xs" onClick={() => (item.is_folder ? setFolder(item.id) : onPick(item))} title={item.is_folder ? 'Buka folder' : 'Pilih file ini'}>
              {item.is_folder ? <Folder className="size-4 shrink-0 text-primary" aria-hidden="true" /> : <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
              <span className="truncate">{item.name}</span>
            </button>
            {item.is_folder ? <button type="button" className="shrink-0 rounded-md px-2 py-1 text-[11px] font-medium text-primary hover:bg-primary/10" onClick={() => onPick(item)}>Pilih folder</button> : null}
          </li>)}
        </ul>}
    <div className="mt-1 flex items-center justify-between gap-1 border-t pt-1">
      {data ? <button type="button" className="rounded-md px-2 py-1 text-[11px] font-medium text-primary hover:bg-primary/10" onClick={() => onPick(data.folder)}>Pilih folder yang dibuka</button> : <span />}
      <div className="flex gap-1">
        <button type="button" onClick={onClear} className="rounded-md px-2 py-1 text-xs text-destructive hover:bg-destructive/10">Kosongkan</button>
        <button type="button" onClick={onCancel} className="rounded-md px-2 py-1 text-xs hover:bg-muted">Tutup</button>
      </div>
    </div>
  </div></Floating>;
}

function PhotoValue({ row, field }: { row: ReportRow; field: 'photo_1' | 'photo_2' }) {
  const photos = row.photos.filter((photo) => photo.field === field);
  if (!photos.length) return <span className="text-muted-foreground/60">—</span>;
  const first = photos[0];
  const link = first.source_type === 'drive' ? first.content_url : (field === 'photo_1' ? row.photo_1_link : row.photo_2_link);
  return <span className="flex min-w-0 items-center gap-1">
    {first.mime_type === 'inode/directory' ? <Folder className="size-3.5 shrink-0 text-primary" aria-hidden="true" /> : <Link2 className="size-3.5 shrink-0 text-primary" aria-hidden="true" />}
    <span className="truncate">{first.filename}{photos.length > 1 ? ` +${photos.length - 1}` : ''}</span>
    {link ? <a href={link} target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()} className="shrink-0 text-primary" aria-label="Buka di Drive"><ExternalLink className="size-3" aria-hidden="true" /></a> : null}
  </span>;
}

function StatusValue({ row }: { row: ReportRow }) {
  // Sosialisasi and Pendistribusian rows wait until the Kab/Kota distribution is done (see heldUntilDistributionDone in sync.go).
  const held = row.report_type !== 'pengiriman' && row.sheet_row == null && !row.distribution_done && row.state !== 'incomplete';
  const tone = row.state === 'synced' ? 'bg-emerald-500' : row.state === 'error' || row.state === 'incomplete' ? 'bg-destructive' : held ? 'bg-slate-400' : 'bg-amber-500';
  const label = row.state === 'synced' ? `Tersinkron${row.sheet_row ? ` · baris ${row.sheet_row}` : ''}` : row.state === 'error' ? 'Gagal' : row.state === 'incomplete' ? 'Kab/Kota tidak ada di sheet' : held ? 'Ditahan, distribusi belum selesai' : 'Perlu sinkron';
  const detail = [row.last_error, row.sheet_check && `Sheet: ${row.sheet_check}`, ...row.problems].filter(Boolean).join('\n');
  return <span className="flex min-w-0 items-center gap-1.5" title={detail || undefined}>
    <span className={cn('size-2 shrink-0 rounded-full', tone)} aria-hidden="true" />
    <span className="truncate">{label}</span>
    {row.problems.length ? <span className="shrink-0 rounded-full bg-amber-100 px-1.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">{row.problems.length} kurang</span> : null}
  </span>;
}

/** Spreadsheet-like grid of the report rows: the sheet's own columns, every white cell edits in place. */
export function SheetGrid({ target, type, rows, canManage, onDelete }: { target: Target; type: ReportType; rows: ReportRow[]; canManage: boolean; onDelete: (row: ReportRow) => void }) {
  const { updateRow, setPhotos, createRow } = usePertaminaMutations(target.id, type);
  const terms = useMemo(() => {
    const counts = new Map<string, number>();
    const result = new Map<string, number>();
    for (const row of rows) {
      const next = (counts.get(row.regency_id) ?? 0) + 1;
      counts.set(row.regency_id, next);
      result.set(row.id, next);
    }
    return result;
  }, [rows]);
  const columns = useMemo(() => columnsFor(type, target, terms), [type, target, terms]);
  const [active, setActive] = useState<{ row: number; col: number } | null>(null);
  const [editing, setEditing] = useState<{ row: number; col: number; seed?: string } | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const regions = (target.regions ?? []).filter((region) => region.sheet_name);

  useEffect(() => { if (!editing) gridRef.current?.focus({ preventScroll: true }); }, [editing]);

  const save = (row: ReportRow, patch: Partial<RowInput>) => updateRow.mutate({ id: row.id, input: { ...rowInput(row), ...patch } }, {
    onError: (error) => toast.error(error instanceof ApiError ? error.message : 'Perubahan belum tersimpan.'),
  });
  const commit = (row: ReportRow, column: Column, raw: string, move: 'down' | 'right' | null = 'down') => {
    if (column.field === 'quantity') {
      const value = raw.trim() === '' ? null : Math.trunc(Number(raw));
      if (value !== row.quantity && (value === null || !Number.isNaN(value))) save(row, { quantity: value });
    } else if (column.field && String(rowInput(row)[column.field] ?? '') !== raw) {
      if (column.field !== 'event_date' || raw) save(row, { [column.field]: raw } as Partial<RowInput>);
    }
    setEditing(null);
    if (active && move) setActive(move === 'down' ? { row: Math.min(active.row + 1, rows.length - 1), col: active.col } : { row: active.row, col: Math.min(active.col + 1, columns.length - 1) });
  };
  const pick = (row: ReportRow, field: 'photo_1' | 'photo_2', item: DriveItem | null) => {
    setPhotos.mutate({ id: row.id, field, items: item ? [{ source_type: 'drive', source_id: item.id }] : [] }, {
      onSuccess: () => toast.success(item ? `${item.name} dipilih.` : 'Link dikosongkan.'),
      onError: (error) => toast.error(error instanceof ApiError ? error.message : 'Link belum tersimpan.'),
    });
    setEditing(null);
  };

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (editing || !active) return;
    const move = (dr: number, dc: number) => { event.preventDefault(); setActive({ row: Math.max(0, Math.min(rows.length - 1, active.row + dr)), col: Math.max(0, Math.min(columns.length - 1, active.col + dc)) }); };
    if (event.key === 'ArrowDown') move(1, 0);
    else if (event.key === 'ArrowUp') move(-1, 0);
    else if (event.key === 'ArrowRight' || event.key === 'Tab') move(0, event.shiftKey ? -1 : 1);
    else if (event.key === 'ArrowLeft') move(0, -1);
    else if ((event.key === 'Enter' || event.key === 'F2') && canManage && editable(columns[active.col].kind)) { event.preventDefault(); setEditing({ ...active }); }
    else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && canManage && ['text', 'number', 'doc'].includes(columns[active.col].kind)) { event.preventDefault(); setEditing({ ...active, seed: event.key }); }
    else if ((event.key === 'Delete' || event.key === 'Backspace') && canManage) {
      const column = columns[active.col]; const row = rows[active.row];
      if (column.field && column.field !== 'event_date' && column.field !== 'regency_id') { event.preventDefault(); commit(row, column, '', null); }
    }
  };

  const cell = (row: ReportRow, rowIndex: number, column: Column, colIndex: number): ReactNode => {
    const isEditing = editing?.row === rowIndex && editing.col === colIndex;
    if (isEditing) {
      const cancel = () => setEditing(null);
      switch (column.kind) {
        case 'region':
          return <select autoFocus defaultValue={row.regency_id} onBlur={cancel} onKeyDown={(event) => { if (event.key === 'Escape') cancel(); }}
            onChange={(event) => commit(row, column, event.target.value, null)} className="h-8 w-full bg-background px-1 text-sm outline-none">
            {regions.map((region) => <option key={region.regency_id} value={region.regency_id}>{region.sheet_name}</option>)}
          </select>;
        case 'doc':
          // The dropdown saves in place: the selection stays on this cell.
          return <DocEditor targetID={target.id} row={row} onCommit={(value) => commit(row, column, value, null)} onCancel={cancel} />;
        case 'photo_1': case 'photo_2':
          return <><PhotoValue row={row} field={column.kind} /><DrivePicker target={target} type={type} row={row} onPick={(item) => pick(row, column.kind as 'photo_1' | 'photo_2', item)} onClear={() => pick(row, column.kind as 'photo_1' | 'photo_2', null)} onCancel={cancel} /></>;
        default: {
          const initial = editing.seed ?? String(column.field ? rowInput(row)[column.field] ?? '' : '');
          return <input autoFocus defaultValue={initial} type={column.kind === 'date' ? 'date' : column.kind === 'number' ? 'number' : 'text'}
            min={column.kind === 'number' ? 1 : column.kind === 'date' ? '2026-01-01' : undefined} max={column.kind === 'date' ? '2027-12-31' : undefined}
            className={cn('h-8 w-full bg-background px-2 text-sm outline-none', column.kind === 'number' && 'text-right tabular-nums')}
            onBlur={(event) => commit(row, column, event.currentTarget.value, null)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') { event.preventDefault(); commit(row, column, event.currentTarget.value, 'down'); }
              if (event.key === 'Tab') { event.preventDefault(); commit(row, column, event.currentTarget.value, 'right'); }
              if (event.key === 'Escape') cancel();
            }} />;
        }
      }
    }
    switch (column.kind) {
      case 'region': return <span className="truncate font-medium">{row.sheet_name || row.regency_name}</span>;
      case 'readonly': return <span className="truncate">{column.value?.(row)}</span>;
      case 'date': return <span>{formatDate(row.event_date)}</span>;
      case 'number': return <span className="block text-right tabular-nums">{row.quantity ?? ''}</span>;
      case 'doc': return <span className="truncate" title={row.document_number}>{row.document_number}</span>;
      case 'photo_1': case 'photo_2': return <PhotoValue row={row} field={column.kind} />;
      case 'status': return <StatusValue row={row} />;
      default: return <span className="truncate" title={String(column.field ? rowInput(row)[column.field] ?? '' : '')}>{String(column.field ? rowInput(row)[column.field] ?? '' : '')}</span>;
    }
  };

  return <div ref={gridRef} tabIndex={0} onKeyDown={onKey} className="overflow-x-auto rounded-xl border bg-white outline-none focus-visible:ring-2 focus-visible:ring-primary/30 dark:bg-card">
    <table className="w-max min-w-full border-collapse text-sm">
      <thead className="sticky top-0 z-10">
        <tr className="bg-slate-50 text-[11px] text-muted-foreground dark:bg-muted/60">
          <th className="w-12 border-r border-b" />
          {columns.map((column) => <th key={column.title} className={cn('border-r border-b px-2 py-1 text-center font-medium', column.width)}>{column.letter}</th>)}
          <th className="w-10 border-b" />
        </tr>
        <tr className="bg-white text-xs dark:bg-card">
          <th className="border-r border-b bg-slate-50 px-1 py-1.5 text-[11px] font-medium text-muted-foreground dark:bg-muted/40">5</th>
          {columns.map((column) => <th key={column.title} className={cn('border-r border-b px-2 py-1.5 text-left font-semibold whitespace-nowrap', column.gray && 'bg-slate-50 text-muted-foreground dark:bg-muted/40')}>{column.title}</th>)}
          <th className="border-b" />
        </tr>
      </thead>
      <tbody>
        {rows.map((row, rowIndex) => <tr key={row.id} className="group">
          <td className="border-r border-b bg-slate-50 px-1 text-center text-[11px] text-muted-foreground tabular-nums dark:bg-muted/40">{row.sheet_row ?? '·'}</td>
          {columns.map((column, colIndex) => {
            const selected = active?.row === rowIndex && active.col === colIndex;
            return <td key={column.title} className={cn('relative h-9 max-w-0 border-r border-b px-2 align-middle', column.width, column.gray ? 'bg-slate-50 text-muted-foreground dark:bg-muted/30' : 'bg-white dark:bg-card',
              selected && 'outline-2 -outline-offset-2 outline-primary', editing?.row === rowIndex && editing.col === colIndex && 'overflow-visible p-0')}
              onMouseDown={() => { if (editing && (editing.row !== rowIndex || editing.col !== colIndex)) setEditing(null); setActive({ row: rowIndex, col: colIndex }); }}
              onDoubleClick={() => { if (canManage && editable(column.kind)) setEditing({ row: rowIndex, col: colIndex }); }}
              onClick={() => { if (canManage && selected && ['photo_1', 'photo_2', 'doc', 'region'].includes(column.kind)) setEditing({ row: rowIndex, col: colIndex }); }}>
              <div className="flex min-w-0 items-center">{cell(row, rowIndex, column, colIndex)}</div>
            </td>;
          })}
          <td className="border-b px-1 text-center">
            {canManage ? <button type="button" onClick={() => onDelete(row)} className="rounded p-1 text-muted-foreground opacity-0 transition group-hover:opacity-100 hover:bg-destructive/10 hover:text-destructive focus:opacity-100" aria-label={`Hapus baris ${row.sheet_name || row.regency_name}`}><Trash2 className="size-3.5" aria-hidden="true" /></button> : null}
          </td>
        </tr>)}
        {canManage ? <tr>
          <td className="border-r border-b bg-slate-50 px-1 text-center text-muted-foreground dark:bg-muted/40"><Plus className="mx-auto size-3.5" aria-hidden="true" /></td>
          <td className="border-r border-b p-0" colSpan={columns.length + 1}>
            <select aria-label="Tambah baris: pilih Kab/Kota" value="" disabled={createRow.isPending} className="h-9 w-full bg-transparent px-2 text-sm text-muted-foreground outline-none hover:bg-muted/40"
              onChange={(event) => {
                if (!event.target.value) return;
                createRow.mutate({ regency_id: event.target.value, event_date: new Date().toISOString().slice(0, 10), document_number: '', quantity: null, note: '', reporter_name: '' }, {
                  onSuccess: () => toast.success('Baris ditambahkan. Lengkapi langsung di tabel.'),
                  onError: (error) => toast.error(error instanceof ApiError ? error.message : 'Baris belum dapat ditambahkan.'),
                });
              }}>
              <option value="">{createRow.isPending ? 'Menambah…' : '+ Baris baru: pilih Kab/Kota…'}</option>
              {regions.map((region) => <option key={region.regency_id} value={region.regency_id}>{region.sheet_name}</option>)}
            </select>
          </td>
        </tr> : null}
      </tbody>
    </table>
    {rows.length ? null : <p className="border-t px-3 py-6 text-center text-sm text-muted-foreground">Belum ada baris. Pilih Kab/Kota di baris + di atas, atau klik Ambil dari sistem.</p>}
    <p className="border-t bg-white px-3 py-1.5 text-[11px] text-muted-foreground dark:bg-card">Klik sel untuk memilih, klik dua kali atau Enter untuk mengubah. Panah untuk pindah sel, Delete untuk mengosongkan. Kolom abu-abu dihitung oleh sheet.</p>
  </div>;
}
