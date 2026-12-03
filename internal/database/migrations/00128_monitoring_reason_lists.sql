-- +goose Up
-- Alasan cepat revisi yang diatur tim pusat dari website. Satu baris per
-- kelompok (semua foto, data, atau satu jenis foto); kelompok tanpa baris
-- memakai daftar bawaan.
CREATE TABLE monitoring_reason_lists (
    scope text PRIMARY KEY,
    reasons text[] NOT NULL DEFAULT '{}',
    updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- +goose Down
DROP TABLE monitoring_reason_lists;
