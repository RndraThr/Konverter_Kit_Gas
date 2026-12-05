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

func (r *Repository) loadConnection(ctx context.Context) (connectionRecord, error) {
	var record connectionRecord
	err := r.pool.QueryRow(ctx, `
		SELECT client_id, client_secret_enc, refresh_token_enc, account_email, connected_at, last_error
		FROM pertamina_google_connection WHERE id
	`).Scan(&record.ClientID, &record.ClientSecretEnc, &record.RefreshTokenEnc, &record.AccountEmail, &record.ConnectedAt, &record.LastError)
	if errors.Is(err, pgx.ErrNoRows) {
		return connectionRecord{}, nil
	}
	if err != nil {
		return connectionRecord{}, fmt.Errorf("load google connection: %w", err)
	}
	return record, nil
}

// saveClient stores the OAuth client. An empty secretEnc keeps the stored
// secret. A changed client drops the connected account, because its refresh
// token belongs to the old client.
func (r *Repository) saveClient(ctx context.Context, actor auth.Principal, meta auth.ClientMeta, clientID, secretEnc string) error {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin google client save: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `
		INSERT INTO pertamina_google_connection (id, client_id, client_secret_enc, updated_by, updated_at)
		VALUES (true, $1, $2, $3, now())
		ON CONFLICT (id) DO UPDATE SET
			refresh_token_enc = CASE
				WHEN pertamina_google_connection.client_id <> EXCLUDED.client_id OR EXCLUDED.client_secret_enc <> '' THEN ''
				ELSE pertamina_google_connection.refresh_token_enc END,
			account_email = CASE
				WHEN pertamina_google_connection.client_id <> EXCLUDED.client_id OR EXCLUDED.client_secret_enc <> '' THEN ''
				ELSE pertamina_google_connection.account_email END,
			connected_at = CASE
				WHEN pertamina_google_connection.client_id <> EXCLUDED.client_id OR EXCLUDED.client_secret_enc <> '' THEN NULL
				ELSE pertamina_google_connection.connected_at END,
			client_id = EXCLUDED.client_id,
			client_secret_enc = COALESCE(NULLIF(EXCLUDED.client_secret_enc, ''), pertamina_google_connection.client_secret_enc),
			last_error = '',
			updated_by = EXCLUDED.updated_by,
			updated_at = now()
	`, clientID, secretEnc, actor.UserID); err != nil {
		return fmt.Errorf("save google client: %w", err)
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

func (r *Repository) createOAuthState(ctx context.Context, userID, stateHash string, expiresAt time.Time) error {
	if _, err := r.pool.Exec(ctx, `DELETE FROM pertamina_oauth_states WHERE expires_at < now()`); err != nil {
		return fmt.Errorf("clean oauth states: %w", err)
	}
	if _, err := r.pool.Exec(ctx, `
		INSERT INTO pertamina_oauth_states (state_hash, user_id, expires_at) VALUES ($1, $2, $3)
	`, stateHash, userID, expiresAt); err != nil {
		return fmt.Errorf("save oauth state: %w", err)
	}
	return nil
}

// consumeOAuthState removes the state and reports whether it was valid for this user.
func (r *Repository) consumeOAuthState(ctx context.Context, userID, stateHash string) (bool, error) {
	tag, err := r.pool.Exec(ctx, `
		DELETE FROM pertamina_oauth_states WHERE state_hash = $1 AND user_id = $2 AND expires_at > now()
	`, stateHash, userID)
	if err != nil {
		return false, fmt.Errorf("consume oauth state: %w", err)
	}
	return tag.RowsAffected() == 1, nil
}

func (r *Repository) saveToken(ctx context.Context, actor auth.Principal, meta auth.ClientMeta, refreshTokenEnc, email string, scopes []string) error {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin google token save: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	tag, err := tx.Exec(ctx, `
		UPDATE pertamina_google_connection
		SET refresh_token_enc = $1, account_email = $2, scopes = $3, connected_by = $4, connected_at = now(),
			last_error = '', updated_by = $4, updated_at = now()
		WHERE id
	`, refreshTokenEnc, email, scopes, actor.UserID)
	if err != nil {
		return fmt.Errorf("save google token: %w", err)
	}
	if tag.RowsAffected() != 1 {
		return ErrGoogleClientMissing
	}
	if err := audit.Record(ctx, tx, audit.Event{
		ActorUserID: actor.UserID, Action: "pertamina.google_connected", ResourceType: "pertamina_google_connection",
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

func (r *Repository) clearToken(ctx context.Context, actor auth.Principal, meta auth.ClientMeta) error {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin google disconnect: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `
		UPDATE pertamina_google_connection
		SET refresh_token_enc = '', account_email = '', connected_at = NULL, last_error = '', updated_by = $1, updated_at = now()
		WHERE id
	`, actor.UserID); err != nil {
		return fmt.Errorf("clear google token: %w", err)
	}
	if err := audit.Record(ctx, tx, audit.Event{
		ActorUserID: actor.UserID, Action: "pertamina.google_disconnected", ResourceType: "pertamina_google_connection",
		IPAddress: meta.IPAddress, UserAgent: meta.UserAgent,
	}); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit google disconnect: %w", err)
	}
	return nil
}

// setConnectionError records why the last Google call failed (shown in the UI).
func (r *Repository) setConnectionError(ctx context.Context, message string) error {
	if _, err := r.pool.Exec(ctx, `UPDATE pertamina_google_connection SET last_error = $1, updated_at = now() WHERE id`, message); err != nil {
		return fmt.Errorf("save google connection error: %w", err)
	}
	return nil
}
