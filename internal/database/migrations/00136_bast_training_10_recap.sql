-- +goose Up
-- The Training 10% recap of every distribution gets its own archive, so its
-- signed scan is final apart from the per-date sheets.
ALTER TABLE bast_rakorda_uploads DROP CONSTRAINT bast_rakorda_uploads_document_kind_check;
ALTER TABLE bast_rakorda_uploads ADD CONSTRAINT bast_rakorda_uploads_document_kind_check
    CHECK (document_kind IN ('rakorda', 'sosialisasi', 'training_10', 'training_100', 'training_10_recap'));

-- +goose Down
DELETE FROM bast_rakorda_uploads WHERE document_kind = 'training_10_recap';
ALTER TABLE bast_rakorda_uploads DROP CONSTRAINT bast_rakorda_uploads_document_kind_check;
ALTER TABLE bast_rakorda_uploads ADD CONSTRAINT bast_rakorda_uploads_document_kind_check
    CHECK (document_kind IN ('rakorda', 'sosialisasi', 'training_10', 'training_100'));
