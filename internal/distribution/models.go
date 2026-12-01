package distribution

import (
	"errors"
	"io"
	"strconv"
	"time"
)

var (
	ErrScheduleRequired          = errors.New("distribution schedule is required")
	ErrQueryRequired             = errors.New("recipient search query is required")
	ErrNIKInvalid                = errors.New("NIK must contain 16 digits")
	ErrNIKInUse                  = errors.New("NIK sudah terdaftar atas nama penerima lain; gunakan Ganti penerima")
	ErrPhoneInvalid              = errors.New("Nomor HP harus diawali 08 dan terdiri dari 10-13 digit")
	ErrSerialInvalid             = errors.New("serial number must contain 1 to 100 characters")
	ErrSyncCursorInvalid         = errors.New("sync cursor must be an RFC3339 timestamp")
	ErrMediaUnavailable          = errors.New("media storage is unavailable")
	ErrMediaNotFound             = errors.New("documentation media not found")
	ErrMediaTypeInvalid          = errors.New("documentation file must be JPEG, PNG, WebP, MP4, WebM, or MOV")
	ErrMediaPolicyInvalid        = errors.New("documentation media type is not allowed for this slot")
	ErrMediaTooLarge             = errors.New("documentation file exceeds the allowed size")
	ErrVideoUploadBusy           = errors.New("video upload capacity is currently full")
	ErrMediaSourceInvalid        = errors.New("documentation source is not allowed for this slot")
	ErrMediaLocationRequired     = errors.New("documentation location is required")
	ErrMediaCapturedAtRequired   = errors.New("documentation capture time is required")
	ErrMediaLimitReached         = errors.New("documentation slot has reached its file limit")
	ErrMediaMovePending          = errors.New("documentation media is still being moved")
	ErrMediaMoveFailed           = errors.New("documentation media move failed")
	ErrIdentityIncomplete        = errors.New("recipient identity is incomplete")
	ErrDocumentationIncomplete   = errors.New("required documentation is incomplete")
	ErrEquipmentOptionNotFound   = errors.New("selected equipment option is not available in the schedule package template")
	ErrPreviouslyReceived        = errors.New("recipient has previously received a package")
	ErrAlreadyCompleted          = errors.New("distribution is already completed")
	ErrReplaceNotFlagged         = errors.New("on a completed distribution only a photo marked for revision can be replaced")
	ErrSlotNotFound              = errors.New("distribution slot not found")
	ErrSlotNotOpen               = errors.New("distribution slot is not open")
	ErrSlotNotLinked             = errors.New("distribution slot is not linked to a recipient")
	ErrCandidateNotFound         = errors.New("no unlinked DCP3 candidate matches this NIK for this schedule")
	ErrSlotNumberRequired        = errors.New("slot_number is required")
	ErrSlotQuotaExceeded         = errors.New("distribution slot quota has been reached for this schedule")
	ErrSlotNumberTaken           = errors.New("distribution slot number is already used for this schedule")
	ErrDistributionDateRequired  = errors.New("distribution date is required")
	ErrDistributionDateLocked    = errors.New("distribution date is locked after documentation is uploaded")
	ErrEquipmentLocked           = errors.New("equipment is locked after POS Mesin documentation is uploaded")
	ErrRevisionReasonRequired    = errors.New("distribution revision reason is required")
	ErrRevisionStageInvalid      = errors.New("distribution revision stage is invalid")
	ErrRevisionNotCompleted      = errors.New("only completed distribution slots can be reopened")
	ErrRecipientNotLinked        = errors.New("distribution slot is not linked to a recipient")
	ErrReplacementReasonRequired = errors.New("recipient replacement reason is required")
	ErrReplacementNameRequired   = errors.New("replacement recipient full name is required")
	ErrCandidateNeedsReview      = errors.New("candidate is still flagged for review")
	ErrCandidateNotAvailable     = errors.New("candidate allocation can no longer receive a package")
	ErrCandidateAlreadyAssigned  = errors.New("candidate is already assigned to another distribution number")
	ErrReplacementSameRecipient  = errors.New("replacement recipient is the current recipient")
	ErrExtraSlotUnknown          = errors.New("extra documentation slot is not available for this distribution")
	ErrExtraSlotHasMedia         = errors.New("extra documentation slot still has media")
)

// ExtraSlot is a documentation slot the field team adds to a single
// distribution only when it applies, next to the template slot it belongs
// with (AnchorCode). Once added it is required like any template slot, and
// it can be removed again while it holds no media.
type ExtraSlot struct {
	Code       string
	AnchorCode string
	Label      string
	MaxFiles   int
}

// Codes of the on-demand slots.
const (
	SlotPowerOfAttorney = "power_of_attorney"
	SlotNameDifference  = "name_difference_certificate"
	SlotSubstitute      = "substitute_certificate"
)

// ExtraSlots lists the slots that can be added on demand, in the order they
// follow the KTP.
var ExtraSlots = []ExtraSlot{
	// A recipient who sends a representative brings a signed power of attorney.
	{Code: SlotPowerOfAttorney, AnchorCode: "recipient_id_card", Label: "Foto Surat Kuasa dan Nomor Urut", MaxFiles: 2},
	// The registered name is not the one on the KTP.
	{Code: SlotNameDifference, AnchorCode: "recipient_id_card", Label: "Foto Suket Beda Nama dan Nomor Urut", MaxFiles: 2},
	// The right moved to another person.
	{Code: SlotSubstitute, AnchorCode: "recipient_id_card", Label: "Foto Suket Pengganti dan Nomor Urut", MaxFiles: 2},
}

func findExtraSlot(code string) (ExtraSlot, bool) {
	for _, slot := range ExtraSlots {
		if slot.Code == code {
			return slot, true
		}
	}
	return ExtraSlot{}, false
}

type ExtraSlotInput struct {
	ScheduleID string
	SlotNumber int
	Code       string
}

// Candidate lookup states returned by LookupCandidate. They exist so POS Dokumen can explain an
// empty search instead of guessing: "not_registered" invites creating recipient data, every other
// state must not.
const (
	CandidateStateReceivable         = "receivable"
	CandidateStateNeedsReview        = "needs_review"
	CandidateStateNotAvailable       = "not_available"
	CandidateStateAlreadyAssigned    = "already_assigned"
	CandidateStatePreviouslyReceived = "previously_received"
	CandidateStateNotRegistered      = "not_registered"
)

type SlotSummary struct {
	ID                string      `json:"id,omitempty"`
	Code              string      `json:"code"`
	Label             string      `json:"label"`
	Stage             string      `json:"stage"`
	Status            string      `json:"status"`
	Required          bool        `json:"required,omitempty"`
	MinFiles          int         `json:"min_files,omitempty"`
	MaxFiles          int         `json:"max_files,omitempty"`
	Files             []MediaFile `json:"files,omitempty"`
	InputSource       string      `json:"input_source,omitempty"`
	MediaKind         string      `json:"media_kind,omitempty"`
	RequireLocation   bool        `json:"require_location,omitempty"`
	RequireCapturedAt bool        `json:"require_captured_at,omitempty"`
}

type DistributionSlot struct {
	ID                    string        `json:"id"`
	ScheduleID            string        `json:"schedule_id"`
	SlotNumber            int           `json:"slot_number"`
	DistributionDate      *string       `json:"distribution_date"`
	Status                string        `json:"status"`
	AllocationID          *string       `json:"allocation_id,omitempty"`
	FullName              string        `json:"full_name,omitempty"`
	NIK                   string        `json:"nik,omitempty"`
	SectorIdentifier      string        `json:"sector_identifier,omitempty"`
	Address               string        `json:"address,omitempty"`
	Village               string        `json:"village,omitempty"`
	District              string        `json:"district,omitempty"`
	PhoneNumber           string        `json:"phone_number,omitempty"`
	MachineOptionCode     string        `json:"machine_option_code,omitempty"`
	MachineSerialNumber   string        `json:"machine_serial_number,omitempty"`
	HoseOptionCode        string        `json:"hose_option_code,omitempty"`
	HoseSerialNumber      string        `json:"hose_serial_number,omitempty"`
	ConverterOptionCode   string        `json:"converter_option_code,omitempty"`
	ConverterSerialNumber string        `json:"converter_serial_number,omitempty"`
	Documentation         []SlotSummary `json:"documentation"`
	DistributedAt         *time.Time    `json:"distributed_at,omitempty"`
	NeedsRecompletion     bool          `json:"needs_recompletion"`
	ReopenedAt            *time.Time    `json:"reopened_at,omitempty"`
	ReopenedBy            *string       `json:"reopened_by,omitempty"`
	ReopenedStage         string        `json:"reopened_stage,omitempty"`
	RevisionReason        string        `json:"revision_reason,omitempty"`
	// RevisionFlags are the current photos the central monitoring rejected;
	// a replaced photo is a new file, so its mark goes away.
	RevisionFlags []RevisionFlag `json:"revision_flags,omitempty"`
	// HandoverLocationID is the titik serah chosen in POS Dokumen.
	HandoverLocationID   *string `json:"handover_location_id"`
	HandoverLocationName string  `json:"handover_location_name,omitempty"`
	// RecipientSignedAt is when the current recipient signed in POS Dokumen;
	// the image is at /api/v1/distribution/slots/{n}/signature.
	RecipientSignedAt *time.Time `json:"recipient_signed_at,omitempty"`
	// Confirmation is the occupation / representative / land owner answer of POS Dokumen.
	Confirmation Confirmation `json:"confirmation"`
	// SubstituteFor is the registered recipient a substitute stands in for.
	SubstituteFor *SubstituteFor `json:"substitute_for,omitempty"`
	CreatedAt     time.Time      `json:"created_at"`
	UpdatedAt     time.Time      `json:"updated_at"`
}

// RevisionFlag is one photo marked wrong by the central monitoring.
// RevisionFlag is a photo (MediaID) or a piece of data (Field) the central
// monitoring sent back for revision.
type RevisionFlag struct {
	MediaID  string `json:"media_id"`
	Field    string `json:"field,omitempty"`
	SlotCode string `json:"slot_code"`
	Label    string `json:"label"`
	Stage    string `json:"stage"`
	Reason   string `json:"reason"`
}

type SlotCatalogEntry struct {
	SlotNumber            int    `json:"slot_number"`
	Status                string `json:"status"`
	DocumentationComplete bool   `json:"documentation_complete"`
	NeedsRecompletion     bool   `json:"needs_recompletion"`
	// RevisionOpen: the central monitoring marked a photo or data of the slot
	// wrong and it has not been replaced or corrected yet.
	RevisionOpen bool `json:"revision_open"`
	// Unlinked: photos of POS Dokumen or Penyerahan are there, but nobody knows
	// whose.
	Unlinked bool `json:"unlinked"`
	// LastActivityAt is the latest change to the slot, its documentation slots
	// or their media (upload or delete). The mobile app orders "continue work" by it.
	LastActivityAt time.Time `json:"last_activity_at"`
}

type CreateSlotInput struct {
	ScheduleID string `json:"schedule_id"`
	SlotNumber int    `json:"slot_number"`
}

type CandidateMatch struct {
	AllocationID         string `json:"allocation_id"`
	FullName             string `json:"full_name"`
	NIK                  string `json:"nik"`
	SectorIdentifier     string `json:"sector_identifier"`
	SectorIdentifierType string `json:"sector_identifier_type"`
	Address              string `json:"address"`
	Village              string `json:"village"`
	District             string `json:"district"`
	PhoneNumber          string `json:"phone_number"`
	ProgramType          string `json:"program_type"`
	// AllocationStatus is only told of someone who cannot receive (replaced or
	// cancelled), so they can be brought back.
	AllocationStatus string `json:"allocation_status,omitempty"`
}

type LinkSlotInput struct {
	ScheduleID string `json:"schedule_id"`
	SlotNumber int    `json:"slot_number"`
	// AllocationID names the recipient by itself, when their NIK is missing or
	// wrong: NIK (and FullName, unless empty) then correct their identity.
	AllocationID     string `json:"allocation_id,omitempty"`
	FullName         string `json:"full_name,omitempty"`
	NIK              string `json:"nik"`
	Address          string `json:"address"`
	Village          string `json:"village"`
	District         string `json:"district"`
	PhoneNumber      string `json:"phone_number"`
	SectorIdentifier string `json:"sector_identifier"`
}

type UpdateRecipientInput struct {
	ScheduleID string `json:"schedule_id"`
	SlotNumber int    `json:"slot_number"`
	// FullName and NIK correct the recipient's identity (e.g. a typo from
	// DCP3); empty keeps the current value, so older apps can leave them out.
	FullName         string `json:"full_name,omitempty"`
	NIK              string `json:"nik,omitempty"`
	Address          string `json:"address"`
	Village          string `json:"village"`
	District         string `json:"district"`
	PhoneNumber      string `json:"phone_number"`
	SectorIdentifier string `json:"sector_identifier"`
}

type ReplaceRecipientInput struct {
	ScheduleID       string `json:"schedule_id"`
	SlotNumber       int    `json:"slot_number"`
	NIK              string `json:"nik"`
	FullName         string `json:"full_name"`
	Address          string `json:"address"`
	Village          string `json:"village"`
	District         string `json:"district"`
	PhoneNumber      string `json:"phone_number"`
	SectorIdentifier string `json:"sector_identifier"`
	Reason           string `json:"reason"`
	// Substitute: the right moved to this person (Suket Pengganti); otherwise
	// the wrong person was picked.
	Substitute bool `json:"substitute"`
}

// CandidateLookup answers "why is this NIK not offered?" for a single NIK. It never carries the
// full recipient payload: it only classifies the NIK so the interface can pick the right panel.
type CandidateLookup struct {
	State              string `json:"state"`
	FullName           string `json:"full_name,omitempty"`
	AllocationStatus   string `json:"allocation_status,omitempty"`
	DistributionNumber *int   `json:"distribution_number,omitempty"`
}

// RecipientReplacement is one append-only entry of a slot's replacement history. A slot can carry
// several entries when a replacement is itself replaced.
type RecipientReplacement struct {
	ID             string    `json:"id"`
	SlotNumber     int       `json:"slot_number"`
	OldPersonID    string    `json:"old_person_id"`
	OldFullName    string    `json:"old_full_name"`
	NewPersonID    string    `json:"new_person_id"`
	NewFullName    string    `json:"new_full_name"`
	Origin         string    `json:"origin"`
	Reason         string    `json:"reason"`
	ReplacedByName string    `json:"replaced_by_name,omitempty"`
	ReplacedAt     time.Time `json:"replaced_at"`
}

type ReopenSlotInput struct {
	ScheduleID string `json:"schedule_id"`
	SlotNumber int    `json:"slot_number"`
	Stage      string `json:"stage"`
	Reason     string `json:"reason"`
}

type CompleteSlotInput struct {
	ScheduleID string `json:"schedule_id"`
	SlotNumber int    `json:"slot_number"`
	// CompletedAt adalah waktu tombol "Selesaikan" ditekan di HP. Penyelesaian
	// yang dibuat offline lalu terkirim esok hari tetap tercatat di hari
	// aslinya (lihat effectiveCompletionTime). Kosong berarti saat ini.
	CompletedAt *time.Time `json:"completed_at,omitempty"`
}

// maxCompletionBackdate membatasi seberapa jauh ke belakang HP boleh
// mencatat waktu penyelesaian (antrean offline yang tertunda).
const maxCompletionBackdate = 7 * 24 * time.Hour

// effectiveCompletionTime memakai waktu dari HP bila masuk akal: tidak di
// masa depan dan tidak lebih lama dari maxCompletionBackdate. Selain itu
// (jam HP salah) dipakai waktu server.
func effectiveCompletionTime(claimed *time.Time, now time.Time) time.Time {
	if claimed == nil || claimed.After(now) || now.Sub(*claimed) > maxCompletionBackdate {
		return now
	}
	return claimed.UTC()
}

type SetDistributionDateInput struct {
	ScheduleID       string `json:"schedule_id"`
	SlotNumber       int    `json:"slot_number"`
	DistributionDate string `json:"distribution_date"`
}

type UpdateEquipmentInput struct {
	ScheduleID            string `json:"schedule_id"`
	SlotNumber            int    `json:"slot_number"`
	MachineOptionCode     string `json:"machine_option_code"`
	MachineSerialNumber   string `json:"machine_serial_number"`
	HoseOptionCode        string `json:"hose_option_code"`
	HoseSerialNumber      string `json:"hose_serial_number"`
	ConverterOptionCode   string `json:"converter_option_code"`
	ConverterSerialNumber string `json:"converter_serial_number"`
}

// UpdateEquipmentSerialsInput is intentionally narrower than UpdateEquipmentInput. POS Mesin may
// record the barcodes found inside a box, but brand/type selection remains owned by POS Dokumen.
type UpdateEquipmentSerialsInput struct {
	ScheduleID            string `json:"schedule_id"`
	SlotNumber            int    `json:"slot_number"`
	MachineSerialNumber   string `json:"machine_serial_number"`
	ConverterSerialNumber string `json:"converter_serial_number"`
	// Central: the central monitoring corrects it, so a completed slot is
	// changed even without a serial flag. Never read from a request body.
	Central bool `json:"-"`
}

type MediaSlot struct {
	ID                 string
	ScheduleID         string
	SlotNumber         int
	DistributionDate   *string
	HasRecipient       bool
	DistributionStatus string
	Label              string
	ProgramType        string
	ZoneName           string
	RegencyName        string
	InputSource        string
	MediaKind          string
	RequireLocation    bool
	RequireCapturedAt  bool
	MinFiles           int
	MaxFiles           int
	AcceptedFiles      int
}

type UploadMediaInput struct {
	SlotID           string
	OriginalFilename string
	Source           string
	Data             io.Reader
	DeclaredSize     int64
	CapturedAt       *time.Time
	Latitude         *float64
	Longitude        *float64
	// ReplaceMediaID is a photo of the same slot the upload takes the place
	// of. On a completed slot only a photo the central monitoring marked
	// wrong can be replaced; no other upload is accepted there.
	ReplaceMediaID string
}

type MediaFileInput struct {
	SlotID, StorageKey, OriginalFilename, MimeType, Checksum, Source string
	ByteSize                                                         int64
	StorageState                                                     string
	CapturedAt                                                       *time.Time
	Latitude, Longitude                                              *float64
	ReplaceMediaID                                                   string
	// CopiedFrom: the photo this one is a copy of (central monitoring).
	CopiedFrom string
	// MaxFiles, when set, is checked again under a lock while saving.
	MaxFiles int
	// Completed: the distribution is completed, so the replaced photo must be
	// one marked wrong and the new photo goes to the final folder.
	Completed bool
}

type MediaFile struct {
	ID               string     `json:"id"`
	SlotID           string     `json:"slot_id"`
	StorageKey       string     `json:"-"`
	OriginalFilename string     `json:"original_filename"`
	MimeType         string     `json:"mime_type"`
	ByteSize         int64      `json:"byte_size"`
	Source           string     `json:"source"`
	CapturedAt       *time.Time `json:"captured_at,omitempty"`
	Latitude         *float64   `json:"latitude,omitempty"`
	Longitude        *float64   `json:"longitude,omitempty"`
	Status           string     `json:"status"`
	StorageState     string     `json:"storage_state"`
	StorageLastError string     `json:"storage_last_error,omitempty"`
	ContentURL       string     `json:"content_url"`
	UploadedAt       time.Time  `json:"uploaded_at"`
	ContentVersion   int        `json:"-"`
}

// MediaContentURL is where a distribution photo is read; the version (bumped
// when the content is replaced, e.g. rotated) makes caches fetch it again.
func MediaContentURL(id string, version int) string {
	url := "/api/v1/distribution/media/" + id + "/content"
	if version > 0 {
		url += "?v=" + strconv.Itoa(version)
	}
	return url
}

type MediaContent struct {
	Reader   io.ReadCloser
	MimeType string
	Filename string
}

type MediaMoveJob struct {
	MediaFileID      string
	StorageKey       string
	TargetPath       []string
	TargetFilename   string
	TargetGeneration int64
	Attempts         int
}

// SerialMatch is a slot that already recorded a serial number.
type SerialMatch struct {
	ScheduleID   string `json:"schedule_id"`
	ScheduleName string `json:"schedule_name"`
	RegencyName  string `json:"regency_name"`
	SlotNumber   int    `json:"slot_number"`
	// Field is "machine" or "converter".
	Field  string `json:"field"`
	Status string `json:"status"`
	// OutOfScope was set for matches outside the caller's regency scope, whose
	// details were hidden. Such matches now carry the kabupaten, slot number
	// and state (no schedule), so the field teams can settle the clash; it
	// stays false because the apps show the details only then.
	OutOfScope bool `json:"out_of_scope"`
}
