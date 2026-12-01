import { lazy, Suspense, useEffect, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Cog, Pencil, ScanBarcode } from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api';
import type { DataResponse, DistributionSlot } from './types';
import { captured } from './identity';
import { SerialNote } from './SerialNote';
import { groupState, photoNote, photoState, PosGroup, progressOf } from './PosGroup';
import { DocumentationSlot } from './DocumentationSlot';
import { photoFlags } from './revisionFlags';
import { PosSectionShell } from './PosSectionShell';
import { RevisionDialog } from './RevisionDialog';
import { useCan } from '../../lib/permissions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { uppercaseBusinessText } from '@/lib/text';

const BarcodeScanner = lazy(() => import('./BarcodeScanner'));
const sameSerial = (v: { machine_serial_number: string; converter_serial_number: string }) => v.machine_serial_number.trim() !== '' && v.machine_serial_number.trim() === v.converter_serial_number.trim();
type SerialField = 'machine_serial_number' | 'converter_serial_number';

type SlotMesinSectionProps = {
  slot: DistributionSlot;
  onChanged: (slot: DistributionSlot) => void;
};

export function SlotMesinSection({ slot, onChanged }: SlotMesinSectionProps) {
  const canManage = useCan('distribution.pos_mesin');
  const [currentSlot, setCurrentSlot] = useState(slot);
  const [revisionOpen, setRevisionOpen] = useState(false);
  const [serials, setSerials] = useState({ machine_serial_number: slot.machine_serial_number ?? '', converter_serial_number: slot.converter_serial_number ?? '' });
  const [scanning, setScanning] = useState<SerialField | null>(null);
  const { machine_serial_number: machineSerial, converter_serial_number: converterSerial } = slot;
  useEffect(() => setCurrentSlot(slot), [slot]);
  // Serials reset only when their saved values change, not on a background documentation refresh.
  useEffect(() => {
    setSerials({ machine_serial_number: machineSerial ?? '', converter_serial_number: converterSerial ?? '' });
  }, [converterSerial, machineSerial]);

  const documentation = currentSlot.documentation.filter((item) => item.stage === 'mesin');
  const editable = canManage && currentSlot.status !== 'completed';
  // A serial the central monitoring marked wrong is corrected in place, also once completed.
  const serialFlag = (field: SerialField) => currentSlot.revision_flags?.find((flag) => flag.field === field);
  const serialsEditable = editable || (canManage && (serialFlag('machine_serial_number') != null || serialFlag('converter_serial_number') != null));
  const updateDocumentation = (next: DistributionSlot['documentation'][number]) => {
    const updated = { ...currentSlot, documentation: currentSlot.documentation.map((item) => item.code === next.code ? next : item) };
    setCurrentSlot(updated);
    onChanged(updated);
  };
  const handleReopened = (reopened: DistributionSlot) => {
    setCurrentSlot(reopened);
    onChanged(reopened);
  };
  const serialUpdate = useMutation({
    mutationFn: () => apiRequest<DataResponse<DistributionSlot>>(`/api/v1/distribution/slots/${currentSlot.slot_number}/equipment-serials?schedule_id=${encodeURIComponent(currentSlot.schedule_id)}`, { method: 'PATCH', body: JSON.stringify(serials) }),
    onSuccess: ({ data }) => {
      setCurrentSlot(data);
      setSerials({ machine_serial_number: data.machine_serial_number ?? '', converter_serial_number: data.converter_serial_number ?? '' });
      onChanged(data);
    },
  });
  const serialField = (label: string, field: SerialField) => {
    const id = `mesin-${field}-${currentSlot.id}`;
    return <div className="grid min-w-0 gap-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2">
        <Input id={id} name={field} className="flex-1" disabled={!serialsEditable} aria-invalid={serialFlag(field) != null || undefined} value={serials[field]} onChange={(event) => setSerials((current) => ({ ...current, [field]: uppercaseBusinessText(event.target.value) }))} />
        {serialsEditable && <Button type="button" variant="outline" size="icon" className="size-11 shrink-0" aria-label={`Scan ${label}`} title="Scan barcode" onClick={() => setScanning(field)}><ScanBarcode aria-hidden="true" /></Button>}
      </div>
      <SerialNote serial={serials[field]} saved={currentSlot[field]} scheduleId={currentSlot.schedule_id} slotNumber={currentSlot.slot_number} other={field === 'converter_serial_number' ? serials.machine_serial_number : undefined} />
      {serialFlag(field) && <p className="text-xs font-medium text-destructive">Revisi pusat{serialFlag(field)?.reason ? `: ${serialFlag(field)?.reason}` : ''}</p>}
    </div>;
  };

  const serialState = groupState(Boolean(currentSlot.machine_serial_number && currentSlot.converter_serial_number), Boolean(currentSlot.machine_serial_number || currentSlot.converter_serial_number));
  const photos = photoState(documentation);
  // The serials are optional: the photos alone finish this POS.
  const photosDone = documentation.some((d) => d.required) && documentation.filter((d) => d.required).every(captured);

  return <PosSectionShell
    id="pos-mesin"
    label="POS Mesin"
    badge="POS Mesin"
    icon={<Cog aria-hidden="true" />}
    title={photosDone && serialState !== 'done' ? 'Foto lengkap · nomor seri belum lengkap' : progressOf([serialState, photos])}
    state={currentSlot.status === 'completed' || photosDone ? 'done' : 'active'}
    status={currentSlot.status === 'completed' ? 'Selesai' : undefined}
  >
    <PosGroup id="slot-serials" title="Nomor seri dari box" state={serialState}>
      <p className="text-sm text-muted-foreground">Scan kartu barcode di dalam box. Boleh dilengkapi di POS Dokumen.</p>
      <div className="grid items-start gap-3 @xl:grid-cols-[1fr_1fr_auto]">
        {serialField('Serial Number Mesin', 'machine_serial_number')}
        {serialField('Serial Number Konkit/Reducer', 'converter_serial_number')}
      {serialsEditable && <Button type="button" className="@xl:mt-[1.375rem] @xl:h-10" disabled={serialUpdate.isPending || sameSerial(serials)} onClick={() => serialUpdate.mutate()}>{serialUpdate.isPending ? 'Menyimpan...' : 'Simpan nomor seri'}</Button>}
      </div>
      {serialUpdate.isSuccess && <p role="status" className="text-sm text-primary">Nomor seri tersimpan.</p>}
      {serialUpdate.isError && <p role="alert" className="text-sm text-destructive">{serialUpdate.error instanceof ApiError ? serialUpdate.error.message : 'Nomor seri belum dapat disimpan.'}</p>}
    </PosGroup>

    {documentation.length > 0
      ? <PosGroup title="Foto mesin" state={photos} note={photoNote(documentation)}><div className="grid gap-2.5">{documentation.map((item) => <div key={item.code} id={`doc-${item.code}`} className="scroll-mt-[calc(var(--app-header)+5rem)]"><DocumentationSlot slot={item} canManage={editable} flags={photoFlags(currentSlot)} canReplace={canManage} onChanged={updateDocumentation} /></div>)}</div></PosGroup>
      : <p className="text-sm text-muted-foreground">Tidak ada slot dokumentasi mesin pada template jadwal ini.</p>}

    {canManage && currentSlot.status === 'completed' && <Button type="button" variant="outline" className="w-full" onClick={() => setRevisionOpen(true)}><Pencil aria-hidden="true" />Buka revisi POS Mesin</Button>}
    <RevisionDialog slot={currentSlot} stage="mesin" open={revisionOpen} onOpenChange={setRevisionOpen} onReopened={handleReopened} />
    {scanning && <Suspense fallback={null}><BarcodeScanner onResult={(text) => { setSerials((current) => ({ ...current, [scanning]: uppercaseBusinessText(text) })); setScanning(null); }} onClose={() => setScanning(null)} /></Suspense>}
  </PosSectionShell>;
}
