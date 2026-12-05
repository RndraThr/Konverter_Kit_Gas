import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { DataState } from '../../components/DataState';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../components/ui/table';
import { ApiError } from '../../lib/api';
import { usePertaminaMutations, useSuggestions } from './api';
import type { ReportType } from './types';
import { formatDate, sheetFields } from './types';

const explanations: Record<ReportType, string> = {
  pendistribusian: 'Satu baris per titik serah: tanggal penyerahan terakhir dan jumlah penerima selesai dari data distribusi. Nomor BAST dan PDF BA terisi otomatis setelah BA Closing Titik Serah dibuat.',
  pengiriman: 'Satu baris per Kab/Kota: tanggal dari akhir tahapan material di Monitoring, jumlah = kuota. Isi No. Surat Jalan/DO (lihat scan DO di form baris) dan pecah per SJ bila datang bertahap.',
  sosialisasi: 'Satu baris per hari sosialisasi di jadwal Monitoring. Pindaian BA Sosialisasi (bila sudah diunggah) menjadi Foto Absensi. Jumlah peserta diisi manual.',
};

export function SuggestionsDialog({ targetID, type, onClose }: { targetID: string; type: ReportType; onClose: () => void }) {
  const suggestions = useSuggestions(targetID, type, true);
  const { importSuggestions } = usePertaminaMutations(targetID, type);
  const items = useMemo(() => suggestions.data?.data ?? [], [suggestions.data]);
  const fresh = items.filter((item) => !item.existing_row_id || item.differs);
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  const selected = chosen ?? new Set(fresh.map((item) => item.key));
  const fields = sheetFields[type];

  const toggle = (key: string) => {
    const next = new Set(selected);
    if (next.has(key)) next.delete(key); else next.add(key);
    setChosen(next);
  };
  const submit = () => importSuggestions.mutate([...selected], {
    onSuccess: (response) => { toast.success(`${response.data.imported} baris diambil dari sistem.`); onClose(); },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : 'Gagal mengambil data.'),
  });

  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-4xl" aria-label="Ambil dari sistem">
      <DialogHeader><DialogTitle>Ambil dari sistem</DialogTitle><DialogDescription>{explanations[type]}</DialogDescription></DialogHeader>
      {suggestions.isPending ? <DataState kind="loading" title="Mencari data" description="Membaca BA dan dokumen di Konkit." />
        : suggestions.isError ? <DataState kind="error" title="Data belum dapat dimuat" description="Coba lagi." action={{ label: 'Coba lagi', onClick: () => suggestions.refetch() }} />
          : !items.length ? <DataState kind="empty" title="Belum ada data" description="Belum ada dokumen di sistem untuk zona ini." />
            : <div className="overflow-x-auto rounded-lg border">
              <Table>
                <TableHeader><TableRow><TableHead className="w-10"><span className="sr-only">Pilih</span></TableHead><TableHead>Kab/Kota</TableHead><TableHead>Tanggal</TableHead>{fields.document ? <TableHead>{fields.document}</TableHead> : null}<TableHead className="text-right">Jumlah</TableHead><TableHead>Keterangan</TableHead></TableRow></TableHeader>
                <TableBody>{items.map((item) => <TableRow key={item.key}>
                  <TableCell><input type="checkbox" className="size-4" aria-label={`Pilih ${item.regency_name} ${formatDate(item.event_date)}`} checked={selected.has(item.key)} disabled={Boolean(item.existing_row_id) && !item.differs} onChange={() => toggle(item.key)} /></TableCell>
                  <TableCell>{item.regency_name}</TableCell>
                  <TableCell className="whitespace-nowrap">{formatDate(item.event_date)}</TableCell>
                  {fields.document ? <TableCell className="text-xs">{item.document_number || <span className="text-muted-foreground">diisi manual</span>}</TableCell> : null}
                  <TableCell className="text-right tabular-nums">{item.quantity ?? <span className="text-muted-foreground">—</span>}</TableCell>
                  <TableCell className="space-x-1 text-xs">
                    {item.existing_row_id ? (item.differs ? <Badge variant="secondary">Ada perubahan</Badge> : <Badge variant="outline">Sudah diambil</Badge>) : <Badge>Baru</Badge>}
                    <span className="text-muted-foreground">{item.description}{item.note ? ` · ${item.note}` : ''}</span>
                  </TableCell>
                </TableRow>)}</TableBody>
              </Table>
            </div>}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>Batal</Button>
        <Button type="button" disabled={!selected.size || importSuggestions.isPending} onClick={submit}>{importSuggestions.isPending ? 'Mengambil…' : `Ambil ${selected.size} baris`}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
