import { useQuery } from '@tanstack/react-query';
import { apiRequest } from '../../lib/api';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { KtpRead } from './KtpConfirmation';
import { docOf } from './identity';
import type { KtpText } from './ktpText';
import type { DataResponse, DistributionSlot } from './types';

/** The KTP photo of a number read in the browser itself; only helps filling in. */
export function useKtpRead(slot: DistributionSlot) {
  const [read, setRead] = useState<KtpRead | undefined>(undefined);
  // Turned off for everyone in Pengaturan; without an answer it is on.
  const options = useQuery({ queryKey: ['system', 'field-options'], queryFn: () => apiRequest<DataResponse<{ ktp_reading?: boolean }>>('/api/v1/system/field-options'), staleTime: 5 * 60_000, retry: false });
  const off = options.data?.data?.ktp_reading === false;
  const job = useRef<object | null>(null);
  useEffect(() => () => { job.current = null; }, []);
  const start = useCallback((load: () => Promise<Blob>) => {
    if (off) { setRead({ reading: false, texts: [] }); return; }
    const own = {};
    job.current = own;
    setRead({ reading: true });
    void Promise.all([load(), import('./ktpReader')])
      .then(([blob, reader]) => reader.readKtp(blob, () => job.current !== own))
      .catch(() => [] as KtpText[])
      .then((texts) => { if (job.current === own) setRead({ reading: false, texts }); });
  }, [off]);
  const photo = docOf(slot, 'recipient_id_card')?.files?.at(-1);
  const url = photo?.mime_type.startsWith('image/') ? photo.content_url : '';
  /** Read again when nothing is kept of it: the page was opened later. */
  const ensure = useCallback(() => {
    if (job.current) return;
    if (!url) { setRead((now) => now ?? { reading: false, texts: [] }); return; }
    start(() => fetch(url).then((r) => { if (!r.ok) throw new Error('photo'); return r.blob(); }));
  }, [start, url]);
  return { read, start, ensure };
}
