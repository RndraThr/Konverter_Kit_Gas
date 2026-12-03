-- +goose Up
-- Preview pindaian lengkap yang cepat tanpa membebani server saat dibuka:
-- semuanya disiapkan sekali oleh pekerja pemecah.
-- - thumbnail: JPG kecil halaman (dari gambar hasil pindai di halaman itu),
--   NULL bila halaman tidak berisi gambar yang bisa dibaca (browser
--   menggambar halamannya sendiri).
-- - thumb_tried: thumbnail sudah dicoba dibuat (berhasil atau tidak).
-- - slot_number: nomor bagi penerima pemilik halaman (BA Perorangan), dari
--   tata letak BA yang dicetak; NULL bila belum atau tidak bisa dipetakan.
ALTER TABLE bast_full_scan_pages ADD COLUMN thumbnail bytea;
ALTER TABLE bast_full_scan_pages ADD COLUMN thumb_tried boolean NOT NULL DEFAULT false;
ALTER TABLE bast_full_scan_pages ADD COLUMN slot_number integer;

-- pages_indexed: pemetaan halaman ke penerima sudah dicoba untuk tanggal ini.
ALTER TABLE bast_full_scans ADD COLUMN pages_indexed boolean NOT NULL DEFAULT false;

CREATE INDEX bast_full_scan_pages_thumb_todo_idx ON bast_full_scan_pages (schedule_id) WHERE NOT thumb_tried;

-- +goose Down
DROP INDEX bast_full_scan_pages_thumb_todo_idx;
ALTER TABLE bast_full_scans DROP COLUMN pages_indexed;
ALTER TABLE bast_full_scan_pages DROP COLUMN slot_number;
ALTER TABLE bast_full_scan_pages DROP COLUMN thumb_tried;
ALTER TABLE bast_full_scan_pages DROP COLUMN thumbnail;
