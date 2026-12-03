package bast

import (
	"errors"
	"io"
	"time"
)

var (
	ErrNotFound     = errors.New("bast resource not found")
	ErrInvalidInput = errors.New("bast input is invalid")
	// ErrFormDeleteForbidden: only a super admin may remove a BA Pemeriksaan form.
	ErrFormDeleteForbidden   = errors.New("only a super admin can remove a BA Pemeriksaan form")
	ErrFinalTotalMissing     = errors.New("final regency total has not been locked")
	ErrFinalTotalLocked      = errors.New("final regency total cannot change after documents are finalized")
	ErrSlotOutOfRange        = errors.New("distribution slot number exceeds the final regency total")
	ErrZoneNotConfigured     = errors.New("regency has not been assigned to a configured zone")
	ErrBrandingNotConfigured = errors.New("at least one active BA logo is required")
	ErrTemplateUnavailable   = errors.New("individual handover template is not available for this program type")
	ErrEquipmentUnavailable  = errors.New("distribution equipment data is incomplete or no longer matches the package template")
	ErrNoRecipients          = errors.New("no completed recipients are available for this date")
	ErrBundleConflict        = errors.New("daily bundle was changed by another operator")
)

const documentSeries = "KSM-KKT"

type DailyBundle struct {
	ID             string     `json:"id"`
	ProgramID      string     `json:"program_id"`
	RegencyID      string     `json:"regency_id"`
	LocalDate      string     `json:"local_date"`
	Filename       string     `json:"filename"`
	RecipientCount int        `json:"recipient_count"`
	PageCount      int        `json:"page_count"`
	Version        int        `json:"version"`
	Status         string     `json:"status"`
	Checksum       string     `json:"checksum"`
	StorageKey     string     `json:"-"`
	LastError      string     `json:"last_error,omitempty"`
	SyncedAt       *time.Time `json:"synced_at,omitempty"`
	// SourceFingerprint identifies the content the PDF was built from.
	SourceFingerprint string `json:"-"`
}

type BundleRequest struct {
	ProgramID string `json:"program_id"`
	RegencyID string `json:"regency_id"`
	LocalDate string `json:"local_date"`
	// SlotID membatasi preview ke BA satu nomor bagi (penerima); tanggalnya
	// diambil dari hari distribusi nomor bagi itu diselesaikan (LocalDate
	// diabaikan) dan nomor BA tetap dihitung dari seluruh penerima hari itu.
	// Tidak berlaku untuk finalisasi (satu berkas per tanggal).
	SlotID string `json:"slot_id,omitempty"`
	// SlotNumber is ignored: the monitoring sends its BA Perorangan reference
	// (which carries the slot number for display) as is, and unknown fields
	// are rejected.
	SlotNumber int `json:"slot_number,omitempty"`
	// Digital: preview the BA made by the system (digital signatures) even
	// when a matching full scan exists, which is otherwise shown instead.
	Digital bool `json:"digital,omitempty"`
}

type BundlePreview struct {
	PDF            []byte `json:"-"`
	Filename       string `json:"filename"`
	RecipientCount int    `json:"recipient_count"`
	PageCount      int    `json:"page_count"`
	Checksum       string `json:"checksum"`
}

type BundleContent struct {
	Reader   io.ReadCloser
	Filename string
}

type BundleItemActivation struct {
	IndividualDocumentID string
	SlotNumber           int
	PageStart            int
	PageEnd              int
}

type BundleActivation struct {
	ProgramID         string
	RegencyID         string
	LocalDate         string
	Filename          string
	PageCount         int
	Checksum          string
	StorageKey        string
	ExpectedActiveID  string
	Items             []BundleItemActivation
	SourceFingerprint string
}

type BundleActivationResult struct {
	Bundle        DailyBundle
	OldStorageKey string
	// StaleStorageKeys are the files of stale versions superseded by this activation; the
	// caller removes them so the Drive folder keeps one PDF per date.
	StaleStorageKeys []string
	Unchanged        bool
}

type DateSummary struct {
	LocalDate        string `json:"local_date"`
	RecipientCount   int    `json:"recipient_count"`
	ValidationStatus string `json:"validation_status"`
	// SyncStatus is "synced" when the Drive PDF matches the current data, "out_of_sync" after
	// any change since the last sync, and "not_created" before the first sync.
	SyncStatus string       `json:"sync_status"`
	Bundle     *DailyBundle `json:"bundle,omitempty"`
	// RevisionSlots: nomor bagi tanggal ini yang datanya masih ditandai salah
	// oleh monitoring pusat (BA dicetak ulang setelah dibetulkan).
	RevisionSlots []int `json:"revision_slots,omitempty"`
}

type LogoSnapshot struct {
	AssetID     string  `json:"asset_id"`
	StorageKey  string  `json:"storage_key"`
	MimeType    string  `json:"mime_type"`
	SortOrder   int     `json:"sort_order"`
	MaxWidthMM  float64 `json:"max_width_mm"`
	MaxHeightMM float64 `json:"max_height_mm"`
}
type RenderIdentity struct {
	FiscalYear int            `json:"fiscal_year"`
	Logos      []LogoSnapshot `json:"logos"`
}
type RecipientSnapshot struct {
	FullName         string `json:"full_name"`
	NIK              string `json:"nik"`
	SectorIdentifier string `json:"sector_identifier"`
	Address          string `json:"address"`
	Village          string `json:"village"`
	District         string `json:"district"`
	Regency          string `json:"regency"`
	PhoneNumber      string `json:"phone_number"`
}
type EquipmentSnapshot struct {
	MachineBrand    string `json:"machine_brand"`
	MachineType     string `json:"machine_type"`
	MachineSerial   string `json:"machine_serial"`
	HoseBrand       string `json:"hose_brand"`
	HoseSpec        string `json:"hose_spec"`
	HoseSerial      string `json:"hose_serial"`
	ConverterBrand  string `json:"converter_brand"`
	ConverterType   string `json:"converter_type"`
	ConverterSerial string `json:"converter_serial"`
}
type ComponentSnapshot struct {
	Code     string `json:"code"`
	Label    string `json:"label"`
	Quantity int    `json:"quantity"`
	Unit     string `json:"unit"`
	Checked  bool   `json:"checked"`
}
type SignatureSnapshot struct {
	ReceiverName string `json:"receiver_name"`
	// ReceiverSignatureKey = ID slot distribusi (satu penerimaan): tanda tangan
	// yang sama dipakai BA perorangan dan daftar hadir Training penerimaan
	// tersebut; penerimaan lain oleh orang yang sama bertanda tangan sendiri.
	ReceiverSignatureKey string `json:"receiver_signature_key,omitempty"`
	ExecutorName         string `json:"executor_name"`
	SupervisorName       string `json:"supervisor_name"`
	// Marks: tanda tangan digital/stempel Pelaksana dan Konsultan.
	Marks SignatureMarks `json:"marks,omitempty"`
}
type Snapshot struct {
	ProgramType    string              `json:"program_type"`
	DocumentNumber string              `json:"document_number"`
	LocalDate      string              `json:"local_date"`
	Render         RenderIdentity      `json:"render"`
	Recipient      RecipientSnapshot   `json:"recipient"`
	Equipment      EquipmentSnapshot   `json:"equipment"`
	Components     []ComponentSnapshot `json:"components"`
	Signatures     SignatureSnapshot   `json:"signatures"`
}

type SourceData struct {
	ProgramID                string
	RegencyID                string
	ProgramType              string
	DocumentNumber           string
	LocalDate                string
	Render                   RenderIdentity
	Recipient                RecipientSnapshot
	Equipment                EquipmentSnapshot
	Components               []ComponentSnapshot
	ExecutorName             string
	SupervisorName           string
	PackageTemplateVersionID string
	DistributionSlotID       string
}

type IndividualDocument struct {
	ID                       string    `json:"id"`
	DistributionSlotID       string    `json:"distribution_slot_id"`
	ProgramID                string    `json:"program_id"`
	RegencyID                string    `json:"regency_id"`
	DocumentNumber           string    `json:"document_number"`
	LocalDate                string    `json:"local_date"`
	SlotNumber               int       `json:"slot_number"`
	FinalTotal               int       `json:"final_total"`
	PackageTemplateVersionID string    `json:"package_template_version_id"`
	Revision                 int       `json:"revision"`
	Status                   string    `json:"status"`
	Snapshot                 Snapshot  `json:"snapshot"`
	FinalizedAt              time.Time `json:"finalized_at"`
}

type RecipientDocument struct {
	DistributionSlotID string   `json:"distribution_slot_id"`
	SlotNumber         int      `json:"slot_number"`
	FinalTotal         int      `json:"final_total"`
	DocumentNumber     string   `json:"document_number"`
	LocalDate          string   `json:"local_date"`
	Snapshot           Snapshot `json:"snapshot"`
}

type LockResult struct {
	ProgramID  string    `json:"program_id"`
	RegencyID  string    `json:"regency_id"`
	FinalTotal int       `json:"final_total"`
	LockedAt   time.Time `json:"locked_at"`
}

type NumberInput struct {
	SlotNumber     int
	FinalTotal     int
	DocumentSeries string
	RegencyCode    string
	LocalDate      time.Time
}

type SourceContext struct {
	ProgramID       string
	RegencyID       string
	ProgramType     string
	RegencyCode     string
	RegencyName     string
	ZoneName        string
	ZonePlaceholder bool
	SlotQuota       int
	DocumentSeries  string
	HasActiveLogo   bool
}

type CompletedSlot struct {
	ID            string
	SlotNumber    int
	DistributedAt time.Time
	// DistributionDate adalah Tanggal distribusi yang diisi petugas (YYYY-MM-DD).
	DistributionDate string
	// DataRevision: monitoring pusat menandai data penerima ini salah dan
	// belum dibetulkan; BA-nya mungkin perlu dicetak ulang setelah diperbaiki.
	DataRevision bool
}

// Day adalah hari BA slot: Tanggal distribusi yang diisi petugas, bukan saat
// tombol Selesaikan diproses (yang bergeser bila slot direvisi lalu
// diselesaikan ulang, atau diselesaikan beberapa hari kemudian).
func (s CompletedSlot) Day(location *time.Location) string {
	if s.DistributionDate != "" {
		return s.DistributionDate
	}
	return s.DistributedAt.In(location).Format("2006-01-02")
}
