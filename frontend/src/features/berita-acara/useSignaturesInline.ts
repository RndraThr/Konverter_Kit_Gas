import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ApiError, apiRequest } from '@/lib/api';
import type { ScheduleSettings } from './types';

type DataResponse<T> = { data: T };

/** The BA with a Pertamina signature, whose signature table can follow the content. */
export const inlineSignatureDocuments = new Set(['rekap-harian', 'closing-titik-serah', 'closing-kabupaten', 'ba-pemeriksaan', 'sosialisasi', 'training-10', 'training-100', 'tkdn']);

/** Whether the signature tables of a schedule follow the content, and how to change it. */
export function useSignaturesInline(scheduleID: string) {
  const queryClient = useQueryClient();
  const settings = useQuery({
    queryKey: ['bast', 'schedule-settings', scheduleID],
    queryFn: () => apiRequest<DataResponse<ScheduleSettings>>(`/api/v1/bast/schedules/${encodeURIComponent(scheduleID)}/settings`),
  });
  const current = settings.data?.data;
  const save = useMutation({
    mutationFn: (inline: boolean) => {
      if (!current) throw new Error('Pengaturan jadwal belum dimuat.');
      return apiRequest<DataResponse<ScheduleSettings>>(`/api/v1/bast/schedules/${encodeURIComponent(scheduleID)}/settings`, { method: 'PUT', body: JSON.stringify({ ...current, signatures_inline: inline, updated_at: undefined }) });
    },
    onSuccess: ({ data }) => {
      queryClient.invalidateQueries({ queryKey: ['bast', 'schedule-settings', scheduleID] });
      queryClient.invalidateQueries({ queryKey: ['bast', 'signatures', scheduleID] });
      queryClient.invalidateQueries({ predicate: (query) => ['preview', 'summary', 'dates', 'wet', 'full-scan'].some((key) => query.queryKey.includes(key)) });
      toast.success(data.signatures_inline ? 'Tanda tangan kini menyambung dengan isi.' : 'Tanda tangan kini di halaman tersendiri.');
    },
    onError: (error) => toast.error(error instanceof ApiError || error instanceof Error ? error.message : 'Pengaturan belum tersimpan.'),
  });
  return { inline: Boolean(current?.signatures_inline), ready: Boolean(current), saving: save.isPending, set: (inline: boolean) => save.mutate(inline) };
}
