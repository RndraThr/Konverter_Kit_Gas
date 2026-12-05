package pertamina

import (
	"errors"
	"time"
)

// Errors returned to the API layer (mapped to Indonesian messages there).
var (
	ErrNotFound            = errors.New("pertamina: not found")
	ErrZoneNotFound        = errors.New("pertamina: zone not found")
	ErrSpreadsheetInvalid  = errors.New("pertamina: spreadsheet link is invalid")
	ErrTargetNotVerified   = errors.New("pertamina: the spreadsheet has not been verified yet")
	ErrReportTypeInvalid   = errors.New("pertamina: report type is invalid")
	ErrRegencyNotInZone    = errors.New("pertamina: the regency is not part of this zone")
	ErrDateOutOfRange      = errors.New("pertamina: the date must be between 2026-01-01 and 2027-12-31")
	ErrQuantityOutOfRange  = errors.New("pertamina: the quantity must be between 1 and 100000")
	ErrTextTooLong         = errors.New("pertamina: a text field is too long")
	ErrPhotoFieldInvalid   = errors.New("pertamina: photo field is invalid")
	ErrSourceInvalid       = errors.New("pertamina: photo source is invalid")
	ErrTooManyPhotos       = errors.New("pertamina: too many photos for one field")
	ErrUploadInvalid       = errors.New("pertamina: only JPG, PNG, WEBP or PDF files up to 25 MB")
	ErrFolderOutsideRoot   = errors.New("pertamina: the folder is outside the Pertamina documentation folder")
	ErrFolderNameInvalid   = errors.New("pertamina: folder name is invalid")
	ErrNothingToCopy       = errors.New("pertamina: choose at least one file")
	ErrJobRunning          = errors.New("pertamina: a sync for this workbook is already running")
	ErrRowNotFoundInSheet  = errors.New("pertamina: the row is no longer in the sheet")
	ErrDocumentNumberTaken = errors.New("pertamina: another row of this Kab/Kota already uses this document number")
)

const (
	maxPhotosPerField = 20
	maxUploadBytes    = 25 << 20
	maxCopyItems      = 500
)

// Zone is a programme zone that can be linked to a Pertamina workbook.
type Zone struct {
	ZoneID       string  `json:"zone_id"`
	ZoneName     string  `json:"zone_name"`
	ProgramID    string  `json:"program_id"`
	ProgramName  string  `json:"program_name"`
	RegencyCount int     `json:"regency_count"`
	Target       *Target `json:"target,omitempty"`
}

// Target is the Pertamina workbook linked to one zone.
type Target struct {
	ID                  string         `json:"id"`
	ProgramID           string         `json:"program_id"`
	ZoneID              string         `json:"zone_id"`
	ZoneName            string         `json:"zone_name"`
	ProgramType         string         `json:"-"`
	SpreadsheetID       string         `json:"spreadsheet_id"`
	SpreadsheetTitle    string         `json:"spreadsheet_title"`
	SpreadsheetURL      string         `json:"spreadsheet_url"`
	DefaultReporterName string         `json:"default_reporter_name"`
	Map                 WorkbookMap    `json:"workbook_map"`
	VerifiedAt          *time.Time     `json:"verified_at,omitempty"`
	VerifyError         string         `json:"verify_error"`
	Regions             []TargetRegion `json:"regions"`
}

// TargetRegion pairs a Konkit regency of the zone with its workbook row.
type TargetRegion struct {
	RegencyID    string                `json:"regency_id"`
	RegencyName  string                `json:"regency_name"`
	SheetName    string                `json:"sheet_name"`
	SheetTarget  int                   `json:"sheet_target"`
	SystemTarget int                   `json:"system_target"`
	LeaderName   string                `json:"leader_name"`
	FolderIDs    map[ReportType]string `json:"folder_ids"`
}

func spreadsheetURL(id string) string {
	if id == "" {
		return ""
	}
	return "https://docs.google.com/spreadsheets/d/" + id + "/edit"
}

// RowPhoto is one file chosen for a Link Foto cell.
type RowPhoto struct {
	ID         string `json:"id"`
	Field      string `json:"field"`
	SourceType string `json:"source_type"`
	SourceID   string `json:"source_id"`
	Filename   string `json:"filename"`
	MimeType   string `json:"mime_type"`
	ByteSize   int64  `json:"byte_size"`
	ContentURL string `json:"content_url"`
	StorageKey string `json:"-"`
}

// Row states shown in the UI.
const (
	StateIncomplete = "incomplete" // the Kab/Kota is not in Master_KabKota: the row cannot be written
	StatePending    = "pending"    // complete, not in the sheet yet or changed since
	StateSynced     = "synced"     // in the sheet as it is now
	StateError      = "error"      // the last sync of this row failed
)

// ReportRow is one term (Termin) of an Input_* sheet.
type ReportRow struct {
	ID             string     `json:"id"`
	TargetID       string     `json:"target_id"`
	ReportType     ReportType `json:"report_type"`
	RegencyID      string     `json:"regency_id"`
	RegencyName    string     `json:"regency_name"`
	SheetName      string     `json:"sheet_name"`
	EventDate      string     `json:"event_date"`
	DocumentNumber string     `json:"document_number"`
	Quantity       *int       `json:"quantity"`
	Note           string     `json:"note"`
	ReporterName   string     `json:"reporter_name"`
	SourceRef      string     `json:"source_ref"`
	Status         string     `json:"-"`
	State          string     `json:"state"`
	Problems       []string   `json:"problems"`
	SheetRow       *int       `json:"sheet_row"`
	SheetCheck     string     `json:"sheet_check"`
	Photo1Link     string     `json:"photo_1_link"`
	Photo2Link     string     `json:"photo_2_link"`
	SyncedAt       *time.Time `json:"synced_at,omitempty"`
	LastError      string     `json:"last_error"`
	UpdatedAt      time.Time  `json:"updated_at"`
	Photos         []RowPhoto `json:"photos"`
	// DistributionDone: every package of the row's Kab/Kota has been handed
	// over. Sosialisasi and Pendistribusian rows wait for it before going to
	// the sheet.
	DistributionDone bool `json:"distribution_done"`
}

// RowInput is what the browser sends to create or edit a row.
type RowInput struct {
	ReportType     ReportType `json:"report_type"`
	RegencyID      string     `json:"regency_id"`
	EventDate      string     `json:"event_date"`
	DocumentNumber string     `json:"document_number"`
	Quantity       *int       `json:"quantity"`
	Note           string     `json:"note"`
	ReporterName   string     `json:"reporter_name"`
}

// PhotoRef points at a file Konkit already has.
type PhotoRef struct {
	SourceType string `json:"source_type"`
	SourceID   string `json:"source_id"`
}

// Suggestion is a row Konkit can prefill from its own data.
type Suggestion struct {
	Key            string     `json:"key"`
	RegencyID      string     `json:"regency_id"`
	RegencyName    string     `json:"regency_name"`
	EventDate      string     `json:"event_date"`
	DocumentNumber string     `json:"document_number"`
	Quantity       *int       `json:"quantity"`
	Note           string     `json:"note"`
	Description    string     `json:"description"`
	Photos         []PhotoRef `json:"photos"`
	Photo1         []PhotoRef `json:"-"`
	Photo2         []PhotoRef `json:"-"`
	ExistingRowID  string     `json:"existing_row_id"`
	Differs        bool       `json:"differs"`
}

// SourceItem is a file in Konkit that can be attached to a row or copied to Drive.
type SourceItem struct {
	SourceType string `json:"source_type"`
	SourceID   string `json:"source_id"`
	Name       string `json:"name"`
	Label      string `json:"label"`
	MimeType   string `json:"mime_type"`
	ByteSize   int64  `json:"byte_size"`
	Date       string `json:"date"`
	RegencyID  string `json:"regency_id"`
	ContentURL string `json:"content_url"`
	// Read from the scan (Surat Jalan / DO / LO / SPP), when known.
	DocNumber string `json:"doc_number,omitempty"`
	DocDate   string `json:"doc_date,omitempty"`
	DocTotal  *int   `json:"doc_total,omitempty"`
}

// SourceFilter narrows the file browser.
type SourceFilter struct {
	TargetID  string
	RegencyID string
	Group     string
	Date      string
	Page      int
}

// SourcePage is one page of the file browser.
type SourcePage struct {
	Items    []SourceItem `json:"items"`
	Page     int          `json:"page"`
	PageSize int          `json:"page_size"`
	Total    int          `json:"total"`
}

// Job is a background sync or copy run.
type Job struct {
	ID         string     `json:"id"`
	Kind       string     `json:"kind"`
	TargetID   string     `json:"target_id"`
	Status     string     `json:"status"`
	Total      int        `json:"total"`
	Done       int        `json:"done"`
	Failed     int        `json:"failed"`
	Message    string     `json:"message"`
	Error      string     `json:"error"`
	CreatedBy  string     `json:"created_by_name"`
	CreatedAt  time.Time  `json:"created_at"`
	StartedAt  *time.Time `json:"started_at,omitempty"`
	FinishedAt *time.Time `json:"finished_at,omitempty"`
	Copies     []Copy     `json:"copies,omitempty"`
}

// Copy is one file copied (or not) to Drive by a job.
type Copy struct {
	SourceType string `json:"source_type"`
	SourceID   string `json:"source_id"`
	DestName   string `json:"dest_name"`
	WebLink    string `json:"web_link"`
	Status     string `json:"status"`
	Error      string `json:"error"`
}

// DriveListing is one folder of the Drive browser.
type DriveListing struct {
	Folder     DriveItem   `json:"folder"`
	Breadcrumb []DriveItem `json:"breadcrumb"`
	Items      []DriveItem `json:"items"`
	NextPage   string      `json:"next_page"`
	RootID     string      `json:"root_id"`
}
