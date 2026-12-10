package bast

import (
	"context"
	"testing"
)

type scannedRepository struct{}

func (scannedRepository) ResolveFullScan(context.Context, string, string, string) (bool, []byte, string, error) {
	return true, []byte("%PDF-scan"), "", nil
}

// The "Template" view asks for the BA made from the data: the signed scan of
// the date is left out, while the usual preview shows the scan.
func TestTemplatePreviewLeavesOutTheSignedScan(t *testing.T) {
	snapshot := map[string]any{"n": 1}
	full, _, err := loadWetSignature(context.Background(), scannedRepository{}, "s", "servis-berkala", "2026-12-03", snapshot)
	if err != nil || !full.Full {
		t.Fatalf("preview wet=%+v err=%v", full, err)
	}
	template, _, err := loadWetSignature(WithTemplate(context.Background()), scannedRepository{}, "s", "servis-berkala", "2026-12-03", snapshot)
	if err != nil || template.Full || len(template.FullPDF) != 0 {
		t.Fatalf("template wet=%+v err=%v", template, err)
	}
}
