package pertamina

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"konkit/internal/auth"
)

// The "Drive Konkit" browser mirrors Konkit's own storage layout per Kab/Kota:
//
//	r:<regency>                                   Kab/Kota
//	r:<regency>/kegiatan[/<activity type>]        Dokumentasi kegiatan
//	r:<regency>/distribusi[/<date>[/s:<slot>]]    Pendistribusian per tanggal and per nomor bagi
//	r:<regency>/ba                                Berita Acara (generated and scanned)
//	r:<regency>/dokumen[/do]                      Dokumen pendukung (do = scan DO/LO/SPP/SJ only)
//
// It is read from the database, so it works the same with local and Drive storage.

var (
	ErrNodeInvalid    = errors.New("pertamina: folder path is invalid")
	ErrTooManyFiles   = errors.New("pertamina: the selection holds too many files")
	ErrSampleRegency  = errors.New("pertamina: choose a Kab/Kota for the sample")
	ErrSampleCount    = errors.New("pertamina: the sample size must be between 1 and 100")
	uuidPattern       = regexp.MustCompile(`^[0-9a-fA-F-]{36}$`)
	maxExpandedFiles  = 3000
	nodeFilesPageSize = 60
)

// KonkitFolder is a subfolder in the Drive Konkit browser.
type KonkitFolder struct {
	Path     string `json:"path"`
	Name     string `json:"name"`
	Count    int    `json:"count"`
	Approved *bool  `json:"approved,omitempty"`
	Hint     string `json:"hint,omitempty"`
}

// KonkitCrumb is one level of the breadcrumb.
type KonkitCrumb struct {
	Path string `json:"path"`
	Name string `json:"name"`
}

// KonkitListing is one folder of the Drive Konkit browser.
type KonkitListing struct {
	Path       string         `json:"path"`
	Breadcrumb []KonkitCrumb  `json:"breadcrumb"`
	Folders    []KonkitFolder `json:"folders"`
	Files      []SourceItem   `json:"files"`
	FileTotal  int            `json:"file_total"`
	Page       int            `json:"page"`
	PageSize   int            `json:"page_size"`
}

// ExpandedFile is a file of a selection with the subfolders it keeps in the destination.
type ExpandedFile struct {
	SubPath []string   `json:"sub_path"`
	Item    SourceItem `json:"item"`
}

// Sample is one randomly chosen nomor bagi with its photos.
type Sample struct {
	Path          string       `json:"path"`
	SlotNumber    int          `json:"slot_number"`
	RecipientName string       `json:"recipient_name"`
	Date          string       `json:"date"`
	FolderName    string       `json:"folder_name"`
	Photos        []SourceItem `json:"photos"`
}

// SampleResult is a random sample of fully approved nomor bagi of one Kab/Kota.
type SampleResult struct {
	Eligible int      `json:"eligible"`
	Samples  []Sample `json:"samples"`
}

var konkitActivityLabels = map[string]string{
	"ceremony_sosialisasi": "Ceremony & Sosialisasi", "pelatihan_teknis": "Pelatihan Teknis", "rakor": "Rakor",
	"training_10": "Training 10%", "training_100": "Training 100%", "unloading_konkit": "Unloading Konkit",
	"unloading_mesin_pompa": "Unloading Mesin Pompa", "unloading_oli": "Unloading Oli", "unloading_selang": "Unloading Selang Hisap & Buang",
	"unloading_tabung_gas": "Unloading Tabung Gas", "kegiatan": "Kegiatan Lainnya", "kunjungan_dinas": "Kunjungan Kantor Dinas",
	"gudang_titik_serah": "Gudang Titik Serah", "perakitan_mesin": "Perakitan Mesin", "pemeriksaan_barang": "Pemeriksaan Barang",
	"kegiatan_distribusi": "Kegiatan Pendistribusian", "closing_kabupaten": "Closing Kabupaten",
}

// doPattern picks the Surat Jalan / DO / LO / SPP scans out of the Dokumen Pendukung names
// ({code}-{NAME}-{date}); doFolderName is the virtual folder holding them.
const (
	doPattern    = `(^|-)(DO|LO|SPP|SJ|SURAT-JALAN)-`
	doFolderName = "Scan DO - SJ"
)

var documentLabels = map[string]string{
	"dp3": "BA DP3", "daily_recap": "Rekap Harian", "closing_titik_serah": "BA Closing Titik Serah", "closing_kabupaten": "BA Closing Kabupaten",
	"pemeriksaan": "BA Pemeriksaan Barang", "gas_elpiji": "BA Gas Elpiji", "gas_elpiji_gabungan": "BA Gas Elpiji (gabungan)",
	"servis_berkala": "BA Servis Berkala", "tkdn": "TKDN", "scan:rakorda": "Pindaian BA Rakorda", "scan:sosialisasi": "Pindaian BA Sosialisasi",
	"scan:training_10": "Pindaian BA Training 10%", "scan:training_100": "Pindaian BA Training 100%",
}

var categoryNames = map[string]string{
	"kegiatan": "Dokumentasi Kegiatan", "distribusi": "Pendistribusian", "ba": "Berita Acara", "dokumen": "Dokumen Pendukung",
}

var indonesianMonths = [...]string{"", "Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"}

func dateFolderName(date string) string {
	parsed, err := time.Parse("2006-01-02", date)
	if err != nil {
		return date
	}
	return fmt.Sprintf("%d %s %d", parsed.Day(), indonesianMonths[parsed.Month()], parsed.Year())
}

// folderSafe keeps a Drive folder name readable and free of path separators.
func folderSafe(name string) string {
	name = strings.NewReplacer("/", "-", `\`, "-").Replace(strings.Join(strings.Fields(name), " "))
	if name == "" {
		return "Tanpa nama"
	}
	return name
}

func slotFolderName(slotNumber int, recipient string) string {
	if strings.TrimSpace(recipient) == "" {
		return fmt.Sprintf("NB %d", slotNumber)
	}
	return folderSafe(fmt.Sprintf("NB %d - %s", slotNumber, recipient))
}

// konkitNode is a parsed browser path.
type konkitNode struct {
	RegencyID string
	Category  string // kegiatan, distribusi, ba, dokumen
	Activity  string // kegiatan: activity type; dokumen: "do" for the DO/SJ scans
	Date      string
	SlotID    string
}

func parseKonkitPath(path string) (konkitNode, error) {
	path = strings.Trim(strings.TrimSpace(path), "/")
	if path == "" {
		return konkitNode{}, nil
	}
	parts := strings.Split(path, "/")
	if !strings.HasPrefix(parts[0], "r:") || !uuidPattern.MatchString(parts[0][2:]) {
		return konkitNode{}, ErrNodeInvalid
	}
	node := konkitNode{RegencyID: parts[0][2:]}
	if len(parts) == 1 {
		return node, nil
	}
	node.Category = parts[1]
	if _, ok := categoryNames[node.Category]; !ok {
		return konkitNode{}, ErrNodeInvalid
	}
	switch node.Category {
	case "kegiatan":
		if len(parts) > 3 {
			return konkitNode{}, ErrNodeInvalid
		}
		if len(parts) == 3 {
			if _, ok := konkitActivityLabels[parts[2]]; !ok {
				return konkitNode{}, ErrNodeInvalid
			}
			node.Activity = parts[2]
		}
	case "distribusi":
		if len(parts) > 4 {
			return konkitNode{}, ErrNodeInvalid
		}
		if len(parts) >= 3 {
			if _, err := time.Parse("2006-01-02", parts[2]); err != nil {
				return konkitNode{}, ErrNodeInvalid
			}
			node.Date = parts[2]
		}
		if len(parts) == 4 {
			if !strings.HasPrefix(parts[3], "s:") || !uuidPattern.MatchString(parts[3][2:]) {
				return konkitNode{}, ErrNodeInvalid
			}
			node.SlotID = parts[3][2:]
		}
	case "dokumen":
		if len(parts) > 3 || (len(parts) == 3 && parts[2] != "do") {
			return konkitNode{}, ErrNodeInvalid
		}
		if len(parts) == 3 {
			node.Activity = "do"
		}
	default:
		if len(parts) > 2 {
			return konkitNode{}, ErrNodeInvalid
		}
	}
	return node, nil
}

// slotDate is the day a nomor bagi belongs to, as in Konkit's Drive folders.
const slotDate = `COALESCE(ds.distribution_date, (ds.distributed_at AT TIME ZONE 'Asia/Jakarta')::date,
	(ds.linked_at AT TIME ZONE 'Asia/Jakarta')::date, (ds.created_at AT TIME ZONE 'Asia/Jakarta')::date)`

// slotPhotos counts accepted and centrally approved photos per nomor bagi of one regency ($1 program, $2 regency).
const slotPhotos = `
	SELECT dcs.distribution_slot_id AS slot_id, count(*) AS photos, count(*) FILTER (WHERE mr.status = 'approved') AS approved
	FROM media_files mf
	JOIN documentation_slots dcs ON dcs.id = mf.documentation_slot_id
	JOIN distribution_slots ids ON ids.id = dcs.distribution_slot_id
	JOIN program_schedules ips ON ips.id = ids.schedule_id
	LEFT JOIN media_reviews mr ON mr.media_id = mf.id
	WHERE mf.status = 'accepted' AND ips.program_id::text = $1 AND ips.regency_id::text = $2
	GROUP BY dcs.distribution_slot_id`

func (r *Repository) zoneRegencyNames(ctx context.Context, target Target, scope auth.RegencyScope) ([]KonkitFolder, map[string]string, error) {
	rows, err := r.pool.Query(ctx, `
		SELECT r.id::text, r.name FROM program_regency_assignments a JOIN regencies r ON r.id = a.regency_id
		WHERE a.program_id::text = $1 AND a.zone_id::text = $2 AND ($3 OR r.id::text = ANY($4))
		ORDER BY r.province_name, r.name
	`, target.ProgramID, target.ZoneID, scope.Unrestricted, scope.RegencyIDs)
	if err != nil {
		return nil, nil, fmt.Errorf("list zone regencies: %w", err)
	}
	defer rows.Close()
	folders := []KonkitFolder{}
	names := map[string]string{}
	for rows.Next() {
		var id, name string
		if err := rows.Scan(&id, &name); err != nil {
			return nil, nil, fmt.Errorf("scan zone regency: %w", err)
		}
		if region, ok := target.Map.Region(name); ok {
			name = region.SheetName
		}
		names[id] = name
		folders = append(folders, KonkitFolder{Path: "r:" + id, Name: name})
	}
	return folders, names, rows.Err()
}

// listKonkitNode lists one folder: subfolders plus one page of files.
func (r *Repository) listKonkitNode(ctx context.Context, target Target, path string, page, pageSize int, scope auth.RegencyScope) (KonkitListing, error) {
	node, err := parseKonkitPath(path)
	if err != nil {
		return KonkitListing{}, err
	}
	if page < 1 {
		page = 1
	}
	regencies, names, err := r.zoneRegencyNames(ctx, target, scope)
	if err != nil {
		return KonkitListing{}, err
	}
	listing := KonkitListing{Path: strings.Trim(path, "/"), Breadcrumb: []KonkitCrumb{{Path: "", Name: target.ZoneName}},
		Folders: []KonkitFolder{}, Files: []SourceItem{}, Page: page, PageSize: pageSize}
	if node.RegencyID == "" {
		listing.Folders = regencies
		return listing, nil
	}
	regencyName, ok := names[node.RegencyID]
	if !ok {
		return KonkitListing{}, ErrNotFound
	}
	base := "r:" + node.RegencyID
	listing.Breadcrumb = append(listing.Breadcrumb, KonkitCrumb{Path: base, Name: regencyName})
	if node.Category != "" {
		listing.Breadcrumb = append(listing.Breadcrumb, KonkitCrumb{Path: base + "/" + node.Category, Name: categoryNames[node.Category]})
	}
	args := []any{target.ProgramID, node.RegencyID}
	offset := (page - 1) * pageSize
	switch {
	case node.Category == "":
		var kegiatan, distribusi, ba, dokumen int
		err := r.pool.QueryRow(ctx, `
			SELECT
				(SELECT count(*) FROM activity_media am WHERE am.regency_id::text = $2 AND am.status = 'active' AND am.media_type IN ('image', 'document')
					AND am.activity_type <> 'dokumen_pendukung' AND (am.program_id IS NULL OR am.program_id::text = $1)),
				(SELECT count(*) FROM (`+slotPhotos+`) m),
				(SELECT count(*) FROM bast_aggregate_documents a WHERE a.program_id::text = $1 AND a.regency_id::text = $2
					AND a.status IN ('active', 'stale') AND COALESCE(a.storage_key, '') <> '')
				+ (SELECT count(*) FROM bast_rakorda_uploads u JOIN program_schedules ps ON ps.id = u.schedule_id
					WHERE ps.program_id::text = $1 AND ps.regency_id::text = $2),
				(SELECT count(*) FROM activity_media am WHERE am.regency_id::text = $2 AND am.status = 'active'
					AND am.activity_type = 'dokumen_pendukung' AND (am.program_id IS NULL OR am.program_id::text = $1))
		`, args...).Scan(&kegiatan, &distribusi, &ba, &dokumen)
		if err != nil {
			return KonkitListing{}, fmt.Errorf("count regency folders: %w", err)
		}
		listing.Folders = []KonkitFolder{
			{Path: base + "/distribusi", Name: categoryNames["distribusi"], Count: distribusi, Hint: "nomor bagi"},
			{Path: base + "/kegiatan", Name: categoryNames["kegiatan"], Count: kegiatan, Hint: "file"},
			{Path: base + "/ba", Name: categoryNames["ba"], Count: ba, Hint: "dokumen"},
			{Path: base + "/dokumen", Name: categoryNames["dokumen"], Count: dokumen, Hint: "file"},
		}
	case node.Category == "kegiatan" && node.Activity == "":
		rows, err := r.pool.Query(ctx, `
			SELECT am.activity_type, count(*)::int FROM activity_media am
			WHERE am.regency_id::text = $2 AND am.status = 'active' AND am.media_type IN ('image', 'document')
				AND am.activity_type <> 'dokumen_pendukung' AND (am.program_id IS NULL OR am.program_id::text = $1)
			GROUP BY am.activity_type ORDER BY am.activity_type
		`, args...)
		if err != nil {
			return KonkitListing{}, fmt.Errorf("list activity folders: %w", err)
		}
		for rows.Next() {
			var activity string
			var count int
			if err := rows.Scan(&activity, &count); err != nil {
				rows.Close()
				return KonkitListing{}, fmt.Errorf("scan activity folder: %w", err)
			}
			if label, ok := konkitActivityLabels[activity]; ok {
				listing.Folders = append(listing.Folders, KonkitFolder{Path: base + "/kegiatan/" + activity, Name: label, Count: count, Hint: "file"})
			}
		}
		rows.Close()
	case node.Category == "kegiatan" || node.Category == "dokumen":
		activity, filter := node.Activity, "true"
		if node.Category == "dokumen" {
			activity = "dokumen_pendukung"
			if node.Activity == "do" {
				filter = "am.display_name ~* '" + doPattern + "'"
				listing.Breadcrumb = append(listing.Breadcrumb, KonkitCrumb{Path: base + "/dokumen/do", Name: doFolderName})
			} else {
				filter = "am.display_name !~* '" + doPattern + "'"
				var count int
				if err := r.pool.QueryRow(ctx, `SELECT count(*) FROM activity_media am WHERE am.regency_id::text = $2 AND am.status = 'active'
					AND am.activity_type = 'dokumen_pendukung' AND am.display_name ~* '`+doPattern+`' AND (am.program_id IS NULL OR am.program_id::text = $1)`,
					target.ProgramID, node.RegencyID).Scan(&count); err != nil {
					return KonkitListing{}, fmt.Errorf("count do scans: %w", err)
				}
				listing.Folders = append(listing.Folders, KonkitFolder{Path: base + "/dokumen/do", Name: doFolderName, Count: count, Hint: "scan"})
			}
		} else {
			listing.Breadcrumb = append(listing.Breadcrumb, KonkitCrumb{Path: base + "/kegiatan/" + activity, Name: konkitActivityLabels[activity]})
		}
		err = r.collectFiles(ctx, &listing, `
			SELECT 'activity_media', am.id::text, am.display_name, am.mime_type, am.byte_size,
				(am.uploaded_at AT TIME ZONE 'Asia/Jakarta')::date::text, am.regency_id::text, am.activity_type, count(*) OVER ()
			FROM activity_media am
			WHERE am.regency_id::text = $2 AND am.status = 'active' AND am.media_type IN ('image', 'document') AND am.activity_type = $3
				AND (am.program_id IS NULL OR am.program_id::text = $1) AND `+filter+`
			ORDER BY am.uploaded_at, am.id LIMIT $4 OFFSET $5`, target.ProgramID, node.RegencyID, activity, pageSize, offset)
	case node.Category == "distribusi" && node.Date == "":
		rows, err := r.pool.Query(ctx, `
			WITH m AS (`+slotPhotos+`)
			SELECT `+slotDate+`::text AS day, count(*)::int, count(*) FILTER (WHERE ds.status = 'completed' AND m.photos > 0 AND m.approved = m.photos)::int
			FROM distribution_slots ds JOIN m ON m.slot_id = ds.id
			GROUP BY day ORDER BY day DESC
		`, args...)
		if err != nil {
			return KonkitListing{}, fmt.Errorf("list distribution dates: %w", err)
		}
		for rows.Next() {
			var day string
			var count, approved int
			if err := rows.Scan(&day, &count, &approved); err != nil {
				rows.Close()
				return KonkitListing{}, fmt.Errorf("scan distribution date: %w", err)
			}
			listing.Folders = append(listing.Folders, KonkitFolder{
				Path: base + "/distribusi/" + day, Name: dateFolderName(day), Count: count,
				Hint: fmt.Sprintf("nomor bagi, %d ACC penuh", approved),
			})
		}
		rows.Close()
	case node.Category == "distribusi" && node.SlotID == "":
		listing.Breadcrumb = append(listing.Breadcrumb, KonkitCrumb{Path: base + "/distribusi/" + node.Date, Name: dateFolderName(node.Date)})
		rows, err := r.pool.Query(ctx, `
			WITH m AS (`+slotPhotos+`)
			SELECT ds.id::text, ds.slot_number, COALESCE(p.full_name, ''), m.photos::int, (ds.status = 'completed' AND m.photos > 0 AND m.approved = m.photos)
			FROM distribution_slots ds JOIN m ON m.slot_id = ds.id LEFT JOIN people p ON p.id = ds.recipient_person_id
			WHERE `+slotDate+` = $3::date
			ORDER BY ds.slot_number
		`, target.ProgramID, node.RegencyID, node.Date)
		if err != nil {
			return KonkitListing{}, fmt.Errorf("list nomor bagi: %w", err)
		}
		for rows.Next() {
			var id, recipient string
			var number, photos int
			var approved bool
			if err := rows.Scan(&id, &number, &recipient, &photos, &approved); err != nil {
				rows.Close()
				return KonkitListing{}, fmt.Errorf("scan nomor bagi: %w", err)
			}
			flag := approved
			listing.Folders = append(listing.Folders, KonkitFolder{
				Path: base + "/distribusi/" + node.Date + "/s:" + id, Name: slotFolderName(number, recipient), Count: photos, Approved: &flag, Hint: "foto",
			})
		}
		rows.Close()
	case node.Category == "distribusi":
		listing.Breadcrumb = append(listing.Breadcrumb, KonkitCrumb{Path: base + "/distribusi/" + node.Date, Name: dateFolderName(node.Date)})
		var number int
		var recipient string
		if err := r.pool.QueryRow(ctx, `
			SELECT ds.slot_number, COALESCE(p.full_name, '') FROM distribution_slots ds
			JOIN program_schedules ps ON ps.id = ds.schedule_id LEFT JOIN people p ON p.id = ds.recipient_person_id
			WHERE ds.id::text = $1 AND ps.program_id::text = $2 AND ps.regency_id::text = $3
		`, node.SlotID, target.ProgramID, node.RegencyID).Scan(&number, &recipient); err != nil {
			return KonkitListing{}, ErrNotFound
		}
		listing.Breadcrumb = append(listing.Breadcrumb, KonkitCrumb{Path: listing.Path, Name: slotFolderName(number, recipient)})
		err = r.collectFiles(ctx, &listing, `
			SELECT 'media_file', mf.id::text, mf.original_filename, mf.mime_type, mf.byte_size, `+slotDate+`::text, ps.regency_id::text,
				dcs.label_snapshot, count(*) OVER ()
			FROM media_files mf
			JOIN documentation_slots dcs ON dcs.id = mf.documentation_slot_id
			JOIN distribution_slots ds ON ds.id = dcs.distribution_slot_id
			JOIN program_schedules ps ON ps.id = ds.schedule_id
			WHERE mf.status = 'accepted' AND ds.id::text = $3 AND ps.program_id::text = $1 AND ps.regency_id::text = $2
			ORDER BY dcs.sort_order, mf.uploaded_at LIMIT $4 OFFSET $5`, target.ProgramID, node.RegencyID, node.SlotID, pageSize, offset)
	case node.Category == "ba":
		err = r.collectFiles(ctx, &listing, `
			SELECT source_type, id, name, mime_type, byte_size, day, regency_id, label, count(*) OVER ()
			FROM (
				SELECT 'aggregate_document' AS source_type, a.id::text AS id, a.filename AS name, 'application/pdf' AS mime_type,
					0::bigint AS byte_size, a.document_date::text AS day, a.regency_id::text AS regency_id,
					split_part(a.document_type, ':', 1) AS label
				FROM bast_aggregate_documents a
				WHERE a.program_id::text = $1 AND a.regency_id::text = $2 AND a.status IN ('active', 'stale') AND COALESCE(a.storage_key, '') <> ''
				UNION ALL
				SELECT 'rakorda_upload', u.id::text, u.original_name, u.mime_type, u.byte_size, u.event_date::text, ps.regency_id::text,
					'scan:' || u.document_kind
				FROM bast_rakorda_uploads u JOIN program_schedules ps ON ps.id = u.schedule_id
				WHERE ps.program_id::text = $1 AND ps.regency_id::text = $2
			) docs
			ORDER BY day, label LIMIT $3 OFFSET $4`, target.ProgramID, node.RegencyID, pageSize, offset)
	}
	if err != nil {
		return KonkitListing{}, err
	}
	return listing, nil
}

// collectFiles runs a file query (8 item columns + a window total) into the listing.
func (r *Repository) collectFiles(ctx context.Context, listing *KonkitListing, query string, args ...any) error {
	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return fmt.Errorf("list folder files: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var item SourceItem
		if err := rows.Scan(&item.SourceType, &item.SourceID, &item.Name, &item.MimeType, &item.ByteSize, &item.Date, &item.RegencyID, &item.Label, &listing.FileTotal); err != nil {
			return fmt.Errorf("scan folder file: %w", err)
		}
		if label, ok := documentLabels[item.Label]; ok {
			item.Label = label
		}
		if item.SourceType == SourceActivity {
			if label, ok := konkitActivityLabels[item.Label]; ok {
				item.Label = label
			} else if item.Label == "dokumen_pendukung" {
				item.Label = categoryNames["dokumen"]
			}
			item.Name = withExtension(item.Name, item.MimeType)
		}
		item.ContentURL = sourceContentURL(item.SourceType, item.SourceID)
		listing.Files = append(listing.Files, item)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	rows.Close()
	return r.attachExtracts(ctx, listing.Files)
}

// expandKonkitNode lists every file under a folder, with the subfolders to recreate.
// The folder itself becomes the first subfolder in the destination.
func (r *Repository) expandKonkitNode(ctx context.Context, target Target, path string, prefix []string, out *[]ExpandedFile, scope auth.RegencyScope) error {
	listing, err := r.listKonkitNode(ctx, target, path, 1, maxExpandedFiles+1, scope)
	if err != nil {
		return err
	}
	if listing.Path == "" {
		return ErrNodeInvalid // the whole zone at once is too much
	}
	name := listing.Breadcrumb[len(listing.Breadcrumb)-1].Name
	here := append(append([]string{}, prefix...), folderSafe(name))
	for _, file := range listing.Files {
		*out = append(*out, ExpandedFile{SubPath: here, Item: file})
		if len(*out) > maxExpandedFiles {
			return ErrTooManyFiles
		}
	}
	for _, folder := range listing.Folders {
		if folder.Count == 0 {
			continue
		}
		if err := r.expandKonkitNode(ctx, target, folder.Path, here, out, scope); err != nil {
			return err
		}
	}
	return nil
}

// sampleSlots draws count random nomor bagi of one regency that are completed
// and whose every photo was approved by the central team. The seed keeps a
// draw stable between the preview and the copy.
func (r *Repository) sampleSlots(ctx context.Context, target Target, regencyID string, count int, seed string) (SampleResult, error) {
	result := SampleResult{Samples: []Sample{}}
	rows, err := r.pool.Query(ctx, `
		WITH m AS (`+slotPhotos+`),
		eligible AS (
			SELECT ds.id, ds.slot_number, COALESCE(p.full_name, '') AS recipient, `+slotDate+`::text AS day
			FROM distribution_slots ds JOIN m ON m.slot_id = ds.id LEFT JOIN people p ON p.id = ds.recipient_person_id
			WHERE ds.status = 'completed' AND m.photos > 0 AND m.approved = m.photos)
		SELECT id::text, slot_number, recipient, day, (SELECT count(*) FROM eligible)::int
		FROM eligible ORDER BY md5(id::text || $3) LIMIT $4
	`, target.ProgramID, regencyID, seed, count)
	if err != nil {
		return SampleResult{}, fmt.Errorf("draw sample: %w", err)
	}
	for rows.Next() {
		var sample Sample
		var slotID string
		if err := rows.Scan(&slotID, &sample.SlotNumber, &sample.RecipientName, &sample.Date, &result.Eligible); err != nil {
			rows.Close()
			return SampleResult{}, fmt.Errorf("scan sample: %w", err)
		}
		sample.Path = "r:" + regencyID + "/distribusi/" + sample.Date + "/s:" + slotID
		sample.FolderName = slotFolderName(sample.SlotNumber, sample.RecipientName)
		result.Samples = append(result.Samples, sample)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return SampleResult{}, err
	}
	if len(result.Samples) == 0 {
		// No row carries the pool size when nothing is eligible.
		result.Eligible = 0
	}
	return result, nil
}

// RecommendedFolder is a Konkit folder suggested for one Link Foto field.
type RecommendedFolder struct {
	Field string `json:"field"`
	Path  string `json:"path"`
	Name  string `json:"name"`
	Count int    `json:"count"`
}

// recommendedPaths maps each report field to the Konkit folders that hold its evidence.
func recommendedPaths(reportType ReportType, regencyID string) map[string][]string {
	base := "r:" + regencyID
	switch reportType {
	case ReportPengiriman:
		unloading := []string{}
		for _, activity := range []string{"unloading_konkit", "unloading_mesin_pompa", "unloading_oli", "unloading_selang", "unloading_tabung_gas"} {
			unloading = append(unloading, base+"/kegiatan/"+activity)
		}
		return map[string][]string{"photo_1": {base + "/dokumen/do"}, "photo_2": unloading}
	case ReportSosialisasi:
		return map[string][]string{"photo_1": {base + "/kegiatan/ceremony_sosialisasi"}}
	case ReportPendistribusian:
		return map[string][]string{} // filled per row from its handover days, see recommendedFolders
	}
	return map[string][]string{}
}

// recommendedFolders lists the suggested folders of a row that hold files.
func (r *Repository) recommendedFolders(ctx context.Context, target Target, row ReportRow, scope auth.RegencyScope) ([]RecommendedFolder, error) {
	out := []RecommendedFolder{}
	paths := recommendedPaths(row.ReportType, row.RegencyID)
	if row.ReportType == ReportPendistribusian {
		// Foto Penyerahan: the Pendistribusian folders of the row's handover days
		// (every day of its titik serah when the row came from the distribution).
		days, err := r.handoverDays(ctx, row)
		if err != nil {
			return nil, err
		}
		for _, day := range days {
			paths["photo_2"] = append(paths["photo_2"], "r:"+row.RegencyID+"/distribusi/"+day)
		}
	}
	for _, field := range []string{"photo_1", "photo_2"} {
		for _, path := range paths[field] {
			listing, err := r.listKonkitNode(ctx, target, path, 1, 1, scope)
			if err != nil {
				return nil, err
			}
			count := listing.FileTotal
			for _, folder := range listing.Folders {
				count += folder.Count
			}
			if count == 0 {
				continue
			}
			name := listing.Breadcrumb[len(listing.Breadcrumb)-1].Name
			if strings.Contains(path, "/distribusi/") {
				name = "Pendistribusian " + name
			}
			out = append(out, RecommendedFolder{Field: field, Path: listing.Path, Name: name, Count: count})
		}
	}
	return out, nil
}

// handoverDays are the distribution days of a Pendistribusian row: every day
// its titik serah handed out packages (rows from the distribution data), else the row's own date.
func (r *Repository) handoverDays(ctx context.Context, row ReportRow) ([]string, error) {
	parts := strings.Split(row.SourceRef, ":")
	if len(parts) == 3 && parts[0] == "titik_serah" {
		rows, err := r.pool.Query(ctx, `
			SELECT DISTINCT `+slotDate+`::text AS day FROM distribution_slots ds
			WHERE ds.schedule_id::text = $1 AND ds.status = 'completed'
				AND (($2 = 'none' AND ds.handover_location_id IS NULL) OR ds.handover_location_id::text = $2)
			ORDER BY day`, parts[1], parts[2])
		if err != nil {
			return nil, fmt.Errorf("list handover days: %w", err)
		}
		defer rows.Close()
		days := []string{}
		for rows.Next() {
			var day string
			if err := rows.Scan(&day); err != nil {
				return nil, fmt.Errorf("scan handover day: %w", err)
			}
			days = append(days, day)
		}
		if err := rows.Err(); err != nil || len(days) > 0 {
			return days, err
		}
	}
	return []string{row.EventDate}, nil
}
