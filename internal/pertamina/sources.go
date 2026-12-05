package pertamina

import (
	"context"
	"errors"
	"fmt"
	"path"
	"strings"

	"konkit/internal/auth"

	"github.com/jackc/pgx/v5"
)

// Source types of files Konkit can attach or copy.
const (
	SourceActivity  = "activity_media"
	SourceMediaFile = "media_file"
	SourceRakorda   = "rakorda_upload"
	SourceAggregate = "aggregate_document"
	SourceUpload    = "upload"
	// SourceFolder is a Konkit folder (browser path); its files are copied at sync time.
	SourceFolder = "konkit_folder"
	// SourceDrive is a file or folder already in the Pertamina Drive; its link is written as is.
	SourceDrive = "drive"
)

func validSourceType(sourceType string) bool {
	switch sourceType {
	case SourceActivity, SourceMediaFile, SourceRakorda, SourceAggregate, SourceUpload, SourceFolder, SourceDrive:
		return true
	}
	return false
}

func sourceContentURL(sourceType, sourceID string) string {
	return "/api/v1/pertamina/sources/" + sourceType + "/" + sourceID + "/content"
}

// SourceGroup is one entry of the file browser's "Sumber" list.
type SourceGroup struct {
	Code  string `json:"code"`
	Label string `json:"label"`
}

// activityGroups maps browser groups to activity types (labels as in the sidebar).
var activityGroups = []struct {
	Code, Label string
	Types       []string
}{
	{"dokumen_pendukung", "Dokumen Pendukung (DO, LO, SPP)", []string{"dokumen_pendukung"}},
	{"unloading", "Unloading (bongkar muat)", []string{"unloading_konkit", "unloading_mesin_pompa", "unloading_oli", "unloading_selang", "unloading_tabung_gas"}},
	{"gudang_titik_serah", "Gudang Titik Serah", []string{"gudang_titik_serah"}},
	{"pemeriksaan_barang", "Pemeriksaan Barang", []string{"pemeriksaan_barang"}},
	{"ceremony_sosialisasi", "Ceremony & Sosialisasi", []string{"ceremony_sosialisasi"}},
	{"rakor", "Rakor", []string{"rakor"}},
	{"kegiatan_distribusi", "Kegiatan Pendistribusian", []string{"kegiatan_distribusi"}},
	{"closing_kabupaten", "Closing Kabupaten", []string{"closing_kabupaten"}},
	{"kunjungan_dinas", "Kunjungan Kantor Dinas", []string{"kunjungan_dinas"}},
	{"perakitan_mesin", "Perakitan Mesin", []string{"perakitan_mesin"}},
	{"training_10", "Training 10%", []string{"training_10"}},
	{"training_100", "Training 100%", []string{"training_100"}},
	{"kegiatan", "Kegiatan Lainnya", []string{"kegiatan"}},
}

const (
	groupBASosialisasi  = "ba_sosialisasi"
	groupBAClosing      = "ba_closing"
	groupBAPemeriksaan  = "ba_pemeriksaan"
	groupFotoPenyerahan = "foto_penyerahan"
)

// SourceGroups lists every group of the file browser.
func SourceGroups() []SourceGroup {
	groups := []SourceGroup{}
	for _, group := range activityGroups {
		groups = append(groups, SourceGroup{Code: group.Code, Label: group.Label})
	}
	return append(groups,
		SourceGroup{Code: groupBASosialisasi, Label: "BA Sosialisasi (pindaian)"},
		SourceGroup{Code: groupBAClosing, Label: "BA Closing (titik serah & kabupaten)"},
		SourceGroup{Code: groupBAPemeriksaan, Label: "BA Pemeriksaan Barang"},
		SourceGroup{Code: groupFotoPenyerahan, Label: "Foto penyerahan per penerima"},
	)
}

func activityTypesOf(group string) ([]string, string, bool) {
	for _, candidate := range activityGroups {
		if candidate.Code == group {
			return candidate.Types, candidate.Label, true
		}
	}
	return nil, "", false
}

var activityTypeLabels = map[string]string{
	"unloading_konkit": "Unloading Konkit", "unloading_mesin_pompa": "Unloading Mesin Pompa", "unloading_oli": "Unloading Oli",
	"unloading_selang": "Unloading Selang", "unloading_tabung_gas": "Unloading Tabung Gas",
}

const sourcePageSize = 48

// listSources lists the files of one group for the target's zone.
func (r *Repository) listSources(ctx context.Context, target Target, filter SourceFilter, scope auth.RegencyScope) (SourcePage, error) {
	page := filter.Page
	if page < 1 {
		page = 1
	}
	offset := (page - 1) * sourcePageSize
	args := []any{target.ProgramID, target.ZoneID, filter.RegencyID, filter.Date, scope.Unrestricted, scope.RegencyIDs, sourcePageSize, offset}
	// $1 program, $2 zone, $3 regency ('' = all), $4 date ('' = all), $5/$6 scope, $7 limit, $8 offset.
	zoneJoin := `JOIN program_regency_assignments pra ON pra.regency_id = %s AND pra.program_id::text = $1 AND pra.zone_id::text = $2`
	scopeFilter := `($3 = '' OR %[1]s::text = $3) AND ($5 OR %[1]s::text = ANY($6))`
	var query string
	label := ""
	switch filter.Group {
	case groupBASosialisasi:
		label = "BA Sosialisasi"
		query = `
			SELECT 'rakorda_upload', u.id::text, u.original_name, u.mime_type, u.byte_size, u.event_date::text, ps.regency_id::text, '', count(*) OVER ()
			FROM bast_rakorda_uploads u
			JOIN program_schedules ps ON ps.id = u.schedule_id AND ps.program_id::text = $1
			` + fmt.Sprintf(zoneJoin, "ps.regency_id") + `
			WHERE u.document_kind = 'sosialisasi' AND ` + fmt.Sprintf(scopeFilter, "ps.regency_id") + `
				AND ($4 = '' OR u.event_date = $4::date)
			ORDER BY u.event_date DESC, u.created_at DESC LIMIT $7 OFFSET $8`
	case groupBAClosing, groupBAPemeriksaan:
		kinds := `(a.document_type LIKE 'closing_titik_serah:%' OR a.document_type = 'closing_kabupaten')`
		label = "BA Closing"
		if filter.Group == groupBAPemeriksaan {
			kinds = `a.document_type LIKE 'pemeriksaan:%'`
			label = "BA Pemeriksaan"
		}
		query = `
			SELECT 'aggregate_document', a.id::text, a.filename, 'application/pdf', 0::bigint, a.document_date::text, a.regency_id::text,
				COALESCE(a.snapshot_json->>'document_number', a.snapshot_json->>'po_number', ''), count(*) OVER ()
			FROM bast_aggregate_documents a
			` + fmt.Sprintf(zoneJoin, "a.regency_id") + `
			WHERE ` + kinds + ` AND a.status IN ('active', 'stale') AND COALESCE(a.storage_key, '') <> '' AND a.program_id::text = $1
				AND ` + fmt.Sprintf(scopeFilter, "a.regency_id") + ` AND ($4 = '' OR a.document_date = $4::date)
			ORDER BY a.document_date DESC, a.created_at DESC LIMIT $7 OFFSET $8`
	case groupFotoPenyerahan:
		label = "Foto penyerahan"
		query = `
			SELECT 'media_file', mf.id::text, mf.original_filename, mf.mime_type, mf.byte_size,
				COALESCE(s.distribution_date, (s.distributed_at AT TIME ZONE 'Asia/Jakarta')::date, (mf.uploaded_at AT TIME ZONE 'Asia/Jakarta')::date)::text,
				ps.regency_id::text, COALESCE(p.full_name, '') || ' · ' || ds.label_snapshot, count(*) OVER ()
			FROM media_files mf
			JOIN documentation_slots ds ON ds.id = mf.documentation_slot_id
			JOIN distribution_slots s ON s.id = ds.distribution_slot_id
			JOIN program_schedules ps ON ps.id = s.schedule_id AND ps.program_id::text = $1
			LEFT JOIN people p ON p.id = s.recipient_person_id
			` + fmt.Sprintf(zoneJoin, "ps.regency_id") + `
			WHERE ds.slot_code IN ('recipient_with_package', 'recipient_with_technician') AND mf.status <> 'deleted'
				AND mf.mime_type LIKE 'image/%' AND ` + fmt.Sprintf(scopeFilter, "ps.regency_id") + `
				AND ($4 = '' OR COALESCE(s.distribution_date, (s.distributed_at AT TIME ZONE 'Asia/Jakarta')::date) = $4::date)
			ORDER BY s.slot_number, ds.sort_order, mf.uploaded_at LIMIT $7 OFFSET $8`
	default:
		types, groupLabel, ok := activityTypesOf(filter.Group)
		if !ok {
			return SourcePage{}, ErrSourceInvalid
		}
		label = groupLabel
		args = append(args, types)
		query = `
			SELECT 'activity_media', am.id::text, am.display_name, am.mime_type, am.byte_size,
				(am.uploaded_at AT TIME ZONE 'Asia/Jakarta')::date::text, am.regency_id::text, am.activity_type, count(*) OVER ()
			FROM activity_media am
			` + fmt.Sprintf(zoneJoin, "am.regency_id") + `
			WHERE am.status = 'active' AND am.media_type IN ('image', 'document') AND am.activity_type = ANY($9)
				AND (am.program_id IS NULL OR am.program_id::text = $1) AND ` + fmt.Sprintf(scopeFilter, "am.regency_id") + `
				AND ($4 = '' OR (am.uploaded_at AT TIME ZONE 'Asia/Jakarta')::date = $4::date)
			ORDER BY am.uploaded_at DESC LIMIT $7 OFFSET $8`
	}
	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return SourcePage{}, fmt.Errorf("list sources: %w", err)
	}
	defer rows.Close()
	result := SourcePage{Items: []SourceItem{}, Page: page, PageSize: sourcePageSize}
	for rows.Next() {
		var item SourceItem
		var extra string
		if err := rows.Scan(&item.SourceType, &item.SourceID, &item.Name, &item.MimeType, &item.ByteSize, &item.Date, &item.RegencyID, &extra, &result.Total); err != nil {
			return SourcePage{}, fmt.Errorf("scan source: %w", err)
		}
		item.Label = label
		switch item.SourceType {
		case SourceActivity:
			if specific, ok := activityTypeLabels[extra]; ok {
				item.Label = specific
			}
			item.Name = withExtension(item.Name, item.MimeType)
		case SourceAggregate, SourceMediaFile:
			if extra != "" {
				item.Label = extra
			}
		}
		item.ContentURL = sourceContentURL(item.SourceType, item.SourceID)
		result.Items = append(result.Items, item)
	}
	if err := rows.Err(); err != nil {
		return SourcePage{}, err
	}
	rows.Close()
	return result, r.attachExtracts(ctx, result.Items)
}

func extensionFor(mimeType string) string {
	switch strings.ToLower(mimeType) {
	case "image/jpeg", "image/jpg":
		return ".jpg"
	case "image/png":
		return ".png"
	case "image/webp":
		return ".webp"
	case "image/heic":
		return ".heic"
	case "application/pdf":
		return ".pdf"
	case "video/mp4":
		return ".mp4"
	}
	return ""
}

func withExtension(name, mimeType string) string {
	extension := extensionFor(mimeType)
	if extension == "" || strings.EqualFold(path.Ext(name), extension) {
		return name
	}
	return name + extension
}

// resolvedSource is a file Konkit can open from storage.
type resolvedSource struct {
	SourceItem
	StorageKey string
}

// resolveSource finds a file by type and ID, inside the target's zone and the user's scope.
func (r *Repository) resolveSource(ctx context.Context, target Target, ref PhotoRef, scope auth.RegencyScope) (resolvedSource, error) {
	if !validSourceType(ref.SourceType) || strings.TrimSpace(ref.SourceID) == "" {
		return resolvedSource{}, ErrSourceInvalid
	}
	var query string
	switch ref.SourceType {
	case SourceActivity:
		query = `SELECT am.storage_key, am.display_name, am.mime_type, am.byte_size, (am.uploaded_at AT TIME ZONE 'Asia/Jakarta')::date::text, am.regency_id::text
			FROM activity_media am WHERE am.id::text = $1 AND am.status = 'active'`
	case SourceMediaFile:
		query = `SELECT mf.storage_key, mf.original_filename, mf.mime_type, mf.byte_size,
				COALESCE(s.distribution_date, (mf.uploaded_at AT TIME ZONE 'Asia/Jakarta')::date)::text, ps.regency_id::text
			FROM media_files mf
			JOIN documentation_slots ds ON ds.id = mf.documentation_slot_id
			JOIN distribution_slots s ON s.id = ds.distribution_slot_id
			JOIN program_schedules ps ON ps.id = s.schedule_id
			WHERE mf.id::text = $1 AND mf.status <> 'deleted'`
	case SourceRakorda:
		query = `SELECT u.storage_key, u.original_name, u.mime_type, u.byte_size, u.event_date::text, ps.regency_id::text
			FROM bast_rakorda_uploads u JOIN program_schedules ps ON ps.id = u.schedule_id WHERE u.id::text = $1`
	case SourceAggregate:
		query = `SELECT a.storage_key, a.filename, 'application/pdf', 0::bigint, a.document_date::text, a.regency_id::text
			FROM bast_aggregate_documents a WHERE a.id::text = $1 AND a.status IN ('active', 'stale') AND COALESCE(a.storage_key, '') <> ''`
	case SourceUpload:
		query = `SELECT p.storage_key, p.filename, p.mime_type, p.byte_size, rr.event_date::text, rr.regency_id::text
			FROM pertamina_row_photos p JOIN pertamina_report_rows rr ON rr.id = p.row_id
			WHERE p.source_type = 'upload' AND p.source_id = $1 LIMIT 1`
	}
	var source resolvedSource
	err := r.pool.QueryRow(ctx, query, ref.SourceID).Scan(&source.StorageKey, &source.Name, &source.MimeType, &source.ByteSize, &source.Date, &source.RegencyID)
	if errors.Is(err, pgx.ErrNoRows) {
		return resolvedSource{}, ErrNotFound
	}
	if err != nil {
		return resolvedSource{}, fmt.Errorf("resolve source: %w", err)
	}
	if !scope.Unrestricted && !contains(scope.RegencyIDs, source.RegencyID) {
		return resolvedSource{}, ErrNotFound
	}
	if target.ID != "" {
		inZone, err := r.regencyInZone(ctx, target, source.RegencyID)
		if err != nil {
			return resolvedSource{}, err
		}
		if !inZone {
			return resolvedSource{}, ErrNotFound
		}
	}
	source.SourceType, source.SourceID = ref.SourceType, ref.SourceID
	if ref.SourceType == SourceActivity {
		source.Name = withExtension(source.Name, source.MimeType)
	}
	source.ContentURL = sourceContentURL(ref.SourceType, ref.SourceID)
	return source, nil
}

func contains(values []string, value string) bool {
	for _, candidate := range values {
		if candidate == value {
			return true
		}
	}
	return false
}

// ---------- suggestions ----------

// suggestRows builds the "Ambil dari sistem" candidates of one report type from
// the operational data, so rows can be prepared before every BA exists:
//
//   - Pendistribusian: one row per titik serah of the distribution (last
//     handover day, recipients done). Once the BA Closing Titik Serah exists its
//     date, number, total and PDF take over.
//   - Sosialisasi: one row per "sosialisasi" day of the Monitoring schedule (and
//     per date of an uploaded BA Sosialisasi scan, which becomes Foto Absensi).
//   - Pengiriman: one row per Kab/Kota: last "material" day of the schedule (or
//     the BA Pemeriksaan date) and the package quota; the SJ/DO number is typed.
func (r *Repository) suggestRows(ctx context.Context, target Target, reportType ReportType) ([]Suggestion, error) {
	var query string
	switch reportType {
	case ReportPendistribusian:
		query = `
			WITH done AS (
				SELECT ps.id AS schedule_id, ps.regency_id, ds.handover_location_id AS location_id,
					max(COALESCE(ds.distribution_date, (ds.distributed_at AT TIME ZONE 'Asia/Jakarta')::date)) AS last_day, count(*)::int AS recipients
				FROM distribution_slots ds
				JOIN program_schedules ps ON ps.id = ds.schedule_id
				JOIN program_regency_assignments pra ON pra.regency_id = ps.regency_id AND pra.program_id = ps.program_id
				WHERE ps.program_id::text = $1 AND pra.zone_id::text = $2 AND ds.status = 'completed'
				GROUP BY ps.id, ps.regency_id, ds.handover_location_id)
			SELECT 'titik_serah:' || d.schedule_id::text || ':' || COALESCE(d.location_id::text, 'none'), d.regency_id::text, r.name,
				COALESCE(ba.document_date, d.last_day)::text, COALESCE(ba.snapshot_json->>'document_number', ''),
				COALESCE(ba.recipient_count, d.recipients), COALESCE(hl.name, ''), COALESCE(ba.id::text, '')
			FROM done d
			JOIN regencies r ON r.id = d.regency_id
			LEFT JOIN bast_handover_locations hl ON hl.id = d.location_id
			LEFT JOIN LATERAL (
				SELECT a.id, a.document_date, a.recipient_count, a.snapshot_json FROM bast_aggregate_documents a
				WHERE a.schedule_id = d.schedule_id AND a.document_type = 'closing_titik_serah:' || d.location_id::text
					AND a.status IN ('active', 'stale')
				ORDER BY a.created_at DESC LIMIT 1) ba ON true
			ORDER BY 4, r.name`
	case ReportPengiriman:
		query = `
			SELECT 'pengiriman:' || ps.id::text, ps.regency_id::text, r.name,
				COALESCE((SELECT max(d.day) FROM schedule_phase_days d WHERE d.schedule_id = ps.id AND d.phase = 'material'),
					(SELECT max(a.document_date) FROM bast_aggregate_documents a WHERE a.schedule_id = ps.id
						AND a.document_type LIKE 'pemeriksaan:%' AND a.status IN ('active', 'stale')))::text,
				'', NULLIF(ps.slot_quota, 0),
				COALESCE('PO ' || (SELECT string_agg(DISTINCT NULLIF(a.snapshot_json->>'po_number', ''), ', ') FROM bast_aggregate_documents a
					WHERE a.schedule_id = ps.id AND a.document_type LIKE 'pemeriksaan:%' AND a.status IN ('active', 'stale')), ''), ''
			FROM program_schedules ps
			JOIN regencies r ON r.id = ps.regency_id
			JOIN program_regency_assignments pra ON pra.regency_id = ps.regency_id AND pra.program_id = ps.program_id
			WHERE ps.program_id::text = $1 AND pra.zone_id::text = $2 AND ps.status <> 'cancelled'
			ORDER BY 4, r.name`
	case ReportSosialisasi:
		query = `
			WITH days AS (
				SELECT ps.regency_id, ps.program_id, d.day FROM schedule_phase_days d JOIN program_schedules ps ON ps.id = d.schedule_id
				WHERE d.phase = 'sosialisasi' AND ps.status <> 'cancelled'
				UNION
				SELECT ps.regency_id, ps.program_id, u.event_date FROM bast_rakorda_uploads u JOIN program_schedules ps ON ps.id = u.schedule_id
				WHERE u.document_kind = 'sosialisasi')
			SELECT 'sosialisasi:' || days.regency_id::text || ':' || days.day::text, days.regency_id::text, r.name, days.day::text, '', NULL::int, '',
				COALESCE((SELECT u.id::text FROM bast_rakorda_uploads u JOIN program_schedules ps ON ps.id = u.schedule_id
					WHERE ps.regency_id = days.regency_id AND u.document_kind = 'sosialisasi' AND u.event_date = days.day
					ORDER BY u.created_at DESC LIMIT 1), '')
			FROM days
			JOIN regencies r ON r.id = days.regency_id
			JOIN program_regency_assignments pra ON pra.regency_id = days.regency_id AND pra.program_id = days.program_id
			WHERE days.program_id::text = $1 AND pra.zone_id::text = $2
			ORDER BY days.day, r.name`
	default:
		return nil, ErrReportTypeInvalid
	}
	rows, err := r.pool.Query(ctx, query, target.ProgramID, target.ZoneID)
	if err != nil {
		return nil, fmt.Errorf("suggest rows: %w", err)
	}
	defer rows.Close()
	suggestions := []Suggestion{}
	for rows.Next() {
		var suggestion Suggestion
		var date *string
		var sourceID string
		if err := rows.Scan(&suggestion.Key, &suggestion.RegencyID, &suggestion.RegencyName, &date,
			&suggestion.DocumentNumber, &suggestion.Quantity, &suggestion.Note, &sourceID); err != nil {
			return nil, fmt.Errorf("scan suggestion: %w", err)
		}
		if date == nil || *date == "" {
			continue // no day known yet (e.g. no material days in the schedule)
		}
		suggestion.EventDate = *date
		switch reportType {
		case ReportPendistribusian:
			if suggestion.Note != "" {
				suggestion.Note = "Titik serah: " + suggestion.Note
			}
			if sourceID != "" {
				suggestion.Description = "BA Closing Titik Serah"
				suggestion.Photo1 = []PhotoRef{{SourceType: SourceAggregate, SourceID: sourceID}}
			} else {
				suggestion.Description = "Data distribusi (BA Closing Titik Serah belum dibuat)"
			}
		case ReportPengiriman:
			suggestion.Note = ""
			suggestion.Description = "Jadwal material + kuota (isi No. SJ/DO, sesuaikan jumlah per SJ)"
		case ReportSosialisasi:
			if sourceID != "" {
				suggestion.Description = "Jadwal sosialisasi + pindaian BA Sosialisasi"
				suggestion.Photo2 = []PhotoRef{{SourceType: SourceRakorda, SourceID: sourceID}}
			} else {
				suggestion.Description = "Jadwal sosialisasi (pindaian BA Sosialisasi belum diunggah)"
			}
		}
		suggestion.Note = truncate(suggestion.Note, 300)
		suggestion.Photos = append(append([]PhotoRef{}, suggestion.Photo1...), suggestion.Photo2...)
		suggestions = append(suggestions, suggestion)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	if reportType == ReportPengiriman {
		regencies := []string{}
		for _, suggestion := range suggestions {
			regencies = append(regencies, suggestion.RegencyID)
		}
		documents, err := r.shipmentDocuments(ctx, regencies)
		if err != nil {
			return nil, err
		}
		for i, suggestion := range suggestions {
			if docs, ok := documents[suggestion.RegencyID]; ok && len(docs.Numbers) > 0 {
				suggestions[i].DocumentNumber = truncate(strings.Join(docs.Numbers, "; "), 300)
				if docs.LastDate != "" {
					suggestions[i].EventDate = docs.LastDate
				}
				suggestions[i].Description = "Nomor dan tanggal dibaca dari scan DO/SJ (cek ulang)"
			}
		}
	}
	return suggestions, nil
}

// attachExtracts adds what was read from Dokumen Pendukung scans (number, date, total) to the items.
func (r *Repository) attachExtracts(ctx context.Context, items []SourceItem) error {
	ids := []string{}
	for _, item := range items {
		if item.SourceType == SourceActivity {
			ids = append(ids, item.SourceID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	rows, err := r.pool.Query(ctx, `
		SELECT media_id::text, nomor, COALESCE(nomor_lain->>'lo', nomor_lain->>'do', ''), COALESCE(tanggal::text, ''), total
		FROM pertamina_document_extracts WHERE media_id::text = ANY($1)`, ids)
	if err != nil {
		return fmt.Errorf("read document extracts: %w", err)
	}
	defer rows.Close()
	found := map[string]SourceItem{}
	for rows.Next() {
		var id, number, other, date string
		var total *int
		if err := rows.Scan(&id, &number, &other, &date, &total); err != nil {
			return fmt.Errorf("scan document extract: %w", err)
		}
		if number == "" {
			number = other
		}
		found[id] = SourceItem{DocNumber: number, DocDate: date, DocTotal: total}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for i := range items {
		if extract, ok := found[items[i].SourceID]; ok && items[i].SourceType == SourceActivity {
			items[i].DocNumber, items[i].DocDate, items[i].DocTotal = extract.DocNumber, extract.DocDate, extract.DocTotal
		}
	}
	return nil
}

// shipmentDocuments sums up the read SJ/DO/LO numbers and the last document date per regency.
type shipmentDocuments struct {
	Numbers  []string
	LastDate string
}

func (r *Repository) shipmentDocuments(ctx context.Context, regencyIDs []string) (map[string]shipmentDocuments, error) {
	out := map[string]shipmentDocuments{}
	if len(regencyIDs) == 0 {
		return out, nil
	}
	rows, err := r.pool.Query(ctx, `
		SELECT x.regency_id::text, x.kategori, x.nomor, COALESCE(x.nomor_lain->>'lo', ''), COALESCE(x.tanggal::text, '')
		FROM pertamina_document_extracts x
		JOIN activity_media am ON am.id = x.media_id AND am.status = 'active'
		WHERE x.regency_id::text = ANY($1)
		ORDER BY x.tanggal NULLS LAST, x.kategori`, regencyIDs)
	if err != nil {
		return nil, fmt.Errorf("read shipment documents: %w", err)
	}
	defer rows.Close()
	seen := map[string]bool{}
	for rows.Next() {
		var regency, kategori, number, lo, date string
		if err := rows.Scan(&regency, &kategori, &number, &lo, &date); err != nil {
			return nil, fmt.Errorf("scan shipment document: %w", err)
		}
		summary := out[regency]
		label := ""
		switch {
		case number != "" && (kategori == "gas_lpg" || kategori == "tabung_gas"):
			label = "LO " + number
		case number != "":
			label = "SJ " + number
		case lo != "":
			label = "LO " + lo
		}
		if label != "" && !seen[regency+label] {
			seen[regency+label] = true
			summary.Numbers = append(summary.Numbers, label)
		}
		if date > summary.LastDate {
			summary.LastDate = date
		}
		out[regency] = summary
	}
	return out, rows.Err()
}

func (r *Repository) docNumbers(ctx context.Context, regencyID string) ([]DocNumber, error) {
	rows, err := r.pool.Query(ctx, `
		SELECT x.media_id::text, x.kategori,
			COALESCE(NULLIF(x.nomor, ''), x.nomor_lain->>'lo', x.nomor_lain->>'do', ''), COALESCE(x.tanggal::text, ''), x.total,
			COALESCE(am.display_name, '')
		FROM pertamina_document_extracts x
		LEFT JOIN activity_media am ON am.id = x.media_id
		WHERE x.regency_id::text = $1 AND (am.id IS NULL OR am.status = 'active')
		ORDER BY x.tanggal NULLS LAST, x.kategori`, regencyID)
	if err != nil {
		return nil, fmt.Errorf("list doc numbers: %w", err)
	}
	defer rows.Close()
	out := []DocNumber{}
	for rows.Next() {
		var doc DocNumber
		if err := rows.Scan(&doc.MediaID, &doc.Kategori, &doc.Nomor, &doc.Tanggal, &doc.Total, &doc.Name); err != nil {
			return nil, fmt.Errorf("scan doc number: %w", err)
		}
		if doc.Nomor != "" {
			out = append(out, doc)
		}
	}
	return out, rows.Err()
}
