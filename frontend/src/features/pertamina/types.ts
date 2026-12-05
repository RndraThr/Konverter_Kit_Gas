export type ReportType = 'pengiriman' | 'sosialisasi' | 'pendistribusian';

export const reportTypes: { value: ReportType; label: string; sheet: string }[] = [
  { value: 'pengiriman', label: 'A. Pengiriman', sheet: 'Input_Pengiriman' },
  { value: 'sosialisasi', label: 'B. Sosialisasi', sheet: 'Input_Sosialisasi' },
  { value: 'pendistribusian', label: 'C. Pendistribusian', sheet: 'Input_Pendistribusian' },
];

/** Column labels of each sheet, as in Pertamina's workbook. */
export const sheetFields: Record<ReportType, {
  date: string; document?: string; quantity: string; photo1: string; photo2: string;
  photo1Groups: string[]; photo2Groups: string[];
}> = {
  pengiriman: {
    date: 'Tanggal paket tiba', document: 'No. Surat Jalan / DO', quantity: 'Jumlah paket diterima',
    photo1: 'Foto Surat Jalan', photo2: 'Foto Bongkar Muat',
    photo1Groups: ['dokumen_pendukung', 'pemeriksaan_barang', 'ba_pemeriksaan'], photo2Groups: ['unloading', 'gudang_titik_serah'],
  },
  sosialisasi: {
    date: 'Tanggal sosialisasi', quantity: 'Jumlah peserta',
    photo1: 'Foto Surat Kegiatan', photo2: 'Foto Absensi',
    photo1Groups: ['ceremony_sosialisasi', 'dokumen_pendukung', 'rakor'], photo2Groups: ['ba_sosialisasi', 'ceremony_sosialisasi'],
  },
  pendistribusian: {
    date: 'Tanggal penyerahan', document: 'Nomor BAST', quantity: 'Jumlah paket diserahkan',
    photo1: 'Foto BAST', photo2: 'Foto Penyerahan',
    photo1Groups: ['ba_closing'], photo2Groups: ['foto_penyerahan', 'kegiatan_distribusi', 'closing_kabupaten'],
  },
};

/** The Google account one zone writes its sheet and Drive with. */
export type ZoneAccount = {
  zone_id: string;
  connected: boolean;
  account_email: string;
  connected_at?: string;
  last_error: string;
};

/** The app's OAuth client plus the account of every zone. */
export type ConnectionStatus = {
  client_id: string;
  has_client_secret: boolean;
  redirect_uri: string;
  accounts: ZoneAccount[];
};

export function zoneAccount(status: ConnectionStatus | undefined, zoneID: string | undefined): ZoneAccount {
  return status?.accounts?.find((account) => account.zone_id === zoneID)
    ?? { zone_id: zoneID ?? '', connected: false, account_email: '', last_error: '' };
}

export type WorkbookRegion = { sheet_name: string; province: string; target: number; key: string; folder_ids: Partial<Record<ReportType, string>> };

export type TargetRegion = {
  regency_id: string;
  regency_name: string;
  sheet_name: string;
  sheet_target: number;
  system_target: number;
  leader_name: string;
  folder_ids: Partial<Record<ReportType, string>>;
};

export type Target = {
  id: string;
  program_id: string;
  zone_id: string;
  zone_name: string;
  spreadsheet_id: string;
  spreadsheet_title: string;
  spreadsheet_url: string;
  default_reporter_name: string;
  workbook_map: { regions: WorkbookRegion[] | null; root_folder_id: string; activity_folder_ids: Partial<Record<ReportType, string>> | null };
  verified_at?: string;
  verify_error: string;
  regions: TargetRegion[] | null;
};

export type Zone = {
  zone_id: string;
  zone_name: string;
  program_id: string;
  program_name: string;
  regency_count: number;
  target?: Target;
};

export type RowPhoto = {
  id: string;
  field: 'photo_1' | 'photo_2';
  source_type: string;
  source_id: string;
  filename: string;
  mime_type: string;
  byte_size: number;
  content_url: string;
};

export type RowState = 'incomplete' | 'pending' | 'synced' | 'error';

export type ReportRow = {
  id: string;
  target_id: string;
  report_type: ReportType;
  regency_id: string;
  regency_name: string;
  sheet_name: string;
  event_date: string;
  document_number: string;
  quantity: number | null;
  note: string;
  reporter_name: string;
  source_ref: string;
  state: RowState;
  problems: string[];
  sheet_row: number | null;
  sheet_check: string;
  photo_1_link: string;
  photo_2_link: string;
  synced_at?: string;
  last_error: string;
  updated_at: string;
  photos: RowPhoto[];
  /** Every package of the Kab/Kota handed over; Sosialisasi and Pendistribusian rows wait for it. */
  distribution_done?: boolean;
};

export type RowInput = {
  regency_id: string;
  event_date: string;
  document_number: string;
  quantity: number | null;
  note: string;
  reporter_name: string;
};

export type PhotoRef = { source_type: string; source_id: string };

export type Suggestion = {
  key: string;
  regency_id: string;
  regency_name: string;
  event_date: string;
  document_number: string;
  quantity: number | null;
  note: string;
  description: string;
  photos: PhotoRef[];
  existing_row_id: string;
  differs: boolean;
};

export type SourceItem = {
  source_type: string;
  source_id: string;
  name: string;
  label: string;
  mime_type: string;
  byte_size: number;
  date: string;
  regency_id: string;
  content_url: string;
  doc_number?: string;
  doc_date?: string;
  doc_total?: number;
};

export type SourcePage = { items: SourceItem[]; page: number; page_size: number; total: number };

export type SourceGroup = { code: string; label: string };

export type JobCopy = { source_type: string; source_id: string; dest_name: string; web_link: string; status: string; error: string };

export type Job = {
  id: string;
  kind: 'sync_sheet' | 'copy_files';
  target_id: string;
  status: 'pending' | 'processing' | 'done' | 'failed';
  total: number;
  done: number;
  failed: number;
  message: string;
  error: string;
  created_by_name: string;
  created_at: string;
  started_at?: string;
  finished_at?: string;
  copies?: JobCopy[];
};

export type DriveItem = {
  id: string;
  name: string;
  mime_type: string;
  is_folder: boolean;
  size: number;
  modified_time: string;
  web_view_link: string;
  can_add_children: boolean;
};

export type DriveListing = { folder: DriveItem; breadcrumb: DriveItem[]; items: DriveItem[] | null; next_page: string; root_id: string };

export type KonkitFolder = { path: string; name: string; count: number; approved?: boolean; hint?: string };
export type KonkitCrumb = { path: string; name: string };
export type KonkitListing = {
  path: string; breadcrumb: KonkitCrumb[]; folders: KonkitFolder[]; files: SourceItem[]; file_total: number; page: number; page_size: number;
};
export type ExpandedFile = { sub_path: string[]; item: SourceItem };
export type Sample = { path: string; slot_number: number; recipient_name: string; date: string; folder_name: string; photos: SourceItem[] };
export type SampleResult = { eligible: number; samples: Sample[] };

export function jobOpen(job?: Job) {
  return job?.status === 'pending' || job?.status === 'processing';
}

export function formatDate(value: string) {
  if (!value) return '—';
  const [year, month, day] = value.slice(0, 10).split('-');
  return `${day}/${month}/${year}`;
}

export function isImage(mimeType: string) {
  return mimeType.startsWith('image/');
}
