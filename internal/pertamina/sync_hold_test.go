package pertamina

import "testing"

func TestHeldUntilDistributionDone(t *testing.T) {
	row := 7
	cases := []struct {
		name string
		row  ReportRow
		want bool
	}{
		{"running distribution waits", ReportRow{ReportType: ReportPendistribusian}, true},
		{"sosialisasi of a running Kab/Kota waits", ReportRow{ReportType: ReportSosialisasi, Problems: []string{"Jumlah peserta belum diisi"}}, true},
		{"finished Kab/Kota goes even with gaps", ReportRow{ReportType: ReportSosialisasi, DistributionDone: true, Problems: []string{"Jumlah peserta belum diisi"}}, false},
		{"finished pendistribusian goes", ReportRow{ReportType: ReportPendistribusian, DistributionDone: true}, false},
		{"pengiriman always goes", ReportRow{ReportType: ReportPengiriman}, false},
		{"row already in the sheet keeps updating", ReportRow{ReportType: ReportSosialisasi, SheetRow: &row}, false},
	}
	for _, c := range cases {
		if got := heldUntilDistributionDone(c.row); got != c.want {
			t.Errorf("%s: got %v, want %v", c.name, got, c.want)
		}
	}
}
