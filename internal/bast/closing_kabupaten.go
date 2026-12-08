package bast

import (
	"fmt"
	"sort"
	"strings"
	"time"
)

// ClosingKabupatenRow adalah satu baris ringkasan varian mesin per lokasi/
// titik serah dalam satu kabupaten/kota (rekapitulasi lintas seluruh titik
// serah pada jadwal, bukan lintas hari seperti Closing Titik Serah).
type ClosingKabupatenRow struct {
	Location     string `json:"location"`
	MachineBrand string `json:"machine_brand"`
	MachineType  string `json:"machine_type"`
	Count        int    `json:"count"`
	// Final: baris berasal dari BA Serah Terima final lokasinya (bukan data
	// distribusi berjalan).
	Final bool `json:"final,omitempty"`
}

// ClosingKabupatenSnapshot adalah bentuk bast_aggregate_documents.snapshot_json
// untuk Closing Kabupaten/Kota.
type ClosingKabupatenSnapshot struct {
	DocumentType          string                `json:"document_type"`
	DocumentDate          string                `json:"document_date"`
	DocumentNumber        string                `json:"document_number"`
	RegencyName           string                `json:"regency_name"`
	RegencyCode           string                `json:"regency_code"`
	ProvinceName          string                `json:"province_name"`
	ConsultantCompanyName string                `json:"consultant_company_name"`
	FiscalYear            int                   `json:"fiscal_year"`
	Logos                 []LogoSnapshot        `json:"logos"`
	Signatories           closingSignatories    `json:"signatories"`
	SignatureMarks        SignatureMarks        `json:"signature_marks,omitempty"`
	Wet                   WetSignature          `json:"wet_signature,omitempty"`
	Rows                  []ClosingKabupatenRow `json:"rows"`
	GrandTotal            int                   `json:"grand_total"`
}

func buildClosingKabupatenSnapshot(ctx DP3Context, settings ScheduleSettings, logos []LogoSnapshot, documentDate string, version int, rows []ClosingKabupatenRow) ClosingKabupatenSnapshot {
	sortedLogos := append([]LogoSnapshot(nil), logos...)
	sort.SliceStable(sortedLogos, func(i, j int) bool { return sortedLogos[i].SortOrder < sortedLogos[j].SortOrder })
	total := 0
	for _, row := range rows {
		total += row.Count
	}
	// The number is always 001: a BA printed again keeps its number; the
	// version is only in the file name (user, 2026-12-08).
	return ClosingKabupatenSnapshot{
		DocumentType:          AggregateDocumentClosingKabupaten,
		DocumentDate:          documentDate,
		DocumentNumber:        formatClosingKabupatenDocumentNumber(ctx.RegencyCode, documentDate, total, 1),
		RegencyName:           ctx.RegencyName,
		RegencyCode:           ctx.RegencyCode,
		ProvinceName:          ctx.ProvinceName,
		ConsultantCompanyName: settings.Consultant(),
		FiscalYear:            ctx.FiscalYear,
		Logos:                 sortedLogos,
		Signatories: closingSignatories{
			AgricultureOfficeName: settings.AgricultureOfficeName,
			AgricultureOfficeNIP:  settings.AgricultureOfficeNIP,
			InstallerName:         settings.InstallerName,
			SupervisorName:        settings.SupervisorName,
			PertaminaRepName:      settings.PertaminaRepName,
			Inline:                settings.SignaturesInline,
		},
		Rows:       rows,
		GrandTotal: total,
	}
}

// formatClosingKabupatenDocumentNumber mengikuti format dokumen referensi:
// {seq}/{jumlahPaket}/{kodeKota}/KKT/CK/{bulanRomawi}/{tahun}, dengan lebar digit
// seq mengikuti jumlah digit totalPaket agar sesuai jumlah penerima per kabupaten.
func formatClosingKabupatenDocumentNumber(regencyCode, documentDate string, totalPaket, sequence int) string {
	date, err := time.Parse("2006-01-02", documentDate)
	if err != nil {
		date = time.Now()
	}
	return fmt.Sprintf("%0*d/%d/%s/KKT/CK/%s/%d", digitWidth(totalPaket), sequence, totalPaket, strings.ToUpper(strings.TrimSpace(regencyCode)), romanMonth(date.Month()), date.Year())
}

// validateClosingKabupatenSettings memeriksa penandatangan; kolom Lokasi /
// Titik Serah diisi dari BA Serah Terima tiap lokasi.
func validateClosingKabupatenSettings(settings ScheduleSettings) error {
	if strings.TrimSpace(settings.AgricultureOfficeName) == "" || strings.TrimSpace(settings.AgricultureOfficeNIP) == "" || strings.TrimSpace(settings.InstallerName) == "" || strings.TrimSpace(settings.SupervisorName) == "" || strings.TrimSpace(settings.PertaminaRepName) == "" {
		return ErrSignatoryRequired
	}
	return nil
}

func validateClosingKabupatenRows(rows []ClosingKabupatenRow) error {
	if len(rows) == 0 {
		return ErrAggregateNoRecipients
	}
	for _, row := range rows {
		if strings.TrimSpace(row.MachineBrand) == "" || strings.TrimSpace(row.MachineType) == "" {
			return ErrVerificationSnapshotIncomplete
		}
	}
	return nil
}

func closingKabupatenValidationStatus(err error) string {
	return dp3ValidationStatus(err)
}

func formatClosingKabupatenFilename(regencyName, documentDate string, version int) string {
	name := strings.ToUpper(strings.Join(strings.Fields(regencyName), " "))
	return fmt.Sprintf("CLOSING KABUPATEN - %s - %s - V%d.pdf", name, documentDate, version)
}
