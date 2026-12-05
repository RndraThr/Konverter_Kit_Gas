-- +goose Up
-- Isi yang terbaca dari scan Dokumen Pendukung (Surat Jalan, DO, LO, SPP):
-- nomor, tanggal, dan jumlah. Dipakai sebagai usulan No. SJ/DO dan tanggal
-- tiba di Laporan Pertamina. Diisi dari hasil pembacaan dokumen (bukan input
-- tim lapangan), jadi tetap perlu dicek admin.
CREATE TABLE pertamina_document_extracts (
    media_id uuid PRIMARY KEY,
    regency_id uuid NOT NULL REFERENCES regencies(id) ON DELETE CASCADE,
    kategori text NOT NULL DEFAULT '',
    jenis text NOT NULL DEFAULT '',
    nomor text NOT NULL DEFAULT '',
    nomor_lain jsonb NOT NULL DEFAULT '{}'::jsonb,
    tanggal date,
    total integer,
    kejelasan text NOT NULL DEFAULT '',
    catatan text NOT NULL DEFAULT '',
    extracted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pertamina_document_extracts_regency_idx ON pertamina_document_extracts (regency_id);

-- +goose Down
DROP TABLE pertamina_document_extracts;
