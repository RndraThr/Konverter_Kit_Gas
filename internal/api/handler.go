package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"

	"konkit/internal/activities"
	"konkit/internal/administration"
	"konkit/internal/audit"
	"konkit/internal/auth"
	"konkit/internal/bast"
	"konkit/internal/dcp3"
	"konkit/internal/distmap"
	"konkit/internal/distribution"
	"konkit/internal/finalreport"
	apphealth "konkit/internal/health"
	"konkit/internal/profile"
	"konkit/internal/programs"
	"konkit/internal/realtime"
	"konkit/internal/recipients"
	"konkit/internal/reports"
	"konkit/internal/settings"
	"konkit/internal/uploads"
)

const maxRequestBody = 1 << 20

type AuthService interface {
	Authenticate(context.Context, string) (auth.Principal, error)
	Can(context.Context, auth.Principal, string) (bool, error)
	Permissions(context.Context, auth.Principal) ([]string, error)
	RegencyScope(context.Context, auth.Principal) (auth.RegencyScope, error)
}

type ProfileService interface {
	Get(context.Context, string) (profile.Profile, error)
	Update(context.Context, auth.Principal, profile.UpdateInput, auth.ClientMeta) (profile.Profile, error)
	ChangePassword(context.Context, auth.Principal, string, profile.PasswordInput, auth.ClientMeta) error
}

type AdministrationService interface {
	ListUsers(context.Context, administration.UserFilter) (administration.UserPage, error)
	UserCounts(context.Context) (administration.UserCounts, error)
	GetUser(context.Context, string) (administration.UserDetail, error)
	CreateUser(context.Context, auth.Principal, administration.CreateUserInput, auth.ClientMeta) (administration.UserDetail, error)
	UpdateUser(context.Context, auth.Principal, string, administration.UpdateUserInput, auth.ClientMeta) (administration.UserDetail, error)
	SetPassword(context.Context, auth.Principal, string, string, auth.ClientMeta) error
	ListRoles(context.Context) ([]administration.Role, error)
	GetRole(context.Context, string) (administration.Role, error)
	ListPermissions(context.Context) ([]administration.PermissionGroup, error)
	CreateRole(context.Context, auth.Principal, administration.RoleInput, auth.ClientMeta) (administration.Role, error)
	UpdateRole(context.Context, auth.Principal, string, administration.RoleInput, auth.ClientMeta) (administration.Role, error)
	DeleteRole(context.Context, auth.Principal, string, auth.ClientMeta) error
}

type SettingsService interface {
	List(context.Context) ([]settings.Setting, error)
	Update(context.Context, auth.Principal, map[string]string, auth.ClientMeta) ([]settings.Setting, error)
}

type HealthService interface {
	Check(context.Context) apphealth.Report
}

type AuditService interface {
	List(context.Context, audit.Filter) (audit.Page, error)
}

type ProgramSetupService interface {
	ListRegencies(context.Context, auth.RegencyScope) ([]programs.Regency, error)
	SaveRegency(context.Context, auth.Principal, programs.RegencyInput, auth.ClientMeta) (programs.Regency, error)
	ListPrograms(context.Context) ([]programs.Program, error)
	SaveProgram(context.Context, auth.Principal, programs.ProgramInput, auth.ClientMeta) (programs.Program, error)
	ListSchedules(context.Context, auth.RegencyScope) ([]programs.Schedule, error)
	SaveSchedule(context.Context, auth.Principal, programs.ScheduleInput, auth.RegencyScope, auth.ClientMeta) (programs.Schedule, error)
	ListPackageTemplates(context.Context) ([]programs.PackageTemplate, error)
	SavePackageTemplate(context.Context, auth.Principal, programs.PackageTemplateInput, auth.ClientMeta) (programs.PackageTemplate, error)
	ListDocumentationTemplates(context.Context) ([]programs.DocumentationTemplate, error)
	SaveDocumentationTemplate(context.Context, auth.Principal, programs.DocumentationTemplateInput, auth.ClientMeta) (programs.DocumentationTemplate, error)
	ListZones(context.Context, string, auth.RegencyScope) ([]programs.ProgramZone, error)
	SaveZone(context.Context, auth.Principal, programs.ZoneInput, auth.ClientMeta) (programs.ProgramZone, error)
	DeleteZone(context.Context, auth.Principal, string, string, auth.ClientMeta) error
	AssignRegency(context.Context, auth.Principal, programs.RegencyAssignmentInput, auth.RegencyScope, auth.ClientMeta) (programs.ProgramZone, error)
}

type DCP3Service interface {
	Preview(context.Context, auth.Principal, string, string, io.Reader, auth.ClientMeta, auth.RegencyScope, int) (dcp3.ImportPreview, error)
	RawPreview(context.Context, io.Reader) ([][]string, error)
	GetPreview(context.Context, string, auth.RegencyScope) (dcp3.ImportPreview, error)
	Commit(context.Context, auth.Principal, string, dcp3.Mapping, auth.ClientMeta, auth.RegencyScope) (dcp3.ImportResult, error)
}

type DistributionService interface {
	CreateSlot(context.Context, auth.Principal, distribution.CreateSlotInput, auth.RegencyScope, auth.ClientMeta) (distribution.DistributionSlot, error)
	SearchCandidate(context.Context, string, string, auth.RegencyScope) (distribution.CandidateMatch, error)
	SuggestCandidates(context.Context, string, string, auth.RegencyScope) ([]distribution.CandidateMatch, error)
	SimilarCandidates(context.Context, string, string, auth.RegencyScope) ([]distribution.CandidateMatch, error)
	LookupCandidate(context.Context, string, string, auth.RegencyScope) (distribution.CandidateLookup, error)
	ListReplacements(context.Context, string, int, auth.RegencyScope) ([]distribution.RecipientReplacement, error)
	LinkSlot(context.Context, auth.Principal, distribution.LinkSlotInput, auth.ClientMeta, auth.RegencyScope) (distribution.DistributionSlot, error)
	SearchSlot(context.Context, string, string, auth.RegencyScope) (distribution.DistributionSlot, error)
	CompleteSlot(context.Context, auth.Principal, distribution.CompleteSlotInput, auth.ClientMeta, auth.RegencyScope) (distribution.DistributionSlot, error)
	SetDistributionDate(context.Context, auth.Principal, distribution.SetDistributionDateInput, auth.ClientMeta, auth.RegencyScope) (distribution.DistributionSlot, error)
	AddExtraSlot(context.Context, auth.Principal, distribution.ExtraSlotInput, auth.ClientMeta, auth.RegencyScope) (distribution.DistributionSlot, error)
	RemoveExtraSlot(context.Context, auth.Principal, distribution.ExtraSlotInput, auth.ClientMeta, auth.RegencyScope) (distribution.DistributionSlot, error)
	SetConfirmation(context.Context, auth.Principal, distribution.ConfirmationInput, auth.ClientMeta, auth.RegencyScope) (distribution.DistributionSlot, error)
	UpdateEquipment(context.Context, auth.Principal, distribution.UpdateEquipmentInput, auth.ClientMeta, auth.RegencyScope) (distribution.DistributionSlot, error)
	UpdateEquipmentSerials(context.Context, auth.Principal, distribution.UpdateEquipmentSerialsInput, auth.ClientMeta, auth.RegencyScope) (distribution.DistributionSlot, error)
	UpdateRecipient(context.Context, auth.Principal, distribution.UpdateRecipientInput, auth.ClientMeta, auth.RegencyScope) (distribution.DistributionSlot, error)
	PreviewMove(context.Context, string, int, auth.RegencyScope) (distribution.MovePreview, error)
	MoveRecipient(context.Context, auth.Principal, distribution.MoveRecipientInput, auth.ClientMeta, auth.RegencyScope) (distribution.DistributionSlot, error)
	UnlinkRecipient(context.Context, auth.Principal, string, int, auth.ClientMeta, auth.RegencyScope) (distribution.DistributionSlot, error)
	LinkSubstitute(context.Context, auth.Principal, distribution.LinkSubstituteInput, auth.ClientMeta, auth.RegencyScope) (distribution.DistributionSlot, error)
	ReplaceRecipient(context.Context, auth.Principal, distribution.ReplaceRecipientInput, auth.ClientMeta, auth.RegencyScope) (distribution.DistributionSlot, error)
	ReopenSlot(context.Context, auth.Principal, distribution.ReopenSlotInput, auth.ClientMeta, auth.RegencyScope) (distribution.DistributionSlot, error)
	DocumentationSlotStage(context.Context, string, auth.RegencyScope) (string, error)
	MediaStage(context.Context, string, auth.RegencyScope) (string, error)
	UploadMedia(context.Context, auth.Principal, distribution.UploadMediaInput, auth.ClientMeta, auth.RegencyScope) (distribution.MediaFile, error)
	DeleteMedia(context.Context, auth.Principal, string, auth.ClientMeta, auth.RegencyScope) error
	RetryMediaMove(context.Context, auth.Principal, string, auth.ClientMeta, auth.RegencyScope) (distribution.MediaFile, error)
	OpenMedia(context.Context, string, auth.RegencyScope) (distribution.MediaContent, error)
	ListSlotCatalog(context.Context, string, auth.RegencyScope) ([]distribution.SlotCatalogEntry, error)
	CheckSerial(ctx context.Context, serial, excludeScheduleID string, excludeSlotNumber int, scope auth.RegencyScope) ([]distribution.SerialMatch, error)
	SyncCandidates(ctx context.Context, scheduleID, since string, scope auth.RegencyScope) (distribution.SyncResult[distribution.SyncCandidate], error)
	SyncSlots(ctx context.Context, scheduleID, since string, scope auth.RegencyScope) (distribution.SyncResult[distribution.DistributionSlot], error)
}

type ReportsService interface {
	Summary(context.Context, string, auth.RegencyScope) (reports.Summary, error)
	Report(context.Context, string, auth.RegencyScope) (reports.Report, error)
	ExportExcel(context.Context, auth.Principal, string, auth.ClientMeta, auth.RegencyScope) (reports.File, error)
	ExportPDF(context.Context, auth.Principal, string, auth.ClientMeta, auth.RegencyScope) (reports.File, error)
	DriveStatus(context.Context, string, auth.RegencyScope) (reports.DriveStatus, error)
	SyncDrive(context.Context, string, auth.RegencyScope) (reports.DriveStatus, error)
}

type RecipientsService interface {
	List(context.Context, recipients.Filter, auth.RegencyScope) (recipients.Page, error)
	Stats(context.Context, recipients.Filter, auth.RegencyScope) (recipients.Stats, error)
	MapRegions(context.Context, recipients.Filter, auth.RegencyScope) (recipients.MapData, error)
	Create(context.Context, auth.Principal, recipients.CreateInput, auth.ClientMeta, auth.RegencyScope) (recipients.Recipient, error)
	Update(context.Context, auth.Principal, string, recipients.UpdateInput, auth.ClientMeta, auth.RegencyScope) (recipients.Recipient, error)
	Cancel(context.Context, auth.Principal, string, auth.ClientMeta, auth.RegencyScope) error
	Restore(context.Context, auth.Principal, string, auth.ClientMeta, auth.RegencyScope) error
}

type ActivitiesService interface {
	List(context.Context, activities.Filter, auth.RegencyScope) (activities.Page, error)
	Upload(context.Context, auth.Principal, activities.UploadInput, auth.ClientMeta, auth.RegencyScope) (activities.ActivityMedia, error)
	Delete(context.Context, auth.Principal, string, auth.ClientMeta, auth.RegencyScope) error
	OpenContent(context.Context, string, auth.RegencyScope) (activities.MediaContent, error)
	ListSlots(context.Context, string, bool, auth.RegencyScope) ([]activities.SupportingDocumentSlot, error)
	CreateSlot(context.Context, auth.Principal, string, string, auth.ClientMeta, auth.RegencyScope) (activities.SupportingDocumentSlot, error)
	PatchSlot(context.Context, auth.Principal, string, *string, *bool, auth.ClientMeta, auth.RegencyScope) (activities.SupportingDocumentSlot, error)
	ScanUpload(context.Context, auth.Principal, activities.ScanUploadInput, auth.ClientMeta, auth.RegencyScope) (activities.ActivityMedia, error)
}

type BASTService interface {
	ListDates(context.Context, string, string, auth.RegencyScope) ([]bast.DateSummary, error)
	ListRecipients(context.Context, string, string, string, auth.RegencyScope) ([]bast.RecipientDocument, error)
	LockRegencyTotal(context.Context, auth.Principal, string, string, auth.RegencyScope, auth.ClientMeta) (bast.LockResult, error)
	PreviewBundle(context.Context, bast.BundleRequest, auth.RegencyScope) (bast.BundlePreview, error)
	FinalizeBundle(context.Context, auth.Principal, bast.BundleRequest, auth.RegencyScope, auth.ClientMeta) (bast.DailyBundle, error)
	OpenBundle(context.Context, string, auth.RegencyScope) (bast.BundleContent, error)
}

type FinalReportService interface {
	GetSettings(context.Context, string, string, auth.RegencyScope) (finalreport.Settings, error)
	PutSettings(context.Context, auth.Principal, finalreport.Settings, auth.RegencyScope) (finalreport.Settings, error)
	ListPhotoPicks(context.Context, string, string, string, auth.RegencyScope) ([]finalreport.PhotoPick, error)
	ReplacePhotoPicks(context.Context, string, string, string, []string, auth.RegencyScope) ([]finalreport.PhotoPick, error)
	Preview(context.Context, string, string, auth.RegencyScope) (finalreport.Preview, error)
	Generate(context.Context, auth.Principal, string, string, auth.RegencyScope, auth.ClientMeta) (finalreport.Document, error)
	ListDocuments(context.Context, string, string, auth.RegencyScope) ([]finalreport.Document, error)
	OpenDocument(context.Context, string, auth.RegencyScope) (finalreport.DocumentContent, error)
}

type BASTBrandingService interface {
	ListBranding(context.Context, string) ([]bast.LogoAsset, error)
	UploadLogo(context.Context, auth.Principal, bast.LogoUploadInput, auth.ClientMeta) (bast.LogoAsset, error)
	PatchLogo(context.Context, auth.Principal, bast.LogoPatchInput, auth.ClientMeta) (bast.LogoAsset, error)
	OpenLogo(context.Context, string, string) (bast.LogoContent, error)
}

type BASTScheduleSettingsService interface {
	Get(context.Context, string, auth.RegencyScope) (bast.ScheduleSettings, error)
	Put(context.Context, auth.Principal, bast.ScheduleSettingsInput, auth.RegencyScope, auth.ClientMeta) (bast.ScheduleSettings, error)
}

type DP3Service interface {
	Summary(context.Context, string, auth.RegencyScope) (bast.DP3Summary, error)
	Dates(context.Context, string, auth.RegencyScope) ([]bast.DailyRecapDate, error)
	Recipients(context.Context, string, string, auth.RegencyScope) ([]bast.DP3Recipient, error)
	Preview(context.Context, string, string, auth.RegencyScope) (bast.AggregatePreview, error)
	Finalize(context.Context, auth.Principal, string, string, auth.RegencyScope, auth.ClientMeta) (bast.AggregateDocument, error)
	Documents(context.Context, string, string, auth.RegencyScope) ([]bast.AggregateDocument, error)
	Open(context.Context, string, auth.RegencyScope) (bast.AggregateContent, error)
}

type DailyRecapService interface {
	Dates(context.Context, string, auth.RegencyScope) ([]bast.DailyRecapDate, error)
	Recipients(context.Context, string, string, auth.RegencyScope) ([]bast.DailyRecapRecipient, error)
	Preview(context.Context, string, string, auth.RegencyScope) (bast.AggregatePreview, error)
	Finalize(context.Context, auth.Principal, string, string, auth.RegencyScope, auth.ClientMeta) (bast.AggregateDocument, error)
	Documents(context.Context, string, string, auth.RegencyScope) ([]bast.AggregateDocument, error)
	Open(context.Context, string, auth.RegencyScope) (bast.AggregateContent, error)
}

type ClosingTitikSerahService interface {
	Rows(context.Context, string, auth.RegencyScope) ([]bast.ClosingRow, error)
	Preview(context.Context, string, string, auth.RegencyScope) (bast.AggregatePreview, error)
	Finalize(context.Context, auth.Principal, string, string, auth.RegencyScope, auth.ClientMeta) (bast.AggregateDocument, error)
	Documents(context.Context, string, string, auth.RegencyScope) ([]bast.AggregateDocument, error)
	Open(context.Context, string, auth.RegencyScope) (bast.AggregateContent, error)
}

type ClosingKabupatenService interface {
	Rows(context.Context, string, auth.RegencyScope) ([]bast.ClosingKabupatenRow, error)
	Preview(context.Context, string, string, auth.RegencyScope) (bast.AggregatePreview, error)
	Finalize(context.Context, auth.Principal, string, string, auth.RegencyScope, auth.ClientMeta) (bast.AggregateDocument, error)
	Documents(context.Context, string, string, auth.RegencyScope) ([]bast.AggregateDocument, error)
	Open(context.Context, string, auth.RegencyScope) (bast.AggregateContent, error)
}

type PemeriksaanService interface {
	Profile(context.Context, string) (bast.PemeriksaanProfile, error)
	SaveProfile(context.Context, auth.Principal, bast.PemeriksaanProfile, auth.ClientMeta) (bast.PemeriksaanProfile, error)
	Summary(context.Context, string, auth.RegencyScope) (bast.PemeriksaanSummary, error)
	SaveKabupatenPO(context.Context, auth.Principal, string, bast.KabupatenPO, auth.RegencyScope, auth.ClientMeta) error
	Preview(context.Context, string, string, []string, auth.RegencyScope) (bast.AggregatePreview, error)
	Finalize(context.Context, auth.Principal, string, string, []string, auth.RegencyScope, auth.ClientMeta) ([]bast.AggregateDocument, error)
	Documents(context.Context, string, string, auth.RegencyScope) ([]bast.AggregateDocument, error)
	Open(context.Context, string, auth.RegencyScope) (bast.AggregateContent, error)
}

type TKDNService interface {
	Profile(context.Context, string) (bast.TKDNProfile, error)
	SaveProfile(context.Context, auth.Principal, bast.TKDNProfile, auth.ClientMeta) (bast.TKDNProfile, error)
	Summary(context.Context, string, auth.RegencyScope) (bast.TKDNSummary, error)
	Preview(context.Context, string, string, auth.RegencyScope) (bast.AggregatePreview, error)
	Finalize(context.Context, auth.Principal, string, string, auth.RegencyScope, auth.ClientMeta) (bast.AggregateDocument, error)
	Documents(context.Context, string, string, auth.RegencyScope) ([]bast.AggregateDocument, error)
	Open(context.Context, string, auth.RegencyScope) (bast.AggregateContent, error)
}

type ItemService interface {
	ProgramZonePO(context.Context, string) ([]bast.ZonePO, error)
	SaveZonePO(context.Context, auth.Principal, string, string, []bast.ZonePOInput, auth.ClientMeta) ([]bast.ZonePO, error)
	ScheduleItems(context.Context, string, auth.RegencyScope) (bast.ScheduleItems, error)
	SaveScheduleSelection(context.Context, auth.Principal, string, map[string]string, auth.RegencyScope, auth.ClientMeta) (bast.ScheduleItems, error)
}

type GasElpijiService interface {
	Summary(context.Context, string, auth.RegencyScope) (bast.GasElpijiSummary, error)
	Preview(context.Context, bast.GasElpijiInput, auth.RegencyScope) (bast.AggregatePreview, error)
	Finalize(context.Context, auth.Principal, bast.GasElpijiInput, auth.RegencyScope, auth.ClientMeta) (bast.AggregateDocument, error)
	MergedPreview(context.Context, string, auth.RegencyScope) (bast.AggregatePreview, error)
	FinalizeMerged(context.Context, auth.Principal, string, auth.RegencyScope, auth.ClientMeta) (bast.AggregateDocument, error)
	Documents(context.Context, string, string, auth.RegencyScope) ([]bast.AggregateDocument, error)
	MergedDocuments(context.Context, string, auth.RegencyScope) ([]bast.AggregateDocument, error)
	Cancel(context.Context, auth.Principal, string, auth.RegencyScope, auth.ClientMeta) error
	SaveDraft(context.Context, auth.Principal, bast.GasElpijiInput, auth.RegencyScope) error
	DeleteDraft(context.Context, string, string, auth.RegencyScope) error
	Open(context.Context, string, auth.RegencyScope) (bast.AggregateContent, error)
}

type ServisBerkalaService interface {
	Summary(context.Context, string, auth.RegencyScope) (bast.ServisBerkalaSummary, error)
	Preview(context.Context, string, string, auth.RegencyScope) (bast.AggregatePreview, error)
	Finalize(context.Context, auth.Principal, string, string, auth.RegencyScope, auth.ClientMeta) (bast.AggregateDocument, error)
	Documents(context.Context, string, string, auth.RegencyScope) ([]bast.AggregateDocument, error)
	Open(context.Context, string, auth.RegencyScope) (bast.AggregateContent, error)
}

// RakordaService melayani satu jenis daftar hadir pola RAKORDA (RAKORDA,
// Sosialisasi, Training 10%/100%):
// preview lembar kosong dan arsip hasil terisi.
type RakordaService interface {
	Preview(context.Context, string, string, auth.RegencyScope) (bast.AggregatePreview, error)
	PreviewBlank(context.Context, string, string, auth.RegencyScope) (bast.AggregatePreview, error)
	PreviewRecap(context.Context, string, auth.RegencyScope) (bast.AggregatePreview, error)
	Dates(context.Context, string, auth.RegencyScope) ([]bast.TrainingDate, error)
	Upload(context.Context, auth.Principal, bast.RakordaUploadInput, auth.RegencyScope, auth.ClientMeta) (bast.RakordaUpload, error)
	List(context.Context, string, string, auth.RegencyScope) ([]bast.RakordaUpload, error)
	Open(context.Context, string, auth.RegencyScope) (bast.RakordaContent, error)
	Delete(context.Context, auth.Principal, string, auth.RegencyScope, auth.ClientMeta) error
}

// GeoService resolves coordinates to a display address (empty when unknown).
type GeoService interface {
	Reverse(ctx context.Context, lat, lng float64) string
}

type Dependencies struct {
	Geo         GeoService
	AppReleases AppReleaseService
	// DocumentationExamples holds the example photo of each documentation slot code.
	DocumentationExamples DocumentationExampleService
	Auth                  AuthService
	Profile               ProfileService
	Administration        AdministrationService
	Settings              SettingsService
	Health                HealthService
	Audit                 AuditService
	Programs              ProgramSetupService
	DCP3                  DCP3Service
	Distribution          DistributionService
	Reports               ReportsService
	Recipients            RecipientsService
	DistributionMap       DistributionMapService
	// MapConfig is the basemap configuration served by /map/config.
	MapConfig           distmap.ClientConfig
	Activities          ActivitiesService
	BAST                BASTService
	BASTBranding        BASTBrandingService
	FinalReport         FinalReportService
	BASTSettings        BASTScheduleSettingsService
	BASTSignatory       BASTSignatoryService
	BASTWetSignature    BASTWetSignatureService
	BASTFullScan        BASTFullScanService
	BASTPrint           BASTPrintService
	BASTOverview        BASTOverviewService
	BASTHandover        BASTHandoverService
	BASTSignatureLayout BASTSignatureLayoutService
	DP3                 DP3Service
	DailyRecap          DailyRecapService
	ClosingTitikSerah   ClosingTitikSerahService
	ClosingKabupaten    ClosingKabupatenService
	ServisBerkala       ServisBerkalaService
	GasElpiji           GasElpijiService
	Finance             FinanceService
	Banner              BannerService
	Monitoring          MonitoringService
	Dashboard           DashboardService
	Notifications       NotificationService
	TKDN                TKDNService
	Pemeriksaan         PemeriksaanService
	Items               ItemService
	Rakorda             RakordaService
	Sosialisasi         RakordaService
	Training10          RakordaService
	Training100         RakordaService
	Training10Recap     RakordaService
	// Pertamina fills Pertamina's monitoring Google Sheet and copies photos to its Drive (nil: unavailable).
	Pertamina     PertaminaService
	SessionSecret []byte
	// Realtime pushes change signals over WebSocket (nil: endpoint unavailable).
	Realtime *realtime.Hub
	// Uploads keeps files sent in pieces (nil: endpoint unavailable).
	Uploads *uploads.Store
}

type Handler struct {
	deps Dependencies
}

type requestContext struct {
	principal auth.Principal
	token     string
}

type errorBody struct {
	Code    string            `json:"code"`
	Message string            `json:"message"`
	Fields  map[string]string `json:"fields,omitempty"`
}

func NewHandler(deps Dependencies) http.Handler {
	return &Handler{deps: deps}
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/api/v1/health" {
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", http.MethodGet)
			writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "Metode tidak didukung")
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
		return
	}
	if !strings.HasPrefix(r.URL.Path, "/api/v1/") {
		writeError(w, http.StatusNotFound, "not_found", "Endpoint tidak ditemukan")
		return
	}

	rc, ok := h.authenticate(w, r)
	if !ok {
		return
	}
	if isMutation(r.Method) && !auth.VerifyCSRF(h.deps.SessionSecret, rc.token, r.Header.Get("X-CSRF-Token")) {
		writeError(w, http.StatusForbidden, "csrf_invalid", "Token keamanan tidak valid")
		return
	}
	h.routeProtected(w, r, rc)
}

func (h *Handler) authenticate(w http.ResponseWriter, r *http.Request) (requestContext, bool) {
	if h.deps.Auth == nil {
		writeError(w, http.StatusServiceUnavailable, "service_unavailable", "Layanan autentikasi belum siap")
		return requestContext{}, false
	}
	cookie, err := r.Cookie(auth.SessionCookieName)
	if err != nil || cookie.Value == "" {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sesi login diperlukan")
		return requestContext{}, false
	}
	principal, err := h.deps.Auth.Authenticate(r.Context(), cookie.Value)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sesi login tidak valid")
		return requestContext{}, false
	}
	return requestContext{principal: principal, token: cookie.Value}, true
}

func (h *Handler) routeProtected(w http.ResponseWriter, r *http.Request, rc requestContext) {
	path := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/v1/"), "/")
	// ?template=1 on a BA preview: the BA made from the data, never the
	// signed scan of a final BA (the app's "Template" view).
	if strings.HasPrefix(path, "bast/") && strings.HasSuffix(path, "/preview") && r.URL.Query().Get("template") == "1" {
		r = r.WithContext(bast.WithTemplate(r.Context()))
	}
	// Titik serah terpilih (BA Serah Terima per lokasi) ikut ke Preview,
	// tanda tangan basah, dan tata letak tanda tangan.
	if location := strings.TrimSpace(r.URL.Query().Get("location_id")); location != "" && strings.HasPrefix(path, "bast/") {
		r = r.WithContext(bast.WithHandoverLocation(r.Context(), location))
	}
	switch {
	case path == "geo/reverse":
		h.handleGeoReverse(w, r, rc)
	case path == "realtime":
		h.handleRealtime(w, r, rc)
	case strings.HasPrefix(path, "pertamina/"):
		h.handlePertamina(w, r, rc, strings.TrimPrefix(path, "pertamina/"))
	case strings.HasPrefix(path, "finance/"):
		h.handleFinance(w, r, rc, strings.TrimPrefix(path, "finance/"))
	case path == "banners", strings.HasPrefix(path, "banners/"):
		h.handleBanners(w, r, rc, strings.TrimPrefix(strings.TrimPrefix(path, "banners"), "/"))
	case path == "dashboard/progress":
		h.handleDashboardProgress(w, r, rc)
	case strings.HasPrefix(path, "monitoring/"):
		h.handleMonitoring(w, r, rc, strings.TrimPrefix(path, "monitoring/"))
	case path == "notifications", strings.HasPrefix(path, "notifications/"):
		h.handleNotifications(w, r, rc, strings.TrimPrefix(strings.TrimPrefix(path, "notifications"), "/"))
	case path == "me":
		h.handleMe(w, r, rc)
	case path == "me/password":
		h.handleMyPassword(w, r, rc)
	case path == "me/sessions":
		h.handleMySessions(w, r, rc, "")
	case strings.HasPrefix(path, "me/sessions/"):
		h.handleMySessions(w, r, rc, strings.TrimPrefix(path, "me/sessions/"))
	case path == "dashboard/summary":
		h.handleDashboardSummary(w, r, rc)
	case path == "admin/users":
		h.handleUsers(w, r, rc)
	case strings.HasPrefix(path, "admin/users/"):
		h.handleUser(w, r, rc, strings.TrimPrefix(path, "admin/users/"))
	case path == "admin/roles":
		h.handleRoles(w, r, rc)
	case path == "admin/role-options":
		h.handleRoleOptions(w, r, rc)
	case strings.HasPrefix(path, "admin/roles/"):
		h.handleRole(w, r, rc, strings.TrimPrefix(path, "admin/roles/"))
	case path == "admin/permissions":
		h.handlePermissions(w, r, rc)
	case path == "system/settings":
		h.handleSettings(w, r, rc)
	case path == "system/field-options":
		h.handleFieldOptions(w, r, rc)
	case path == "documentation-examples":
		h.handleDocumentationExamples(w, r, rc)
	case strings.HasPrefix(path, "documentation-examples/"):
		h.handleDocumentationExample(w, r, rc, strings.TrimPrefix(path, "documentation-examples/"))
	case path == "app/releases":
		h.handleAppReleases(w, r, rc)
	case path == "app/releases/latest":
		h.handleAppReleaseLatest(w, r, rc)
	case strings.HasPrefix(path, "app/releases/"):
		h.handleAppRelease(w, r, rc, strings.TrimPrefix(path, "app/releases/"))
	case path == "system/health":
		h.handleSystemHealth(w, r, rc)
	case path == "system/audit-logs":
		h.handleAudit(w, r, rc)
	case strings.HasPrefix(path, "program-setup/"):
		h.handleProgramSetup(w, r, rc, strings.TrimPrefix(path, "program-setup/"))
	case path == "dcp3/previews":
		h.handleDCP3PreviewCreate(w, r, rc)
	case path == "dcp3/raw-preview":
		h.handleDCP3RawPreview(w, r, rc)
	case strings.HasPrefix(path, "dcp3/previews/"):
		h.handleDCP3Preview(w, r, rc, strings.TrimPrefix(path, "dcp3/previews/"))
	case path == "dcp3/imports" && r.Method == http.MethodPost:
		h.handleDCP3Import(w, r, rc)
	case path == "dcp3/imports", strings.HasPrefix(path, "dcp3/imports/"):
		h.handleDCP3Imports(w, r, rc, strings.TrimPrefix(strings.TrimPrefix(path, "dcp3/imports"), "/"))
	case path == "distribution/slots":
		h.handleDistributionSlots(w, r, rc)
	case path == "distribution/handover-locations":
		h.handleDistributionHandoverLocations(w, r, rc)
	case path == "distribution/candidates":
		h.handleDistributionCandidates(w, r, rc)
	case path == "distribution/my-activity":
		h.handleDistributionMyActivity(w, r, rc)
	case path == "distribution/sync/slots" || path == "distribution/sync/candidates":
		h.handleDistributionSync(w, r, rc, strings.TrimPrefix(path, "distribution/sync/"))
	case path == "distribution/candidate-suggestions":
		h.handleDistributionCandidateSuggestions(w, r, rc)
	case path == "distribution/candidate-lookup":
		h.handleDistributionCandidateLookup(w, r, rc)
	case strings.HasPrefix(path, "distribution/slots/"):
		h.handleDistributionSlot(w, r, rc, strings.TrimPrefix(path, "distribution/slots/"))
	case strings.HasPrefix(path, "distribution/media/"):
		h.handleDistributionMedia(w, r, rc, strings.TrimPrefix(path, "distribution/media/"))
	case strings.HasPrefix(path, "reports/schedule/"):
		h.handleReportsSchedule(w, r, rc, strings.TrimPrefix(path, "reports/schedule/"))
	case path == "recipients":
		h.handleRecipients(w, r, rc)
	case path == "recipients/stats":
		h.handleRecipientStats(w, r, rc)
	case path == "recipients/map":
		h.handleRecipientMap(w, r, rc)
	case path == "map/points":
		h.handleMapPoints(w, r, rc)
	case path == "map/unlocated":
		h.handleMapUnlocated(w, r, rc)
	case path == "map/zones":
		h.handleMapZones(w, r, rc)
	case path == "map/config":
		h.handleMapConfig(w, r, rc)
	case path == "map/offices":
		h.handleMapOffices(w, r, rc)
	case strings.HasPrefix(path, "map/regencies/"):
		h.handleMapRegency(w, r, rc, strings.TrimPrefix(path, "map/regencies/"))
	case strings.HasPrefix(path, "recipients/"):
		h.handleRecipient(w, r, rc, strings.TrimPrefix(path, "recipients/"))
	case strings.HasPrefix(path, "uploads/"):
		h.handleUploads(w, r, rc, strings.TrimPrefix(path, "uploads/"))
	case path == "activities/sync":
		h.handleActivitiesSync(w, r, rc)
	case path == "activities/media":
		h.handleActivitiesMedia(w, r, rc)
	case strings.HasPrefix(path, "activities/media/"):
		h.handleActivityMediaItem(w, r, rc, strings.TrimPrefix(path, "activities/media/"))
	case path == "activities/supporting-documents/slots":
		h.handleSupportingDocumentSlots(w, r, rc)
	case strings.HasPrefix(path, "activities/supporting-documents/slots/"):
		h.handleSupportingDocumentSlotItem(w, r, rc, strings.TrimPrefix(path, "activities/supporting-documents/slots/"))
	case path == "final-report/settings":
		h.handleFinalReportSettings(w, r, rc)
	case path == "final-report/photo-picks":
		h.handleFinalReportPhotoPicks(w, r, rc)
	case path == "final-report/preview":
		h.handleFinalReportPreview(w, r, rc)
	case path == "final-report/generate":
		h.handleFinalReportGenerate(w, r, rc)
	case path == "final-report/documents":
		h.handleFinalReportDocuments(w, r, rc)
	case strings.HasPrefix(path, "final-report/documents/"):
		h.handleFinalReportDocumentContent(w, r, rc, strings.TrimPrefix(path, "final-report/documents/"))
	case path == "activities/supporting-documents/scan":
		h.handleActivitiesSupportingDocumentsScan(w, r, rc)
	case path == "bast/overview":
		h.handleBASTOverview(w, r, rc)
	case strings.HasPrefix(path, "bast/individual/"):
		h.handleBASTIndividual(w, r, rc, strings.TrimPrefix(path, "bast/individual/"))
	case strings.HasPrefix(path, "bast/schedules/"):
		h.handleBASTScheduleSettings(w, r, rc, strings.TrimPrefix(path, "bast/schedules/"))
	case strings.HasPrefix(path, "bast/dp3/"):
		h.handleBASTDP3(w, r, rc, strings.TrimPrefix(path, "bast/dp3/"))
	case strings.HasPrefix(path, "bast/daily-recap/"):
		h.handleBASTDailyRecap(w, r, rc, strings.TrimPrefix(path, "bast/daily-recap/"))
	case path == "bast/handover-locations" || strings.HasPrefix(path, "bast/handover-locations/"):
		h.handleBASTHandoverLocations(w, r, rc, strings.TrimPrefix(strings.TrimPrefix(path, "bast/handover-locations"), "/"))
	case strings.HasPrefix(path, "bast/closing-titik-serah/"):
		h.handleBASTClosingTitikSerah(w, r, rc, strings.TrimPrefix(path, "bast/closing-titik-serah/"))
	case strings.HasPrefix(path, "bast/closing-kabupaten/"):
		h.handleBASTClosingKabupaten(w, r, rc, strings.TrimPrefix(path, "bast/closing-kabupaten/"))
	case strings.HasPrefix(path, "bast/pemeriksaan/"):
		h.handleBASTPemeriksaan(w, r, rc, strings.TrimPrefix(path, "bast/pemeriksaan/"))
	case strings.HasPrefix(path, "bast/items/"):
		h.handleBASTItems(w, r, rc, strings.TrimPrefix(path, "bast/items/"))
	case strings.HasPrefix(path, "bast/tkdn/"):
		h.handleBASTTKDN(w, r, rc, strings.TrimPrefix(path, "bast/tkdn/"))
	case strings.HasPrefix(path, "bast/gas-elpiji/"):
		h.handleBASTGasElpiji(w, r, rc, strings.TrimPrefix(path, "bast/gas-elpiji/"))
	case strings.HasPrefix(path, "bast/servis-berkala/"):
		h.handleBASTServisBerkala(w, r, rc, strings.TrimPrefix(path, "bast/servis-berkala/"))
	case strings.HasPrefix(path, "bast/rakorda/"):
		h.handleBASTRakorda(w, r, rc, h.deps.Rakorda, strings.TrimPrefix(path, "bast/rakorda/"))
	case strings.HasPrefix(path, "bast/sosialisasi/"):
		h.handleBASTRakorda(w, r, rc, h.deps.Sosialisasi, strings.TrimPrefix(path, "bast/sosialisasi/"))
	case strings.HasPrefix(path, "bast/training-10/"):
		h.handleBASTRakorda(w, r, rc, h.deps.Training10, strings.TrimPrefix(path, "bast/training-10/"))
	case strings.HasPrefix(path, "bast/training-10-recap/"):
		h.handleBASTRakorda(w, r, rc, h.deps.Training10Recap, strings.TrimPrefix(path, "bast/training-10-recap/"))
	case strings.HasPrefix(path, "bast/training-100/"):
		h.handleBASTRakorda(w, r, rc, h.deps.Training100, strings.TrimPrefix(path, "bast/training-100/"))
	case path == "bast/print" || strings.HasPrefix(path, "bast/print/"):
		h.handleBASTPrint(w, r, rc, strings.TrimPrefix(strings.TrimPrefix(path, "bast/print"), "/"))
	case path == "bast/full-scan" || strings.HasPrefix(path, "bast/full-scan/"):
		h.handleBASTFullScan(w, r, rc, strings.TrimPrefix(strings.TrimPrefix(path, "bast/full-scan"), "/"))
	case path == "bast/wet-signature" || strings.HasPrefix(path, "bast/wet-signature/"):
		h.handleBASTWetSignature(w, r, rc, strings.TrimPrefix(strings.TrimPrefix(path, "bast/wet-signature"), "/"))
	case path == "bast/signatures" || strings.HasPrefix(path, "bast/signatures/"):
		h.handleBASTSignatures(w, r, rc, strings.TrimPrefix(strings.TrimPrefix(path, "bast/signatures"), "/"))
	case path == "bast/branding" || strings.HasPrefix(path, "bast/branding/"):
		h.handleBASTBranding(w, r, rc, strings.TrimPrefix(strings.TrimPrefix(path, "bast/branding"), "/"))
	default:
		writeError(w, http.StatusNotFound, "not_found", "Endpoint tidak ditemukan")
	}
}

func (h *Handler) authorize(w http.ResponseWriter, r *http.Request, principal auth.Principal, permission string) bool {
	allowed, err := h.deps.Auth.Can(r.Context(), principal, permission)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal_error", "Tidak dapat memeriksa akses")
		return false
	}
	if !allowed {
		writeError(w, http.StatusForbidden, "forbidden", "Anda tidak memiliki akses")
		return false
	}
	return true
}

func (h *Handler) regencyScope(w http.ResponseWriter, r *http.Request, principal auth.Principal) (auth.RegencyScope, bool) {
	scope, err := h.deps.Auth.RegencyScope(r.Context(), principal)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "internal_error", "Tidak dapat memeriksa akses kabupaten")
		return auth.RegencyScope{}, false
	}
	return scope, true
}

func (h *Handler) authorizeAny(w http.ResponseWriter, r *http.Request, principal auth.Principal, permissions ...string) bool {
	for _, permission := range permissions {
		allowed, err := h.deps.Auth.Can(r.Context(), principal, permission)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "internal_error", "Tidak dapat memeriksa akses")
			return false
		}
		if allowed {
			return true
		}
	}
	writeError(w, http.StatusForbidden, "forbidden", "Anda tidak memiliki akses")
	return false
}

func decodeJSON(w http.ResponseWriter, r *http.Request, dst any) bool {
	return decodeJSONLimit(w, r, dst, maxRequestBody)
}

// decodeJSONLimit seperti decodeJSON dengan batas ukuran body sendiri, untuk
// permintaan berisi gambar base64 (tanda tangan, stempel, pindaian).
func decodeJSONLimit(w http.ResponseWriter, r *http.Request, dst any, limit int64) bool {
	if !strings.HasPrefix(strings.ToLower(r.Header.Get("Content-Type")), "application/json") {
		writeError(w, http.StatusUnsupportedMediaType, "content_type_invalid", "Gunakan Content-Type application/json")
		return false
	}
	r.Body = http.MaxBytesReader(w, r.Body, limit)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(dst); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeError(w, http.StatusRequestEntityTooLarge, "request_too_large", fmt.Sprintf("Isi permintaan melebihi batas %d MB", limit>>20))
			return false
		}
		writeError(w, http.StatusBadRequest, "invalid_json", "Isi permintaan JSON tidak valid")
		return false
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		writeError(w, http.StatusBadRequest, "invalid_json", "Hanya satu objek JSON yang diizinkan")
		return false
	}
	return true
}

func clientMeta(r *http.Request) auth.ClientMeta {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	return auth.ClientMeta{IPAddress: host, UserAgent: r.UserAgent()}
}

func intQuery(r *http.Request, key string, fallback int) int {
	value, err := strconv.Atoi(r.URL.Query().Get(key))
	if err != nil {
		return fallback
	}
	return value
}

func boolQuery(r *http.Request, key string) *bool {
	raw := r.URL.Query().Get(key)
	if raw == "" {
		return nil
	}
	value, err := strconv.ParseBool(raw)
	if err != nil {
		return nil
	}
	return &value
}

func isMutation(method string) bool {
	return method != http.MethodGet && method != http.MethodHead && method != http.MethodOptions
}

func writeData(w http.ResponseWriter, status int, data any) {
	writeJSON(w, status, map[string]any{"data": data})
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{"error": errorBody{Code: code, Message: message}})
}

func writeFieldError(w http.ResponseWriter, status int, code, message string, fields map[string]string) {
	writeJSON(w, status, map[string]any{"error": errorBody{Code: code, Message: message, Fields: fields}})
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
