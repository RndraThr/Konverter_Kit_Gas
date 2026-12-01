import { lazy, Suspense, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Camera, Cog, ScanBarcode } from 'lucide-react';
import { toast } from 'sonner';
import { apiRequest, ApiError } from '../../lib/api';
import type { CreateSlotInput, DataResponse, DistributionSlot, EquipmentOption } from './types';
import { messageOf, slotRequest } from './identity';
import { PosSectionShell } from './PosSectionShell';
import { SerialNote } from './SerialNote';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

const BarcodeScanner = lazy(() => import('./BarcodeScanner'));
type Field = 'machine_serial_number' | 'converter_serial_number';

/** A new number: its serials may be scanned right away, the rest follows. */
export function SlotMesinCreate({ scheduleID, slotNumber, onCreated }: {
  scheduleID: string;
  slotNumber: number;
  machineOptions: EquipmentOption[];
  hoseOptions: EquipmentOption[];
  converterOptions: EquipmentOption[];
  onCreated: (slot: DistributionSlot) => void;
}) {
  const input: CreateSlotInput = { schedule_id: scheduleID, slot_number: slotNumber };
  const [serials, setSerials] = useState({ machine_serial_number: '', converter_serial_number: '' });
  const [scanning, setScanning] = useState<Field | null>(null);
  const same = serials.machine_serial_number !== '' && serials.machine_serial_number === serials.converter_serial_number;
  const create = useMutation({
    mutationFn: async () => {
      const { data } = await apiRequest<DataResponse<DistributionSlot>>('/api/v1/distribution/slots', { method: 'POST', body: JSON.stringify(input) });
      if (!serials.machine_serial_number && !serials.converter_serial_number) return data;
      try {
        return await slotRequest(data, 'equipment-serials', 'PATCH', serials);
      } catch (error) {
        // The number is there; its serials are asked for again on the page.
        toast.error(messageOf(error, 'Nomor seri belum tersimpan.'));
        return data;
      }
    },
    onSuccess: onCreated,
  });
  const field = (key: Field, label: string) => {
    const id = `baru-${key}`;
    return <div className="grid min-w-0 gap-2"><Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2"><Input id={id} className="flex-1" value={serials[key]} disabled={create.isPending} onChange={(e) => setSerials({ ...serials, [key]: e.target.value.toUpperCase().trim() })} />
        <Button type="button" variant="outline" size="icon" className="size-11 shrink-0" aria-label={`Scan ${label}`} title="Scan barcode" onClick={() => setScanning(key)}><ScanBarcode aria-hidden="true" /></Button></div>
      <SerialNote serial={serials[key]} scheduleId={scheduleID} other={key === 'converter_serial_number' ? serials.machine_serial_number : undefined} /></div>;
  };

  return <PosSectionShell label="POS Mesin" badge="POS Mesin" icon={<Cog aria-hidden="true" />} title={`Nomor bagi #${slotNumber}`} state="active">
    <form className="grid gap-4" onSubmit={(event: FormEvent) => { event.preventDefault(); if (!same) create.mutate(); }}>
      <p className="text-sm text-muted-foreground">Nomor seri boleh diisi nanti. Tanggal, penerima, dan data peralatan dilengkapi di POS Dokumen.</p>
      <div className="grid gap-3 sm:grid-cols-2">{field('machine_serial_number', 'Serial Number Mesin')}{field('converter_serial_number', 'Serial Number Konkit/Reducer')}</div>
      {create.isError && <Alert variant="destructive"><AlertDescription>{create.error instanceof ApiError ? create.error.message : 'Nomor bagi belum dapat dibuat.'}{create.error instanceof ApiError && create.error.code === 'slot_quota_exceeded' && ' Hubungi admin Program Setup untuk menambah kuota atau membuat jadwal tambahan.'}</AlertDescription></Alert>}
      <Button type="submit" className="h-12 text-base font-semibold" disabled={create.isPending || same}><Camera aria-hidden="true" />{create.isPending ? 'Menyiapkan...' : 'Mulai dokumentasi'}</Button>
    </form>
    {scanning ? <Suspense fallback={null}><BarcodeScanner onResult={(text) => { setSerials((now) => ({ ...now, [scanning]: text.toUpperCase().trim() })); setScanning(null); }} onClose={() => setScanning(null)} /></Suspense> : null}
  </PosSectionShell>;
}
