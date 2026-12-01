-- +goose Up
ALTER TABLE system_settings DROP CONSTRAINT system_settings_value_type_check;
ALTER TABLE system_settings ADD CONSTRAINT system_settings_value_type_check
    CHECK (value_type IN ('string', 'timezone', 'date_format', 'locale', 'switch'));

INSERT INTO system_settings (key, value, value_type, description)
VALUES ('ktp_reading', '"on"'::jsonb, 'switch', 'Mencari penerima dari foto KTP. Bila dimatikan, petugas selalu mencari sendiri.')
ON CONFLICT (key) DO NOTHING;

-- +goose Down
DELETE FROM system_settings WHERE value_type = 'switch';
ALTER TABLE system_settings DROP CONSTRAINT system_settings_value_type_check;
ALTER TABLE system_settings ADD CONSTRAINT system_settings_value_type_check
    CHECK (value_type IN ('string', 'timezone', 'date_format', 'locale'));
