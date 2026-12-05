package pertamina

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"google.golang.org/api/sheets/v4"
)

// ErrWorkbookTabsMissing lists the tabs a workbook must have before Konkit writes to it.
type ErrWorkbookTabsMissing struct{ Missing []string }

func (e ErrWorkbookTabsMissing) Error() string {
	return "workbook is missing tabs: " + strings.Join(e.Missing, ", ")
}

// sheetsAPI is the narrow part of Sheets v4 the feature uses; tests fake it.
type sheetsAPI interface {
	tabs(ctx context.Context, spreadsheetID string) (title string, tabs map[string]int64, err error)
	readValues(ctx context.Context, spreadsheetID, valueRange string, formulas bool) ([][]any, error)
	batchUpdate(ctx context.Context, spreadsheetID string, requests []*sheets.Request) error
}

type realSheets struct{ service *sheets.Service }

func (s realSheets) tabs(ctx context.Context, spreadsheetID string) (string, map[string]int64, error) {
	book, err := s.service.Spreadsheets.Get(spreadsheetID).Fields("properties.title,sheets.properties(sheetId,title)").Context(ctx).Do()
	if err != nil {
		return "", nil, fmt.Errorf("read spreadsheet: %w", err)
	}
	tabs := make(map[string]int64, len(book.Sheets))
	for _, sheet := range book.Sheets {
		if sheet.Properties != nil {
			tabs[sheet.Properties.Title] = sheet.Properties.SheetId
		}
	}
	title := ""
	if book.Properties != nil {
		title = book.Properties.Title
	}
	return title, tabs, nil
}

func (s realSheets) readValues(ctx context.Context, spreadsheetID, valueRange string, formulas bool) ([][]any, error) {
	render := "UNFORMATTED_VALUE"
	if formulas {
		render = "FORMULA"
	}
	result, err := s.service.Spreadsheets.Values.Get(spreadsheetID, valueRange).
		ValueRenderOption(render).DateTimeRenderOption("SERIAL_NUMBER").Context(ctx).Do()
	if err != nil {
		return nil, fmt.Errorf("read %s: %w", valueRange, err)
	}
	return result.Values, nil
}

func (s realSheets) batchUpdate(ctx context.Context, spreadsheetID string, requests []*sheets.Request) error {
	if len(requests) == 0 {
		return nil
	}
	_, err := s.service.Spreadsheets.BatchUpdate(spreadsheetID, &sheets.BatchUpdateSpreadsheetRequest{Requests: requests}).Context(ctx).Do()
	if err != nil {
		return fmt.Errorf("write spreadsheet: %w", err)
	}
	return nil
}

func requiredTabs() []string {
	return []string{
		layouts[ReportPengiriman].Title, layouts[ReportSosialisasi].Title, layouts[ReportPendistribusian].Title,
		sheetMasterKabKota, sheetFolderDokumentasi,
	}
}

// verifiedWorkbook is the result of checking a spreadsheet.
type verifiedWorkbook struct {
	Title string
	Tabs  map[string]int64
	Map   WorkbookMap
}

// verifyWorkbook checks the tabs and reads Master_KabKota and Folder_Dokumentasi.
func verifyWorkbook(ctx context.Context, api sheetsAPI, spreadsheetID string) (verifiedWorkbook, error) {
	title, tabs, err := api.tabs(ctx, spreadsheetID)
	if err != nil {
		return verifiedWorkbook{}, err
	}
	missing := []string{}
	for _, tab := range requiredTabs() {
		if _, ok := tabs[tab]; !ok {
			missing = append(missing, tab)
		}
	}
	if len(missing) > 0 {
		return verifiedWorkbook{}, ErrWorkbookTabsMissing{Missing: missing}
	}
	master, err := api.readValues(ctx, spreadsheetID, masterRange, false)
	if err != nil {
		return verifiedWorkbook{}, err
	}
	folders, err := api.readValues(ctx, spreadsheetID, folderRange, true)
	if err != nil {
		return verifiedWorkbook{}, err
	}
	workbookMap, err := buildWorkbookMap(master, folders)
	if err != nil {
		return verifiedWorkbook{}, err
	}
	return verifiedWorkbook{Title: title, Tabs: tabs, Map: workbookMap}, nil
}

// IsTabsMissing reports whether err is ErrWorkbookTabsMissing.
func IsTabsMissing(err error) bool {
	var missing ErrWorkbookTabsMissing
	return errors.As(err, &missing)
}
