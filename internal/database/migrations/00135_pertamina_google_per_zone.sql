-- +goose Up
-- Laporan Pertamina: setiap zona menghubungkan akun Google-nya sendiri, supaya
-- sheet dan Drive Zona 2 diisi atas nama akun Zona 2. OAuth client (client ID
-- dan secret) tetap satu untuk seluruh aplikasi di pertamina_google_connection;
-- refresh token dan email akun pindah ke tabel per zona ini.
CREATE TABLE pertamina_google_accounts (
    zone_id uuid PRIMARY KEY REFERENCES program_zones(id) ON DELETE CASCADE,
    refresh_token_enc text NOT NULL DEFAULT '',
    account_email text NOT NULL DEFAULT '',
    scopes text[] NOT NULL DEFAULT '{}',
    connected_by uuid REFERENCES users(id) ON DELETE SET NULL,
    connected_at timestamptz,
    last_error text NOT NULL DEFAULT '',
    updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- Akun yang sudah terhubung menjadi milik zona yang sudah punya workbook.
INSERT INTO pertamina_google_accounts (zone_id, refresh_token_enc, account_email, scopes, connected_by, connected_at, last_error, updated_by, updated_at)
SELECT DISTINCT t.zone_id, c.refresh_token_enc, c.account_email, c.scopes, c.connected_by, c.connected_at, c.last_error, c.updated_by, c.updated_at
FROM pertamina_google_connection c CROSS JOIN pertamina_report_targets t
WHERE c.refresh_token_enc <> '';

UPDATE pertamina_google_connection
SET refresh_token_enc = '', account_email = '', scopes = '{}', connected_by = NULL, connected_at = NULL, last_error = '';

-- State OAuth kini membawa zona tujuan. State lama (maks. 10 menit) dibuang.
DELETE FROM pertamina_oauth_states;
ALTER TABLE pertamina_oauth_states ADD COLUMN zone_id uuid NOT NULL REFERENCES program_zones(id) ON DELETE CASCADE;

-- +goose Down
UPDATE pertamina_google_connection c
SET refresh_token_enc = a.refresh_token_enc, account_email = a.account_email, scopes = a.scopes,
    connected_by = a.connected_by, connected_at = a.connected_at, last_error = a.last_error
FROM (SELECT * FROM pertamina_google_accounts WHERE refresh_token_enc <> '' ORDER BY connected_at LIMIT 1) a;
DELETE FROM pertamina_oauth_states;
ALTER TABLE pertamina_oauth_states DROP COLUMN zone_id;
DROP TABLE pertamina_google_accounts;
