export type DailyBundle = {
  id: string;
  program_id: string;
  regency_id: string;
  local_date: string;
  filename: string;
  recipient_count: number;
  page_count: number;
  version: number;
  status: 'active' | 'superseded' | 'stale' | 'failed';
  checksum: string;
  last_error?: string;
  synced_at?: string;
};

export type DateSummary = {
  local_date: string;
  recipient_count: number;
  validation_status: 'ready' | 'configuration_required';
  // synced: PDF di Drive sesuai data terkini; out_of_sync: ada perubahan sejak sinkron terakhir.
  sync_status?: 'synced' | 'out_of_sync' | 'not_created';
  /** Nomor bagi whose data the central monitoring marked wrong and nobody corrected yet. */
  revision_slots?: number[];
  bundle?: DailyBundle;
};

export type RecipientDocument = {
  distribution_slot_id: string;
  slot_number: number;
  final_total: number;
  document_number: string;
  local_date: string;
};

export type LockResult = { program_id: string; regency_id: string; final_total: number; locked_at: string };
export type BundleRequest = { program_id: string; regency_id: string; local_date: string };

export type BaLogo = {
  id: string;
  program_id: string;
  slot_code: string;
  original_filename: string;
  mime_type: 'image/png' | 'image/jpeg';
  byte_size: number;
  checksum: string;
  sort_order: number;
  max_width_mm: number;
  max_height_mm: number;
  is_visible: boolean;
  content_url: string;
};

export type ScheduleSettings = {
  schedule_id: string;
  handover_location: string;
  consultant_company_name: string;
  agriculture_office_name: string;
  agriculture_office_nip: string;
  installer_name: string;
  supervisor_name: string;
  pertamina_rep_name: string;
  rakorda_location: string;
  rakorda_row_count: number;
  sosialisasi_location: string;
  sosialisasi_row_count: number;
  training_10_location: string;
  training_10_row_count: number;
  training_100_location: string;
  training_100_row_count: number;
  servis_1_start: string;
  servis_1_end: string;
  servis_2_start: string;
  servis_2_end: string;
  /** Tabel tanda tangan BA menyambung dengan isi, tidak di halaman tersendiri. */
  signatures_inline?: boolean;
  /** Nama Organisasi (Sistem > Pengaturan), dipakai bila Konsultan Distribusi dikosongkan. */
  consultant_company_default?: string;
};

/** Di profil, ref menunjuk barang template; description/notes boleh memuat {merk}, {tipe}, {spek}. */
export type PemeriksaanRow = { ref: string; description: string; unit: string; quantity_per_package: number; notes: string };

/** Barang Template Paket jadwal yang dapat dirujuk susunan TKDN dan form Pemeriksaan. */
export type TemplateEntry = { ref: string; kind: string; label: string; unit: string; quantity_per_package: number; variants: { code: string; brand: string; type: string; spec: string; tkdn_percent: number }[] };

export type PemeriksaanChecklist = {
  packaging: string;
  quantity: string;
  specification: string;
  condition: string;
  documents: string[];
  other_document: string;
  function_test: string;
  conclusion: string;
};

export type PemeriksaanForm = { code: string; title: string; rows: PemeriksaanRow[]; checklist: PemeriksaanChecklist; note: string };

export type PemeriksaanProfile = { program_id: string; forms: PemeriksaanForm[]; is_default: boolean; updated_at?: string };

/** kabupaten_po: the form's No. PO is filled per kabupaten (LPG tank); po_number is "" until filled. */
export type PemeriksaanFormSummary = { code: string; title: string; po_number: string; rows: PemeriksaanRow[]; kabupaten_po?: { item_kind: string; item_code: string; po_number: string } };

export type PemeriksaanSummary = { total_packages: number; profile: PemeriksaanProfile; forms: PemeriksaanFormSummary[]; entries: TemplateEntry[] };

export type TKDNItem = {
  group: string;
  name: string;
  brand: string;
  quantity_per_package: number;
  tkdn_percent: number;
};

export type TKDNRow = { name: string; group: string; ref: string };

export type TKDNProfile = {
  program_id: string;
  rows: TKDNRow[];
  total_tkdn: number;
  is_default: boolean;
  updated_at?: string;
};

export type TKDNSummary = { total_packages: number; profile: TKDNProfile; items: TKDNItem[]; entries: TemplateEntry[] };

export type ScheduleItemChoice = {
  ref: string;
  name: string;
  variants: { code: string; brand: string }[];
  selected: string;
  source: 'single' | 'manual' | 'machine' | 'default';
  po_number: string;
  inspected: boolean;
};

export type ZonePORow = { kind: string; code: string; name: string; brand: string; po_number: string };
export type ZonePO = { zone_id: string; zone_name: string; rows: ZonePORow[] };

export type ScheduleItems = { schedule_id: string; program_id: string; zone_name: string; machine_brand: string; items: ScheduleItemChoice[] };

/** auto: worked out from the last distribution because the schedule settings leave it empty. */
export type ServisPeriod = { start: string; end: string; auto?: boolean };

export type ServisBerkalaSummary = {
  total_packages: number;
  services: ServisPeriod[];
  schedule_ready: boolean;
};

export type GasElpijiInput = {
  schedule_id: string;
  document_date: string;
  warehouse_location: string;
  warehouse_address: string;
  pic: string;
  cylinder_count: number;
  remarks: string;
  receiver_name: string;
  pertamina_name: string;
};

export type GasElpijiReceipt = { document: AggregateDocument; input: GasElpijiInput; wet_scanned: boolean; full_scanned?: boolean };

export type GasElpijiSummary = {
  receipts: GasElpijiReceipt[];
  drafts: GasElpijiInput[];
  total_cylinders: number;
  merged: AggregateDocument | null;
  merged_current: boolean;
};

export type RakordaUpload = {
  id: string;
  schedule_id: string;
  document_kind: 'rakorda' | 'sosialisasi' | 'training_10' | 'training_100';
  event_date: string;
  original_name: string;
  mime_type: 'application/pdf' | 'image/jpeg' | 'image/png';
  byte_size: number;
  created_at: string;
};

export type AggregateDocument = {
  id: string;
  schedule_id: string;
  program_id: string;
  regency_id: string;
  // dp3, daily_recap, closing_titik_serah, closing_kabupaten, servis_berkala,
  // tkdn, gas_elpiji, gas_elpiji_gabungan, atau pemeriksaan:<kode form>.
  document_type: string;
  document_date: string;
  filename: string;
  recipient_count: number;
  page_count: number;
  version: number;
  status: 'active' | 'superseded' | 'stale';
  checksum: string;
  last_error?: string;
  finalized_at: string;
};

export type DP3Summary = {
  total_recipients: number;
  numbered_recipients: number;
  unmounted_recipients: number;
  validation_status: string;
};

export type DP3Recipient = {
  row_number: number;
  slot_id: string;
  full_name: string;
  nik: string;
  address: string;
  village: string;
  district: string;
  regency: string;
  distribution_number: number | null;
  machine_brand: string;
  machine_type: string;
  machine_power: string;
  machine_fuel_type: string;
  source: string;
};

export type ClosingRow = {
  local_date: string;
  machine_brand: string;
  machine_type: string;
  count: number;
};

export type ClosingKabupatenRow = {
  location: string;
  machine_brand: string;
  machine_type: string;
  count: number;
  /** Baris berasal dari BA Serah Terima final lokasinya. */
  final?: boolean;
};

export type HandoverStatus = 'final' | 'stale' | 'none' | 'empty';

/** Titik serah kabupaten, direkap untuk satu jadwal. */
export type HandoverLocationSummary = {
  id: string;
  name: string;
  /** Penerima selesai distribusi. */
  recipients: number;
  /** Seluruh penerima jadwal ini yang memilih lokasi ini. */
  assigned: number;
  dates: string[];
  status: HandoverStatus;
  document_date?: string;
};

/** Penerima selesai distribusi tanpa titik serah. */
export type HandoverRecipient = {
  slot_id: string;
  slot_number: number;
  name: string;
  district: string;
  village: string;
  local_date?: string;
};

export type HandoverView = {
  schedule_id: string;
  locations: HandoverLocationSummary[];
  unassigned: HandoverRecipient[];
};

export type DailyRecapRecipient = {
  row_number: number;
  slot_number: number;
  full_name: string;
  farmer_card_number: string;
  machine_brand: string;
  machine_type: string;
  machine_serial: string;
  machine_power: string;
  machine_fuel_type: string;
};

export type DailyRecapDate = {
  local_date: string;
  recipient_count: number;
  validation_status: string;
  document?: AggregateDocument;
  /** Titik serah penerima tanggal itu (Lokasi / Titik Serah, otomatis). */
  handover_location?: string;
};

/** Tanggal distribusi untuk BA Training: jumlah penerima dan peserta (10% pertama untuk Training 10%). */
export type TrainingDate = { local_date: string; recipient_count: number; participant_count: number; handover_location?: string };
