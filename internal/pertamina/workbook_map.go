package pertamina

import (
	"errors"
	"fmt"
	"math"
	"strings"
)

// Ranges read from the workbook when a target is verified.
const (
	masterRange = sheetMasterKabKota + "!A5:I200"
	// Folder_Dokumentasi is read with valueRenderOption=FORMULA so the HYPERLINK
	// targets (folder IDs) are visible. Columns B..G.
	folderRange = sheetFolderDokumentasi + "!B4:G200"
)

var (
	ErrWorkbookNoRegions = errors.New("Master_KabKota has no Kab/Kota rows")
)

// WorkbookRegion is one Kab/Kota of Master_KabKota with its Drive folders.
type WorkbookRegion struct {
	SheetName string                `json:"sheet_name"`
	Province  string                `json:"province"`
	Target    int                   `json:"target"`
	Key       string                `json:"key"`
	FolderIDs map[ReportType]string `json:"folder_ids"`
}

// WorkbookMap is what Konkit keeps of a verified workbook (stored as
// pertamina_report_targets.workbook_map).
type WorkbookMap struct {
	Regions           []WorkbookRegion      `json:"regions"`
	RootFolderID      string                `json:"root_folder_id"`
	ActivityFolderIDs map[ReportType]string `json:"activity_folder_ids"`
}

// Region finds a Kab/Kota by any spelling of its name.
func (m WorkbookMap) Region(name string) (WorkbookRegion, bool) {
	key := NormalizeRegionName(name)
	for _, region := range m.Regions {
		if region.Key == key {
			return region, true
		}
	}
	return WorkbookRegion{}, false
}

var folderColumnIndex = map[ReportType]int{ReportPengiriman: 3, ReportSosialisasi: 4, ReportPendistribusian: 5}

func cellString(row []any, index int) string {
	if index >= len(row) || row[index] == nil {
		return ""
	}
	switch value := row[index].(type) {
	case string:
		return strings.TrimSpace(value)
	case float64:
		if value == math.Trunc(value) {
			return fmt.Sprintf("%d", int64(value))
		}
		return fmt.Sprintf("%v", value)
	default:
		return strings.TrimSpace(fmt.Sprint(value))
	}
}

func cellNumber(row []any, index int) (float64, bool) {
	if index >= len(row) || row[index] == nil {
		return 0, false
	}
	switch value := row[index].(type) {
	case float64:
		return value, true
	case string:
		var parsed float64
		if _, err := fmt.Sscan(strings.ReplaceAll(strings.TrimSpace(value), ".", ""), &parsed); err == nil {
			return parsed, true
		}
	}
	return 0, false
}

// buildWorkbookMap combines Master_KabKota (A5:I, unformatted values) and
// Folder_Dokumentasi (B4:G, formulas).
func buildWorkbookMap(masterRows, folderRows [][]any) (WorkbookMap, error) {
	result := WorkbookMap{ActivityFolderIDs: map[ReportType]string{}}
	index := map[string]int{}
	for _, row := range masterRows {
		name := cellString(row, 0)
		if name == "" {
			continue
		}
		target, _ := cellNumber(row, 8)
		region := WorkbookRegion{
			SheetName: name, Province: cellString(row, 1), Target: int(target),
			Key: NormalizeRegionName(name), FolderIDs: map[ReportType]string{},
		}
		index[region.Key] = len(result.Regions)
		result.Regions = append(result.Regions, region)
	}
	if len(result.Regions) == 0 {
		return WorkbookMap{}, ErrWorkbookNoRegions
	}
	for _, row := range folderRows {
		label := strings.ToLower(cellString(row, 0))
		name := cellString(row, 2)
		if strings.HasPrefix(label, "folder utama") {
			result.RootFolderID = ParseDriveFolderID(name)
			continue
		}
		if position, ok := index[NormalizeRegionName(name)]; ok && name != "" {
			for reportType, column := range folderColumnIndex {
				if id := ParseDriveFolderID(cellString(row, column)); id != "" {
					result.Regions[position].FolderIDs[reportType] = id
				}
			}
			continue
		}
		if name == "" {
			for reportType, column := range folderColumnIndex {
				if id := ParseDriveFolderID(cellString(row, column)); id != "" && result.ActivityFolderIDs[reportType] == "" {
					result.ActivityFolderIDs[reportType] = id
				}
			}
		}
	}
	return result, nil
}
