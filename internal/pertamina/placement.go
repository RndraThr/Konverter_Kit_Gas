package pertamina

import (
	"errors"
	"sort"
	"strings"
)

// ErrSheetFull means the Input_* sheet has no free row left before row 1005.
var ErrSheetFull = errors.New("the input sheet has no free row left")

// sheetRow is one data row of an Input_* sheet as read back (columns A..end of
// the white block, unformatted values, dates as serial numbers).
type sheetRow struct {
	Number   int
	Region   string
	Date     float64
	Document string
	Used     bool
	// Blank: only column A (Kab/Kota) holds something, the white block is
	// empty. Such a row is a slot prepared for that Kab/Kota and may be filled.
	Blank bool
}

// parseSheetRows reads values of A6:<block end>; values[i] is sheet row 6+i.
func parseSheetRows(layout sheetLayout, values [][]any) []sheetRow {
	documentIndex := -1
	if column, ok := layout.columnOf(fieldDocument); ok {
		documentIndex = int(column[0] - 'A')
	}
	rows := make([]sheetRow, 0, len(values))
	for i, value := range values {
		row := sheetRow{Number: firstDataRow + i, Region: cellString(value, 0)}
		if date, ok := cellNumber(value, 4); ok {
			row.Date = date
		}
		if documentIndex >= 0 {
			row.Document = cellString(value, documentIndex)
		}
		// A row counts as used when column A or any white block cell holds something,
		// so a half-filled manual row is never overwritten.
		filled := false
		for column := 4; column < 4+len(layout.Block) && !filled; column++ {
			filled = cellString(value, column) != ""
		}
		row.Used = row.Region != "" || filled
		row.Blank = row.Region != "" && !filled
		rows = append(rows, row)
	}
	return rows
}

// placementInput is one Konkit report row to place in the sheet.
type placementInput struct {
	ID         string
	RegionKey  string // NormalizeRegionName of the Kab/Kota
	Document   string
	DateSerial float64
	LastRow    int // sheet row used by the previous sync, 0 if never synced
}

// placement is where a report row goes and which term (Termin ke-) it gets.
type placement struct {
	ID       string
	Row      int
	Term     int
	Existing bool
}

func documentKey(document string) string {
	return strings.ToUpper(strings.Join(strings.Fields(document), ""))
}

func firstBlank(existing []sheetRow, claimed map[int]bool, regionKey string) (sheetRow, bool) {
	for _, row := range existing {
		if row.Blank && !claimed[row.Number] && NormalizeRegionName(row.Region) == regionKey {
			return row, true
		}
	}
	return sheetRow{}, false
}

// locateExisting finds the sheet row that still holds a record written
// earlier (used to clear a deleted row); it never proposes a new row.
func locateExisting(layout sheetLayout, existing []sheetRow, input placementInput) (int, bool) {
	placements, err := planPlacements(layout, existing, []placementInput{input})
	if err != nil || len(placements) == 0 || !placements[0].Existing {
		return 0, false
	}
	return placements[0].Row, true
}

// planPlacements finds the sheet row of every input: the row of the previous
// sync when it still holds the same record, else a row with the same natural
// key (Kab/Kota + document number, + date for Pendistribusian, or Kab/Kota +
// date for Sosialisasi), else
// the row of the previous sync when it still holds the same Kab/Kota (the
// record was edited in Konkit), else a row that only names the same Kab/Kota,
// else the next free row after the last used one. Rows never written by Konkit are
// only reused when their natural key matches, so manual entries stay intact.
func planPlacements(layout sheetLayout, existing []sheetRow, inputs []placementInput) ([]placement, error) {
	_, hasDocument := layout.columnOf(fieldDocument)
	byNumber := map[int]sheetRow{}
	lastUsed := firstDataRow - 1
	for _, row := range existing {
		byNumber[row.Number] = row
		if row.Used && row.Number > lastUsed {
			lastUsed = row.Number
		}
	}
	matches := func(row sheetRow, input placementInput) bool {
		if !row.Used || NormalizeRegionName(row.Region) != input.RegionKey {
			return false
		}
		if hasDocument {
			same := documentKey(row.Document) != "" && documentKey(row.Document) == documentKey(input.Document)
			// Pendistribusian has one row per handover day under the same BAST number.
			if layout.Type == ReportPendistribusian {
				return same && row.Date == input.DateSerial
			}
			return same
		}
		return row.Date == input.DateSerial
	}

	claimed := map[int]bool{}
	result := make([]placement, len(inputs))
	pending := []int{}
	for i, input := range inputs {
		result[i] = placement{ID: input.ID}
		if row, ok := byNumber[input.LastRow]; ok && input.LastRow > 0 && matches(row, input) {
			result[i].Row, result[i].Existing = row.Number, true
			claimed[row.Number] = true
			continue
		}
		pending = append(pending, i)
	}
	unplaced := []int{}
	for _, i := range pending {
		input := inputs[i]
		found := false
		for _, row := range existing {
			if !claimed[row.Number] && matches(row, input) {
				result[i].Row, result[i].Existing = row.Number, true
				claimed[row.Number] = true
				found = true
				break
			}
		}
		if !found {
			unplaced = append(unplaced, i)
		}
	}
	// A record edited in Konkit since its last sync (number filled in or changed,
	// date moved) no longer matches by natural key, and a row without a document
	// number never does. Its previous row still belongs to it while that row holds
	// the same Kab/Kota, so it is updated in place instead of appended again.
	next := lastUsed + 1
	for _, i := range unplaced {
		input := inputs[i]
		if row, ok := byNumber[input.LastRow]; ok && input.LastRow > 0 && !claimed[row.Number] &&
			row.Used && NormalizeRegionName(row.Region) == input.RegionKey {
			result[i].Row, result[i].Existing = row.Number, true
			claimed[row.Number] = true
			continue
		}
		// A row that only names this Kab/Kota (typed in advance, or left after
		// its values were cleared) is filled instead of adding a new row.
		if row, ok := firstBlank(existing, claimed, input.RegionKey); ok {
			result[i].Row, result[i].Existing = row.Number, true
			claimed[row.Number] = true
			continue
		}
		if next > lastDataRow {
			return nil, ErrSheetFull
		}
		result[i].Row = next
		next++
	}

	// Termin ke- = number of rows of the same Kab/Kota up to and including this row,
	// exactly as the sheet's COUNTIF formula counts it.
	regionAt := map[int]string{}
	for _, row := range existing {
		if row.Used && row.Region != "" {
			regionAt[row.Number] = NormalizeRegionName(row.Region)
		}
	}
	for i, p := range result {
		regionAt[p.Row] = inputs[i].RegionKey
	}
	numbers := make([]int, 0, len(regionAt))
	for number := range regionAt {
		numbers = append(numbers, number)
	}
	sort.Ints(numbers)
	for i := range result {
		term := 0
		for _, number := range numbers {
			if number > result[i].Row {
				break
			}
			if regionAt[number] == inputs[i].RegionKey {
				term++
			}
		}
		result[i].Term = term
	}
	return result, nil
}
