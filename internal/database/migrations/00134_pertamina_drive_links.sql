-- +goose Up
-- Link Foto boleh langsung menunjuk file atau folder yang sudah ada di Drive
-- Pertamina (akun zona). Link-nya ditulis apa adanya, tanpa disalin ulang.
ALTER TABLE pertamina_row_photos DROP CONSTRAINT pertamina_row_photos_source_type_check;
ALTER TABLE pertamina_row_photos ADD CONSTRAINT pertamina_row_photos_source_type_check
    CHECK (source_type IN ('activity_media', 'media_file', 'rakorda_upload', 'aggregate_document', 'upload', 'konkit_folder', 'drive'));

-- +goose Down
DELETE FROM pertamina_row_photos WHERE source_type = 'drive';
ALTER TABLE pertamina_row_photos DROP CONSTRAINT pertamina_row_photos_source_type_check;
ALTER TABLE pertamina_row_photos ADD CONSTRAINT pertamina_row_photos_source_type_check
    CHECK (source_type IN ('activity_media', 'media_file', 'rakorda_upload', 'aggregate_document', 'upload', 'konkit_folder'));
