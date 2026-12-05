import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '../../lib/api';
import type {
  ConnectionStatus, DriveItem, DriveListing, ExpandedFile, Job, KonkitListing, PhotoRef, ReportRow, ReportType, RowInput, SampleResult, SourceGroup, SourcePage, Suggestion, Target, Zone,
} from './types';
import { jobOpen } from './types';

const base = '/api/v1/pertamina';

export const pertaminaKeys = {
  google: ['pertamina', 'google'] as const,
  zones: ['pertamina', 'zones'] as const,
  target: (id: string) => ['pertamina', 'target', id] as const,
  rows: (id: string, type: ReportType) => ['pertamina', 'rows', id, type] as const,
  suggestions: (id: string, type: ReportType) => ['pertamina', 'suggestions', id, type] as const,
  jobs: (id: string) => ['pertamina', 'jobs', id] as const,
  job: (id: string) => ['pertamina', 'job', id] as const,
  sources: (id: string, filter: object) => ['pertamina', 'sources', id, filter] as const,
  groups: ['pertamina', 'source-groups'] as const,
  drive: (id: string, folder: string) => ['pertamina', 'drive', id, folder] as const,
};

type Data<T> = { data: T };

export type RowSort = 'date' | 'regency';

export function useGoogleStatus() {
  return useQuery({ queryKey: pertaminaKeys.google, queryFn: () => apiRequest<Data<ConnectionStatus>>(`${base}/google`) });
}

export function useZones() {
  return useQuery({ queryKey: pertaminaKeys.zones, queryFn: () => apiRequest<Data<Zone[]>>(`${base}/zones`) });
}

export function useTarget(id: string) {
  return useQuery({ queryKey: pertaminaKeys.target(id), queryFn: () => apiRequest<Data<Target>>(`${base}/targets/${id}`), enabled: Boolean(id) });
}

export function useRows(id: string, type: ReportType) {
  return useQuery({
    queryKey: pertaminaKeys.rows(id, type),
    queryFn: () => apiRequest<Data<ReportRow[]>>(`${base}/targets/${id}/rows?type=${type}`),
    enabled: Boolean(id),
  });
}

export function useSuggestions(id: string, type: ReportType, enabled: boolean) {
  return useQuery({
    queryKey: pertaminaKeys.suggestions(id, type),
    queryFn: () => apiRequest<Data<Suggestion[]>>(`${base}/targets/${id}/suggestions?type=${type}`),
    enabled: Boolean(id) && enabled,
  });
}

export function useJobs(id: string) {
  return useQuery({
    queryKey: pertaminaKeys.jobs(id),
    queryFn: () => apiRequest<Data<Job[]>>(`${base}/targets/${id}/jobs`),
    enabled: Boolean(id),
    refetchInterval: (query) => (query.state.data?.data.some((job) => jobOpen(job)) ? 2500 : false),
  });
}

export function useJob(id: string) {
  return useQuery({
    queryKey: pertaminaKeys.job(id),
    queryFn: () => apiRequest<Data<Job>>(`${base}/jobs/${id}`),
    enabled: Boolean(id),
    refetchInterval: (query) => (jobOpen(query.state.data?.data) ? 2500 : false),
  });
}

export function useSourceGroups() {
  return useQuery({ queryKey: pertaminaKeys.groups, queryFn: () => apiRequest<Data<SourceGroup[]>>(`${base}/source-groups`), staleTime: Infinity });
}

export type SourceFilter = { regency_id: string; group: string; date: string; page: number };

export function useSources(id: string, filter: SourceFilter, enabled = true) {
  const params = new URLSearchParams({ regency_id: filter.regency_id, group: filter.group, date: filter.date, page: String(filter.page) });
  return useQuery({
    queryKey: pertaminaKeys.sources(id, filter),
    queryFn: () => apiRequest<Data<SourcePage>>(`${base}/targets/${id}/sources?${params.toString()}`),
    enabled: Boolean(id) && Boolean(filter.group) && enabled,
    placeholderData: (previous) => previous,
  });
}

export function useDrive(id: string, folder: string, enabled: boolean) {
  return useQuery({
    queryKey: pertaminaKeys.drive(id, folder),
    queryFn: () => apiRequest<Data<DriveListing>>(`${base}/targets/${id}/drive?folder_id=${encodeURIComponent(folder)}`),
    enabled: Boolean(id) && enabled,
    retry: false,
  });
}

export function useKonkitList(id: string, path: string, page: number) {
  return useQuery({
    queryKey: ['pertamina', 'konkit', id, path, page],
    queryFn: () => apiRequest<Data<KonkitListing>>(`${base}/targets/${id}/konkit?path=${encodeURIComponent(path)}&page=${page}`),
    enabled: Boolean(id),
    placeholderData: (previous) => previous,
  });
}

export function useSamples(id: string, regencyID: string, count: number, seed: string) {
  return useQuery({
    queryKey: ['pertamina', 'samples', id, regencyID, count, seed],
    queryFn: () => apiRequest<Data<SampleResult>>(`${base}/targets/${id}/samples?regency_id=${regencyID}&count=${count}&seed=${encodeURIComponent(seed)}`),
    enabled: Boolean(id && regencyID && count > 0),
  });
}

export type Selection = { paths: string[]; files: PhotoRef[] };

export function useExpand(id: string, selection: Selection, enabled: boolean) {
  return useQuery({
    queryKey: ['pertamina', 'expand', id, selection],
    queryFn: () => apiRequest<Data<ExpandedFile[]>>(`${base}/targets/${id}/konkit/expand`, json('POST', selection)),
    enabled: Boolean(id) && enabled,
    retry: false,
  });
}

function json(method: string, body: unknown) {
  return { method, body: JSON.stringify(body) };
}

export function usePertaminaMutations(targetID: string, type?: ReportType) {
  const client = useQueryClient();
  const refreshRows = () => {
    void client.invalidateQueries({ queryKey: ['pertamina', 'rows', targetID] });
    void client.invalidateQueries({ queryKey: ['pertamina', 'suggestions', targetID] });
  };
  return {
    createRow: useMutation({
      mutationFn: (input: RowInput) => apiRequest<Data<ReportRow>>(`${base}/targets/${targetID}/rows`, json('POST', { ...input, report_type: type })),
      onSuccess: refreshRows,
    }),
    updateRow: useMutation({
      mutationFn: ({ id, input }: { id: string; input: RowInput }) => apiRequest<Data<ReportRow>>(`${base}/rows/${id}`, json('PATCH', input)),
      onSuccess: refreshRows,
    }),
    deleteRow: useMutation({
      mutationFn: ({ id, keepSheet }: { id: string; keepSheet: boolean }) => apiRequest<void>(`${base}/rows/${id}${keepSheet ? '?keep_sheet=1' : ''}`, { method: 'DELETE' }),
      onSuccess: refreshRows,
    }),
    setPhotos: useMutation({
      mutationFn: ({ id, field, items }: { id: string; field: string; items: PhotoRef[] }) => apiRequest<Data<ReportRow>>(`${base}/rows/${id}/photos/${field}`, json('PUT', { items })),
      onSuccess: refreshRows,
    }),
    uploadPhoto: useMutation({
      mutationFn: ({ id, field, file }: { id: string; field: string; file: File }) => {
        const form = new FormData();
        form.append('file', file);
        return apiRequest<Data<ReportRow>>(`${base}/rows/${id}/photos/${field}`, { method: 'POST', body: form });
      },
      onSuccess: refreshRows,
    }),
    importSuggestions: useMutation({
      mutationFn: (keys: string[]) => apiRequest<Data<{ imported: number }>>(`${base}/targets/${targetID}/suggestions/import`, json('POST', { type, keys })),
      onSuccess: refreshRows,
    }),
    sync: useMutation({
      mutationFn: ({ types, sort }: { types: ReportType[]; sort: RowSort }) => apiRequest<Data<Job>>(`${base}/targets/${targetID}/sync`, json('POST', { types, sort })),
      onSuccess: () => { void client.invalidateQueries({ queryKey: pertaminaKeys.jobs(targetID) }); },
    }),
    copy: useMutation({
      mutationFn: ({ folderID, selection }: { folderID: string; selection: Selection }) => apiRequest<Data<Job>>(`${base}/targets/${targetID}/drive/copy`, json('POST', { folder_id: folderID, ...selection })),
      onSuccess: () => { void client.invalidateQueries({ queryKey: pertaminaKeys.jobs(targetID) }); },
    }),
    createFolder: useMutation({
      mutationFn: ({ parentID, name }: { parentID: string; name: string }) => apiRequest<Data<DriveItem>>(`${base}/targets/${targetID}/drive/folders`, json('POST', { parent_id: parentID, name })),
      onSuccess: () => { void client.invalidateQueries({ queryKey: ['pertamina', 'drive', targetID] }); },
    }),
  };
}

export function useSettingsMutations() {
  const client = useQueryClient();
  const refresh = () => {
    void client.invalidateQueries({ queryKey: pertaminaKeys.google });
    void client.invalidateQueries({ queryKey: pertaminaKeys.zones });
    void client.invalidateQueries({ queryKey: ['pertamina', 'target'] });
  };
  return {
    saveClient: useMutation({
      mutationFn: (input: { client_id: string; client_secret: string }) => apiRequest<Data<ConnectionStatus>>(`${base}/google/client`, json('PUT', input)),
      onSuccess: refresh,
    }),
    connect: useMutation({
      mutationFn: (zoneID: string) => apiRequest<Data<{ auth_url: string }>>(`${base}/google/connect`, json('POST', { zone_id: zoneID })),
    }),
    disconnect: useMutation({
      mutationFn: (zoneID: string) => apiRequest<Data<ConnectionStatus>>(`${base}/google?zone_id=${encodeURIComponent(zoneID)}`, { method: 'DELETE' }),
      onSuccess: refresh,
    }),
    saveTarget: useMutation({
      mutationFn: (input: { zone_id: string; spreadsheet: string; default_reporter_name: string }) => apiRequest<Data<Target>>(`${base}/targets`, json('PUT', input)),
      onSuccess: refresh,
    }),
    verifyTarget: useMutation({
      mutationFn: (id: string) => apiRequest<Data<Target>>(`${base}/targets/${id}/verify`, { method: 'POST' }),
      onSuccess: refresh,
    }),
  };
}
