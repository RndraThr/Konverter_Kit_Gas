package pertamina

import "testing"

func TestHeldUntilComplete(t *testing.T) {
	row := 7
	cases := []struct {
		name string
		row  ReportRow
		want bool
	}{
		{"incomplete pendistribusian waits", ReportRow{ReportType: ReportPendistribusian, Problems: []string{"Foto BAST belum dipilih"}}, true},
		{"incomplete sosialisasi waits", ReportRow{ReportType: ReportSosialisasi, Problems: []string{"Jumlah peserta belum diisi"}}, true},
		{"complete pendistribusian goes", ReportRow{ReportType: ReportPendistribusian}, false},
		{"incomplete pengiriman still goes", ReportRow{ReportType: ReportPengiriman, Problems: []string{"No. Surat Jalan / DO belum diisi"}}, false},
		{"row already in the sheet keeps updating", ReportRow{ReportType: ReportSosialisasi, SheetRow: &row, Problems: []string{"x"}}, false},
	}
	for _, c := range cases {
		if got := heldUntilComplete(c.row); got != c.want {
			t.Errorf("%s: got %v, want %v", c.name, got, c.want)
		}
	}
}
