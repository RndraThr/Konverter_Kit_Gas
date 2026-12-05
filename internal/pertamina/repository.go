package pertamina

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"konkit/internal/audit"
	"konkit/internal/auth"

	"github.com/jackc/pgx/v5"
)

// ---------- zones and targets ----------

func (r *Repository) listZones(ctx context.Context) ([]Zone, error) {
	rows, err := r.pool.Query(ctx, `
		SELECT z.id::text, z.name, p.id::text, p.name, count(a.regency_id)::int
		FROM program_zones z
		JOIN programs p ON p.id = z.program_id
		LEFT JOIN program_regency_assignments a ON a.zone_id = z.id
		WHERE NOT z.is_placeholder AND p.status = 'active'
		GROUP BY z.id, p.id
		ORDER BY p.name, z.sort_order, z.name
	`)
	if err != nil {
		return nil, fmt.Errorf("list zones: %w", err)
	}
	defer rows.Close()
	zones := []Zone{}
	for rows.Next() {
		var zone Zone
		if err := rows.Scan(&zone.ZoneID, &zone.ZoneName, &zone.ProgramID, &zone.ProgramName, &zone.RegencyCount); err != nil {
			return nil, fmt.Errorf("scan zone: %w", err)
		}
		zones = append(zones, zone)
	}
	return zones, rows.Err()
}

const targetSelect = `
	SELECT t.id::text, t.program_id::text, t.zone_id::text, z.name, p.program_type, t.spreadsheet_id, t.spreadsheet_title,
		t.default_reporter_name, t.workbook_map, t.verified_at, t.verify_error
	FROM pertamina_report_targets t
	JOIN program_zones z ON z.id = t.zone_id
	JOIN programs p ON p.id = t.program_id`

func scanTarget(row pgx.Row) (Target, error) {
	var target Target
	var rawMap []byte
	if err := row.Scan(&target.ID, &target.ProgramID, &target.ZoneID, &target.ZoneName, &target.ProgramType, &target.SpreadsheetID,
		&target.SpreadsheetTitle, &target.DefaultReporterName, &rawMap, &target.VerifiedAt, &target.VerifyError); err != nil {
		return Target{}, err
	}
	if len(rawMap) > 0 {
		if err := json.Unmarshal(rawMap, &target.Map); err != nil {
			return Target{}, fmt.Errorf("decode workbook map: %w", err)
		}
	}
	target.SpreadsheetURL = spreadsheetURL(target.SpreadsheetID)
	return target, nil
}

func (r *Repository) listTargets(ctx context.Context) ([]Target, error) {
	rows, err := r.pool.Query(ctx, targetSelect+` ORDER BY z.sort_order, z.name`)
	if err != nil {
		return nil, fmt.Errorf("list targets: %w", err)
	}
	defer rows.Close()
	targets := []Target{}
	for rows.Next() {
		target, err := scanTarget(rows)
		if err != nil {
			return nil, fmt.Errorf("scan target: %w", err)
		}
		targets = append(targets, target)
	}
	return targets, rows.Err()
}

func (r *Repository) getTarget(ctx context.Context, id string) (Target, error) {
	target, err := scanTarget(r.pool.QueryRow(ctx, targetSelect+` WHERE t.id::text = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return Target{}, ErrNotFound
	}
	if err != nil {
		return Target{}, fmt.Errorf("get target: %w", err)
	}
	return target, nil
}

// zoneRegencies lists the Konkit regencies of the target's zone with their planned packages.
func (r *Repository) zoneRegencies(ctx context.Context, programID, zoneID string) ([]TargetRegion, error) {
	rows, err := r.pool.Query(ctx, `
		SELECT r.id::text, r.name,
			COALESCE((SELECT sum(ps.slot_quota) FROM program_schedules ps WHERE ps.program_id = a.program_id AND ps.regency_id = r.id), 0)::int,
			`+leaderSelect("a.program_id", "r.id")+`
		FROM program_regency_assignments a
		JOIN regencies r ON r.id = a.regency_id
		WHERE a.program_id::text = $1 AND a.zone_id::text = $2
		ORDER BY r.province_name, r.name
	`, programID, zoneID)
	if err != nil {
		return nil, fmt.Errorf("list zone regencies: %w", err)
	}
	defer rows.Close()
	regions := []TargetRegion{}
	for rows.Next() {
		var region TargetRegion
		if err := rows.Scan(&region.RegencyID, &region.RegencyName, &region.SystemTarget, &region.LeaderName); err != nil {
			return nil, fmt.Errorf("scan zone regency: %w", err)
		}
		regions = append(regions, region)
	}
	return regions, rows.Err()
}

// leaderSelect is the name of the regency's field leader(s), set in
// Monitoring > Jadwal > Pemeriksa; it is the default "Nama Pelapor".
func leaderSelect(programColumn, regencyColumn string) string {
	return `COALESCE((SELECT string_agg(DISTINCT COALESCE(NULLIF(u.full_name, ''), u.username), ', ')
		FROM monitoring_assignments ma
		JOIN program_schedules ps ON ps.id = ma.schedule_id
		JOIN users u ON u.id = ma.user_id
		WHERE ma.kind = 'leader' AND ps.program_id = ` + programColumn + ` AND ps.regency_id = ` + regencyColumn + `), '')`
}

func (r *Repository) regencyLeader(ctx context.Context, programID, regencyID string) (string, error) {
	var leader string
	err := r.pool.QueryRow(ctx, `SELECT `+leaderSelect("$1::uuid", "$2::uuid"), programID, regencyID).Scan(&leader)
	if err != nil {
		return "", fmt.Errorf("find regency leader: %w", err)
	}
	return leader, nil
}

// saveTarget links a spreadsheet to a zone. A new spreadsheet resets the verification.
func (r *Repository) saveTarget(ctx context.Context, actor auth.Principal, meta auth.ClientMeta, zoneID, spreadsheetID, reporter string) (string, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return "", fmt.Errorf("begin target save: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var programID string
	if err := tx.QueryRow(ctx, `SELECT program_id::text FROM program_zones WHERE id::text = $1 AND NOT is_placeholder`, zoneID).Scan(&programID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", ErrZoneNotFound
		}
		return "", fmt.Errorf("find zone: %w", err)
	}
	var id string
	if err := tx.QueryRow(ctx, `
		INSERT INTO pertamina_report_targets (program_id, zone_id, spreadsheet_id, default_reporter_name, updated_by)
		VALUES ($1, $2, $3, $4, $5)
		ON CONFLICT (zone_id) DO UPDATE SET
			workbook_map = CASE WHEN pertamina_report_targets.spreadsheet_id = EXCLUDED.spreadsheet_id
				THEN pertamina_report_targets.workbook_map ELSE '{}'::jsonb END,
			verified_at = CASE WHEN pertamina_report_targets.spreadsheet_id = EXCLUDED.spreadsheet_id
				THEN pertamina_report_targets.verified_at ELSE NULL END,
			spreadsheet_title = CASE WHEN pertamina_report_targets.spreadsheet_id = EXCLUDED.spreadsheet_id
				THEN pertamina_report_targets.spreadsheet_title ELSE '' END,
			spreadsheet_id = EXCLUDED.spreadsheet_id,
			default_reporter_name = EXCLUDED.default_reporter_name,
			updated_by = EXCLUDED.updated_by,
			updated_at = now()
		RETURNING id::text
	`, programID, zoneID, spreadsheetID, reporter, actor.UserID).Scan(&id); err != nil {
		return "", fmt.Errorf("save target: %w", err)
	}
	if err := audit.Record(ctx, tx, audit.Event{
		ActorUserID: actor.UserID, Action: "pertamina.target_saved", ResourceType: "pertamina_report_target", ResourceID: id,
		Metadata:  map[string]any{"spreadsheet_id": spreadsheetID, "zone_id": zoneID},
		IPAddress: meta.IPAddress, UserAgent: meta.UserAgent,
	}); err != nil {
		return "", err
	}
	if err := tx.Commit(ctx); err != nil {
		return "", fmt.Errorf("commit target save: %w", err)
	}
	return id, nil
}

func (r *Repository) saveVerification(ctx context.Context, targetID, title string, workbook *WorkbookMap, verifyError string) error {
	if workbook == nil {
		_, err := r.pool.Exec(ctx, `UPDATE pertamina_report_targets SET verify_error = $2, updated_at = now() WHERE id::text = $1`, targetID, verifyError)
		if err != nil {
			return fmt.Errorf("save verify error: %w", err)
		}
		return nil
	}
	encoded, err := json.Marshal(workbook)
	if err != nil {
		return fmt.Errorf("encode workbook map: %w", err)
	}
	if _, err := r.pool.Exec(ctx, `
		UPDATE pertamina_report_targets
		SET spreadsheet_title = $2, workbook_map = $3::jsonb, verified_at = now(), verify_error = '', updated_at = now()
		WHERE id::text = $1
	`, targetID, title, encoded); err != nil {
		return fmt.Errorf("save verification: %w", err)
	}
	return nil
}

// ---------- rows ----------

const rowSelect = `
	SELECT rr.id::text, rr.target_id::text, rr.report_type, rr.regency_id::text, r.name, rr.event_date::text, rr.document_number,
		rr.quantity, rr.note, rr.reporter_name, rr.source_ref, rr.status, rr.sheet_row, rr.sheet_check, rr.photo_1_link,
		rr.photo_2_link, rr.synced_at, rr.last_error, rr.updated_at
	FROM pertamina_report_rows rr
	JOIN regencies r ON r.id = rr.regency_id`

func scanRow(row pgx.Row) (ReportRow, error) {
	var result ReportRow
	var reportType string
	err := row.Scan(&result.ID, &result.TargetID, &reportType, &result.RegencyID, &result.RegencyName, &result.EventDate,
		&result.DocumentNumber, &result.Quantity, &result.Note, &result.ReporterName, &result.SourceRef, &result.Status,
		&result.SheetRow, &result.SheetCheck, &result.Photo1Link, &result.Photo2Link, &result.SyncedAt, &result.LastError, &result.UpdatedAt)
	result.ReportType = ReportType(reportType)
	result.Photos = []RowPhoto{}
	return result, err
}

func (r *Repository) listRows(ctx context.Context, targetID string, reportType ReportType, scope auth.RegencyScope) ([]ReportRow, error) {
	rows, err := r.pool.Query(ctx, rowSelect+`
		WHERE rr.target_id::text = $1 AND ($2 = '' OR rr.report_type = $2) AND ($3 OR rr.regency_id::text = ANY($4))
		ORDER BY rr.event_date, r.name, rr.created_at
	`, targetID, string(reportType), scope.Unrestricted, scope.RegencyIDs)
	if err != nil {
		return nil, fmt.Errorf("list rows: %w", err)
	}
	result := []ReportRow{}
	for rows.Next() {
		row, err := scanRow(rows)
		if err != nil {
			rows.Close()
			return nil, fmt.Errorf("scan row: %w", err)
		}
		result = append(result, row)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate rows: %w", err)
	}
	return result, r.attachPhotos(ctx, result)
}

func (r *Repository) getRow(ctx context.Context, id string, scope auth.RegencyScope) (ReportRow, error) {
	row, err := scanRow(r.pool.QueryRow(ctx, rowSelect+` WHERE rr.id::text = $1 AND ($2 OR rr.regency_id::text = ANY($3))`, id, scope.Unrestricted, scope.RegencyIDs))
	if errors.Is(err, pgx.ErrNoRows) {
		return ReportRow{}, ErrNotFound
	}
	if err != nil {
		return ReportRow{}, fmt.Errorf("get row: %w", err)
	}
	rows := []ReportRow{row}
	if err := r.attachPhotos(ctx, rows); err != nil {
		return ReportRow{}, err
	}
	return rows[0], nil
}

func (r *Repository) attachPhotos(ctx context.Context, rows []ReportRow) error {
	if len(rows) == 0 {
		return nil
	}
	ids := make([]string, len(rows))
	index := map[string]int{}
	for i, row := range rows {
		ids[i] = row.ID
		index[row.ID] = i
	}
	result, err := r.pool.Query(ctx, `
		SELECT id::text, row_id::text, field, source_type, source_id, filename, mime_type, byte_size, storage_key
		FROM pertamina_row_photos WHERE row_id::text = ANY($1) ORDER BY field, sort_order, created_at
	`, ids)
	if err != nil {
		return fmt.Errorf("list row photos: %w", err)
	}
	defer result.Close()
	for result.Next() {
		var photo RowPhoto
		var rowID string
		if err := result.Scan(&photo.ID, &rowID, &photo.Field, &photo.SourceType, &photo.SourceID, &photo.Filename, &photo.MimeType, &photo.ByteSize, &photo.StorageKey); err != nil {
			return fmt.Errorf("scan row photo: %w", err)
		}
		switch photo.SourceType {
		case SourceFolder:
		case SourceDrive:
			photo.ContentURL = photo.StorageKey // the Drive link itself
		default:
			photo.ContentURL = sourceContentURL(photo.SourceType, photo.SourceID)
		}
		rows[index[rowID]].Photos = append(rows[index[rowID]].Photos, photo)
	}
	return result.Err()
}

// handedOver: a nomor bagi whose package was handed over: its recipient is
// linked and it has a distribution date, whether or not "Selesaikan
// distribusi" was pressed yet (documents and photos may still be completed later).
const handedOver = `ds.status IN ('linked', 'completed') AND ds.distribution_date IS NOT NULL`

// finishedRegencies returns the Kab/Kota of the workbook's zone whose
// distribution is done: every package of the schedule quota handed over.
func (r *Repository) finishedRegencies(ctx context.Context, target Target) (map[string]bool, error) {
	rows, err := r.pool.Query(ctx, `
		SELECT ps.regency_id::text
		FROM program_schedules ps
		JOIN program_regency_assignments pra ON pra.regency_id = ps.regency_id AND pra.program_id = ps.program_id
		WHERE ps.program_id::text = $1 AND pra.zone_id::text = $2 AND ps.status <> 'cancelled' AND ps.slot_quota > 0
			AND (SELECT count(*) FROM distribution_slots ds WHERE ds.schedule_id = ps.id AND `+handedOver+`) >= ps.slot_quota
	`, target.ProgramID, target.ZoneID)
	if err != nil {
		return nil, fmt.Errorf("finished regencies: %w", err)
	}
	defer rows.Close()
	finished := map[string]bool{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("scan finished regency: %w", err)
		}
		finished[id] = true
	}
	return finished, rows.Err()
}

func (r *Repository) regencyInZone(ctx context.Context, target Target, regencyID string) (bool, error) {
	var exists bool
	err := r.pool.QueryRow(ctx, `
		SELECT EXISTS (SELECT 1 FROM program_regency_assignments WHERE program_id::text = $1 AND zone_id::text = $2 AND regency_id::text = $3)
	`, target.ProgramID, target.ZoneID, regencyID).Scan(&exists)
	if err != nil {
		return false, fmt.Errorf("check regency zone: %w", err)
	}
	return exists, nil
}

// documentNumberTaken: two rows of the same Kab/Kota and sheet cannot share a
// document number, otherwise they would land on the same sheet row.
func (r *Repository) documentNumberTaken(ctx context.Context, targetID string, reportType ReportType, regencyID, document, exceptID string) (bool, error) {
	var taken bool
	err := r.pool.QueryRow(ctx, `
		SELECT EXISTS (SELECT 1 FROM pertamina_report_rows
			WHERE target_id::text = $1 AND report_type = $2 AND regency_id::text = $3 AND id::text <> $5
				AND upper(regexp_replace(document_number, '\s', '', 'g')) = upper(regexp_replace($4, '\s', '', 'g')))
	`, targetID, string(reportType), regencyID, document, exceptID).Scan(&taken)
	if err != nil {
		return false, fmt.Errorf("check document number: %w", err)
	}
	return taken, nil
}

func nullableQuantity(quantity *int) any {
	if quantity == nil {
		return nil
	}
	return *quantity
}

func (r *Repository) insertRow(ctx context.Context, actor auth.Principal, targetID string, input RowInput, sourceRef string) (string, error) {
	var id string
	err := r.pool.QueryRow(ctx, `
		INSERT INTO pertamina_report_rows (target_id, report_type, regency_id, event_date, document_number, quantity, note,
			reporter_name, source_ref, status, created_by, updated_by)
		VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8, $9, 'ready', $10, $10)
		RETURNING id::text
	`, targetID, string(input.ReportType), input.RegencyID, input.EventDate, input.DocumentNumber, nullableQuantity(input.Quantity),
		input.Note, input.ReporterName, sourceRef, actor.UserID).Scan(&id)
	if err != nil {
		return "", fmt.Errorf("insert row: %w", err)
	}
	return id, nil
}

func (r *Repository) updateRow(ctx context.Context, actor auth.Principal, id string, input RowInput) error {
	tag, err := r.pool.Exec(ctx, `
		UPDATE pertamina_report_rows
		SET regency_id = $2, event_date = $3::date, document_number = $4, quantity = $5, note = $6, reporter_name = $7,
			status = 'ready', last_error = '', updated_by = $8, updated_at = now()
		WHERE id::text = $1
	`, id, input.RegencyID, input.EventDate, input.DocumentNumber, nullableQuantity(input.Quantity), input.Note, input.ReporterName, actor.UserID)
	if err != nil {
		return fmt.Errorf("update row: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// deleteRow removes the row and returns the storage keys of files uploaded only for it.
func (r *Repository) deleteRow(ctx context.Context, actor auth.Principal, meta auth.ClientMeta, row ReportRow) ([]string, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, fmt.Errorf("begin row delete: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	keys := []string{}
	result, err := tx.Query(ctx, `DELETE FROM pertamina_row_photos WHERE row_id::text = $1 RETURNING source_type, storage_key`, row.ID)
	if err != nil {
		return nil, fmt.Errorf("delete row photos: %w", err)
	}
	for result.Next() {
		var sourceType, key string
		if err := result.Scan(&sourceType, &key); err != nil {
			result.Close()
			return nil, fmt.Errorf("scan deleted photo: %w", err)
		}
		if sourceType == "upload" {
			keys = append(keys, key)
		}
	}
	result.Close()
	if _, err := tx.Exec(ctx, `DELETE FROM pertamina_report_rows WHERE id::text = $1`, row.ID); err != nil {
		return nil, fmt.Errorf("delete row: %w", err)
	}
	if err := audit.Record(ctx, tx, audit.Event{
		ActorUserID: actor.UserID, Action: "pertamina.row_deleted", ResourceType: "pertamina_report_row", ResourceID: row.ID,
		Metadata: map[string]any{"report_type": row.ReportType, "regency": row.RegencyName, "event_date": row.EventDate,
			"document_number": row.DocumentNumber, "sheet_row": row.SheetRow},
		IPAddress: meta.IPAddress, UserAgent: meta.UserAgent,
	}); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, fmt.Errorf("commit row delete: %w", err)
	}
	return keys, nil
}

// replacePhotos sets the files of one photo field. It returns the storage keys
// of uploaded files that are no longer used.
func (r *Repository) replacePhotos(ctx context.Context, actor auth.Principal, rowID, field string, photos []RowPhoto) ([]string, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, fmt.Errorf("begin photo update: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	keep := map[string]bool{}
	for _, photo := range photos {
		keep[photo.SourceType+"/"+photo.SourceID] = true
	}
	removed := []string{}
	result, err := tx.Query(ctx, `SELECT source_type, source_id, storage_key FROM pertamina_row_photos WHERE row_id::text = $1 AND field = $2`, rowID, field)
	if err != nil {
		return nil, fmt.Errorf("list current photos: %w", err)
	}
	for result.Next() {
		var sourceType, sourceID, key string
		if err := result.Scan(&sourceType, &sourceID, &key); err != nil {
			result.Close()
			return nil, fmt.Errorf("scan current photo: %w", err)
		}
		if sourceType == "upload" && !keep[sourceType+"/"+sourceID] {
			removed = append(removed, key)
		}
	}
	result.Close()
	if _, err := tx.Exec(ctx, `DELETE FROM pertamina_row_photos WHERE row_id::text = $1 AND field = $2`, rowID, field); err != nil {
		return nil, fmt.Errorf("clear photos: %w", err)
	}
	for i, photo := range photos {
		if _, err := tx.Exec(ctx, `
			INSERT INTO pertamina_row_photos (row_id, field, source_type, source_id, storage_key, filename, mime_type, byte_size, sort_order)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
		`, rowID, field, photo.SourceType, photo.SourceID, photo.StorageKey, photo.Filename, photo.MimeType, photo.ByteSize, i); err != nil {
			return nil, fmt.Errorf("insert photo: %w", err)
		}
	}
	if _, err := tx.Exec(ctx, `
		UPDATE pertamina_report_rows SET status = 'ready', last_error = '', updated_by = $2, updated_at = now()
		WHERE id::text = $1
	`, rowID, actor.UserID); err != nil {
		return nil, fmt.Errorf("touch row: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, fmt.Errorf("commit photo update: %w", err)
	}
	return removed, nil
}

func (r *Repository) markRowSynced(ctx context.Context, id string, sheetRow int, link1, link2 string, startedAt time.Time) error {
	_, err := r.pool.Exec(ctx, `
		UPDATE pertamina_report_rows
		SET status = 'synced', sheet_row = $2, photo_1_link = $3, photo_2_link = $4, synced_at = $5, last_error = ''
		WHERE id::text = $1
	`, id, sheetRow, link1, link2, startedAt)
	if err != nil {
		return fmt.Errorf("mark row synced: %w", err)
	}
	return nil
}

func (r *Repository) markRowError(ctx context.Context, id, message string) error {
	if _, err := r.pool.Exec(ctx, `UPDATE pertamina_report_rows SET status = 'error', last_error = $2 WHERE id::text = $1`, id, message); err != nil {
		return fmt.Errorf("mark row error: %w", err)
	}
	return nil
}

func (r *Repository) setSheetCheck(ctx context.Context, id, check string) error {
	if _, err := r.pool.Exec(ctx, `UPDATE pertamina_report_rows SET sheet_check = $2 WHERE id::text = $1`, id, check); err != nil {
		return fmt.Errorf("save sheet check: %w", err)
	}
	return nil
}

func (r *Repository) rowIDsBySource(ctx context.Context, targetID string, reportType ReportType) (map[string]ReportRow, error) {
	rows, err := r.listRows(ctx, targetID, reportType, auth.RegencyScope{Unrestricted: true})
	if err != nil {
		return nil, err
	}
	result := map[string]ReportRow{}
	for _, row := range rows {
		if row.SourceRef != "" {
			result[row.SourceRef] = row
		}
	}
	return result, nil
}

// ---------- jobs ----------

func (r *Repository) createJob(ctx context.Context, actor auth.Principal, meta auth.ClientMeta, kind, targetID string, payload any) (string, error) {
	encoded, err := json.Marshal(payload)
	if err != nil {
		return "", fmt.Errorf("encode job payload: %w", err)
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return "", fmt.Errorf("begin job create: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if kind == "sync_sheet" {
		var running bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (SELECT 1 FROM pertamina_jobs WHERE target_id::text = $1 AND kind = 'sync_sheet' AND status IN ('pending', 'processing'))
		`, targetID).Scan(&running); err != nil {
			return "", fmt.Errorf("check running sync: %w", err)
		}
		if running {
			return "", ErrJobRunning
		}
	}
	var id string
	if err := tx.QueryRow(ctx, `
		INSERT INTO pertamina_jobs (kind, target_id, payload, created_by) VALUES ($1, $2, $3::jsonb, $4) RETURNING id::text
	`, kind, targetID, encoded, actor.UserID).Scan(&id); err != nil {
		return "", fmt.Errorf("create job: %w", err)
	}
	action := "pertamina.sync_requested"
	if kind == "copy_files" {
		action = "pertamina.copy_requested"
	}
	if err := audit.Record(ctx, tx, audit.Event{
		ActorUserID: actor.UserID, Action: action, ResourceType: "pertamina_job", ResourceID: id,
		Metadata: map[string]any{"target_id": targetID}, IPAddress: meta.IPAddress, UserAgent: meta.UserAgent,
	}); err != nil {
		return "", err
	}
	if err := tx.Commit(ctx); err != nil {
		return "", fmt.Errorf("commit job create: %w", err)
	}
	return id, nil
}

type claimedJob struct {
	ID        string
	Kind      string
	TargetID  string
	Payload   []byte
	Attempts  int
	CreatedBy string
	StartedAt time.Time
}

const jobLease = 15 * time.Minute
const jobMaxAttempts = 3

func (r *Repository) claimJob(ctx context.Context) (claimedJob, bool, error) {
	var job claimedJob
	err := r.pool.QueryRow(ctx, `
		UPDATE pertamina_jobs SET status = 'processing', attempts = attempts + 1, locked_at = now(),
			started_at = COALESCE(started_at, now())
		WHERE id = (
			SELECT id FROM pertamina_jobs
			WHERE status = 'pending' OR (status = 'processing' AND locked_at < now() - $1::interval)
			-- A sheet sync takes seconds, a Drive copy can take many minutes: syncs go first.
			ORDER BY (kind = 'sync_sheet') DESC, created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
		RETURNING id::text, kind, COALESCE(target_id::text, ''), payload, attempts, COALESCE(created_by::text, ''), started_at
	`, fmt.Sprintf("%d seconds", int(jobLease.Seconds()))).Scan(&job.ID, &job.Kind, &job.TargetID, &job.Payload, &job.Attempts, &job.CreatedBy, &job.StartedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return claimedJob{}, false, nil
	}
	if err != nil {
		return claimedJob{}, false, fmt.Errorf("claim job: %w", err)
	}
	return job, true, nil
}

func (r *Repository) jobProgress(ctx context.Context, id string, total, done, failed int, message string) error {
	_, err := r.pool.Exec(ctx, `
		UPDATE pertamina_jobs SET total = $2, done = $3, failed = $4, message = $5, locked_at = now() WHERE id::text = $1
	`, id, total, done, failed, message)
	if err != nil {
		return fmt.Errorf("save job progress: %w", err)
	}
	return nil
}

func (r *Repository) finishJob(ctx context.Context, id, status, message, errorText string) error {
	_, err := r.pool.Exec(ctx, `
		UPDATE pertamina_jobs SET status = $2, message = $3, error = $4, finished_at = now(), locked_at = NULL WHERE id::text = $1
	`, id, status, message, errorText)
	if err != nil {
		return fmt.Errorf("finish job: %w", err)
	}
	return nil
}

const jobSelect = `
	SELECT j.id::text, j.kind, COALESCE(j.target_id::text, ''), j.status, j.total, j.done, j.failed, j.message, j.error,
		COALESCE(NULLIF(u.full_name, ''), u.username, ''), j.created_at, j.started_at, j.finished_at
	FROM pertamina_jobs j LEFT JOIN users u ON u.id = j.created_by`

func scanJob(row pgx.Row) (Job, error) {
	var job Job
	err := row.Scan(&job.ID, &job.Kind, &job.TargetID, &job.Status, &job.Total, &job.Done, &job.Failed, &job.Message, &job.Error,
		&job.CreatedBy, &job.CreatedAt, &job.StartedAt, &job.FinishedAt)
	return job, err
}

func (r *Repository) listJobs(ctx context.Context, targetID string, limit int) ([]Job, error) {
	rows, err := r.pool.Query(ctx, jobSelect+` WHERE ($1 = '' OR j.target_id::text = $1) ORDER BY j.created_at DESC LIMIT $2`, targetID, limit)
	if err != nil {
		return nil, fmt.Errorf("list jobs: %w", err)
	}
	defer rows.Close()
	jobs := []Job{}
	for rows.Next() {
		job, err := scanJob(rows)
		if err != nil {
			return nil, fmt.Errorf("scan job: %w", err)
		}
		jobs = append(jobs, job)
	}
	return jobs, rows.Err()
}

func (r *Repository) getJob(ctx context.Context, id string) (Job, error) {
	job, err := scanJob(r.pool.QueryRow(ctx, jobSelect+` WHERE j.id::text = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return Job{}, ErrNotFound
	}
	if err != nil {
		return Job{}, fmt.Errorf("get job: %w", err)
	}
	rows, err := r.pool.Query(ctx, `
		SELECT source_type, source_id, dest_name, web_link, status, error FROM pertamina_drive_copies
		WHERE job_id::text = $1 ORDER BY (status = 'failed') DESC, created_at LIMIT 300
	`, id)
	if err != nil {
		return Job{}, fmt.Errorf("list job copies: %w", err)
	}
	defer rows.Close()
	job.Copies = []Copy{}
	for rows.Next() {
		var copy Copy
		if err := rows.Scan(&copy.SourceType, &copy.SourceID, &copy.DestName, &copy.WebLink, &copy.Status, &copy.Error); err != nil {
			return Job{}, fmt.Errorf("scan job copy: %w", err)
		}
		job.Copies = append(job.Copies, copy)
	}
	return job, rows.Err()
}

// ---------- drive copies ----------

// findCopy returns an earlier successful copy of the same file into the same folder.
func (r *Repository) findCopy(ctx context.Context, sourceType, sourceID, folderID string) (string, string, bool, error) {
	var fileID, link string
	err := r.pool.QueryRow(ctx, `
		SELECT drive_file_id, web_link FROM pertamina_drive_copies
		WHERE source_type = $1 AND source_id = $2 AND dest_folder_id = $3 AND status = 'done'
	`, sourceType, sourceID, folderID).Scan(&fileID, &link)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", false, nil
	}
	if err != nil {
		return "", "", false, fmt.Errorf("find copy: %w", err)
	}
	return fileID, link, true, nil
}

type copyRecord struct {
	JobID, CreatedBy, SourceType, SourceID, FolderID, Name, FileID, Link, Status, Error string
}

func (r *Repository) recordCopy(ctx context.Context, record copyRecord) error {
	createdBy := any(nil)
	if record.CreatedBy != "" {
		createdBy = record.CreatedBy
	}
	jobID := any(nil)
	if record.JobID != "" {
		jobID = record.JobID
	}
	_, err := r.pool.Exec(ctx, `
		INSERT INTO pertamina_drive_copies (job_id, source_type, source_id, dest_folder_id, dest_name, drive_file_id, web_link,
			status, error, created_by, finished_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now())
		ON CONFLICT DO NOTHING
	`, jobID, record.SourceType, record.SourceID, record.FolderID, record.Name, record.FileID, record.Link, record.Status,
		truncate(record.Error, 500), createdBy)
	if err != nil {
		return fmt.Errorf("record copy: %w", err)
	}
	return nil
}

func truncate(text string, limit int) string {
	text = strings.TrimSpace(text)
	if len(text) <= limit {
		return text
	}
	return text[:limit]
}
