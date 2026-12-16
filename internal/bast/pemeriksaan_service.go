package bast

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"konkit/internal/auth"
	"konkit/internal/media"

	"github.com/google/uuid"
)

const pemeriksaanFolder = "10. BA PEMERIKSAAN"

type pemeriksaanRepository interface {
	GetDP3Context(context.Context, string, auth.RegencyScope) (DP3Context, error)
	SaveSchedulePONumber(context.Context, auth.Principal, string, string, string, string, auth.ClientMeta) error
	ListPlannedPackageRows(context.Context, string, auth.RegencyScope) ([]ClosingKabupatenRow, int, error)
	ListActiveLogos(context.Context, string) ([]LogoSnapshot, error)
	GetScheduleSettings(context.Context, string, auth.RegencyScope) (ScheduleSettings, error)
	GetPemeriksaanProfile(context.Context, string) (PemeriksaanProfile, error)
	UpsertPemeriksaanProfile(context.Context, auth.Principal, PemeriksaanProfile, auth.ClientMeta) (PemeriksaanProfile, error)
	GetActiveAggregate(context.Context, string, string, string, auth.RegencyScope) (AggregateDocument, error)
	NextAggregateVersion(context.Context, string, string, string) (int, error)
	ActivateAggregate(context.Context, auth.Principal, AggregateActivation, auth.ClientMeta) (AggregateActivationResult, error)
	RecordAggregateCleanupFailure(context.Context, string, string) error
	GetAggregateByID(context.Context, string, auth.RegencyScope) (AggregateDocument, error)
	ListAggregatesByTypePrefix(context.Context, string, string, string, auth.RegencyScope) ([]AggregateDocument, error)
	itemResolverRepository
}

// PemeriksaanService menerbitkan BA Pemeriksaan Barang: satu template, satu
// dokumen berversi per form barang. Preview menggabungkan semua form ke satu
// PDF agar mudah diperiksa sekaligus.
type PemeriksaanService struct {
	repository pemeriksaanRepository
	storage    media.Storage
}

func NewPemeriksaanService(repository pemeriksaanRepository, storage media.Storage) *PemeriksaanService {
	return &PemeriksaanService{repository: repository, storage: storage}
}

func (s *PemeriksaanService) Profile(ctx context.Context, programID string) (PemeriksaanProfile, error) {
	programID = strings.TrimSpace(programID)
	if programID == "" {
		return PemeriksaanProfile{}, ErrInvalidInput
	}
	return s.repository.GetPemeriksaanProfile(ctx, programID)
}

func (s *PemeriksaanService) SaveProfile(ctx context.Context, actor auth.Principal, profile PemeriksaanProfile, meta auth.ClientMeta) (PemeriksaanProfile, error) {
	if err := profile.normalize(); err != nil {
		return PemeriksaanProfile{}, err
	}
	current, err := s.repository.GetPemeriksaanProfile(ctx, profile.ProgramID)
	if err != nil {
		return PemeriksaanProfile{}, err
	}
	// Removing a form drops a BA every kabupaten prints: super admin only.
	if !actor.IsSuperAdmin() && len(removedForms(current.Forms, profile.Forms)) > 0 {
		return PemeriksaanProfile{}, ErrFormDeleteForbidden
	}
	return s.repository.UpsertPemeriksaanProfile(ctx, actor, profile, meta)
}

// SaveKabupatenPO stores the kabupaten's own No. PO of an item whose number
// differs per kabupaten; an empty number clears it.
func (s *PemeriksaanService) SaveKabupatenPO(ctx context.Context, actor auth.Principal, scheduleID string, po KabupatenPO, scope auth.RegencyScope, meta auth.ClientMeta) error {
	ctxData, err := s.repository.GetDP3Context(ctx, strings.TrimSpace(scheduleID), scope)
	if err != nil {
		return err
	}
	po.ItemKind, po.ItemCode = strings.TrimSpace(po.ItemKind), strings.TrimSpace(po.ItemCode)
	po.PONumber = strings.Join(strings.Fields(po.PONumber), " ")
	ref := po.ItemKind
	if po.ItemKind == ItemKindComponent {
		ref = ItemKindComponent + ":" + po.ItemCode
	}
	if !slices.Contains(KabupatenPORefs, ref) || len(po.PONumber) > 120 {
		return ErrInvalidInput
	}
	return s.repository.SaveSchedulePONumber(ctx, actor, ctxData.ScheduleID, po.ItemKind, po.ItemCode, po.PONumber, meta)
}

// removedForms lists the codes of current forms missing from next.
func removedForms(current, next []PemeriksaanForm) []string {
	kept := map[string]bool{}
	for _, f := range next {
		kept[strings.ToLower(strings.TrimSpace(f.Code))] = true
	}
	var removed []string
	for _, f := range current {
		if code := strings.ToLower(strings.TrimSpace(f.Code)); !kept[code] {
			removed = append(removed, code)
		}
	}
	return removed
}

func (s *PemeriksaanService) Summary(ctx context.Context, scheduleID string, scope auth.RegencyScope) (PemeriksaanSummary, error) {
	ctxData, err := s.repository.GetDP3Context(ctx, strings.TrimSpace(scheduleID), scope)
	if err != nil {
		return PemeriksaanSummary{}, err
	}
	rows, total, err := s.closingRows(ctx, ctxData.ScheduleID, scope)
	if err != nil {
		return PemeriksaanSummary{}, err
	}
	profile, err := s.repository.GetPemeriksaanProfile(ctx, ctxData.ProgramID)
	if err != nil {
		return PemeriksaanSummary{}, err
	}
	entries, resolved, _, err := resolveScheduleItems(ctx, s.repository, ctxData, rows)
	if err != nil {
		return PemeriksaanSummary{}, err
	}
	own, err := s.repository.GetSchedulePONumbers(ctx, ctxData.ScheduleID)
	if err != nil {
		return PemeriksaanSummary{}, err
	}
	forms := make([]PemeriksaanFormSummary, 0, len(profile.Forms))
	for _, form := range profile.Forms {
		formRows, poNumber := pemeriksaanRowsFor(form, entries, resolved)
		summary := PemeriksaanFormSummary{Code: form.Code, Title: form.Title, PONumber: poNumber, Rows: formRows}
		for _, row := range form.Rows {
			if r, ok := resolved[row.Ref]; ok && slices.Contains(KabupatenPORefs, row.Ref) {
				summary.KabupatenPO = &KabupatenPO{ItemKind: r.Entry.Kind, ItemCode: r.Variant.Code, PONumber: own[poKey(r.Entry.Kind, r.Variant.Code)]}
				break
			}
		}
		forms = append(forms, summary)
	}
	return PemeriksaanSummary{TotalPackages: total, Profile: profile, Forms: forms, Entries: entries}, nil
}

// Preview merender semua form (atau hanya formCodes bila diisi) ke satu PDF.
func (s *PemeriksaanService) Preview(ctx context.Context, scheduleID, documentDate string, formCodes []string, scope auth.RegencyScope) (AggregatePreview, error) {
	snapshots, ctxData, err := s.snapshots(ctx, strings.TrimSpace(scheduleID), strings.TrimSpace(documentDate), formCodes, scope)
	if err != nil {
		return AggregatePreview{}, err
	}
	marks, markImages, err := loadSignatoryMarks(ctx, s.repository, ctxData.ScheduleID, "ba-pemeriksaan")
	if err != nil {
		return AggregatePreview{}, err
	}
	wet, wetImages, all, err := s.wet(ctx, ctxData.ScheduleID, strings.TrimSpace(documentDate), scope)
	if err != nil {
		return AggregatePreview{}, err
	}
	for i := range snapshots {
		snapshots[i].SignatureMarks = marks
		snapshots[i].Wet = wet
	}
	logoBytes, err := loadLogoBytes(ctx, s.storage, snapshots[0].Logos)
	if err != nil {
		return AggregatePreview{}, err
	}
	mergeImages(logoBytes, markImages)
	mergeImages(logoBytes, wetImages)
	rendered, err := RenderPemeriksaan(snapshots, logoBytes)
	if err != nil {
		return AggregatePreview{}, err
	}
	// Pindai lengkap: preview menampilkan halaman pindaian form yang dipilih.
	if wet.Full && len(wet.FullPDF) > 0 {
		if scan, err := pemeriksaanScanFor(all, snapshots, wet, logoBytes); err == nil {
			rendered = scan
		}
	}
	hash := sha256.Sum256(rendered.PDF)
	filename := fmt.Sprintf("BA PEMERIKSAAN - %s - %s.pdf", strings.ToUpper(strings.Join(strings.Fields(ctxData.RegencyName), " ")), documentDate)
	return AggregatePreview{PDF: rendered.PDF, Filename: filename, RecipientCount: snapshots[0].TotalPackages, PageCount: rendered.PageCount, Checksum: hex.EncodeToString(hash[:])}, nil
}

// Finalize menerbitkan satu PDF berversi per form (semua form, atau hanya
// formCodes bila diisi) dan mengembalikan dokumen aktif masing-masing.
func (s *PemeriksaanService) Finalize(ctx context.Context, actor auth.Principal, scheduleID, documentDate string, formCodes []string, scope auth.RegencyScope, meta auth.ClientMeta) ([]AggregateDocument, error) {
	scheduleID, documentDate = strings.TrimSpace(scheduleID), strings.TrimSpace(documentDate)
	snapshots, ctxData, err := s.snapshots(ctx, scheduleID, documentDate, formCodes, scope)
	if err != nil {
		return nil, err
	}
	marks, markImages, err := loadSignatoryMarks(ctx, s.repository, ctxData.ScheduleID, "ba-pemeriksaan")
	if err != nil {
		return nil, err
	}
	wet, wetImages, all, err := s.wet(ctx, ctxData.ScheduleID, documentDate, scope)
	if err != nil {
		return nil, err
	}
	if wet.Full && len(wet.FullPDF) == 0 {
		return nil, ErrFullScanRequired
	}
	for i := range snapshots {
		snapshots[i].SignatureMarks = marks
		snapshots[i].Wet = wet
	}
	logoBytes, err := loadLogoBytes(ctx, s.storage, snapshots[0].Logos)
	if err != nil {
		return nil, err
	}
	mergeImages(logoBytes, markImages)
	mergeImages(logoBytes, wetImages)
	folderPath, err := media.BuildFolderPath(media.FolderPathInput{
		ProgramType: ctxData.ProgramType, ZoneName: ctxData.ZoneName, RegencyName: ctxData.RegencyName,
		Category: media.FolderBA, Child: pemeriksaanFolder,
	})
	if err != nil {
		return nil, err
	}
	documents := make([]AggregateDocument, 0, len(snapshots))
	for _, snapshot := range snapshots {
		var scan *RenderedAggregate
		if wet.Full {
			// Pindai lengkap: PDF final tiap form adalah halamannya di pindaian.
			part, err := pemeriksaanScanFor(all, []PemeriksaanSnapshot{snapshot}, wet, logoBytes)
			if err != nil {
				return nil, err
			}
			scan = &part
		}
		doc, err := s.finalizeForm(ctx, actor, ctxData, snapshot, logoBytes, folderPath, scan, meta, scope)
		if err != nil {
			return nil, fmt.Errorf("finalize form %s: %w", snapshot.Form.Code, err)
		}
		documents = append(documents, doc)
	}
	return documents, nil
}

func (s *PemeriksaanService) finalizeForm(ctx context.Context, actor auth.Principal, ctxData DP3Context, snapshot PemeriksaanSnapshot, logoBytes map[string][]byte, folderPath []string, scan *RenderedAggregate, meta auth.ClientMeta, scope auth.RegencyScope) (AggregateDocument, error) {
	documentType := snapshot.DocumentType
	version, err := s.repository.NextAggregateVersion(ctx, ctxData.ScheduleID, documentType, snapshot.DocumentDate)
	if err != nil {
		return AggregateDocument{}, err
	}
	snapshotJSON, err := json.Marshal(snapshot)
	if err != nil {
		return AggregateDocument{}, err
	}
	rendered, err := RenderPemeriksaan([]PemeriksaanSnapshot{snapshot}, logoBytes)
	if err != nil {
		return AggregateDocument{}, err
	}
	if scan != nil {
		rendered = *scan
	}
	hash := sha256.Sum256(rendered.PDF)
	checksum := hex.EncodeToString(hash[:])
	active, activeErr := s.repository.GetActiveAggregate(ctx, ctxData.ScheduleID, documentType, snapshot.DocumentDate, scope)
	if activeErr != nil && !errors.Is(activeErr, ErrNotFound) {
		return AggregateDocument{}, activeErr
	}
	if activeErr == nil && active.Checksum == checksum {
		return active, nil
	}
	filename := formatPemeriksaanFilename(snapshot.Form.Title, ctxData.RegencyName, snapshot.DocumentDate, version)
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
		DocumentType: documentType, DocumentDate: snapshot.DocumentDate, Filename: filename,
		RecipientCount: snapshot.TotalPackages, PageCount: rendered.PageCount, Checksum: checksum,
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

// Documents mengembalikan semua versi dokumen BA Pemeriksaan (semua form)
// pada satu tanggal dokumen.
func (s *PemeriksaanService) Documents(ctx context.Context, scheduleID, documentDate string, scope auth.RegencyScope) ([]AggregateDocument, error) {
	return s.repository.ListAggregatesByTypePrefix(ctx, strings.TrimSpace(scheduleID), pemeriksaanDocumentPrefix, strings.TrimSpace(documentDate), scope)
}

func (s *PemeriksaanService) Open(ctx context.Context, id string, scope auth.RegencyScope) (AggregateContent, error) {
	doc, err := s.repository.GetAggregateByID(ctx, strings.TrimSpace(id), scope)
	if err != nil {
		return AggregateContent{}, err
	}
	if !strings.HasPrefix(doc.DocumentType, pemeriksaanDocumentPrefix) {
		return AggregateContent{}, ErrNotFound
	}
	reader, err := s.storage.Open(ctx, doc.StorageKey)
	if err != nil {
		return AggregateContent{}, err
	}
	return AggregateContent{Reader: reader, Filename: doc.Filename}, nil
}

func (s *PemeriksaanService) snapshots(ctx context.Context, scheduleID, documentDate string, formCodes []string, scope auth.RegencyScope) ([]PemeriksaanSnapshot, DP3Context, error) {
	if scheduleID == "" || !validRequiredDate(documentDate) {
		return nil, DP3Context{}, ErrInvalidInput
	}
	ctxData, err := s.repository.GetDP3Context(ctx, scheduleID, scope)
	if err != nil {
		return nil, DP3Context{}, err
	}
	if err := validateDP3Context(ctxData); err != nil {
		return nil, DP3Context{}, err
	}
	settings, err := s.repository.GetScheduleSettings(ctx, scheduleID, scope)
	if err != nil {
		return nil, DP3Context{}, err
	}
	profile, err := s.repository.GetPemeriksaanProfile(ctx, ctxData.ProgramID)
	if err != nil {
		return nil, DP3Context{}, err
	}
	closingRows, total, err := s.closingRows(ctx, scheduleID, scope)
	if err != nil {
		return nil, DP3Context{}, err
	}
	if total == 0 {
		return nil, DP3Context{}, ErrAggregateNoRecipients
	}
	logos, err := s.repository.ListActiveLogos(ctx, ctxData.ProgramID)
	if err != nil {
		return nil, DP3Context{}, err
	}
	if len(logos) == 0 {
		return nil, DP3Context{}, ErrBrandingNotConfigured
	}
	entries, resolved, _, err := resolveScheduleItems(ctx, s.repository, ctxData, closingRows)
	if err != nil {
		return nil, DP3Context{}, err
	}
	wanted := map[string]bool{}
	for _, code := range formCodes {
		if code = strings.TrimSpace(code); code != "" {
			wanted[code] = true
		}
	}
	var snapshots []PemeriksaanSnapshot
	for _, form := range profile.Forms {
		if len(wanted) > 0 && !wanted[form.Code] {
			continue
		}
		// Form yang barangnya tidak ada di template jadwal tidak diterbitkan.
		rows, poNumber := pemeriksaanRowsFor(form, entries, resolved)
		if len(rows) == 0 {
			continue
		}
		form.Rows = rows
		snapshots = append(snapshots, buildPemeriksaanSnapshot(ctxData, settings, form, poNumber, logos, documentDate, total))
	}
	if len(snapshots) == 0 {
		return nil, DP3Context{}, ErrInvalidInput
	}
	return snapshots, ctxData, nil
}

// closingRows memberi jumlah paket rencana pembagian: BA Pemeriksaan dibuat
// di awal, sebelum distribusi berjalan, jadi tidak menunggu distribusi selesai.
func (s *PemeriksaanService) closingRows(ctx context.Context, scheduleID string, scope auth.RegencyScope) ([]ClosingKabupatenRow, int, error) {
	return s.repository.ListPlannedPackageRows(ctx, scheduleID, scope)
}

// wet menentukan tanda tangan basah BA Pemeriksaan satu tanggal. Kode isi
// dihitung dari semua form agar sama untuk preview, cetak, dan finalisasi
// sebagian form.
func (s *PemeriksaanService) wet(ctx context.Context, scheduleID, documentDate string, scope auth.RegencyScope) (WetSignature, map[string][]byte, []PemeriksaanSnapshot, error) {
	all, _, err := s.snapshots(ctx, scheduleID, documentDate, nil, scope)
	if err != nil {
		return WetSignature{}, nil, nil, err
	}
	wet, images, err := loadWetSignature(ctx, s.repository, scheduleID, "ba-pemeriksaan", documentDate, struct {
		Forms []PemeriksaanSnapshot `json:"forms"`
	}{all})
	return wet, images, all, err
}

// pemeriksaanScanFor cuts the pages of the chosen forms out of the full scan
// (pindai lengkap). The scan follows the printed BA: every form in order,
// each one ending with its signature page, so each form's page range is
// found by rendering the forms one by one. The paper may have been printed
// with the other signature layout (under the content, or on its own page)
// than the schedule setting says now, so that layout is tried as well.
func pemeriksaanScanFor(all, chosen []PemeriksaanSnapshot, wet WetSignature, logoBytes map[string][]byte) (RenderedAggregate, error) {
	total, err := pdfPageCount(wet.FullPDF)
	if err != nil {
		return RenderedAggregate{}, err
	}
	// Every form: the scan is used as uploaded, whatever its page count.
	if len(chosen) == len(all) {
		return RenderedAggregate{PDF: wet.FullPDF, PageCount: total}, nil
	}
	// Some forms: their pages are cut out, which needs the printed count.
	ranges, want, err := pemeriksaanPageRanges(all, false, logoBytes)
	if err != nil {
		return RenderedAggregate{}, err
	}
	if total != want {
		other, otherWant, err := pemeriksaanPageRanges(all, true, logoBytes)
		if err != nil {
			return RenderedAggregate{}, err
		}
		if total != otherWant {
			return RenderedAggregate{}, &FullScanPageError{Want: want, Got: total}
		}
		ranges = other
	}
	parts := make([][]byte, 0, len(chosen))
	for _, form := range chosen {
		pages, ok := ranges[form.Form.Code]
		if !ok {
			return RenderedAggregate{}, ErrFullScanRequired
		}
		part, err := pdfPages(wet.FullPDF, pages[0], pages[1])
		if err != nil {
			return RenderedAggregate{}, err
		}
		parts = append(parts, part)
	}
	return mergePDFs(parts)
}

// pemeriksaanPageRanges gives the printed pages (first, last) of every form
// and the page count of all forms together. otherLayout renders them with the
// opposite signature layout of the schedule setting.
func pemeriksaanPageRanges(all []PemeriksaanSnapshot, otherLayout bool, logoBytes map[string][]byte) (map[string][2]int, int, error) {
	ranges := make(map[string][2]int, len(all))
	total := 0
	for _, form := range all {
		form.Wet = WetSignature{Full: true}
		if otherLayout {
			form.Signatories.Inline = !form.Signatories.Inline
		}
		rendered, err := RenderPemeriksaan([]PemeriksaanSnapshot{form}, logoBytes)
		if err != nil {
			return nil, 0, err
		}
		ranges[form.Form.Code] = [2]int{total + 1, total + rendered.PageCount}
		total += rendered.PageCount
	}
	return ranges, total, nil
}

// SignaturePreview merender semua form, dipakai editor tanda tangan.
func (s *PemeriksaanService) SignaturePreview(ctx context.Context, scheduleID, date string, scope auth.RegencyScope) (AggregatePreview, error) {
	return s.Preview(ctx, scheduleID, date, nil, scope)
}
