-- +goose Up
-- Pindaian lengkap besar (mis. BA Perorangan ratusan halaman, 150 MB) tidak
-- lagi disimpan di database: PDF disimpan di penyimpanan berkas (Drive) dan
-- setiap halamannya juga disimpan sendiri, sehingga preview memuat satu
-- halaman saja dan BA satu penerima diambil dari halamannya. Pindaian lama
-- yang masih di kolom pdf tetap dibaca seperti biasa.
ALTER TABLE bast_full_scans ALTER COLUMN pdf DROP NOT NULL;
ALTER TABLE bast_full_scans ADD COLUMN storage_key text;
ALTER TABLE bast_full_scans ADD CONSTRAINT bast_full_scans_content_check CHECK (pdf IS NOT NULL OR storage_key IS NOT NULL);

CREATE TABLE bast_full_scan_pages (
    schedule_id uuid NOT NULL,
    document_key text NOT NULL,
    document_date date NOT NULL,
    page_no integer NOT NULL CHECK (page_no > 0),
    storage_key text NOT NULL,
    byte_size integer NOT NULL,
    PRIMARY KEY (schedule_id, document_key, document_date, page_no),
    FOREIGN KEY (schedule_id, document_key, document_date)
        REFERENCES bast_full_scans(schedule_id, document_key, document_date) ON DELETE CASCADE
);

-- Unggahan diproses di latar belakang: PDF asli disimpan dulu (source_key),
-- lalu dipecah per tanggal (BA Perorangan boleh berisi beberapa tanggal
-- sekaligus, urut seperti dicetak) dan per halaman.
CREATE TABLE bast_full_scan_jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    schedule_id uuid NOT NULL REFERENCES program_schedules(id) ON DELETE CASCADE,
    document_key text NOT NULL,
    -- dates, date_pages, codes: per tanggal, urut seperti di PDF.
    dates date[] NOT NULL,
    date_pages integer[] NOT NULL,
    codes text[] NOT NULL,
    source_key text NOT NULL,
    byte_size bigint NOT NULL,
    total_pages integer NOT NULL CHECK (total_pages > 0),
    pages_done integer NOT NULL DEFAULT 0,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'done', 'failed')),
    error text NOT NULL DEFAULT '',
    attempts integer NOT NULL DEFAULT 0,
    locked_at timestamptz,
    uploaded_by uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz
);
CREATE INDEX bast_full_scan_jobs_open_idx ON bast_full_scan_jobs (created_at) WHERE status IN ('pending', 'processing');
CREATE INDEX bast_full_scan_jobs_schedule_idx ON bast_full_scan_jobs (schedule_id, document_key, created_at DESC);

-- +goose Down
DROP TABLE bast_full_scan_jobs;
DROP TABLE bast_full_scan_pages;
DELETE FROM bast_full_scans WHERE pdf IS NULL;
ALTER TABLE bast_full_scans DROP CONSTRAINT bast_full_scans_content_check;
ALTER TABLE bast_full_scans DROP COLUMN storage_key;
ALTER TABLE bast_full_scans ALTER COLUMN pdf SET NOT NULL;
