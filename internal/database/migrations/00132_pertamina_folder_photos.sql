-- +goose Up
-- Kolom Link Foto boleh menunjuk folder dokumentasi Konkit (mis. folder Scan
-- DO/SJ atau folder Unloading). Isinya disalin utuh saat sinkron.
ALTER TABLE pertamina_row_photos DROP CONSTRAINT pertamina_row_photos_source_type_check;
ALTER TABLE pertamina_row_photos ADD CONSTRAINT pertamina_row_photos_source_type_check
    CHECK (source_type IN ('activity_media', 'media_file', 'rakorda_upload', 'aggregate_document', 'upload', 'konkit_folder'));

-- +goose Down
DELETE FROM pertamina_row_photos WHERE source_type = 'konkit_folder';
ALTER TABLE pertamina_row_photos DROP CONSTRAINT pertamina_row_photos_source_type_check;
ALTER TABLE pertamina_row_photos ADD CONSTRAINT pertamina_row_photos_source_type_check
    CHECK (source_type IN ('activity_media', 'media_file', 'rakorda_upload', 'aggregate_document', 'upload'));
