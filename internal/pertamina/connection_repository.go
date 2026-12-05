package pertamina

import (
	"context"
	"errors"
	"fmt"
	"time"

	"konkit/internal/audit"
	"konkit/internal/auth"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Repository stores the feature's data in Postgres.
type Repository struct {
	pool *pgxpool.Pool
}

func NewRepository(pool *pgxpool.Pool) *Repository {
	return &Repository{pool: pool}
}

// loadConnection reads the OAuth client and every zone's account.
func (r *Repository) loadConnection(ctx context.Context) (connectionRecord, error) {
	var record connectionRecord
	err := r.pool.QueryRow(ctx, `SELECT client_id, client_secret_enc FROM pertamina_google_connection WHERE id`).
		Scan(&record.ClientID, &record.ClientSecretEnc)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return connectionRecord{}, fmt.Errorf("load google connection: %w", err)
	}
	rows, err := r.pool.Query(ctx, `
		SELECT zone_id::text, refresh_token_enc, account_email, connected_at, last_error
		FROM pertamina_google_accounts ORDER BY zone_id
	`)
	if err != nil {
		return connectionRecord{}, fmt.Errorf("load google accounts: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var account accountRecord
		if err := rows.Scan(&account.ZoneID, &account.RefreshTokenEnc, &account.AccountEmail, &account.ConnectedAt, &account.LastError); err != nil {
			return connectionRecord{}, fmt.Errorf("scan google account: %w", err)
		}
		record.Accounts = append(record.Accounts, account)
	}
	if err := rows.Err(); err != nil {
		return connectionRecord{}, fmt.Errorf("load google accounts: %w", err)
	}
	return record, nil
}

// zoneExists reports whether a program zone with this id exists.
func (r *Repository) zoneExists(ctx context.Context, zoneID string) (bool, error) {
	var exists bool
	if err := r.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM program_zones WHERE id::text = $1)`, zoneID).Scan(&exists); err != nil {
		return false, fmt.Errorf("check zone: %w", err)
	}
	return exists, nil
}

// saveClient stores the OAuth client. An empty secretEnc keeps the stored
// secret. A changed client drops every connected account, because their
// refresh tokens belong to the old client.
func (r *Repository) saveClient(ctx context.Context, actor auth.Principal, meta auth.ClientMeta, clientID, secretEnc string) error {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin google client save: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var previous string
	err = tx.QueryRow(ctx, `SELECT client_id FROM pertamina_google_connection WHERE id FOR UPDATE`).Scan(&previous)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return fmt.Errorf("read google client: %w", err)
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO pertamina_google_connection (id, client_id, client_secret_enc, updated_by, updated_at)
		VALUES (true, $1, $2, $3, now())
		ON CONFLICT (id) DO UPDATE SET
			client_id = EXCLUDED.client_id,
			client_secret_enc = COALESCE(NULLIF(EXCLUDED.client_secret_enc, ''), pertamina_google_connection.client_secret_enc),
			last_error = '',
			updated_by = EXCLUDED.updated_by,
			updated_at = now()
	`, clientID, secretEnc, actor.UserID); err != nil {
		return fmt.Errorf("save google client: %w", err)
	}
	if previous != clientID || secretEnc != "" {
		if _, err := tx.Exec(ctx, `
			UPDATE pertamina_google_accounts
			SET refresh_token_enc = '', account_email = '', connected_at = NULL, last_error = '', updated_by = $1, updated_at = now()
		`, actor.UserID); err != nil {
			return fmt.Errorf("drop google accounts: %w", err)
		}
	}
	if err := audit.Record(ctx, tx, audit.Event{
		ActorUserID: actor.UserID, Action: "pertamina.google_client_saved", ResourceType: "pertamina_google_connection",
		Metadata:  map[string]any{"client_id": clientID, "secret_changed": secretEnc != ""},
		IPAddress: meta.IPAddress, UserAgent: meta.UserAgent,
	}); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit google client save: %w", err)
	}
	return nil
}

func (r *Repository) createOAuthState(ctx context.Context, userID, zoneID, stateHash string, expiresAt time.Time) error {
	if _, err := r.pool.Exec(ctx, `DELETE FROM pertamina_oauth_states WHERE expires_at < now()`); err != nil {
		return fmt.Errorf("clean oauth states: %w", err)
	}
	if _, err := r.pool.Exec(ctx, `
		INSERT INTO pertamina_oauth_states (state_hash, user_id, zone_id, expires_at) VALUES ($1, $2, $3, $4)
	`, stateHash, userID, zoneID, expiresAt); err != nil {
		return fmt.Errorf("save oauth state: %w", err)
	}
	return nil
}

// consumeOAuthState removes the state and returns the zone it was made for
// ("" when it is not valid for this user).
func (r *Repository) consumeOAuthState(ctx context.Context, userID, stateHash string) (string, error) {
	var zoneID string
	err := r.pool.QueryRow(ctx, `
		DELETE FROM pertamina_oauth_states WHERE state_hash = $1 AND user_id = $2 AND expires_at > now()
		RETURNING zone_id::text
	`, stateHash, userID).Scan(&zoneID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("consume oauth state: %w", err)
	}
	return zoneID, nil
}

func (r *Repository) saveToken(ctx context.Context, actor auth.Principal, meta auth.ClientMeta, zoneID, refreshTokenEnc, email string, scopes []string) error {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin google token save: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `
		INSERT INTO pertamina_google_accounts (zone_id, refresh_token_enc, account_email, scopes, connected_by, connected_at, last_error, updated_by, updated_at)
		VALUES ($1, $2, $3, $4, $5, now(), '', $5, now())
		ON CONFLICT (zone_id) DO UPDATE SET
			refresh_token_enc = EXCLUDED.refresh_token_enc, account_email = EXCLUDED.account_email, scopes = EXCLUDED.scopes,
			connected_by = EXCLUDED.connected_by, connected_at = now(), last_error = '', updated_by = EXCLUDED.updated_by, updated_at = now()
	`, zoneID, refreshTokenEnc, email, scopes, actor.UserID); err != nil {
		return fmt.Errorf("save google token: %w", err)
	}
	if err := audit.Record(ctx, tx, audit.Event{
		ActorUserID: actor.UserID, Action: "pertamina.google_connected", ResourceType: "program_zone", ResourceID: zoneID,
		Metadata:  map[string]any{"account_email": email},
		IPAddress: meta.IPAddress, UserAgent: meta.UserAgent,
	}); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit google token save: %w", err)
	}
	return nil
}

func (r *Repository) clearToken(ctx context.Context, actor auth.Principal, meta auth.ClientMeta, zoneID string) error {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin google disconnect: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `DELETE FROM pertamina_google_accounts WHERE zone_id::text = $1`, zoneID); err != nil {
		return fmt.Errorf("clear google token: %w", err)
	}
	if err := audit.Record(ctx, tx, audit.Event{
		ActorUserID: actor.UserID, Action: "pertamina.google_disconnected", ResourceType: "program_zone", ResourceID: zoneID,
		IPAddress: meta.IPAddress, UserAgent: meta.UserAgent,
	}); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit google disconnect: %w", err)
	}
	return nil
}

// setConnectionError records why the last Google call of a zone failed (shown in the UI).
func (r *Repository) setConnectionError(ctx context.Context, zoneID, message string) error {
	if _, err := r.pool.Exec(ctx, `
		UPDATE pertamina_google_accounts SET last_error = $2, updated_at = now() WHERE zone_id::text = $1
	`, zoneID, message); err != nil {
		return fmt.Errorf("save google connection error: %w", err)
	}
	return nil
}
