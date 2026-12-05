-- +goose Up
-- Laporan Pertamina: Konkit mengisi workbook monitoring Pertamina (Google
-- Sheet) dan menyalin foto ke folder Drive Pertamina memakai akun Google
-- perusahaan sendiri (OAuth pengguna). Akun penyimpanan media Konkit
-- (GDRIVE_OAUTH_*) tidak dipakai di sini.

-- Satu sambungan akun Google. Client secret dan refresh token disimpan
-- terenkripsi (AES-GCM, kunci diturunkan dari SESSION_SECRET) dan tidak
-- pernah dikirim ke browser.
CREATE TABLE pertamina_google_connection (
    id boolean PRIMARY KEY DEFAULT true CHECK (id),
    client_id text NOT NULL DEFAULT '',
    client_secret_enc text NOT NULL DEFAULT '',
    refresh_token_enc text NOT NULL DEFAULT '',
    account_email text NOT NULL DEFAULT '',
    scopes text[] NOT NULL DEFAULT '{}',
    connected_by uuid REFERENCES users(id) ON DELETE SET NULL,
    connected_at timestamptz,
    last_error text NOT NULL DEFAULT '',
    updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- State OAuth sementara (berlaku 10 menit) untuk memastikan callback Google
-- berasal dari permintaan pengguna yang sama.
CREATE TABLE pertamina_oauth_states (
    state_hash text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);

-- Satu workbook per zona program (Zona 1, nanti Zona 2).
CREATE TABLE pertamina_report_targets (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    program_id uuid NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
    zone_id uuid NOT NULL REFERENCES program_zones(id) ON DELETE CASCADE,
    spreadsheet_id text NOT NULL,
    spreadsheet_title text NOT NULL DEFAULT '',
    default_reporter_name text NOT NULL DEFAULT '',
    -- Hasil baca Master_KabKota dan Folder_Dokumentasi: nama Kab/Kota persis
    -- seperti di sheet, target paket, dan folder Drive per kegiatan.
    workbook_map jsonb NOT NULL DEFAULT '{}'::jsonb,
    verified_at timestamptz,
    verify_error text NOT NULL DEFAULT '',
    updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (zone_id)
);

-- Baris laporan: 1 baris = 1 termin di sheet Input_* yang sesuai.
CREATE TABLE pertamina_report_rows (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    target_id uuid NOT NULL REFERENCES pertamina_report_targets(id) ON DELETE CASCADE,
    report_type text NOT NULL CHECK (report_type IN ('pengiriman', 'sosialisasi', 'pendistribusian')),
    regency_id uuid NOT NULL REFERENCES regencies(id),
    event_date date NOT NULL,
    -- No. Surat Jalan/DO (pengiriman) atau Nomor BAST (pendistribusian); kosong untuk sosialisasi.
    document_number text NOT NULL DEFAULT '',
    -- Kosong selama admin belum mengisinya (mis. jumlah peserta sosialisasi).
    quantity integer CHECK (quantity IS NULL OR quantity BETWEEN 1 AND 100000),
    note text NOT NULL DEFAULT '',
    reporter_name text NOT NULL DEFAULT '',
    -- Asal baris yang diambil dari data sistem, mis. 'bast_aggregate:<id>'; kosong bila diisi manual.
    source_ref text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'ready', 'synced', 'error')),
    -- Posisi terakhir di sheet dan isi kolom "Cek Kelengkapan" setelah sinkron.
    sheet_row integer,
    sheet_check text NOT NULL DEFAULT '',
    photo_1_link text NOT NULL DEFAULT '',
    photo_2_link text NOT NULL DEFAULT '',
    synced_at timestamptz,
    last_error text NOT NULL DEFAULT '',
    created_by uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pertamina_report_rows_target_idx ON pertamina_report_rows (target_id, report_type, regency_id, event_date);
CREATE UNIQUE INDEX pertamina_report_rows_source_idx ON pertamina_report_rows (target_id, source_ref) WHERE source_ref <> '';

-- Foto yang dipilih untuk kolom Link Foto 1/2 sebuah baris.
CREATE TABLE pertamina_row_photos (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    row_id uuid NOT NULL REFERENCES pertamina_report_rows(id) ON DELETE CASCADE,
    field text NOT NULL CHECK (field IN ('photo_1', 'photo_2')),
    source_type text NOT NULL CHECK (source_type IN ('activity_media', 'media_file', 'rakorda_upload', 'aggregate_document', 'upload')),
    source_id text NOT NULL,
    storage_key text NOT NULL,
    filename text NOT NULL,
    mime_type text NOT NULL,
    byte_size bigint NOT NULL DEFAULT 0,
    sort_order integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (row_id, field, source_type, source_id)
);

-- Pekerjaan latar belakang: sinkron sheet dan salin file ke Drive.
CREATE TABLE pertamina_jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind text NOT NULL CHECK (kind IN ('sync_sheet', 'copy_files')),
    target_id uuid REFERENCES pertamina_report_targets(id) ON DELETE CASCADE,
    payload jsonb NOT NULL DEFAULT '{}'::jsonb,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'done', 'failed')),
    total integer NOT NULL DEFAULT 0,
    done integer NOT NULL DEFAULT 0,
    failed integer NOT NULL DEFAULT 0,
    message text NOT NULL DEFAULT '',
    error text NOT NULL DEFAULT '',
    attempts integer NOT NULL DEFAULT 0,
    locked_at timestamptz,
    created_by uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    started_at timestamptz,
    finished_at timestamptz
);
CREATE INDEX pertamina_jobs_open_idx ON pertamina_jobs (created_at) WHERE status IN ('pending', 'processing');
CREATE INDEX pertamina_jobs_recent_idx ON pertamina_jobs (created_at DESC);

-- Setiap file yang disalin ke Drive. File yang sama tidak disalin dua kali
-- ke folder yang sama.
CREATE TABLE pertamina_drive_copies (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    job_id uuid REFERENCES pertamina_jobs(id) ON DELETE SET NULL,
    source_type text NOT NULL,
    source_id text NOT NULL,
    dest_folder_id text NOT NULL,
    dest_name text NOT NULL,
    drive_file_id text NOT NULL DEFAULT '',
    web_link text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed')),
    error text NOT NULL DEFAULT '',
    created_by uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz
);
CREATE UNIQUE INDEX pertamina_drive_copies_once_idx ON pertamina_drive_copies (source_type, source_id, dest_folder_id) WHERE status = 'done';
CREATE INDEX pertamina_drive_copies_job_idx ON pertamina_drive_copies (job_id);

INSERT INTO permissions (code, name, description) VALUES
    ('pertamina.view', 'Lihat Laporan Pertamina', 'Melihat laporan monitoring Pertamina, status sinkron sheet, dan salinan foto di Drive'),
    ('pertamina.manage', 'Kelola Laporan Pertamina', 'Menghubungkan akun Google, mengisi laporan, sinkron ke Google Sheet, dan menyalin foto ke Drive Pertamina')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT roles.id, permissions.id FROM roles CROSS JOIN permissions
WHERE roles.code = 'super_admin' AND permissions.code IN ('pertamina.view', 'pertamina.manage')
ON CONFLICT DO NOTHING;

-- +goose Down
DELETE FROM permissions WHERE code IN ('pertamina.view', 'pertamina.manage');
DROP TABLE pertamina_drive_copies;
DROP TABLE pertamina_jobs;
DROP TABLE pertamina_row_photos;
DROP TABLE pertamina_report_rows;
DROP TABLE pertamina_report_targets;
DROP TABLE pertamina_oauth_states;
DROP TABLE pertamina_google_connection;
