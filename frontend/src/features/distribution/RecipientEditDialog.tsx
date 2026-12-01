import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { FormField } from '@/components/FormField';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { ApiError } from '@/lib/api';
import { messageOf, normalizePhoneInput, phoneOk, plain, slotRequest } from './identity';
import type { DistributionSlot } from './types';

/** "Ubah data": the recipient's own data, also after the handover. */
export function RecipientEditDialog({ slot, cardLabel, onClose, onSaved }: { slot: DistributionSlot; cardLabel: string; onClose: () => void; onSaved: (slot: DistributionSlot) => void }) {
  const [values, setValues] = useState({ full_name: slot.full_name ?? '', nik: slot.nik ?? '', address: slot.address ?? '', village: slot.village ?? '', district: slot.district ?? '', sector_identifier: slot.sector_identifier ?? '', phone_number: slot.phone_number ?? '' });
  const [tried, setTried] = useState(false);
  type Key = keyof typeof values;
  const errors: Partial<Record<Key, string>> = {
    full_name: values.full_name.trim() ? undefined : 'Nama wajib diisi.', nik: values.nik.length === 16 ? undefined : 'NIK harus 16 digit.', address: values.address.trim() ? undefined : 'Alamat wajib diisi.',
    // A filler of the list that nobody touched stays as it is.
    phone_number: phoneOk(values.phone_number) || values.phone_number === slot.phone_number ? undefined : 'Mulai 08, 10 sampai 13 angka.',
  };
  const save = useMutation({
    mutationFn: () => slotRequest(slot, 'recipient', 'PATCH', {
      ...(plain(values.full_name) === plain(slot.full_name ?? '') ? {} : { full_name: plain(values.full_name) }), ...(values.nik === slot.nik ? {} : { nik: values.nik }),
      address: plain(values.address), village: plain(values.village), district: plain(values.district), sector_identifier: plain(values.sector_identifier), phone_number: values.phone_number,
    }),
    onSuccess: (next) => { onSaved(next); onClose(); },
  });
  const refused = save.error instanceof ApiError ? save.error.fields : {};
  const field = (k: Key, label: string, extra: { hint?: string; inputMode?: 'numeric' | 'tel'; maxLength?: number; className?: string } = {}) => <FormField label={label} name={`edit_${k}`} autoComplete="off" {...extra} value={values[k]} error={(tried ? errors[k] : undefined) ?? refused[k]}
    onChange={(e) => setValues({ ...values, [k]: k === 'nik' ? e.target.value.replace(/\D/g, '') : k === 'phone_number' ? normalizePhoneInput(e.target.value) : e.target.value.toUpperCase() })} />;
  return <Dialog open onOpenChange={(next) => { if (!next) onClose(); }}>
    <DialogContent className="max-h-[94dvh] overflow-y-auto sm:max-w-lg">
      <DialogTitle>Ubah data penerima</DialogTitle>
      <DialogDescription>{slot.status === 'completed' ? 'Distribusi sudah selesai: perubahan data penerima menandai BA-nya untuk dibuat ulang.' : 'Nama dan NIK hanya untuk membetulkan salah ketik. Orangnya salah? Pakai Salah orang.'}</DialogDescription>
      <form noValidate className="konkit-dense space-y-3" onSubmit={(e) => { e.preventDefault(); setTried(true); if (!Object.values(errors).some(Boolean)) save.mutate(); }}>
        {field('full_name', 'Nama lengkap')}
        {field('nik', 'NIK terpasang', { inputMode: 'numeric', maxLength: 16 })}
        {field('address', 'Alamat', { hint: 'Dusun/jalan, RT/RW.' })}
        <div className="grid grid-cols-2 gap-2.5">{field('village', 'Desa/kelurahan')}{field('district', 'Kecamatan')}</div>
        {field('sector_identifier', cardLabel)}
        {field('phone_number', 'Telepon', { inputMode: 'tel', maxLength: 13 })}
        {save.isError ? <p role="alert" className="text-sm text-destructive">{messageOf(save.error, 'Data penerima belum dapat disimpan.')}</p> : null}
        <Button type="submit" className="w-full" disabled={save.isPending}>{save.isPending ? 'Menyimpan...' : 'Simpan data penerima'}</Button>
      </form>
    </DialogContent>
  </Dialog>;
}
