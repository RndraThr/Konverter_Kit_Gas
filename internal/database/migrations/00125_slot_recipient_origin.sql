-- +goose Up
-- The data of the recipient as it was when they were linked to the slot: tells
-- what was typed in POS Dokumen, and is given back when they turn out to be
-- the wrong person. Only valid for the person it names.
ALTER TABLE distribution_slots ADD COLUMN recipient_origin jsonb;

-- +goose Down
ALTER TABLE distribution_slots DROP COLUMN recipient_origin;
