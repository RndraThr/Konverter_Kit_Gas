-- +goose Up
-- Per jadwal: tabel tanda tangan BA menyambung dengan isi (tidak di halaman
-- tersendiri), untuk penandatangan yang tidak mau menandatangani lembar tanpa isi.
ALTER TABLE bast_schedule_settings ADD COLUMN signatures_inline boolean NOT NULL DEFAULT false;

-- +goose Down
ALTER TABLE bast_schedule_settings DROP COLUMN signatures_inline;
