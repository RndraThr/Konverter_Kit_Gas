package pertamina

import (
	"strings"
	"time"

	"google.golang.org/api/sheets/v4"
)

// rowValues are the white cells of one report row, already in the sheet's
// spelling (RegionName is the Master_KabKota name).
type rowValues struct {
	RegionName string
	Date       time.Time
	Document   string
	Quantity   *int
	Photo1Link string
	Photo2Link string
	Note       string
	Reporter   string
}

func stringCell(value string) *sheets.CellData {
	value = strings.TrimSpace(value)
	if value == "" {
		return &sheets.CellData{}
	}
	return &sheets.CellData{UserEnteredValue: &sheets.ExtendedValue{StringValue: &value}}
}

func numberCell(value float64) *sheets.CellData {
	return &sheets.CellData{UserEnteredValue: &sheets.ExtendedValue{NumberValue: &value}}
}

// linkCell writes the URL as text and makes the whole text a link.
func linkCell(url string) *sheets.CellData {
	url = strings.TrimSpace(url)
	if url == "" {
		return &sheets.CellData{}
	}
	cell := stringCell(url)
	cell.TextFormatRuns = []*sheets.TextFormatRun{{StartIndex: 0, Format: &sheets.TextFormat{Link: &sheets.Link{Uri: url}}}}
	return cell
}

// cellFields limits each write to the value (and the link of link cells),
// so the sheet's own formatting, validation and protection stay as they are.
const cellFields = "userEnteredValue,textFormatRuns"

func gridRange(sheetID int64, row, startColumn, endColumn int) *sheets.GridRange {
	return &sheets.GridRange{
		SheetId:          sheetID,
		StartRowIndex:    int64(row - 1),
		EndRowIndex:      int64(row),
		StartColumnIndex: int64(startColumn),
		EndColumnIndex:   int64(endColumn),
		// Zero is a valid sheet ID (the first tab), so it must be sent.
		ForceSendFields: []string{"SheetId", "StartRowIndex", "StartColumnIndex"},
	}
}

// buildRowRequests writes column A and the white block from column E of one
// row. Columns B..D (Provinsi, Target, Termin) and the formula columns after
// the block are not part of either range.
func buildRowRequests(sheetID int64, layout sheetLayout, row int, values rowValues) []*sheets.Request {
	block := make([]*sheets.CellData, 0, len(layout.Block))
	for _, field := range layout.Block {
		switch field {
		case fieldDate:
			block = append(block, numberCell(DateSerial(values.Date)))
		case fieldDocument:
			block = append(block, stringCell(values.Document))
		case fieldQuantity:
			if values.Quantity == nil {
				block = append(block, &sheets.CellData{})
			} else {
				block = append(block, numberCell(float64(*values.Quantity)))
			}
		case fieldPhoto1:
			block = append(block, linkCell(values.Photo1Link))
		case fieldPhoto2:
			block = append(block, linkCell(values.Photo2Link))
		case fieldNote:
			block = append(block, stringCell(values.Note))
		case fieldReporter:
			block = append(block, stringCell(values.Reporter))
		}
	}
	return []*sheets.Request{
		{UpdateCells: &sheets.UpdateCellsRequest{
			Range:  gridRange(sheetID, row, 0, 1),
			Rows:   []*sheets.RowData{{Values: []*sheets.CellData{stringCell(values.RegionName)}}},
			Fields: cellFields,
		}},
		{UpdateCells: &sheets.UpdateCellsRequest{
			Range:  gridRange(sheetID, row, 4, 4+len(layout.Block)),
			Rows:   []*sheets.RowData{{Values: block}},
			Fields: cellFields,
		}},
	}
}

// buildClearRequests empties the white cells of a row Konkit wrote before
// (used when a synced report row is deleted). Formulas are left alone.
func buildClearRequests(sheetID int64, layout sheetLayout, row int) []*sheets.Request {
	return []*sheets.Request{
		{UpdateCells: &sheets.UpdateCellsRequest{Range: gridRange(sheetID, row, 0, 1), Fields: cellFields}},
		{UpdateCells: &sheets.UpdateCellsRequest{Range: gridRange(sheetID, row, 4, 4+len(layout.Block)), Fields: cellFields}},
	}
}
