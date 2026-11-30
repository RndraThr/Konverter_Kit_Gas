-- +goose Up
-- Short confirmation the field officer gives in POS Dokumen: the occupation on
-- the KTP, who came to receive the package, and whose name the land is in.
-- NULL means not answered yet (older app versions never answer).
ALTER TABLE distribution_slots
    ADD COLUMN ktp_farmer boolean,
    ADD COLUMN ktp_occupation text NOT NULL DEFAULT '' CHECK (length(ktp_occupation) <= 100),
    ADD COLUMN represented boolean,
    ADD COLUMN representative_relation text NOT NULL DEFAULT '' CHECK (length(representative_relation) <= 50),
    ADD COLUMN representative_name text NOT NULL DEFAULT '' CHECK (length(representative_name) <= 200),
    ADD COLUMN land_owner text CHECK (land_owner IN ('self', 'family', 'other')),
    ADD COLUMN land_owner_relation text NOT NULL DEFAULT '' CHECK (length(land_owner_relation) <= 50);

-- +goose Down
ALTER TABLE distribution_slots
    DROP COLUMN land_owner_relation,
    DROP COLUMN land_owner,
    DROP COLUMN representative_name,
    DROP COLUMN representative_relation,
    DROP COLUMN represented,
    DROP COLUMN ktp_occupation,
    DROP COLUMN ktp_farmer;
