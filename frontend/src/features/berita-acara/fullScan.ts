// Pindai lengkap: seluruh BA dicetak, ditandatangani dan diparaf basah, lalu
// semua halamannya dipindai (atau PDF hasil pindai diunggah). Selama ada
// pindaian, pindaian itulah preview dan PDF final BA; tanpa pindaian BA
// dibuat sistem (tanda tangan digital atau halaman tanda tangan basah).

export type FullScanStatus = {
  supported: boolean;
  code?: string;
  /** Jumlah halaman BA yang dicetak; pindaian harus sama. */
  page_count?: number;
  scan?: { uploaded_at: string; page_count: number; byte_size?: number; valid: boolean };
  /** Unggahan yang sedang dipecah per tanggal dan per halaman di server (atau gagal dipecah). */
  processing?: FullScanProgress;
  /** BA ini bisa diunggah satu PDF untuk semua tanggal (BA Perorangan). */
  multi_date?: boolean;
  /** BA tanggal ini sudah final (aksi pindah/hapus ada di baris final-nya). */
  final?: boolean;
};

export type FullScanProgress = {
  status: 'pending' | 'processing' | 'done' | 'failed';
  pages_done: number;
  total_pages: number;
  dates: string[];
  error?: string;
};

/** Masih dikerjakan server: status dimuat ulang berkala sampai selesai. */
export const fullScanBusy = (status?: FullScanStatus) => status?.processing?.status === 'pending' || status?.processing?.status === 'processing';

/** Tanggal pengganti semua tanggal: satu PDF berisi BA semua tanggal, urut seperti dicetak. */
export const ALL_DATES = 'all';

/** Kunci query memuat 'preview' agar ikut dimuat ulang setiap preview BA berubah. */
export const fullScanKey = (scheduleID: string, document: string, date: string) => ['bast', 'full-scan', 'preview', scheduleID, document, date];

/** document "closing-titik-serah@<id lokasi>" memilih titik serah BA Serah Terima. */
export function fullScanPath(scheduleID: string, document: string, date: string, suffix = '') {
  const [base, locationID] = document.split('@');
  const query = new URLSearchParams({ schedule_id: scheduleID, document: base, date });
  if (locationID) query.set('location_id', locationID);
  return `/api/v1/bast/full-scan${suffix ? `/${suffix}` : ''}?${query.toString()}`;
}

/** BA yang mendukung pindai lengkap (sama dengan server). */
export const fullScanDocuments = new Set(['dp3', 'rekap-harian', 'closing-titik-serah', 'closing-kabupaten', 'servis-berkala', 'tkdn', 'ba-perorangan', 'gas-elpiji', 'ba-pemeriksaan']);

/** Isi pindaian satu tanggal yang disiapkan server saat dipecah (tanpa render saat dibuka). */
export type ScanPreview = {
  page_count: number;
  /** Halaman yang punya thumbnail JPG; halaman lain digambar browser. */
  thumbs: number[];
  /** Kosong bila halaman belum (atau tidak bisa) dipetakan ke penerima. */
  recipients: { slot_number: number; full_name: string; page_start: number; page_end: number }[];
};

/** Thumbnail satu halaman. version (waktu unggah) membuat pindaian baru beralamat baru, jadi browser boleh menyimpannya selamanya. */
export const scanThumbPath = (scheduleID: string, document: string, date: string, page: number, version: string) =>
  `${fullScanPath(scheduleID, document, date, 'thumb')}&page=${page}&v=${encodeURIComponent(version)}`;
