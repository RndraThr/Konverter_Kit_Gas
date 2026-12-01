import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { apiRequest } from '@/lib/api';
import type { DataResponse } from './types';

type SerialMatch = { schedule_id: string; regency_name: string; slot_number: number; field: string; out_of_scope: boolean };

/** Tells that a serial is recorded at another number. It does not hold saving up: the officer decides. */
export function SerialNote({ serial, saved, scheduleId, slotNumber, other }: { serial: string; /** As it is kept: known already. */ saved?: string; scheduleId: string; slotNumber?: number; /** The other serial of the same box. */ other?: string }) {
  const value = serial.trim().toUpperCase();
  const [asked, setAsked] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => setAsked(value.length >= 4 && value !== (saved ?? '').toUpperCase() ? value : ''), 600);
    return () => window.clearTimeout(timer);
  }, [saved, value]);
  const check = useQuery({
    queryKey: ['distribution', 'serial-check', asked, scheduleId, slotNumber], enabled: asked !== '', retry: false,
    queryFn: () => apiRequest<DataResponse<SerialMatch[]>>(`/api/v1/distribution/slots/serial-check?serial=${encodeURIComponent(asked)}&schedule_id=${encodeURIComponent(scheduleId)}&slot_number=${slotNumber ?? ''}`),
  });
  if (value && other && value === other.trim().toUpperCase()) return <p role="alert" className="text-xs font-semibold text-destructive">Sama dengan serial mesin. Scan stiker konkit/reducer.</p>;
  const found = asked === value && Array.isArray(check.data?.data) ? check.data.data : [];
  if (!found.length) return null;
  const [first] = found;
  return <p role="status" className="text-xs font-semibold text-accent-foreground">Serial sudah tercatat: {first.out_of_scope ? 'nomor bagi di kabupaten lain' : `Nomor bagi #${first.slot_number} · ${first.regency_name}`} ({first.field === 'machine' ? 'mesin' : 'konkit'}){found.length > 1 ? ` dan ${found.length - 1} lainnya` : ''}.</p>;
}
