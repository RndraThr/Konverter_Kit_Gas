package pertamina

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"path/filepath"
	"strings"
	"time"
	"unicode"

	"konkit/internal/auth"
	"konkit/internal/media"
)

// Service is the Laporan Pertamina feature: workbook targets, report rows,
// photos, the Drive browser and the background sync/copy jobs.
type Service struct {
	repo       *Repository
	connection *ConnectionService
	storage    media.Storage
	now        func() time.Time
	wake       chan struct{}
}

func NewService(repository *Repository, connection *ConnectionService, storage media.Storage) *Service {
	return &Service{
		repo: repository, connection: connection, storage: storage, now: time.Now,
		wake: make(chan struct{}, 1),
	}
}

var photoLabels = map[ReportType][2]string{
	ReportPengiriman:      {"Surat Jalan", "Bongkar Muat"},
	ReportSosialisasi:     {"Surat Kegiatan", "Absensi"},
	ReportPendistribusian: {"BAST", "Penyerahan"},
}

func validReportType(reportType ReportType) bool {
	_, ok := layouts[reportType]
	return ok
}

// ---------- targets ----------

// Zones lists the programme zones with their linked workbook, if any.
func (s *Service) Zones(ctx context.Context) ([]Zone, error) {
	zones, err := s.repo.listZones(ctx)
	if err != nil {
		return nil, err
	}
	targets, err := s.repo.listTargets(ctx)
	if err != nil {
		return nil, err
	}
	byZone := map[string]Target{}
	for _, target := range targets {
		byZone[target.ZoneID] = target
	}
	for i := range zones {
		if target, ok := byZone[zones[i].ZoneID]; ok {
			target.Map = WorkbookMap{}
			zones[i].Target = &target
		}
	}
	return zones, nil
}

// Target returns a workbook target with the Kab/Kota matching.
func (s *Service) Target(ctx context.Context, id string) (Target, error) {
	target, err := s.repo.getTarget(ctx, id)
	if err != nil {
		return Target{}, err
	}
	regions, err := s.repo.zoneRegencies(ctx, target.ProgramID, target.ZoneID)
	if err != nil {
		return Target{}, err
	}
	for i := range regions {
		regions[i].FolderIDs = map[ReportType]string{}
		if sheet, ok := target.Map.Region(regions[i].RegencyName); ok {
			regions[i].SheetName, regions[i].SheetTarget, regions[i].FolderIDs = sheet.SheetName, sheet.Target, sheet.FolderIDs
		}
	}
	target.Regions = regions
	return target, nil
}

// SaveTarget links a spreadsheet to a zone and verifies it when Google is connected.
func (s *Service) SaveTarget(ctx context.Context, actor auth.Principal, meta auth.ClientMeta, zoneID, spreadsheet, reporter string) (Target, error) {
	spreadsheetID := ParseSpreadsheetID(spreadsheet)
	if spreadsheetID == "" {
		return Target{}, ErrSpreadsheetInvalid
	}
	reporter = strings.TrimSpace(reporter)
	if len([]rune(reporter)) > 120 {
		return Target{}, ErrTextTooLong
	}
	id, err := s.repo.saveTarget(ctx, actor, meta, strings.TrimSpace(zoneID), spreadsheetID, reporter)
	if err != nil {
		return Target{}, err
	}
	if connected, err := s.connection.connected(ctx, strings.TrimSpace(zoneID)); err == nil && connected {
		if _, err := s.VerifyTarget(ctx, id); err != nil {
			log.Printf("pertamina: verify after save: %v", err)
		}
	}
	return s.Target(ctx, id)
}

// VerifyTarget reads the workbook's tabs, Master_KabKota and Folder_Dokumentasi.
func (s *Service) VerifyTarget(ctx context.Context, id string) (Target, error) {
	target, err := s.repo.getTarget(ctx, id)
	if err != nil {
		return Target{}, err
	}
	clients, err := s.connection.clients(ctx, target.ZoneID)
	if err != nil {
		return Target{}, err
	}
	verified, err := verifyWorkbook(ctx, realSheets{service: clients.Sheets}, target.SpreadsheetID)
	if err != nil {
		err = s.connection.noteGoogleError(ctx, target.ZoneID, err)
		_ = s.repo.saveVerification(context.WithoutCancel(ctx), id, "", nil, FriendlyError(err))
		return Target{}, err
	}
	if err := s.repo.saveVerification(ctx, id, verified.Title, &verified.Map, ""); err != nil {
		return Target{}, err
	}
	return s.Target(ctx, id)
}

// ---------- rows ----------

func rowProblems(target Target, row ReportRow) []string {
	problems := []string{}
	if _, ok := target.Map.Region(row.RegencyName); !ok {
		problems = append(problems, "Kab/Kota tidak ada di Master_KabKota workbook")
	}
	switch row.ReportType {
	case ReportPengiriman:
		if strings.TrimSpace(row.DocumentNumber) == "" {
			problems = append(problems, "No. Surat Jalan / DO belum diisi")
		}
	case ReportPendistribusian:
		if strings.TrimSpace(row.DocumentNumber) == "" {
			problems = append(problems, "Nomor BAST belum diisi")
		}
	}
	if row.Quantity == nil {
		if row.ReportType == ReportSosialisasi {
			problems = append(problems, "Jumlah peserta belum diisi")
		} else {
			problems = append(problems, "Jumlah paket belum diisi")
		}
	}
	labels := photoLabels[row.ReportType]
	has := map[string]bool{}
	for _, photo := range row.Photos {
		has[photo.Field] = true
	}
	if !has["photo_1"] {
		problems = append(problems, "Foto "+labels[0]+" belum dipilih")
	}
	if !has["photo_2"] {
		problems = append(problems, "Foto "+labels[1]+" belum dipilih")
	}
	if strings.TrimSpace(row.ReporterName) == "" {
		problems = append(problems, "Nama pelapor belum diisi")
	}
	return problems
}

func decorateRow(target Target, row ReportRow) ReportRow {
	row.Problems = rowProblems(target, row)
	if region, ok := target.Map.Region(row.RegencyName); ok {
		row.SheetName = region.SheetName
	}
	_, placeable := target.Map.Region(row.RegencyName)
	switch {
	case !placeable:
		row.State = StateIncomplete
	case row.Status == "error":
		row.State = StateError
	case row.SyncedAt != nil && !row.UpdatedAt.After(*row.SyncedAt):
		row.State = StateSynced
	default:
		row.State = StatePending
	}
	return row
}

// Rows lists the report rows of one sheet.
func (s *Service) Rows(ctx context.Context, targetID string, reportType ReportType, scope auth.RegencyScope) ([]ReportRow, error) {
	if reportType != "" && !validReportType(reportType) {
		return nil, ErrReportTypeInvalid
	}
	target, err := s.repo.getTarget(ctx, targetID)
	if err != nil {
		return nil, err
	}
	rows, err := s.repo.listRows(ctx, targetID, reportType, scope)
	if err != nil {
		return nil, err
	}
	finished, err := s.repo.finishedRegencies(ctx, target)
	if err != nil {
		return nil, err
	}
	for i := range rows {
		rows[i] = decorateRow(target, rows[i])
		rows[i].DistributionDone = finished[rows[i].RegencyID]
	}
	return rows, nil
}

func (s *Service) row(ctx context.Context, id string, scope auth.RegencyScope) (Target, ReportRow, error) {
	row, err := s.repo.getRow(ctx, id, scope)
	if err != nil {
		return Target{}, ReportRow{}, err
	}
	target, err := s.repo.getTarget(ctx, row.TargetID)
	if err != nil {
		return Target{}, ReportRow{}, err
	}
	return target, decorateRow(target, row), nil
}

var (
	minEventDate = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	maxEventDate = time.Date(2027, 12, 31, 0, 0, 0, 0, time.UTC)
)

func (s *Service) validateRow(ctx context.Context, target Target, input *RowInput, scope auth.RegencyScope, exceptID string) error {
	if !validReportType(input.ReportType) {
		return ErrReportTypeInvalid
	}
	input.RegencyID = strings.TrimSpace(input.RegencyID)
	if !scope.Unrestricted && !contains(scope.RegencyIDs, input.RegencyID) {
		return ErrRegencyNotInZone
	}
	inZone, err := s.repo.regencyInZone(ctx, target, input.RegencyID)
	if err != nil {
		return err
	}
	if !inZone {
		return ErrRegencyNotInZone
	}
	date, err := time.Parse("2006-01-02", strings.TrimSpace(input.EventDate))
	if err != nil || date.Before(minEventDate) || date.After(maxEventDate) {
		return ErrDateOutOfRange
	}
	input.EventDate = date.Format("2006-01-02")
	if input.Quantity != nil && (*input.Quantity < 1 || *input.Quantity > 100000) {
		return ErrQuantityOutOfRange
	}
	input.DocumentNumber = strings.Join(strings.Fields(input.DocumentNumber), " ")
	input.Note = strings.TrimSpace(input.Note)
	input.ReporterName = strings.Join(strings.Fields(input.ReporterName), " ")
	if input.ReportType == ReportSosialisasi {
		input.DocumentNumber = ""
	}
	if len([]rune(input.DocumentNumber)) > 300 || len([]rune(input.Note)) > 500 || len([]rune(input.ReporterName)) > 120 {
		return ErrTextTooLong
	}
	if input.ReporterName == "" {
		leader, err := s.repo.regencyLeader(ctx, target.ProgramID, input.RegencyID)
		if err != nil {
			return err
		}
		input.ReporterName = leader
	}
	if input.ReporterName == "" {
		input.ReporterName = target.DefaultReporterName
	}
	// One BA Closing Titik Serah covers every handover day of its titik serah, so
	// Pendistribusian rows (one per day) share the BAST number on purpose.
	if input.DocumentNumber != "" && input.ReportType != ReportPendistribusian {
		taken, err := s.repo.documentNumberTaken(ctx, target.ID, input.ReportType, input.RegencyID, input.DocumentNumber, exceptID)
		if err != nil {
			return err
		}
		if taken {
			return ErrDocumentNumberTaken
		}
	}
	return nil
}

// CreateRow adds a manual row.
func (s *Service) CreateRow(ctx context.Context, actor auth.Principal, targetID string, input RowInput, scope auth.RegencyScope) (ReportRow, error) {
	target, err := s.repo.getTarget(ctx, targetID)
	if err != nil {
		return ReportRow{}, err
	}
	if err := s.validateRow(ctx, target, &input, scope, ""); err != nil {
		return ReportRow{}, err
	}
	id, err := s.repo.insertRow(ctx, actor, targetID, input, "")
	if err != nil {
		return ReportRow{}, err
	}
	_, row, err := s.row(ctx, id, scope)
	return row, err
}

// UpdateRow edits a row; the report type never changes.
func (s *Service) UpdateRow(ctx context.Context, actor auth.Principal, id string, input RowInput, scope auth.RegencyScope) (ReportRow, error) {
	target, current, err := s.row(ctx, id, scope)
	if err != nil {
		return ReportRow{}, err
	}
	input.ReportType = current.ReportType
	if err := s.validateRow(ctx, target, &input, scope, id); err != nil {
		return ReportRow{}, err
	}
	if err := s.repo.updateRow(ctx, actor, id, input); err != nil {
		return ReportRow{}, err
	}
	_, row, err := s.row(ctx, id, scope)
	return row, err
}

// DeleteRow removes a row. A row already written to the sheet is cleared
// there first (only its white cells), unless keepSheet is set.
func (s *Service) DeleteRow(ctx context.Context, actor auth.Principal, meta auth.ClientMeta, id string, keepSheet bool, scope auth.RegencyScope) error {
	target, row, err := s.row(ctx, id, scope)
	if err != nil {
		return err
	}
	if row.SheetRow != nil && !keepSheet {
		if err := s.clearSheetRow(ctx, target, row); err != nil && !errors.Is(err, ErrRowNotFoundInSheet) {
			return err
		}
	}
	keys, err := s.repo.deleteRow(ctx, actor, meta, row)
	if err != nil {
		return err
	}
	s.deleteStored(keys)
	return nil
}

func (s *Service) deleteStored(keys []string) {
	for _, key := range keys {
		if err := s.storage.Delete(context.Background(), key); err != nil {
			log.Printf("pertamina: delete uploaded file %s: %v", key, err)
		}
	}
}

func (s *Service) clearSheetRow(ctx context.Context, target Target, row ReportRow) error {
	clients, err := s.connection.clients(ctx, target.ZoneID)
	if err != nil {
		return err
	}
	api := realSheets{service: clients.Sheets}
	_, tabs, err := api.tabs(ctx, target.SpreadsheetID)
	if err != nil {
		return s.connection.noteGoogleError(ctx, target.ZoneID, err)
	}
	layout := layouts[row.ReportType]
	values, err := api.readValues(ctx, target.SpreadsheetID, dataRange(layout), false)
	if err != nil {
		return s.connection.noteGoogleError(ctx, target.ZoneID, err)
	}
	input, err := placementFor(target, row)
	if err != nil {
		return err
	}
	sheetRow, found := locateExisting(layout, parseSheetRows(layout, values), input)
	if !found {
		return ErrRowNotFoundInSheet
	}
	return s.connection.noteGoogleError(ctx, target.ZoneID, api.batchUpdate(ctx, target.SpreadsheetID, buildClearRequests(tabs[layout.Title], layout, sheetRow)))
}

func dataRange(layout sheetLayout) string {
	return fmt.Sprintf("%s!A%d:%s%d", layout.Title, firstDataRow, layout.blockEndColumn(), lastDataRow)
}

func placementFor(target Target, row ReportRow) (placementInput, error) {
	region, ok := target.Map.Region(row.RegencyName)
	if !ok {
		return placementInput{}, ErrRegencyNotInZone
	}
	date, err := time.Parse("2006-01-02", row.EventDate)
	if err != nil {
		return placementInput{}, ErrDateOutOfRange
	}
	input := placementInput{ID: row.ID, RegionKey: region.Key, Document: row.DocumentNumber, DateSerial: DateSerial(date)}
	if row.SheetRow != nil {
		input.LastRow = *row.SheetRow
	}
	return input, nil
}

// ---------- photos ----------

func validPhotoField(field string) bool { return field == "photo_1" || field == "photo_2" }

// SetRowPhotos replaces the files of one Link Foto field.
func (s *Service) SetRowPhotos(ctx context.Context, actor auth.Principal, id, field string, refs []PhotoRef, scope auth.RegencyScope) (ReportRow, error) {
	if !validPhotoField(field) {
		return ReportRow{}, ErrPhotoFieldInvalid
	}
	if len(refs) > maxPhotosPerField {
		return ReportRow{}, ErrTooManyPhotos
	}
	target, row, err := s.row(ctx, id, scope)
	if err != nil {
		return ReportRow{}, err
	}
	uploads := map[string]RowPhoto{}
	for _, photo := range row.Photos {
		if photo.SourceType == SourceUpload && photo.Field == field {
			uploads[photo.SourceID] = photo
		}
	}
	photos := []RowPhoto{}
	seen := map[string]bool{}
	for _, ref := range refs {
		key := ref.SourceType + "/" + ref.SourceID
		if seen[key] {
			continue
		}
		seen[key] = true
		if ref.SourceType == SourceUpload {
			upload, ok := uploads[ref.SourceID]
			if !ok {
				return ReportRow{}, ErrSourceInvalid
			}
			photos = append(photos, upload)
			continue
		}
		if ref.SourceType == SourceDrive {
			item, err := s.driveItemInRoot(ctx, target, ref.SourceID)
			if err != nil {
				return ReportRow{}, err
			}
			mime := item.MimeType
			if item.IsFolder {
				mime = "inode/directory"
			}
			photos = append(photos, RowPhoto{Field: field, SourceType: SourceDrive, SourceID: item.ID, StorageKey: itemLink(item), Filename: item.Name, MimeType: mime, ByteSize: item.Size})
			continue
		}
		if ref.SourceType == SourceFolder {
			folder, err := s.folderPhoto(ctx, target, row, field, ref.SourceID, scope)
			if err != nil {
				return ReportRow{}, err
			}
			photos = append(photos, folder)
			continue
		}
		source, err := s.repo.resolveSource(ctx, target, ref, scope)
		if err != nil {
			return ReportRow{}, err
		}
		if source.RegencyID != row.RegencyID {
			return ReportRow{}, ErrSourceInvalid
		}
		photos = append(photos, RowPhoto{
			Field: field, SourceType: ref.SourceType, SourceID: ref.SourceID, StorageKey: source.StorageKey,
			Filename: source.Name, MimeType: source.MimeType, ByteSize: source.ByteSize,
		})
	}
	removed, err := s.repo.replacePhotos(ctx, actor, id, field, photos)
	if err != nil {
		return ReportRow{}, err
	}
	s.deleteStored(removed)
	_, updated, err := s.row(ctx, id, scope)
	return updated, err
}

// folderPhoto checks a Konkit folder chosen for a Link Foto field: it must be
// a folder of the row's own Kab/Kota.
func (s *Service) folderPhoto(ctx context.Context, target Target, row ReportRow, field, path string, scope auth.RegencyScope) (RowPhoto, error) {
	node, err := parseKonkitPath(path)
	if err != nil || node.RegencyID != row.RegencyID || node.Category == "" {
		return RowPhoto{}, ErrSourceInvalid
	}
	listing, err := s.repo.listKonkitNode(ctx, target, path, 1, 1, scope)
	if err != nil {
		return RowPhoto{}, err
	}
	count := listing.FileTotal
	for _, folder := range listing.Folders {
		count += folder.Count
	}
	return RowPhoto{
		Field: field, SourceType: SourceFolder, SourceID: listing.Path, StorageKey: "",
		Filename: listing.Breadcrumb[len(listing.Breadcrumb)-1].Name, MimeType: "inode/directory", ByteSize: int64(count),
	}, nil
}

var allowedUploadTypes = map[string]string{"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "application/pdf": ".pdf"}

func sanitizeFilename(name, extension string) string {
	base := strings.TrimSuffix(filepath.Base(strings.ReplaceAll(name, `\`, "/")), filepath.Ext(name))
	var b strings.Builder
	for _, r := range base {
		switch {
		case unicode.IsLetter(r) || unicode.IsDigit(r) || r == '-' || r == '_' || r == '.' || r == ' ':
			b.WriteRune(r)
		default:
			b.WriteRune('_')
		}
	}
	clean := strings.Join(strings.Fields(b.String()), " ")
	if clean == "" || clean == "." {
		clean = "berkas"
	}
	if len(clean) > 100 {
		clean = clean[:100]
	}
	return clean + extension
}

func newKey() (string, error) {
	raw := make([]byte, 16)
	if _, err := rand.Read(raw); err != nil {
		return "", fmt.Errorf("generate storage key: %w", err)
	}
	return "pertamina-" + hex.EncodeToString(raw), nil
}

// UploadRowPhoto stores a new file (e.g. a scanned Surat Jalan) for one field.
func (s *Service) UploadRowPhoto(ctx context.Context, actor auth.Principal, id, field, filename string, data []byte, scope auth.RegencyScope) (ReportRow, error) {
	if !validPhotoField(field) {
		return ReportRow{}, ErrPhotoFieldInvalid
	}
	if len(data) == 0 || len(data) > maxUploadBytes {
		return ReportRow{}, ErrUploadInvalid
	}
	mimeType := http.DetectContentType(data)
	extension, ok := allowedUploadTypes[mimeType]
	if !ok {
		return ReportRow{}, ErrUploadInvalid
	}
	target, row, err := s.row(ctx, id, scope)
	if err != nil {
		return ReportRow{}, err
	}
	count := 0
	for _, photo := range row.Photos {
		if photo.Field == field {
			count++
		}
	}
	if count >= maxPhotosPerField {
		return ReportRow{}, ErrTooManyPhotos
	}
	folderPath, err := media.BuildFolderPath(media.FolderPathInput{
		ProgramType: target.ProgramType, ZoneName: target.ZoneName, RegencyName: row.RegencyName,
		Category: media.FolderSupporting, Child: "LAPORAN PERTAMINA",
	})
	if err != nil {
		return ReportRow{}, err
	}
	key, err := newKey()
	if err != nil {
		return ReportRow{}, err
	}
	name := sanitizeFilename(filename, extension)
	storageKey, size, _, err := media.PutNamed(ctx, s.storage, key, name, folderPath, bytes.NewReader(data))
	if err != nil {
		return ReportRow{}, fmt.Errorf("store upload: %w", err)
	}
	photos := []RowPhoto{}
	for _, photo := range row.Photos {
		if photo.Field == field {
			photos = append(photos, photo)
		}
	}
	photos = append(photos, RowPhoto{
		Field: field, SourceType: SourceUpload, SourceID: key, StorageKey: storageKey, Filename: name, MimeType: mimeType, ByteSize: size,
	})
	if _, err := s.repo.replacePhotos(ctx, actor, id, field, photos); err != nil {
		_ = s.storage.Delete(context.Background(), storageKey)
		return ReportRow{}, err
	}
	_, updated, err := s.row(ctx, id, scope)
	return updated, err
}

// ---------- suggestions ----------

// Suggestions lists the rows Konkit can prefill for one sheet.
func (s *Service) Suggestions(ctx context.Context, targetID string, reportType ReportType) ([]Suggestion, error) {
	if !validReportType(reportType) {
		return nil, ErrReportTypeInvalid
	}
	target, err := s.repo.getTarget(ctx, targetID)
	if err != nil {
		return nil, err
	}
	suggestions, err := s.repo.suggestRows(ctx, target, reportType)
	if err != nil {
		return nil, err
	}
	existing, err := s.repo.rowIDsBySource(ctx, targetID, reportType)
	if err != nil {
		return nil, err
	}
	for i, suggestion := range suggestions {
		if row, ok := existing[suggestion.Key]; ok {
			suggestions[i].ExistingRowID = row.ID
			suggestions[i].Differs = row.EventDate != suggestion.EventDate ||
				(suggestion.DocumentNumber != "" && documentKey(row.DocumentNumber) != documentKey(suggestion.DocumentNumber)) ||
				(suggestion.Quantity != nil && (row.Quantity == nil || *row.Quantity != *suggestion.Quantity))
		}
	}
	return suggestions, nil
}

// ImportSuggestions creates rows from suggestions, or refreshes rows created
// from them earlier (date, number and quantity; typed fields stay).
func (s *Service) ImportSuggestions(ctx context.Context, actor auth.Principal, targetID string, reportType ReportType, keys []string, scope auth.RegencyScope) (int, error) {
	suggestions, err := s.Suggestions(ctx, targetID, reportType)
	if err != nil {
		return 0, err
	}
	target, err := s.repo.getTarget(ctx, targetID)
	if err != nil {
		return 0, err
	}
	wanted := map[string]bool{}
	for _, key := range keys {
		wanted[key] = true
	}
	count := 0
	for _, suggestion := range suggestions {
		if !wanted[suggestion.Key] {
			continue
		}
		if !scope.Unrestricted && !contains(scope.RegencyIDs, suggestion.RegencyID) {
			continue
		}
		rowID := suggestion.ExistingRowID
		if rowID == "" {
			input := RowInput{
				ReportType: reportType, RegencyID: suggestion.RegencyID, EventDate: suggestion.EventDate,
				DocumentNumber: suggestion.DocumentNumber, Quantity: suggestion.Quantity, Note: suggestion.Note,
			}
			if err := s.validateRow(ctx, target, &input, scope, ""); err != nil {
				if errors.Is(err, ErrDocumentNumberTaken) || errors.Is(err, ErrDateOutOfRange) {
					continue
				}
				return count, err
			}
			if rowID, err = s.repo.insertRow(ctx, actor, targetID, input, suggestion.Key); err != nil {
				return count, err
			}
		} else if suggestion.Differs {
			_, current, err := s.row(ctx, rowID, scope)
			if err != nil {
				return count, err
			}
			input := RowInput{
				ReportType: reportType, RegencyID: current.RegencyID, EventDate: suggestion.EventDate,
				DocumentNumber: current.DocumentNumber, Quantity: current.Quantity, Note: current.Note, ReporterName: current.ReporterName,
			}
			if suggestion.DocumentNumber != "" {
				input.DocumentNumber = suggestion.DocumentNumber
			}
			if suggestion.Quantity != nil {
				input.Quantity = suggestion.Quantity
			}
			if err := s.validateRow(ctx, target, &input, scope, rowID); err != nil {
				continue
			}
			if err := s.repo.updateRow(ctx, actor, rowID, input); err != nil {
				return count, err
			}
		}
		_, row, err := s.row(ctx, rowID, scope)
		if err != nil {
			return count, err
		}
		for field, refs := range map[string][]PhotoRef{"photo_1": suggestion.Photo1, "photo_2": suggestion.Photo2} {
			if len(refs) == 0 {
				continue
			}
			current := []PhotoRef{}
			for _, photo := range row.Photos {
				if photo.Field == field {
					current = append(current, PhotoRef{SourceType: photo.SourceType, SourceID: photo.SourceID})
				}
			}
			// A refreshed BA replaces the old BA file; other chosen files stay.
			merged := append([]PhotoRef{}, refs...)
			for _, ref := range current {
				if ref.SourceType != refs[0].SourceType {
					merged = append(merged, ref)
				}
			}
			if _, err := s.SetRowPhotos(ctx, actor, rowID, field, merged, scope); err != nil && !errors.Is(err, ErrNotFound) {
				return count, err
			}
		}
		count++
	}
	return count, nil
}

// ---------- sources ----------

// Sources lists files of the zone for the photo picker and the Drive copy page.
func (s *Service) Sources(ctx context.Context, filter SourceFilter, scope auth.RegencyScope) (SourcePage, error) {
	target, err := s.repo.getTarget(ctx, filter.TargetID)
	if err != nil {
		return SourcePage{}, err
	}
	if filter.Date != "" {
		if _, err := time.Parse("2006-01-02", filter.Date); err != nil {
			return SourcePage{}, ErrDateOutOfRange
		}
	}
	return s.repo.listSources(ctx, target, filter, scope)
}

// SourceContent opens a file for preview.
type SourceContent struct {
	Reader   io.ReadCloser
	MimeType string
	Filename string
}

func (s *Service) OpenSource(ctx context.Context, sourceType, sourceID string, scope auth.RegencyScope) (SourceContent, error) {
	source, err := s.repo.resolveSource(ctx, Target{}, PhotoRef{SourceType: sourceType, SourceID: sourceID}, scope)
	if err != nil {
		return SourceContent{}, err
	}
	reader, err := s.storage.Open(ctx, source.StorageKey)
	if err != nil {
		return SourceContent{}, fmt.Errorf("open source file: %w", err)
	}
	return SourceContent{Reader: reader, MimeType: source.MimeType, Filename: source.Name}, nil
}

// ---------- jobs ----------

type syncPayload struct {
	Types []ReportType `json:"types"`
	// Sort is the order new rows are written in: "date" (default) or "regency".
	Sort string `json:"sort,omitempty"`
}

type copyItem struct {
	SourceType string   `json:"source_type"`
	SourceID   string   `json:"source_id"`
	SubPath    []string `json:"sub_path"`
}

type copyPayload struct {
	FolderID string     `json:"folder_id"`
	Items    []copyItem `json:"items"`
}

// StartSync queues a sheet sync for a workbook.
func (s *Service) StartSync(ctx context.Context, actor auth.Principal, meta auth.ClientMeta, targetID string, types []ReportType, sortBy string) (Job, error) {
	target, err := s.repo.getTarget(ctx, targetID)
	if err != nil {
		return Job{}, err
	}
	if target.VerifiedAt == nil {
		return Job{}, ErrTargetNotVerified
	}
	if connected, err := s.connection.connected(ctx, target.ZoneID); err != nil {
		return Job{}, err
	} else if !connected {
		return Job{}, ErrGoogleNotConnected
	}
	payload := syncPayload{Sort: sortBy}
	if sortBy != "" && sortBy != "date" && sortBy != "regency" {
		return Job{}, ErrReportTypeInvalid
	}
	for _, reportType := range types {
		if !validReportType(reportType) {
			return Job{}, ErrReportTypeInvalid
		}
		payload.Types = append(payload.Types, reportType)
	}
	id, err := s.repo.createJob(ctx, actor, meta, "sync_sheet", targetID, payload)
	if err != nil {
		return Job{}, err
	}
	s.Wake()
	return s.repo.getJob(ctx, id)
}

// StartCopy queues copying Konkit folders and files into a Pertamina Drive
// folder. Folders are expanded now, so the copy matches the preview.
func (s *Service) StartCopy(ctx context.Context, actor auth.Principal, meta auth.ClientMeta, targetID, folderID string, paths []string, files []PhotoRef, scope auth.RegencyScope) (Job, error) {
	if len(paths) == 0 && len(files) == 0 {
		return Job{}, ErrNothingToCopy
	}
	target, err := s.repo.getTarget(ctx, targetID)
	if err != nil {
		return Job{}, err
	}
	expanded, err := s.expand(ctx, target, paths, files, scope)
	if err != nil {
		return Job{}, err
	}
	if len(expanded) == 0 {
		return Job{}, ErrNothingToCopy
	}
	clients, err := s.connection.clients(ctx, target.ZoneID)
	if err != nil {
		return Job{}, err
	}
	if _, err := s.checkWithinRoot(ctx, realDrive{service: clients.Drive}, target, folderID); err != nil {
		return Job{}, err
	}
	payload := copyPayload{FolderID: folderID, Items: make([]copyItem, 0, len(expanded))}
	for _, file := range expanded {
		payload.Items = append(payload.Items, copyItem{SourceType: file.Item.SourceType, SourceID: file.Item.SourceID, SubPath: file.SubPath})
	}
	id, err := s.repo.createJob(ctx, actor, meta, "copy_files", targetID, payload)
	if err != nil {
		return Job{}, err
	}
	s.Wake()
	return s.repo.getJob(ctx, id)
}

// KonkitList lists one folder of the Drive Konkit browser.
func (s *Service) KonkitList(ctx context.Context, targetID, path string, page int, scope auth.RegencyScope) (KonkitListing, error) {
	target, err := s.repo.getTarget(ctx, targetID)
	if err != nil {
		return KonkitListing{}, err
	}
	return s.repo.listKonkitNode(ctx, target, path, page, nodeFilesPageSize, scope)
}

// ExpandSelection lists every file a copy of these folders and files would make, with its subfolders.
func (s *Service) ExpandSelection(ctx context.Context, targetID string, paths []string, files []PhotoRef, scope auth.RegencyScope) ([]ExpandedFile, error) {
	target, err := s.repo.getTarget(ctx, targetID)
	if err != nil {
		return nil, err
	}
	return s.expand(ctx, target, paths, files, scope)
}

func (s *Service) expand(ctx context.Context, target Target, paths []string, files []PhotoRef, scope auth.RegencyScope) ([]ExpandedFile, error) {
	out := []ExpandedFile{}
	for _, path := range paths {
		if err := s.repo.expandKonkitNode(ctx, target, path, nil, &out, scope); err != nil {
			return nil, err
		}
	}
	for _, file := range files {
		if file.SourceType == SourceUpload {
			return nil, ErrSourceInvalid
		}
		source, err := s.repo.resolveSource(ctx, target, file, scope)
		if err != nil {
			return nil, err
		}
		out = append(out, ExpandedFile{SubPath: []string{}, Item: source.SourceItem})
	}
	seen := map[string]bool{}
	unique := out[:0]
	for _, file := range out {
		key := file.Item.SourceType + "/" + file.Item.SourceID + "/" + strings.Join(file.SubPath, "/")
		if !seen[key] {
			seen[key] = true
			unique = append(unique, file)
		}
	}
	if len(unique) > maxExpandedFiles {
		return nil, ErrTooManyFiles
	}
	return unique, nil
}

// Samples draws random fully approved nomor bagi of one Kab/Kota, with their photos.
func (s *Service) Samples(ctx context.Context, targetID, regencyID string, count int, seed string, scope auth.RegencyScope) (SampleResult, error) {
	if count < 1 || count > 100 {
		return SampleResult{}, ErrSampleCount
	}
	target, err := s.repo.getTarget(ctx, targetID)
	if err != nil {
		return SampleResult{}, err
	}
	regencyID = strings.TrimSpace(regencyID)
	if regencyID == "" {
		return SampleResult{}, ErrSampleRegency
	}
	if !scope.Unrestricted && !contains(scope.RegencyIDs, regencyID) {
		return SampleResult{}, ErrRegencyNotInZone
	}
	inZone, err := s.repo.regencyInZone(ctx, target, regencyID)
	if err != nil {
		return SampleResult{}, err
	}
	if !inZone {
		return SampleResult{}, ErrRegencyNotInZone
	}
	if strings.TrimSpace(seed) == "" {
		seed = fmt.Sprint(s.now().UnixNano())
	}
	result, err := s.repo.sampleSlots(ctx, target, regencyID, count, seed)
	if err != nil {
		return SampleResult{}, err
	}
	for i := range result.Samples {
		listing, err := s.repo.listKonkitNode(ctx, target, result.Samples[i].Path, 1, nodeFilesPageSize, scope)
		if err != nil {
			return SampleResult{}, err
		}
		result.Samples[i].Photos = listing.Files
	}
	return result, nil
}

func (s *Service) Jobs(ctx context.Context, targetID string) ([]Job, error) {
	return s.repo.listJobs(ctx, targetID, 20)
}

func (s *Service) Job(ctx context.Context, id string) (Job, error) { return s.repo.getJob(ctx, id) }

// Wake makes the worker look for jobs now.
func (s *Service) Wake() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

// ---------- drive browser ----------

func (s *Service) roots(target Target) []string {
	roots := []string{}
	if target.Map.RootFolderID != "" {
		roots = append(roots, target.Map.RootFolderID)
	}
	for _, id := range target.Map.ActivityFolderIDs {
		if id != "" {
			roots = append(roots, id)
		}
	}
	return roots
}

// checkWithinRoot walks up the parents of a folder until it reaches one of the
// workbook's documentation folders, so the browser never shows the rest of the
// connected account's Drive. It returns the path from the root.
func (s *Service) checkWithinRoot(ctx context.Context, api driveAPI, target Target, folderID string) ([]DriveItem, error) {
	roots := s.roots(target)
	if len(roots) == 0 {
		return nil, ErrTargetNotVerified
	}
	isRoot := func(id string) bool { return contains(roots, id) }
	chain := []DriveItem{}
	current := strings.TrimSpace(folderID)
	if current == "" {
		return nil, ErrFolderOutsideRoot
	}
	for depth := 0; depth < 12; depth++ {
		item, err := api.get(ctx, current)
		if err != nil {
			return nil, s.connection.noteGoogleError(ctx, target.ZoneID, err)
		}
		if !item.IsFolder {
			return nil, ErrFolderOutsideRoot
		}
		chain = append([]DriveItem{item}, chain...)
		if isRoot(current) {
			return chain, nil
		}
		if len(item.Parents) == 0 {
			break
		}
		current = item.Parents[0]
	}
	return nil, ErrFolderOutsideRoot
}

// DriveList lists one folder of the workbook's documentation tree.
func (s *Service) DriveList(ctx context.Context, targetID, folderID, pageToken string) (DriveListing, error) {
	target, err := s.repo.getTarget(ctx, targetID)
	if err != nil {
		return DriveListing{}, err
	}
	roots := s.roots(target)
	if len(roots) == 0 {
		return DriveListing{}, ErrTargetNotVerified
	}
	if folderID == "" {
		folderID = roots[0]
	}
	clients, err := s.connection.clients(ctx, target.ZoneID)
	if err != nil {
		return DriveListing{}, err
	}
	api := realDrive{service: clients.Drive}
	chain, err := s.checkWithinRoot(ctx, api, target, folderID)
	if err != nil {
		return DriveListing{}, err
	}
	items, next, err := api.list(ctx, folderID, pageToken)
	if err != nil {
		return DriveListing{}, s.connection.noteGoogleError(ctx, target.ZoneID, err)
	}
	return DriveListing{Folder: chain[len(chain)-1], Breadcrumb: chain, Items: items, NextPage: next, RootID: roots[0]}, nil
}

// DriveCreateFolder makes a subfolder inside the documentation tree.
func (s *Service) DriveCreateFolder(ctx context.Context, targetID, parentID, name string) (DriveItem, error) {
	name = strings.Join(strings.Fields(name), " ")
	if name == "" || len([]rune(name)) > 120 || strings.ContainsAny(name, `/\`) {
		return DriveItem{}, ErrFolderNameInvalid
	}
	target, err := s.repo.getTarget(ctx, targetID)
	if err != nil {
		return DriveItem{}, err
	}
	clients, err := s.connection.clients(ctx, target.ZoneID)
	if err != nil {
		return DriveItem{}, err
	}
	api := realDrive{service: clients.Drive}
	if _, err := s.checkWithinRoot(ctx, api, target, parentID); err != nil {
		return DriveItem{}, err
	}
	item, err := ensureFolder(ctx, api, parentID, name)
	return item, s.connection.noteGoogleError(ctx, target.ZoneID, err)
}

// ---------- Google connection (thin wrappers for the API layer) ----------

func (s *Service) GoogleStatus(ctx context.Context) (ConnectionStatus, error) {
	return s.connection.Status(ctx)
}

func (s *Service) SaveGoogleClient(ctx context.Context, actor auth.Principal, meta auth.ClientMeta, clientID, clientSecret string) (ConnectionStatus, error) {
	return s.connection.SaveClient(ctx, actor, meta, clientID, clientSecret)
}

func (s *Service) GoogleAuthURL(ctx context.Context, actor auth.Principal, zoneID string) (string, error) {
	return s.connection.AuthURL(ctx, actor, zoneID)
}

func (s *Service) GoogleCallback(ctx context.Context, actor auth.Principal, meta auth.ClientMeta, state, code string) (ConnectionStatus, error) {
	return s.connection.Callback(ctx, actor, meta, state, code)
}

func (s *Service) GoogleDisconnect(ctx context.Context, actor auth.Principal, meta auth.ClientMeta, zoneID string) (ConnectionStatus, error) {
	return s.connection.Disconnect(ctx, actor, meta, zoneID)
}

// RecommendedFolders lists the Konkit folders suggested for a row's Link Foto fields.
func (s *Service) RecommendedFolders(ctx context.Context, rowID string, scope auth.RegencyScope) ([]RecommendedFolder, error) {
	target, row, err := s.row(ctx, rowID, scope)
	if err != nil {
		return nil, err
	}
	return s.repo.recommendedFolders(ctx, target, row, scope)
}

// attachRecommended fills empty Link Foto fields of a row with its suggested folders.
func (s *Service) attachRecommended(ctx context.Context, actor auth.Principal, rowID string, scope auth.RegencyScope) error {
	target, row, err := s.row(ctx, rowID, scope)
	if err != nil {
		return err
	}
	folders, err := s.repo.recommendedFolders(ctx, target, row, scope)
	if err != nil {
		return err
	}
	used := map[string]bool{}
	for _, photo := range row.Photos {
		used[photo.Field] = true
	}
	byField := map[string][]PhotoRef{}
	for _, folder := range folders {
		if !used[folder.Field] {
			byField[folder.Field] = append(byField[folder.Field], PhotoRef{SourceType: SourceFolder, SourceID: folder.Path})
		}
	}
	for field, refs := range byField {
		if _, err := s.SetRowPhotos(ctx, actor, rowID, field, refs, scope); err != nil {
			return err
		}
	}
	return nil
}

// driveItemInRoot reads a Drive file or folder and checks that it sits inside
// the workbook's documentation folders.
func (s *Service) driveItemInRoot(ctx context.Context, target Target, id string) (DriveItem, error) {
	clients, err := s.connection.clients(ctx, target.ZoneID)
	if err != nil {
		return DriveItem{}, err
	}
	api := realDrive{service: clients.Drive}
	item, err := api.get(ctx, strings.TrimSpace(id))
	if err != nil {
		return DriveItem{}, s.connection.noteGoogleError(ctx, target.ZoneID, err)
	}
	parent := item.ID
	if !item.IsFolder {
		if len(item.Parents) == 0 {
			return DriveItem{}, ErrFolderOutsideRoot
		}
		parent = item.Parents[0]
	}
	if _, err := s.checkWithinRoot(ctx, api, target, parent); err != nil {
		return DriveItem{}, err
	}
	return item, nil
}

// DocNumber is a number read from a Dokumen Pendukung scan of a Kab/Kota.
type DocNumber struct {
	MediaID  string `json:"media_id"`
	Kategori string `json:"kategori"`
	Nomor    string `json:"nomor"`
	Tanggal  string `json:"tanggal"`
	Total    *int   `json:"total"`
	Name     string `json:"name"`
}

// DocNumbers lists the SJ/DO/LO numbers read from the scans of one Kab/Kota (for the SJ cell's dropdown).
func (s *Service) DocNumbers(ctx context.Context, targetID, regencyID string, scope auth.RegencyScope) ([]DocNumber, error) {
	target, err := s.repo.getTarget(ctx, targetID)
	if err != nil {
		return nil, err
	}
	if !scope.Unrestricted && !contains(scope.RegencyIDs, regencyID) {
		return nil, ErrRegencyNotInZone
	}
	if ok, err := s.repo.regencyInZone(ctx, target, regencyID); err != nil || !ok {
		if err == nil {
			err = ErrRegencyNotInZone
		}
		return nil, err
	}
	return s.repo.docNumbers(ctx, regencyID)
}
