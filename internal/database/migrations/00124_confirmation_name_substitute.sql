-- +goose Up
-- The KTP confirmation can hold several answers at once: not a farmer, a name
-- other than the registered one, a representative, a substitute recipient.
-- registered_name keeps the name the recipient was registered with once the
-- name on the KTP (ktp_name) replaced it. NULL means not answered yet.
ALTER TABLE distribution_slots
    ADD COLUMN name_differs boolean,
    ADD COLUMN ktp_name text NOT NULL DEFAULT '' CHECK (length(ktp_name) <= 200),
    ADD COLUMN registered_name text NOT NULL DEFAULT '' CHECK (length(registered_name) <= 200),
    ADD COLUMN substitute boolean;

-- The answers are about one person: they do not carry over to another one,
-- whichever way the recipient of the slot changes.
-- +goose StatementBegin
CREATE FUNCTION konkit_reset_slot_confirmation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.ktp_farmer := NULL;
    NEW.ktp_occupation := '';
    NEW.represented := NULL;
    NEW.representative_relation := '';
    NEW.representative_name := '';
    NEW.land_owner := NULL;
    NEW.land_owner_relation := '';
    NEW.name_differs := NULL;
    NEW.ktp_name := '';
    NEW.registered_name := '';
    NEW.substitute := NULL;
    RETURN NEW;
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER distribution_slots_reset_confirmation
    BEFORE UPDATE OF recipient_person_id ON distribution_slots
    FOR EACH ROW WHEN (OLD.recipient_person_id IS NOT NULL AND OLD.recipient_person_id IS DISTINCT FROM NEW.recipient_person_id)
    EXECUTE FUNCTION konkit_reset_slot_confirmation();

-- Created by hand in production on 2026-11-30 to stop full reads of the table.
CREATE INDEX IF NOT EXISTS documentation_slots_id_text_idx ON documentation_slots ((id::text));

-- +goose Down
DROP INDEX IF EXISTS documentation_slots_id_text_idx;
DROP TRIGGER distribution_slots_reset_confirmation ON distribution_slots;
DROP FUNCTION konkit_reset_slot_confirmation();
ALTER TABLE distribution_slots
    DROP COLUMN substitute,
    DROP COLUMN registered_name,
    DROP COLUMN ktp_name,
    DROP COLUMN name_differs;
