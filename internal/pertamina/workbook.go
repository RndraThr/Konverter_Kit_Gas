package pertamina

import (
	"fmt"
	"regexp"
	"strings"
	"time"
	"unicode"
)

// ReportType is one of the three input sheets of Pertamina's monitoring workbook.
type ReportType string

const (
	ReportPengiriman      ReportType = "pengiriman"
	ReportSosialisasi     ReportType = "sosialisasi"
	ReportPendistribusian ReportType = "pendistribusian"
)

// Data rows of every Input_* sheet sit between these rows (header on row 5).
const (
	firstDataRow = 6
	lastDataRow  = 1005
)

// Fixed tabs the workbook must contain.
const (
	sheetMasterKabKota     = "Master_KabKota"
	sheetFolderDokumentasi = "Folder_Dokumentasi"
)

// sheetLayout describes where Konkit may write in one Input_* sheet. Only the
// white (unlocked) columns are written: column A and one contiguous block
// starting at column E. The gray formula columns (B..D and the cumulative and
// "Cek Kelengkapan" columns) are never touched.
type sheetLayout struct {
	Type  ReportType
	Title string
	// Block lists the fields of the white block from column E, in column order.
	Block []blockField
	// CheckColumn is the gray "Cek Kelengkapan" column read back after a sync.
	CheckColumn string
	// Photo labels used in Drive file names (CamelCase, as in the workbook's example).
	Photo1Label, Photo2Label string
	// FolderColumn is the Folder_Dokumentasi column holding this activity's per Kab/Kota folder link.
	FolderColumn string
}

type blockField string

const (
	fieldDate     blockField = "date"
	fieldDocument blockField = "document_number"
	fieldQuantity blockField = "quantity"
	fieldPhoto1   blockField = "photo_1"
	fieldPhoto2   blockField = "photo_2"
	fieldNote     blockField = "note"
	fieldReporter blockField = "reporter_name"
	blockStartCol            = "E"
)

var layouts = map[ReportType]sheetLayout{
	ReportPengiriman: {
		Type: ReportPengiriman, Title: "Input_Pengiriman",
		Block:       []blockField{fieldDate, fieldDocument, fieldQuantity, fieldPhoto1, fieldPhoto2, fieldNote, fieldReporter},
		CheckColumn: "M", Photo1Label: "SuratJalan", Photo2Label: "BongkarMuat", FolderColumn: "E",
	},
	ReportSosialisasi: {
		Type: ReportSosialisasi, Title: "Input_Sosialisasi",
		Block:       []blockField{fieldDate, fieldQuantity, fieldPhoto1, fieldPhoto2, fieldNote, fieldReporter},
		CheckColumn: "L", Photo1Label: "SuratKegiatan", Photo2Label: "Absensi", FolderColumn: "F",
	},
	ReportPendistribusian: {
		Type: ReportPendistribusian, Title: "Input_Pendistribusian",
		Block:       []blockField{fieldDate, fieldDocument, fieldQuantity, fieldPhoto1, fieldPhoto2, fieldNote, fieldReporter},
		CheckColumn: "M", Photo1Label: "BAST", Photo2Label: "Penyerahan", FolderColumn: "G",
	},
}

// LayoutFor returns the sheet layout of a report type.
func LayoutFor(reportType ReportType) (sheetLayout, bool) {
	layout, ok := layouts[reportType]
	return layout, ok
}

// blockEndColumn is the last column letter of the white block (K or J).
func (l sheetLayout) blockEndColumn() string {
	return string(rune('E' + len(l.Block) - 1))
}

// columnOf returns the column letter of a field inside the white block.
func (l sheetLayout) columnOf(field blockField) (string, bool) {
	for i, f := range l.Block {
		if f == field {
			return string(rune('E' + i)), true
		}
	}
	return "", false
}

// NormalizeRegionName gives a comparable key for a Kab/Kota name, so Konkit's
// "KAB. BIREUEN" matches the workbook's "Kab. Bireuen".
func NormalizeRegionName(name string) string {
	key := strings.ToUpper(strings.Join(strings.Fields(name), " "))
	switch {
	case strings.HasPrefix(key, "KABUPATEN "):
		key = "KAB. " + strings.TrimPrefix(key, "KABUPATEN ")
	case strings.HasPrefix(key, "KAB "):
		key = "KAB. " + strings.TrimPrefix(key, "KAB ")
	case strings.HasPrefix(key, "KAB."):
		key = "KAB. " + strings.TrimSpace(strings.TrimPrefix(key, "KAB."))
	}
	return key
}

var sheetDateEpoch = time.Date(1899, time.December, 30, 0, 0, 0, 0, time.UTC)

// DateSerial converts a calendar date to the spreadsheet serial number Google
// Sheets stores for dates, so the date cells keep their dd/mm/yyyy format and
// pass the sheet's date validation.
func DateSerial(date time.Time) float64 {
	day := time.Date(date.Year(), date.Month(), date.Day(), 0, 0, 0, 0, time.UTC)
	return float64(day.Sub(sheetDateEpoch) / (24 * time.Hour))
}

// DateFromSerial converts a spreadsheet date serial number back to a date.
func DateFromSerial(serial float64) time.Time {
	return sheetDateEpoch.AddDate(0, 0, int(serial))
}

var (
	driveFolderPattern = regexp.MustCompile(`drive\.google\.com/drive/(?:u/\d+/)?folders/([A-Za-z0-9_-]{10,})`)
	driveOpenPattern   = regexp.MustCompile(`[?&]id=([A-Za-z0-9_-]{10,})`)
	spreadsheetPattern = regexp.MustCompile(`/spreadsheets/d/([A-Za-z0-9_-]{20,})`)
	bareIDPattern      = regexp.MustCompile(`^[A-Za-z0-9_-]{20,}$`)
)

// ParseDriveFolderID pulls a folder ID out of a Drive folder URL, a
// HYPERLINK formula or a bare ID. It returns "" when nothing matches.
func ParseDriveFolderID(value string) string {
	value = strings.TrimSpace(value)
	if match := driveFolderPattern.FindStringSubmatch(value); match != nil {
		return match[1]
	}
	if strings.Contains(value, "drive.google.com") {
		if match := driveOpenPattern.FindStringSubmatch(value); match != nil {
			return match[1]
		}
		return ""
	}
	if bareIDPattern.MatchString(value) {
		return value
	}
	return ""
}

// ParseSpreadsheetID accepts a Google Sheets URL or a bare spreadsheet ID.
func ParseSpreadsheetID(value string) string {
	value = strings.TrimSpace(value)
	if match := spreadsheetPattern.FindStringSubmatch(value); match != nil {
		return match[1]
	}
	if bareIDPattern.MatchString(value) {
		return value
	}
	return ""
}

// regionFileLabel turns "Kab. Tanah Datar" into "TanahDatar" and
// "Kota Langsa" into "KotaLangsa" for Drive file names.
func regionFileLabel(sheetName string) string {
	name := strings.TrimSpace(sheetName)
	if len(name) >= 5 && strings.EqualFold(name[:5], "kab. ") {
		name = name[5:]
	}
	var b strings.Builder
	for _, word := range strings.Fields(name) {
		for _, r := range word {
			if unicode.IsLetter(r) || unicode.IsDigit(r) {
				b.WriteRune(r)
			}
		}
	}
	return b.String()
}

// FileBaseName follows the workbook's naming advice
// "Kab_Kegiatan_Termin_Tanggal", e.g. Bireuen_SuratJalan_T1_2026-12-05.
func FileBaseName(regionSheetName, activityLabel string, term int, date time.Time) string {
	return fmt.Sprintf("%s_%s_T%d_%s", regionFileLabel(regionSheetName), activityLabel, term, date.Format("2006-01-02"))
}
