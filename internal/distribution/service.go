package distribution

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"log"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"konkit/internal/auth"
	"konkit/internal/media"
	"konkit/internal/programs"
	"konkit/internal/textnorm"
)

var onlyDigits = regexp.MustCompile(`^[0-9]+$`)
var stripNonDigits = regexp.MustCompile(`[^0-9]+`)

var phoneNumberPattern = regexp.MustCompile(`^08[0-9]{8,11}$`)

type mediaRepository interface {
	GetMediaSlot(context.Context, string, auth.RegencyScope) (MediaSlot, error)
	SaveMedia(context.Context, auth.Principal, MediaFileInput, auth.ClientMeta) (MediaFile, error)
	GetMedia(context.Context, string, auth.RegencyScope) (MediaFile, error)
	DeleteMedia(context.Context, auth.Principal, string, auth.ClientMeta, auth.RegencyScope) (MediaFile, error)
	RestoreMedia(context.Context, string) error
}

type mediaMoveRepository interface {
	RetryMediaMove(context.Context, auth.Principal, string, auth.ClientMeta, auth.RegencyScope) (MediaFile, error)
}

type posMesinRepository interface {
	CreateSlot(ctx context.Context, actor auth.Principal, input CreateSlotInput, scope auth.RegencyScope, meta auth.ClientMeta) (DistributionSlot, error)
}

type posMesinSerialRepository interface {
	UpdateEquipmentSerials(ctx context.Context, actor auth.Principal, input UpdateEquipmentSerialsInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error)
}

func (s *Service) UpdateEquipmentSerials(ctx context.Context, actor auth.Principal, input UpdateEquipmentSerialsInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error) {
	input.ScheduleID = strings.TrimSpace(input.ScheduleID)
	if input.ScheduleID == "" {
		return DistributionSlot{}, ErrScheduleRequired
	}
	if input.SlotNumber < 1 {
		return DistributionSlot{}, ErrSlotNumberRequired
	}
	input.MachineSerialNumber = textnorm.BusinessUpper(input.MachineSerialNumber)
	input.ConverterSerialNumber = textnorm.BusinessUpper(input.ConverterSerialNumber)
	if s.posMesinSerials == nil {
		return DistributionSlot{}, errors.New("distribution POS Mesin is unavailable")
	}
	return s.posMesinSerials.UpdateEquipmentSerials(ctx, actor, input, meta, scope)
}

type posDokumenRepository interface {
	SearchCandidate(ctx context.Context, scheduleID, nik string, scope auth.RegencyScope) (CandidateMatch, error)
	SuggestCandidates(ctx context.Context, scheduleID, nikPrefix string, limit int, scope auth.RegencyScope) ([]CandidateMatch, error)
	LookupCandidate(ctx context.Context, scheduleID, nik string, scope auth.RegencyScope) (CandidateLookup, error)
	LinkSlot(ctx context.Context, actor auth.Principal, input LinkSlotInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error)
}

type posDokumenEquipmentRepository interface {
	UpdateEquipment(ctx context.Context, actor auth.Principal, input UpdateEquipmentInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error)
}

type posDokumenRecipientRepository interface {
	UpdateRecipient(ctx context.Context, actor auth.Principal, input UpdateRecipientInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error)
	ReplaceRecipient(ctx context.Context, actor auth.Principal, input ReplaceRecipientInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error)
	ListReplacements(ctx context.Context, scheduleID string, slotNumber int, scope auth.RegencyScope) ([]RecipientReplacement, error)
}

type revisionRepository interface {
	ReopenSlot(ctx context.Context, actor auth.Principal, input ReopenSlotInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error)
}

type mediaStageRepository interface {
	DocumentationSlotStage(ctx context.Context, documentationSlotID string, scope auth.RegencyScope) (string, error)
	MediaStage(ctx context.Context, mediaID string, scope auth.RegencyScope) (string, error)
}

type posPenyerahanRepository interface {
	SearchSlot(ctx context.Context, scheduleID, query string, scope auth.RegencyScope) (DistributionSlot, error)
	CompleteSlot(ctx context.Context, actor auth.Principal, input CompleteSlotInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error)
	ListSlotCatalog(ctx context.Context, scheduleID string, scope auth.RegencyScope) ([]SlotCatalogEntry, error)
}

// serialRepository finds other slots that already recorded a serial number.
type serialRepository interface {
	FindSerialMatches(ctx context.Context, serial, excludeScheduleID string, excludeSlotNumber int, scope auth.RegencyScope) ([]SerialMatch, error)
}

type distributionDateRepository interface {
	SetDistributionDate(ctx context.Context, actor auth.Principal, input SetDistributionDateInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error)
}

type extraSlotRepository interface {
	AddExtraSlot(ctx context.Context, actor auth.Principal, input ExtraSlotInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error)
	RemoveExtraSlot(ctx context.Context, actor auth.Principal, input ExtraSlotInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error)
	SetConfirmation(ctx context.Context, actor auth.Principal, input ConfirmationInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error)
}

type Service struct {
	extraSlotRepository        extraSlotRepository
	mediaRepository            mediaRepository
	mediaMoveRepository        mediaMoveRepository
	posMesinRepository         posMesinRepository
	posMesinSerials            posMesinSerialRepository
	posDokumenRepository       posDokumenRepository
	posDokumenEquipment        posDokumenEquipmentRepository
	posDokumenRecipient        posDokumenRecipientRepository
	posPenyerahanRepository    posPenyerahanRepository
	distributionDateRepository distributionDateRepository
	revisionRepository         revisionRepository
	mediaStageRepository       mediaStageRepository
	serialRepository           serialRepository
	signatureRepository        signatureRepository
	syncRepository             syncRepository
	myActivityRepository       myActivityRepository
	storage                    media.Storage
	videoLimiter               *media.VideoLimiter
}

func NewService(repository any, dependencies ...any) *Service {
	service := &Service{}
	service.extraSlotRepository, _ = repository.(extraSlotRepository)
	service.mediaRepository, _ = repository.(mediaRepository)
	service.mediaMoveRepository, _ = repository.(mediaMoveRepository)
	service.posMesinRepository, _ = repository.(posMesinRepository)
	service.posMesinSerials, _ = repository.(posMesinSerialRepository)
	service.posDokumenRepository, _ = repository.(posDokumenRepository)
	service.posDokumenEquipment, _ = repository.(posDokumenEquipmentRepository)
	service.posDokumenRecipient, _ = repository.(posDokumenRecipientRepository)
	service.posPenyerahanRepository, _ = repository.(posPenyerahanRepository)
	service.distributionDateRepository, _ = repository.(distributionDateRepository)
	service.revisionRepository, _ = repository.(revisionRepository)
	service.mediaStageRepository, _ = repository.(mediaStageRepository)
	service.serialRepository, _ = repository.(serialRepository)
	service.signatureRepository, _ = repository.(signatureRepository)
	service.syncRepository, _ = repository.(syncRepository)
	service.myActivityRepository, _ = repository.(myActivityRepository)
	for _, dependency := range dependencies {
		switch value := dependency.(type) {
		case media.Storage:
			service.storage = value
		case *media.VideoLimiter:
			service.videoLimiter = value
		}
	}
	return service
}

func (s *Service) SetDistributionDate(ctx context.Context, actor auth.Principal, input SetDistributionDateInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error) {
	input.ScheduleID = strings.TrimSpace(input.ScheduleID)
	input.DistributionDate = strings.TrimSpace(input.DistributionDate)
	if input.ScheduleID == "" {
		return DistributionSlot{}, ErrScheduleRequired
	}
	if input.SlotNumber < 1 {
		return DistributionSlot{}, ErrSlotNumberRequired
	}
	if _, err := time.Parse("2006-01-02", input.DistributionDate); err != nil {
		return DistributionSlot{}, ErrDistributionDateRequired
	}
	if s.distributionDateRepository == nil {
		return DistributionSlot{}, ErrSlotNotFound
	}
	return s.distributionDateRepository.SetDistributionDate(ctx, actor, input, meta, scope)
}

// AddExtraSlot adds an on-demand documentation slot (see ExtraSlots) to one distribution.
func (s *Service) AddExtraSlot(ctx context.Context, actor auth.Principal, input ExtraSlotInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error) {
	if err := normalizeExtraSlotInput(&input); err != nil {
		return DistributionSlot{}, err
	}
	if s.extraSlotRepository == nil {
		return DistributionSlot{}, ErrSlotNotFound
	}
	return s.extraSlotRepository.AddExtraSlot(ctx, actor, input, meta, scope)
}

// RemoveExtraSlot removes an on-demand documentation slot that holds no media.
func (s *Service) RemoveExtraSlot(ctx context.Context, actor auth.Principal, input ExtraSlotInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error) {
	if err := normalizeExtraSlotInput(&input); err != nil {
		return DistributionSlot{}, err
	}
	if s.extraSlotRepository == nil {
		return DistributionSlot{}, ErrSlotNotFound
	}
	return s.extraSlotRepository.RemoveExtraSlot(ctx, actor, input, meta, scope)
}

// SetConfirmation saves the POS Dokumen confirmation (occupation, representative, land owner).
func (s *Service) SetConfirmation(ctx context.Context, actor auth.Principal, input ConfirmationInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error) {
	input.ScheduleID = strings.TrimSpace(input.ScheduleID)
	if input.ScheduleID == "" {
		return DistributionSlot{}, ErrScheduleRequired
	}
	if input.SlotNumber < 1 {
		return DistributionSlot{}, ErrSlotNumberRequired
	}
	if s.extraSlotRepository == nil {
		return DistributionSlot{}, ErrSlotNotFound
	}
	return s.extraSlotRepository.SetConfirmation(ctx, actor, input, meta, scope)
}

func normalizeExtraSlotInput(input *ExtraSlotInput) error {
	input.ScheduleID = strings.TrimSpace(input.ScheduleID)
	input.Code = strings.TrimSpace(input.Code)
	if input.ScheduleID == "" {
		return ErrScheduleRequired
	}
	if input.SlotNumber < 1 {
		return ErrSlotNumberRequired
	}
	if _, ok := findExtraSlot(input.Code); !ok {
		return ErrExtraSlotUnknown
	}
	return nil
}

func (s *Service) CreateSlot(ctx context.Context, actor auth.Principal, input CreateSlotInput, scope auth.RegencyScope, meta auth.ClientMeta) (DistributionSlot, error) {
	input.ScheduleID = strings.TrimSpace(input.ScheduleID)
	if input.ScheduleID == "" {
		return DistributionSlot{}, ErrScheduleRequired
	}
	if s.posMesinRepository == nil {
		return DistributionSlot{}, errors.New("distribution POS Mesin is unavailable")
	}
	return s.posMesinRepository.CreateSlot(ctx, actor, input, scope, meta)
}

func (s *Service) UpdateEquipment(ctx context.Context, actor auth.Principal, input UpdateEquipmentInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error) {
	input.ScheduleID = strings.TrimSpace(input.ScheduleID)
	if input.ScheduleID == "" {
		return DistributionSlot{}, ErrScheduleRequired
	}
	if input.SlotNumber < 1 {
		return DistributionSlot{}, ErrSlotNumberRequired
	}
	input.MachineOptionCode = strings.TrimSpace(input.MachineOptionCode)
	input.MachineSerialNumber = textnorm.BusinessUpper(input.MachineSerialNumber)
	input.HoseOptionCode = strings.TrimSpace(input.HoseOptionCode)
	// Selang pada paket distribusi tidak memiliki serial number. Always discard
	// client-supplied values so direct API calls cannot create new hose serials.
	input.HoseSerialNumber = ""
	input.ConverterOptionCode = strings.TrimSpace(input.ConverterOptionCode)
	input.ConverterSerialNumber = textnorm.BusinessUpper(input.ConverterSerialNumber)
	if s.posDokumenEquipment == nil {
		return DistributionSlot{}, errors.New("distribution POS Dokumen is unavailable")
	}
	return s.posDokumenEquipment.UpdateEquipment(ctx, actor, input, meta, scope)
}

func (s *Service) SearchCandidate(ctx context.Context, scheduleID, nik string, scope auth.RegencyScope) (CandidateMatch, error) {
	scheduleID, nik = strings.TrimSpace(scheduleID), stripNonDigits.ReplaceAllString(nik, "")
	if scheduleID == "" {
		return CandidateMatch{}, ErrScheduleRequired
	}
	if len(nik) != 16 {
		return CandidateMatch{}, ErrNIKInvalid
	}
	if s.posDokumenRepository == nil {
		return CandidateMatch{}, errors.New("distribution POS Dokumen is unavailable")
	}
	return s.posDokumenRepository.SearchCandidate(ctx, scheduleID, nik, scope)
}

func (s *Service) SuggestCandidates(ctx context.Context, scheduleID, nikPrefix string, scope auth.RegencyScope) ([]CandidateMatch, error) {
	scheduleID, nikPrefix = strings.TrimSpace(scheduleID), strings.Join(strings.Fields(strings.ToUpper(nikPrefix)), " ")
	// With a letter it is (part of) a name, else the first digits of a NIK.
	byName := strings.ContainsFunc(nikPrefix, unicode.IsLetter)
	if !byName {
		nikPrefix = stripNonDigits.ReplaceAllString(nikPrefix, "")
	}
	if scheduleID == "" {
		return nil, ErrScheduleRequired
	}
	// An empty or short prefix is allowed so the picker can list receivable candidates as soon as
	// the officer focuses the field; the limit keeps that first list small.
	if (!byName && len(nikPrefix) > 16) || len(nikPrefix) > 100 {
		return nil, ErrQueryRequired
	}
	if s.posDokumenRepository == nil {
		return nil, errors.New("distribution POS Dokumen is unavailable")
	}
	return s.posDokumenRepository.SuggestCandidates(ctx, scheduleID, nikPrefix, 20, scope)
}

// LookupCandidate classifies one exact NIK so POS Dokumen can distinguish "not registered" from
// "registered but not receivable" instead of guessing from an empty suggestion list.
func (s *Service) LookupCandidate(ctx context.Context, scheduleID, nik string, scope auth.RegencyScope) (CandidateLookup, error) {
	scheduleID, nik = strings.TrimSpace(scheduleID), stripNonDigits.ReplaceAllString(nik, "")
	if scheduleID == "" {
		return CandidateLookup{}, ErrScheduleRequired
	}
	if len(nik) != 16 {
		return CandidateLookup{}, ErrNIKInvalid
	}
	if s.posDokumenRepository == nil {
		return CandidateLookup{}, errors.New("distribution POS Dokumen is unavailable")
	}
	return s.posDokumenRepository.LookupCandidate(ctx, scheduleID, nik, scope)
}

// ListReplacements returns a slot's replacement history for POS Dokumen.
func (s *Service) ListReplacements(ctx context.Context, scheduleID string, slotNumber int, scope auth.RegencyScope) ([]RecipientReplacement, error) {
	scheduleID = strings.TrimSpace(scheduleID)
	if scheduleID == "" {
		return nil, ErrScheduleRequired
	}
	if slotNumber < 1 {
		return nil, ErrSlotNumberRequired
	}
	if s.posDokumenRecipient == nil {
		return nil, errors.New("distribution POS Dokumen is unavailable")
	}
	return s.posDokumenRecipient.ListReplacements(ctx, scheduleID, slotNumber, scope)
}

func (s *Service) LinkSlot(ctx context.Context, actor auth.Principal, input LinkSlotInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error) {
	input.ScheduleID = strings.TrimSpace(input.ScheduleID)
	if input.ScheduleID == "" {
		return DistributionSlot{}, ErrScheduleRequired
	}
	if input.SlotNumber <= 0 {
		return DistributionSlot{}, ErrSlotNumberRequired
	}
	input.NIK = stripNonDigits.ReplaceAllString(input.NIK, "")
	if len(input.NIK) != 16 {
		return DistributionSlot{}, ErrNIKInvalid
	}
	input.AllocationID = strings.TrimSpace(input.AllocationID)
	input.FullName = strings.Join(strings.Fields(textnorm.BusinessUpper(input.FullName)), " ")
	if input.AllocationID == "" && input.FullName != "" {
		// The name is corrected only of a recipient named by itself.
		input.FullName = ""
	}
	input.Address, input.Village, input.District, input.PhoneNumber, input.SectorIdentifier = normalizeRecipientFields(input.Address, input.Village, input.District, input.PhoneNumber, input.SectorIdentifier)
	if !validPhoneNumber(input.PhoneNumber) {
		return DistributionSlot{}, ErrPhoneInvalid
	}
	if s.posDokumenRepository == nil {
		return DistributionSlot{}, errors.New("distribution POS Dokumen is unavailable")
	}
	return s.posDokumenRepository.LinkSlot(ctx, actor, input, meta, scope)
}

func (s *Service) UpdateRecipient(ctx context.Context, actor auth.Principal, input UpdateRecipientInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error) {
	input.ScheduleID = strings.TrimSpace(input.ScheduleID)
	if input.ScheduleID == "" {
		return DistributionSlot{}, ErrScheduleRequired
	}
	if input.SlotNumber < 1 {
		return DistributionSlot{}, ErrSlotNumberRequired
	}
	input.Address, input.Village, input.District, input.PhoneNumber, input.SectorIdentifier = normalizeRecipientFields(input.Address, input.Village, input.District, input.PhoneNumber, input.SectorIdentifier)
	if !validPhoneNumber(input.PhoneNumber) {
		return DistributionSlot{}, ErrPhoneInvalid
	}
	input.FullName = strings.Join(strings.Fields(textnorm.BusinessUpper(input.FullName)), " ")
	if strings.TrimSpace(input.NIK) != "" {
		input.NIK = stripNonDigits.ReplaceAllString(input.NIK, "")
		if len(input.NIK) != 16 {
			return DistributionSlot{}, ErrNIKInvalid
		}
	}
	if s.posDokumenRecipient == nil {
		return DistributionSlot{}, errors.New("distribution POS Dokumen is unavailable")
	}
	return s.posDokumenRecipient.UpdateRecipient(ctx, actor, input, meta, scope)
}

func (s *Service) ReplaceRecipient(ctx context.Context, actor auth.Principal, input ReplaceRecipientInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error) {
	if err := normalizeReplacement(&input); err != nil {
		return DistributionSlot{}, err
	}
	if s.posDokumenRecipient == nil {
		return DistributionSlot{}, errors.New("distribution POS Dokumen is unavailable")
	}
	return s.posDokumenRecipient.ReplaceRecipient(ctx, actor, input, meta, scope)
}

// normalizeReplacement cleans and checks the form of a recipient put in the
// place of another one.
func normalizeReplacement(input *ReplaceRecipientInput) error {
	input.ScheduleID = strings.TrimSpace(input.ScheduleID)
	if input.ScheduleID == "" {
		return ErrScheduleRequired
	}
	if input.SlotNumber < 1 {
		return ErrSlotNumberRequired
	}
	input.NIK = stripNonDigits.ReplaceAllString(input.NIK, "")
	if len(input.NIK) != 16 {
		return ErrNIKInvalid
	}
	input.FullName = textnorm.BusinessUpper(input.FullName)
	input.Reason = strings.TrimSpace(input.Reason)
	if input.Reason == "" {
		return ErrReplacementReasonRequired
	}
	input.Address, input.Village, input.District, input.PhoneNumber, input.SectorIdentifier = normalizeRecipientFields(input.Address, input.Village, input.District, input.PhoneNumber, input.SectorIdentifier)
	if !validPhoneNumber(input.PhoneNumber) {
		return ErrPhoneInvalid
	}
	return nil
}

func (s *Service) ReopenSlot(ctx context.Context, actor auth.Principal, input ReopenSlotInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error) {
	input.ScheduleID = strings.TrimSpace(input.ScheduleID)
	if input.ScheduleID == "" {
		return DistributionSlot{}, ErrScheduleRequired
	}
	if input.SlotNumber < 1 {
		return DistributionSlot{}, ErrSlotNumberRequired
	}
	input.Stage = strings.TrimSpace(input.Stage)
	switch input.Stage {
	case "mesin", "dokumen", "penyerahan":
	default:
		return DistributionSlot{}, ErrRevisionStageInvalid
	}
	input.Reason = strings.TrimSpace(input.Reason)
	if input.Reason == "" {
		return DistributionSlot{}, ErrRevisionReasonRequired
	}
	if s.revisionRepository == nil {
		return DistributionSlot{}, ErrSlotNotFound
	}
	return s.revisionRepository.ReopenSlot(ctx, actor, input, meta, scope)
}

func (s *Service) DocumentationSlotStage(ctx context.Context, documentationSlotID string, scope auth.RegencyScope) (string, error) {
	if s.mediaStageRepository == nil {
		return "", ErrMediaNotFound
	}
	return s.mediaStageRepository.DocumentationSlotStage(ctx, strings.TrimSpace(documentationSlotID), scope)
}

func (s *Service) MediaStage(ctx context.Context, mediaID string, scope auth.RegencyScope) (string, error) {
	if s.mediaStageRepository == nil {
		return "", ErrMediaNotFound
	}
	return s.mediaStageRepository.MediaStage(ctx, strings.TrimSpace(mediaID), scope)
}

func (s *Service) SearchSlot(ctx context.Context, scheduleID, query string, scope auth.RegencyScope) (DistributionSlot, error) {
	scheduleID, query = strings.TrimSpace(scheduleID), strings.TrimSpace(query)
	if scheduleID == "" {
		return DistributionSlot{}, ErrScheduleRequired
	}
	if query == "" {
		return DistributionSlot{}, ErrQueryRequired
	}
	if s.posPenyerahanRepository == nil {
		return DistributionSlot{}, errors.New("distribution POS Penyerahan is unavailable")
	}
	return s.posPenyerahanRepository.SearchSlot(ctx, scheduleID, query, scope)
}

func (s *Service) ListSlotCatalog(ctx context.Context, scheduleID string, scope auth.RegencyScope) ([]SlotCatalogEntry, error) {
	scheduleID = strings.TrimSpace(scheduleID)
	if scheduleID == "" {
		return nil, ErrScheduleRequired
	}
	if s.posPenyerahanRepository == nil {
		return nil, errors.New("distribution POS Penyerahan is unavailable")
	}
	return s.posPenyerahanRepository.ListSlotCatalog(ctx, scheduleID, scope)
}

func (s *Service) CompleteSlot(ctx context.Context, actor auth.Principal, input CompleteSlotInput, meta auth.ClientMeta, scope auth.RegencyScope) (DistributionSlot, error) {
	input.ScheduleID = strings.TrimSpace(input.ScheduleID)
	if input.ScheduleID == "" {
		return DistributionSlot{}, ErrScheduleRequired
	}
	if input.SlotNumber <= 0 {
		return DistributionSlot{}, ErrSlotNumberRequired
	}
	if s.posPenyerahanRepository == nil {
		return DistributionSlot{}, errors.New("distribution POS Penyerahan is unavailable")
	}
	return s.posPenyerahanRepository.CompleteSlot(ctx, actor, input, meta, scope)
}

func maskNIK(value string) string {
	value = stripNonDigits.ReplaceAllString(value, "")
	if len(value) < 8 {
		return ""
	}
	return value[:4] + strings.Repeat("*", len(value)-8) + value[len(value)-4:]
}

// normalizeIdentifier upper-cases a kartu tani / KUSUKA number and drops
// whitespace. Symbols stay: some recipients only have a surat keterangan
// numbered like "288/SKT/WN/PRB-2026".
func normalizeIdentifier(value string) string {
	return strings.Map(func(character rune) rune {
		if unicode.IsSpace(character) || !unicode.IsPrint(character) {
			return -1
		}
		return unicode.ToUpper(character)
	}, value)
}

func normalizeRecipientFields(address, village, district, phoneNumber, sectorIdentifier string) (string, string, string, string, string) {
	return textnorm.BusinessUpper(address), textnorm.BusinessUpper(village), textnorm.BusinessUpper(district), normalizePhoneNumber(phoneNumber), normalizeIdentifier(sectorIdentifier)
}

// normalizePhoneNumber keeps only digits and rewrites the international 62 prefix to the local 0,
// so "+62 812-3456-7890" and "0812 3456 7890" are stored the same way.
func normalizePhoneNumber(value string) string {
	digits := stripNonDigits.ReplaceAllString(value, "")
	if strings.HasPrefix(digits, "628") {
		digits = "0" + strings.TrimPrefix(digits, "62")
	}
	return digits
}

// validPhoneNumber accepts an empty number (the field is optional for older clients) or an
// Indonesian mobile number: 08 followed by 8 to 11 digits.
func validPhoneNumber(value string) bool {
	return value == "" || phoneNumberPattern.MatchString(value)
}

func (s *Service) UploadMedia(ctx context.Context, actor auth.Principal, input UploadMediaInput, meta auth.ClientMeta, scope auth.RegencyScope) (MediaFile, error) {
	if s.storage == nil || s.mediaRepository == nil {
		return MediaFile{}, ErrMediaUnavailable
	}
	slot, err := s.mediaRepository.GetMediaSlot(ctx, strings.TrimSpace(input.SlotID), scope)
	if err != nil {
		return MediaFile{}, err
	}
	input.ReplaceMediaID = strings.TrimSpace(input.ReplaceMediaID)
	completed := slot.DistributionStatus == "completed"
	// A completed distribution keeps its photos, except one the central
	// monitoring marked wrong: that one is replaced (checked when saving).
	if completed && input.ReplaceMediaID == "" {
		return MediaFile{}, ErrAlreadyCompleted
	}
	input.Source = strings.TrimSpace(input.Source)
	if (slot.InputSource != "both" && slot.InputSource != input.Source) || (input.Source != "camera" && input.Source != "gallery") {
		return MediaFile{}, ErrMediaSourceInvalid
	}
	// Replacing never adds a photo, so it is not held by the limit: a slot that
	// already holds too many (one sent twice) can still have its marked photo
	// replaced (2026-12-09).
	if input.ReplaceMediaID == "" && slot.AcceptedFiles >= slot.MaxFiles {
		return MediaFile{}, ErrMediaLimitReached
	}
	// Number of the new file in its name (a replacement takes the old one's place).
	accepted := slot.AcceptedFiles
	if input.ReplaceMediaID != "" {
		accepted = min(accepted-1, slot.MaxFiles-1)
	}
	if slot.RequireLocation && (input.Latitude == nil || input.Longitude == nil) {
		return MediaFile{}, ErrMediaLocationRequired
	}
	if slot.RequireCapturedAt && input.CapturedAt == nil {
		return MediaFile{}, ErrMediaCapturedAtRequired
	}
	detected, err := media.DetectUpload(input.Data, input.OriginalFilename)
	if errors.Is(err, media.ErrUnsupportedUpload) {
		// Only the format marker (first bytes) and the extension: no picture content.
		log.Printf("media_refused regency=%q slot_number=%d label=%q ext=%q head=%x", slot.RegencyName, slot.SlotNumber, slot.Label, strings.ToLower(filepath.Ext(input.OriginalFilename)), detected.Head)
		return MediaFile{}, ErrMediaTypeInvalid
	}
	if err != nil {
		return MediaFile{}, err
	}
	if !media.PolicyAllows(slot.MediaKind, detected.Kind) {
		return MediaFile{}, ErrMediaPolicyInvalid
	}
	if input.DeclaredSize > detected.MaxBytes {
		return MediaFile{}, ErrMediaTooLarge
	}
	if detected.Kind == media.KindVideo {
		release, ok := s.videoLimiter.Acquire(ctx)
		if !ok {
			return MediaFile{}, ErrVideoUploadBusy
		}
		defer release()
	}
	key, err := newStorageKey()
	if err != nil {
		return MediaFile{}, err
	}
	if strings.TrimSpace(slot.ZoneName) == "" {
		return MediaFile{}, programs.ErrZoneNotConfigured
	}
	basePath, err := media.BuildFolderPath(media.FolderPathInput{
		ProgramType: slot.ProgramType, ZoneName: slot.ZoneName, RegencyName: slot.RegencyName,
		Category: media.FolderPhotos,
	})
	if err != nil {
		return MediaFile{}, err
	}
	storageState := "staging"
	var folderPath []string
	if slot.DistributionDate != nil && slot.HasRecipient {
		distributionDate, parseErr := time.Parse("2006-01-02", *slot.DistributionDate)
		if parseErr != nil {
			return MediaFile{}, ErrDistributionDateRequired
		}
		folderPath, err = media.BuildDistributionFinalPath(basePath, distributionDate, slot.SlotNumber)
		storageState = "final"
	} else {
		folderPath, err = media.BuildDistributionStagingPath(basePath, slot.ScheduleID, slot.SlotNumber)
	}
	if err != nil {
		return MediaFile{}, err
	}
	capturedAt := time.Now()
	if input.CapturedAt != nil {
		capturedAt = *input.CapturedAt
	}
	visibleFilename := formatDistributionMediaFilename(slot.Label, detected.MimeType, accepted+1, slot.MaxFiles)
	storageKey, size, checksum, err := media.PutNamed(ctx, s.storage, key, visibleFilename, folderPath, io.LimitReader(detected.Reader, detected.MaxBytes+1))
	if err != nil {
		return MediaFile{}, err
	}
	if size > detected.MaxBytes {
		_ = s.storage.Delete(context.Background(), storageKey)
		return MediaFile{}, ErrMediaTooLarge
	}
	stored, err := s.mediaRepository.SaveMedia(ctx, actor, MediaFileInput{SlotID: slot.ID, StorageKey: storageKey, OriginalFilename: visibleFilename, MimeType: detected.MimeType, Checksum: checksum, Source: input.Source, ByteSize: size, StorageState: storageState, CapturedAt: &capturedAt, Latitude: input.Latitude, Longitude: input.Longitude, ReplaceMediaID: input.ReplaceMediaID, Completed: completed, MaxFiles: slot.MaxFiles}, meta)
	if err != nil {
		_ = s.storage.Delete(context.Background(), storageKey)
		return MediaFile{}, err
	}
	stored.ContentURL = "/api/v1/distribution/media/" + stored.ID + "/content"
	return stored, nil
}

func formatDistributionMediaFilename(label, mimeType string, sequence, maxFiles int) string {
	label = textnorm.BusinessUpper(strings.NewReplacer("/", "-", "\\", "-").Replace(label))
	extension := map[string]string{"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "video/mp4": ".mp4", "video/quicktime": ".mov", "video/webm": ".webm"}[mimeType]
	if maxFiles > 1 {
		return fmt.Sprintf("%s - %02d%s", label, sequence, extension)
	}
	return label + extension
}

// formatDistributionFinalMediaFilename builds the Drive name a media file receives once it lands
// in its final date/slot folder. Media is uploaded while the slot may still be unlinked, so the
// recipient is only known at move time — this is what makes the final folder searchable by
// recipient. NIK is deliberately never part of a filename or Drive path. An empty recipient name
// falls back to the upload-time name so the worker never blocks on missing identity data.
func formatDistributionFinalMediaFilename(recipientName, label, mimeType string, sequence, maxFiles int) string {
	base := formatDistributionMediaFilename(label, mimeType, sequence, maxFiles)
	recipientName = textnorm.BusinessUpper(strings.NewReplacer("/", "-", "\\", "-").Replace(strings.TrimSpace(recipientName)))
	if recipientName == "" {
		return base
	}
	return recipientName + " - " + base
}

func (s *Service) DeleteMedia(ctx context.Context, actor auth.Principal, mediaID string, meta auth.ClientMeta, scope auth.RegencyScope) error {
	if s.storage == nil || s.mediaRepository == nil {
		return ErrMediaUnavailable
	}
	item, err := s.mediaRepository.DeleteMedia(ctx, actor, strings.TrimSpace(mediaID), meta, scope)
	if err != nil {
		return err
	}
	if err := s.storage.Delete(ctx, item.StorageKey); err != nil {
		_ = s.mediaRepository.RestoreMedia(context.Background(), item.ID)
		return err
	}
	return nil
}

func (s *Service) RetryMediaMove(ctx context.Context, actor auth.Principal, mediaID string, meta auth.ClientMeta, scope auth.RegencyScope) (MediaFile, error) {
	if s.mediaMoveRepository == nil {
		return MediaFile{}, ErrMediaUnavailable
	}
	mediaID = strings.TrimSpace(mediaID)
	if mediaID == "" {
		return MediaFile{}, ErrMediaNotFound
	}
	return s.mediaMoveRepository.RetryMediaMove(ctx, actor, mediaID, meta, scope)
}

func (s *Service) OpenMedia(ctx context.Context, mediaID string, scope auth.RegencyScope) (MediaContent, error) {
	if s.storage == nil || s.mediaRepository == nil {
		return MediaContent{}, ErrMediaUnavailable
	}
	item, err := s.mediaRepository.GetMedia(ctx, strings.TrimSpace(mediaID), scope)
	if err != nil {
		return MediaContent{}, err
	}
	reader, err := s.storage.Open(ctx, item.StorageKey)
	if err != nil {
		return MediaContent{}, err
	}
	return MediaContent{Reader: reader, MimeType: item.MimeType, Filename: item.OriginalFilename}, nil
}

func newStorageKey() (string, error) {
	value := make([]byte, 16)
	if _, err := io.ReadFull(rand.Reader, value); err != nil {
		return "", fmt.Errorf("generate media key: %w", err)
	}
	value[6] = (value[6] & 0x0f) | 0x40
	value[8] = (value[8] & 0x3f) | 0x80
	return fmt.Sprintf("%08x-%04x-%04x-%04x-%012x", value[0:4], value[4:6], value[6:8], value[8:10], value[10:16]), nil
}

// CheckSerial reports slots (any schedule, any regency) that already use the
// serial as machine or converter serial, so the field app can warn before a
// unit is recorded twice. The slot being edited can be excluded. Matching is
// case-insensitive, like the uppercase normalization applied when saving.
// Matches outside the caller's regency scope are returned redacted (see
// FindSerialMatches) so the global uniqueness warning never leaks other
// regencies' distribution details.
func (s *Service) CheckSerial(ctx context.Context, serial, excludeScheduleID string, excludeSlotNumber int, scope auth.RegencyScope) ([]SerialMatch, error) {
	serial = strings.ToUpper(strings.TrimSpace(serial))
	if serial == "" || utf8.RuneCountInString(serial) > 100 {
		return nil, ErrSerialInvalid
	}
	if s.serialRepository == nil {
		return nil, errors.New("distribution serial check is unavailable")
	}
	return s.serialRepository.FindSerialMatches(ctx, serial, strings.TrimSpace(excludeScheduleID), excludeSlotNumber, scope)
}
