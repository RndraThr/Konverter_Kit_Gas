package bast

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"konkit/internal/auth"
	"konkit/internal/media"

	"github.com/google/uuid"
	pdfapi "github.com/pdfcpu/pdfcpu/pkg/api"
)

const gasElpijiFolder = "13. GAS ELPIJI"

type gasElpijiRepository interface {
	GetDP3Context(context.Context, string, auth.RegencyScope) (DP3Context, error)
	ListActiveLogos(context.Context, string) ([]LogoSnapshot, error)
	GetScheduleSettings(context.Context, string, auth.RegencyScope) (ScheduleSettings, error)
	GetActiveAggregate(context.Context, string, string, string, auth.RegencyScope) (AggregateDocument, error)
	NextAggregateVersion(context.Context, string, string, string) (int, error)
	ActivateAggregate(context.Context, auth.Principal, AggregateActivation, auth.ClientMeta) (AggregateActivationResult, error)
	RecordAggregateCleanupFailure(context.Context, string, string) error
	GetAggregateByID(context.Context, string, auth.RegencyScope) (AggregateDocument, error)
	ListAggregates(context.Context, string, string, string, auth.RegencyScope) ([]AggregateDocument, error)
	ListActiveAggregatesWithSnapshot(context.Context, string, string, auth.RegencyScope) ([]AggregateWithSnapshot, error)
	RetireAggregate(context.Context, auth.Principal, string, string, auth.RegencyScope, auth.ClientMeta) (AggregateDocument, error)
	ListGasElpijiDrafts(context.Context, string) ([]GasElpijiInput, error)
	GetGasElpijiDraft(context.Context, string, string) (GasElpijiInput, error)
	GetGasElpijiFinalSnapshot(context.Context, string, string, auth.RegencyScope) ([]byte, error)
	SaveGasElpijiDraft(context.Context, auth.Principal, GasElpijiInput) error
	DeleteGasElpijiDraft(context.Context, string, string) error
	GetWetScanImage(context.Context, string, string, string) ([]byte, string, error)
	WetSignatureEnabled(context.Context, string, string, auth.RegencyScope) (bool, error)
}

// GasElpijiService menerbitkan BA Gas Elpiji per penerimaan LPG dan BA
// gabungan seluruh penerimaan satu jadwal kabupaten.
type GasElpijiService struct {
	repository gasElpijiRepository
	storage    media.Storage
}

func NewGasElpijiService(repository gasElpijiRepository, storage media.Storage) *GasElpijiService {
	return &GasElpijiService{repository: repository, storage: storage}
}

// Summary mengembalikan penerimaan aktif (urut tanggal) dan status gabungan.
func (s *GasElpijiService) Summary(ctx context.Context, scheduleID string, scope auth.RegencyScope) (GasElpijiSummary, error) {
	ctxData, err := s.repository.GetDP3Context(ctx, strings.TrimSpace(scheduleID), scope)
	if err != nil {
		return GasElpijiSummary{}, err
	}
	receipts, err := s.receipts(ctx, ctxData.ScheduleID, scope)
	if err != nil {
		return GasElpijiSummary{}, err
	}
	drafts, err := s.repository.ListGasElpijiDrafts(ctx, ctxData.ScheduleID)
	if err != nil {
		return GasElpijiSummary{}, err
	}
	summary := GasElpijiSummary{Receipts: receipts, Drafts: drafts}
	for _, receipt := range receipts {
		summary.TotalCylinders += receipt.Input.CylinderCount
	}
	merged, err := s.repository.ListActiveAggregatesWithSnapshot(ctx, ctxData.ScheduleID, AggregateDocumentGasElpijiMerged, scope)
	if err != nil {
		return GasElpijiSummary{}, err
	}
	if len(merged) > 0 {
		doc := merged[len(merged)-1].Document
		summary.Merged = &doc
		var snapshot GasElpijiMergedSnapshot
		if json.Unmarshal(merged[len(merged)-1].Snapshot, &snapshot) == nil {
			summary.MergedCurrent = mergedMatches(snapshot, receipts)
		}
	}
	return summary, nil
}

func mergedMatches(snapshot GasElpijiMergedSnapshot, receipts []GasElpijiReceipt) bool {
	if len(snapshot.Receipts) != len(receipts) {
		return false
	}
	for i, receipt := range receipts {
		if snapshot.Receipts[i].DocumentID != receipt.Document.ID || snapshot.Receipts[i].Checksum != receipt.Document.Checksum {
			return false
		}
	}
	return true
}

// Preview merender satu penerimaan dari isian yang belum disimpan.
func (s *GasElpijiService) Preview(ctx context.Context, input GasElpijiInput, scope auth.RegencyScope) (AggregatePreview, error) {
	snapshot, ctxData, err := s.snapshot(ctx, input, false, scope)
	if err != nil {
		return AggregatePreview{}, err
	}
	images, err := s.decorate(ctx, ctxData.ScheduleID, &snapshot)
	if err != nil {
		return AggregatePreview{}, err
	}
	rendered, err := s.render(ctx, []GasElpijiSnapshot{snapshot}, images)
	if err != nil {
		return AggregatePreview{}, err
	}
	// Pindai lengkap: preview menampilkan pindaian yang cocok bila ada.
	rendered.PDF, rendered.PageCount = fullScanPreview(snapshot.Wet, rendered.PDF, rendered.PageCount)
	hash := sha256.Sum256(rendered.PDF)
	return AggregatePreview{PDF: rendered.PDF, Filename: formatGasElpijiFilename(ctxData.RegencyName, snapshot.DocumentDate, 1), RecipientCount: snapshot.CylinderCount, PageCount: rendered.PageCount, Checksum: hex.EncodeToString(hash[:])}, nil
}

// Finalize menyimpan satu penerimaan sebagai dokumen tanggalnya (versi naik
// bila isian tanggal itu diubah).
func (s *GasElpijiService) Finalize(ctx context.Context, actor auth.Principal, input GasElpijiInput, scope auth.RegencyScope, meta auth.ClientMeta) (AggregateDocument, error) {
	snapshot, ctxData, err := s.snapshot(ctx, input, true, scope)
	if err != nil {
		return AggregateDocument{}, err
	}
	images, err := s.decorate(ctx, ctxData.ScheduleID, &snapshot)
	if err != nil {
		return AggregateDocument{}, err
	}
	wet := snapshot.Wet
	rendered, err := s.render(ctx, []GasElpijiSnapshot{snapshot}, images)
	if err != nil {
		return AggregateDocument{}, err
	}
	// Pindai lengkap: PDF final adalah hasil pindaian BA yang ditandatangani.
	if rendered.PDF, err = fullScanFinalPDF(wet, rendered.PDF); err != nil {
		return AggregateDocument{}, err
	}
	rendered.PDF, rendered.PageCount = fullScanPreview(wet, rendered.PDF, rendered.PageCount)
	doc, err := s.store(ctx, actor, ctxData, AggregateDocumentGasElpiji, snapshot.DocumentDate, snapshot, rendered, snapshot.CylinderCount, scope, meta,
		func(version int) string {
			return formatGasElpijiFilename(ctxData.RegencyName, snapshot.DocumentDate, version)
		})
	if err != nil {
		return AggregateDocument{}, err
	}
	// Isian sudah tersimpan di dokumen; draf tanggal ini tidak diperlukan lagi.
	_ = s.repository.DeleteGasElpijiDraft(ctx, ctxData.ScheduleID, snapshot.DocumentDate)
	return doc, nil
}

// SaveDraft menyimpan isian yang belum difinalisasi agar halaman tanda tangan
// basah dan editor tanda tangan (yang dirender per jadwal dan tanggal) memakai
// isian yang sama dengan finalisasi nanti.
func (s *GasElpijiService) SaveDraft(ctx context.Context, actor auth.Principal, input GasElpijiInput, scope auth.RegencyScope) error {
	if err := input.normalize(); err != nil {
		return err
	}
	ctxData, err := s.repository.GetDP3Context(ctx, input.ScheduleID, scope)
	if err != nil {
		return err
	}
	input.ScheduleID = ctxData.ScheduleID
	return s.repository.SaveGasElpijiDraft(ctx, actor, input)
}

// DeleteDraft menghapus draf penerimaan satu tanggal (draf yang salah
// tanggal, misalnya); penerimaan yang sudah final tidak tersentuh.
func (s *GasElpijiService) DeleteDraft(ctx context.Context, scheduleID, date string, scope auth.RegencyScope) error {
	date = strings.TrimSpace(date)
	if _, err := time.Parse("2006-01-02", date); err != nil {
		return ErrInvalidInput
	}
	ctxData, err := s.repository.GetDP3Context(ctx, strings.TrimSpace(scheduleID), scope)
	if err != nil {
		return err
	}
	return s.repository.DeleteGasElpijiDraft(ctx, ctxData.ScheduleID, date)
}

// savedInput returns the input of one date: its draft, else the input of its
// last final. Finalizing deletes the draft, so a new scan (or the stale check)
// of a final BA finds its input only there. A cancelled BA does not count.
func (s *GasElpijiService) savedInput(ctx context.Context, scheduleID, date string, scope auth.RegencyScope) (GasElpijiInput, error) {
	input, err := s.repository.GetGasElpijiDraft(ctx, scheduleID, date)
	if errors.Is(err, ErrNotFound) {
		raw, finalErr := s.repository.GetGasElpijiFinalSnapshot(ctx, scheduleID, date, scope)
		if finalErr != nil {
			return GasElpijiInput{}, finalErr
		}
		var snapshot GasElpijiSnapshot
		if err := json.Unmarshal(raw, &snapshot); err != nil {
			return GasElpijiInput{}, fmt.Errorf("decode gas elpiji snapshot of %s: %w", date, err)
		}
		input = snapshot.input(scheduleID)
	} else if err != nil {
		return GasElpijiInput{}, err
	}
	input.ScheduleID, input.DocumentDate = scheduleID, date
	return input, nil
}

// SignaturePreview merender BA satu tanggal untuk editor tanda tangan dan
// halaman tanda tangan basah: dari draf, penerimaan final, atau isian kosong.
func (s *GasElpijiService) SignaturePreview(ctx context.Context, scheduleID, date string, scope auth.RegencyScope) (AggregatePreview, error) {
	scheduleID, date = strings.TrimSpace(scheduleID), strings.TrimSpace(date)
	input, err := s.savedInput(ctx, scheduleID, date, scope)
	if err != nil && !errors.Is(err, ErrNotFound) {
		return AggregatePreview{}, err
	}
	input.ScheduleID, input.DocumentDate = scheduleID, date
	return s.Preview(ctx, input, scope)
}

// MergedPreview menggabungkan semua penerimaan aktif menjadi satu PDF.
func (s *GasElpijiService) MergedPreview(ctx context.Context, scheduleID string, scope auth.RegencyScope) (AggregatePreview, error) {
	merged, ctxData, err := s.mergedSnapshot(ctx, scheduleID, scope)
	if err != nil {
		return AggregatePreview{}, err
	}
	images, err := s.mergedImages(ctx, ctxData.ScheduleID, &merged)
	if err != nil {
		return AggregatePreview{}, err
	}
	rendered, err := s.renderMerged(ctx, merged, images)
	if err != nil {
		return AggregatePreview{}, err
	}
	hash := sha256.Sum256(rendered.PDF)
	return AggregatePreview{PDF: rendered.PDF, Filename: formatGasElpijiMergedFilename(ctxData.RegencyName, 1), RecipientCount: merged.TotalCylinders, PageCount: rendered.PageCount, Checksum: hex.EncodeToString(hash[:])}, nil
}

// FinalizeMerged menyimpan BA gabungan. Kuncinya tanggal mulai jadwal agar
// selalu satu dokumen aktif; penggabungan ulang menaikkan versinya.
func (s *GasElpijiService) FinalizeMerged(ctx context.Context, actor auth.Principal, scheduleID string, scope auth.RegencyScope, meta auth.ClientMeta) (AggregateDocument, error) {
	merged, ctxData, err := s.mergedSnapshot(ctx, scheduleID, scope)
	if err != nil {
		return AggregateDocument{}, err
	}
	images, err := s.mergedImages(ctx, ctxData.ScheduleID, &merged)
	if err != nil {
		return AggregateDocument{}, err
	}
	rendered, err := s.renderMerged(ctx, merged, images)
	if err != nil {
		return AggregateDocument{}, err
	}
	return s.store(ctx, actor, ctxData, AggregateDocumentGasElpijiMerged, ctxData.StartDate, merged, rendered, merged.TotalCylinders, scope, meta,
		func(version int) string { return formatGasElpijiMergedFilename(ctxData.RegencyName, version) })
}

// Documents mengembalikan riwayat versi penerimaan satu tanggal.
func (s *GasElpijiService) Documents(ctx context.Context, scheduleID, documentDate string, scope auth.RegencyScope) ([]AggregateDocument, error) {
	return s.repository.ListAggregates(ctx, strings.TrimSpace(scheduleID), AggregateDocumentGasElpiji, strings.TrimSpace(documentDate), scope)
}

// MergedDocuments mengembalikan riwayat versi BA gabungan.
func (s *GasElpijiService) MergedDocuments(ctx context.Context, scheduleID string, scope auth.RegencyScope) ([]AggregateDocument, error) {
	ctxData, err := s.repository.GetDP3Context(ctx, strings.TrimSpace(scheduleID), scope)
	if err != nil {
		return nil, err
	}
	return s.repository.ListAggregates(ctx, ctxData.ScheduleID, AggregateDocumentGasElpijiMerged, ctxData.StartDate, scope)
}

// FinalizeDraft finalizes a date from its saved input (the draft, or the last
// final when the scan of a final BA is replaced): used once the signed scan of
// that date is stored (uploading is finalizing).
func (s *GasElpijiService) FinalizeDraft(ctx context.Context, actor auth.Principal, scheduleID, date string, scope auth.RegencyScope, meta auth.ClientMeta) (AggregateDocument, error) {
	input, err := s.savedInput(ctx, strings.TrimSpace(scheduleID), strings.TrimSpace(date), scope)
	if err != nil {
		return AggregateDocument{}, err
	}
	return s.Finalize(ctx, actor, input, scope, meta)
}

// Cancel membatalkan penerimaan yang salah input; berkasnya dihapus dari
// penyimpanan dan penerimaan itu tidak lagi ikut digabung.
func (s *GasElpijiService) Cancel(ctx context.Context, actor auth.Principal, id string, scope auth.RegencyScope, meta auth.ClientMeta) error {
	doc, err := s.repository.RetireAggregate(ctx, actor, strings.TrimSpace(id), AggregateDocumentGasElpiji, scope, meta)
	if err != nil {
		return err
	}
	_ = s.repository.DeleteGasElpijiDraft(ctx, doc.ScheduleID, doc.DocumentDate)
	if doc.StorageKey != "" {
		if deleteErr := s.storage.Delete(ctx, doc.StorageKey); deleteErr != nil {
			_ = s.repository.RecordAggregateCleanupFailure(context.Background(), doc.ID, fmt.Sprintf("cleanup cancelled storage key %s: %v", doc.StorageKey, deleteErr))
		}
	}
	return nil
}

func (s *GasElpijiService) Open(ctx context.Context, id string, scope auth.RegencyScope) (AggregateContent, error) {
	doc, err := s.repository.GetAggregateByID(ctx, strings.TrimSpace(id), scope)
	if err != nil {
		return AggregateContent{}, err
	}
	if doc.DocumentType != AggregateDocumentGasElpiji && doc.DocumentType != AggregateDocumentGasElpijiMerged {
		return AggregateContent{}, ErrNotFound
	}
	reader, err := s.storage.Open(ctx, doc.StorageKey)
	if err != nil {
		return AggregateContent{}, err
	}
	return AggregateContent{Reader: reader, Filename: doc.Filename}, nil
}

func (s *GasElpijiService) receipts(ctx context.Context, scheduleID string, scope auth.RegencyScope) ([]GasElpijiReceipt, error) {
	rows, err := s.repository.ListActiveAggregatesWithSnapshot(ctx, scheduleID, AggregateDocumentGasElpiji, scope)
	if err != nil {
		return nil, err
	}
	receipts := make([]GasElpijiReceipt, 0, len(rows))
	for _, row := range rows {
		var snapshot GasElpijiSnapshot
		if err := json.Unmarshal(row.Snapshot, &snapshot); err != nil {
			return nil, fmt.Errorf("decode gas elpiji snapshot %s: %w", row.Document.ID, err)
		}
		receipts = append(receipts, GasElpijiReceipt{Document: row.Document, Input: snapshot.input(scheduleID), WetScanned: snapshot.Wet.Scanned, FullScanned: snapshot.Wet.Full, snapshot: snapshot})
	}
	return receipts, nil
}

func (s *GasElpijiService) snapshot(ctx context.Context, input GasElpijiInput, requireComplete bool, scope auth.RegencyScope) (GasElpijiSnapshot, DP3Context, error) {
	if err := input.normalize(); err != nil {
		return GasElpijiSnapshot{}, DP3Context{}, err
	}
	if requireComplete && !input.complete() {
		return GasElpijiSnapshot{}, DP3Context{}, ErrGasElpijiIncomplete
	}
	ctxData, err := s.repository.GetDP3Context(ctx, input.ScheduleID, scope)
	if err != nil {
		return GasElpijiSnapshot{}, DP3Context{}, err
	}
	if err := validateDP3Context(ctxData); err != nil {
		return GasElpijiSnapshot{}, DP3Context{}, err
	}
	settings, err := s.repository.GetScheduleSettings(ctx, ctxData.ScheduleID, scope)
	if err != nil {
		return GasElpijiSnapshot{}, DP3Context{}, err
	}
	logos, err := s.repository.ListActiveLogos(ctx, ctxData.ProgramID)
	if err != nil {
		return GasElpijiSnapshot{}, DP3Context{}, err
	}
	if len(logos) == 0 {
		return GasElpijiSnapshot{}, DP3Context{}, ErrBrandingNotConfigured
	}
	snapshot := buildGasElpijiSnapshot(ctxData, settings, logos, input)
	if requireComplete && !snapshot.signersComplete() {
		return GasElpijiSnapshot{}, DP3Context{}, ErrGasElpijiIncomplete
	}
	return snapshot, ctxData, nil
}

func (s *GasElpijiService) mergedSnapshot(ctx context.Context, scheduleID string, scope auth.RegencyScope) (GasElpijiMergedSnapshot, DP3Context, error) {
	ctxData, err := s.repository.GetDP3Context(ctx, strings.TrimSpace(scheduleID), scope)
	if err != nil {
		return GasElpijiMergedSnapshot{}, DP3Context{}, err
	}
	if err := validateDP3Context(ctxData); err != nil {
		return GasElpijiMergedSnapshot{}, DP3Context{}, err
	}
	if !validRequiredDate(ctxData.StartDate) {
		return GasElpijiMergedSnapshot{}, DP3Context{}, ErrInvalidInput
	}
	receipts, err := s.receipts(ctx, ctxData.ScheduleID, scope)
	if err != nil {
		return GasElpijiMergedSnapshot{}, DP3Context{}, err
	}
	if len(receipts) == 0 {
		return GasElpijiMergedSnapshot{}, DP3Context{}, ErrGasElpijiNoReceipts
	}
	merged := GasElpijiMergedSnapshot{DocumentType: AggregateDocumentGasElpijiMerged}
	for _, receipt := range receipts {
		merged.Receipts = append(merged.Receipts, GasElpijiMergedReceipt{DocumentID: receipt.Document.ID, Checksum: receipt.Document.Checksum, Snapshot: receipt.snapshot, storageKey: receipt.Document.StorageKey})
		merged.TotalCylinders += receipt.snapshot.CylinderCount
	}
	return merged, ctxData, nil
}

func (m GasElpijiMergedSnapshot) pages() []GasElpijiSnapshot {
	pages := make([]GasElpijiSnapshot, len(m.Receipts))
	for i, receipt := range m.Receipts {
		pages[i] = receipt.Snapshot
	}
	return pages
}

// renderMerged merender BA gabungan. Penerimaan yang dipindai lengkap ikut
// sebagai PDF finalnya (pindaian) apa adanya; penerimaan lain dirender dari
// snapshot, lalu semuanya disambung berurutan.
func (s *GasElpijiService) renderMerged(ctx context.Context, merged GasElpijiMergedSnapshot, images map[string][]byte) (RenderedAggregate, error) {
	full := false
	for _, receipt := range merged.Receipts {
		full = full || receipt.Snapshot.Wet.Full
	}
	if !full {
		return s.render(ctx, merged.pages(), images)
	}
	var parts [][]byte
	var pending []GasElpijiSnapshot
	flush := func() error {
		if len(pending) == 0 {
			return nil
		}
		rendered, err := s.render(ctx, pending, images)
		if err != nil {
			return err
		}
		parts, pending = append(parts, rendered.PDF), nil
		return nil
	}
	for _, receipt := range merged.Receipts {
		if !receipt.Snapshot.Wet.Full {
			pending = append(pending, receipt.Snapshot)
			continue
		}
		if err := flush(); err != nil {
			return RenderedAggregate{}, err
		}
		pdf, err := s.readStored(ctx, receipt.storageKey)
		if err != nil {
			return RenderedAggregate{}, err
		}
		parts = append(parts, pdf)
	}
	if err := flush(); err != nil {
		return RenderedAggregate{}, err
	}
	return mergePDFs(parts)
}

func (s *GasElpijiService) readStored(ctx context.Context, key string) ([]byte, error) {
	if key == "" {
		return nil, ErrNotFound
	}
	reader, err := s.storage.Open(ctx, key)
	if err != nil {
		return nil, err
	}
	defer reader.Close()
	return io.ReadAll(reader)
}

// mergePDFs menyambung beberapa PDF menjadi satu.
func mergePDFs(parts [][]byte) (RenderedAggregate, error) {
	if len(parts) == 1 {
		pages, err := pdfPageCount(parts[0])
		return RenderedAggregate{PDF: parts[0], PageCount: pages}, err
	}
	readers := make([]io.ReadSeeker, len(parts))
	for i, part := range parts {
		readers[i] = bytes.NewReader(part)
	}
	var out bytes.Buffer
	if err := pdfapi.MergeRaw(readers, &out, false, nil); err != nil {
		return RenderedAggregate{}, fmt.Errorf("merge gas elpiji pdf: %w", err)
	}
	pages, err := pdfPageCount(out.Bytes())
	if err != nil {
		return RenderedAggregate{}, err
	}
	return RenderedAggregate{PDF: out.Bytes(), PageCount: pages}, nil
}

func (s *GasElpijiService) render(ctx context.Context, snapshots []GasElpijiSnapshot, images map[string][]byte) (RenderedAggregate, error) {
	var logos []LogoSnapshot
	for _, snapshot := range snapshots {
		if !snapshot.Wet.Scanned {
			logos = append(logos, snapshot.Logos...)
		}
	}
	logoBytes, err := loadLogoBytes(ctx, s.storage, logos)
	if err != nil {
		return RenderedAggregate{}, err
	}
	mergeImages(logoBytes, images)
	return RenderGasElpiji(snapshots, logoBytes)
}

// decorate melengkapi snapshot satu penerimaan dengan tanda tangan digital dan
// status tanda tangan basah, lalu mengembalikan gambar yang perlu dirender.
func (s *GasElpijiService) decorate(ctx context.Context, scheduleID string, snapshot *GasElpijiSnapshot) (map[string][]byte, error) {
	marks, markImages, err := loadSignatoryMarks(ctx, s.repository, scheduleID, gasElpijiDocumentKey)
	if err != nil {
		return nil, err
	}
	snapshot.SignatureMarks = marks
	wet, wetImages, err := loadWetSignature(ctx, s.repository, scheduleID, gasElpijiDocumentKey, snapshot.DocumentDate, *snapshot)
	if err != nil {
		return nil, err
	}
	snapshot.Wet = wet
	images := map[string][]byte{}
	mergeImages(images, markImages)
	if data, ok := wetImages[wetScanImageKey]; ok {
		images[gasElpijiScanKey(snapshot.DocumentDate)] = data
	}
	return images, nil
}

// mergedImages mengumpulkan gambar tanda tangan digital dan pindaian setiap
// penerimaan untuk BA gabungan. Penerimaan tanpa pindaian (atau pindaiannya
// sudah diganti) memakai halaman buatan sistem: tanda tangan basah tidak lagi
// wajib diunggah (2026-12-08).
func (s *GasElpijiService) mergedImages(ctx context.Context, scheduleID string, merged *GasElpijiMergedSnapshot) (map[string][]byte, error) {
	_, markImages, err := loadSignatoryMarks(ctx, s.repository, scheduleID, gasElpijiDocumentKey)
	if err != nil {
		return nil, err
	}
	images := map[string][]byte{}
	mergeImages(images, markImages)
	for i := range merged.Receipts {
		page := &merged.Receipts[i].Snapshot
		if page.Wet.Full {
			// Dipindai lengkap: PDF finalnya disambung apa adanya.
			continue
		}
		if !page.Wet.Scanned {
			continue
		}
		scan, code, err := s.repository.GetWetScanImage(ctx, scheduleID, gasElpijiDocumentKey, page.DocumentDate)
		if err != nil {
			return nil, err
		}
		if len(scan) == 0 || code != page.Wet.Code {
			// A scan replaced since: the receipt's system page is used.
			page.Wet.Scanned = false
			continue
		}
		images[gasElpijiScanKey(page.DocumentDate)] = scan
	}
	return images, nil
}

// store mengunggah PDF ke folder BA Gas Elpiji lalu mengaktifkannya; isi yang
// sama dengan dokumen aktif tidak membuat versi baru.
func (s *GasElpijiService) store(ctx context.Context, actor auth.Principal, ctxData DP3Context, documentType, documentDate string, snapshot any, rendered RenderedAggregate, count int, scope auth.RegencyScope, meta auth.ClientMeta, filenameFor func(int) string) (AggregateDocument, error) {
	hash := sha256.Sum256(rendered.PDF)
	checksum := hex.EncodeToString(hash[:])
	active, activeErr := s.repository.GetActiveAggregate(ctx, ctxData.ScheduleID, documentType, documentDate, scope)
	if activeErr != nil && !errors.Is(activeErr, ErrNotFound) {
		return AggregateDocument{}, activeErr
	}
	if activeErr == nil && active.Checksum == checksum {
		return active, nil
	}
	version, err := s.repository.NextAggregateVersion(ctx, ctxData.ScheduleID, documentType, documentDate)
	if err != nil {
		return AggregateDocument{}, err
	}
	snapshotJSON, err := json.Marshal(snapshot)
	if err != nil {
		return AggregateDocument{}, err
	}
	filename := filenameFor(version)
	folderPath, err := media.BuildFolderPath(media.FolderPathInput{
		ProgramType: ctxData.ProgramType, ZoneName: ctxData.ZoneName, RegencyName: ctxData.RegencyName,
		Category: media.FolderBA, Child: gasElpijiFolder,
	})
	if err != nil {
		return AggregateDocument{}, err
	}
	storageKey, _, _, err := media.PutNamed(ctx, s.storage, uuid.NewString(), filename, folderPath, bytes.NewReader(rendered.PDF))
	if err != nil {
		return AggregateDocument{}, err
	}
	expectedActiveID := ""
	if activeErr == nil {
		expectedActiveID = active.ID
	}
	activated, err := s.repository.ActivateAggregate(ctx, actor, AggregateActivation{
		ScheduleID: ctxData.ScheduleID, ProgramID: ctxData.ProgramID, RegencyID: ctxData.RegencyID,
		DocumentType: documentType, DocumentDate: documentDate, Filename: filename,
		RecipientCount: count, PageCount: rendered.PageCount, Checksum: checksum,
		StorageKey: storageKey, Snapshot: snapshotJSON, ExpectedVersion: version, ExpectedActiveID: expectedActiveID,
	}, meta)
	if err != nil {
		_ = s.storage.Delete(context.Background(), storageKey)
		return AggregateDocument{}, err
	}
	if activated.Unchanged {
		_ = s.storage.Delete(context.Background(), storageKey)
		return activated.Document, nil
	}
	if activated.OldStorageKey != "" && activated.OldStorageKey != storageKey {
		if deleteErr := s.storage.Delete(ctx, activated.OldStorageKey); deleteErr != nil {
			_ = s.repository.RecordAggregateCleanupFailure(context.Background(), activated.Document.ID, fmt.Sprintf("cleanup old storage key %s: %v", activated.OldStorageKey, deleteErr))
		}
	}
	return activated.Document, nil
}
