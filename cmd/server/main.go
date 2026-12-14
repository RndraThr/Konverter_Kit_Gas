package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"konkit/internal/activities"
	"konkit/internal/administration"
	apihttp "konkit/internal/api"
	"konkit/internal/appreleases"
	"konkit/internal/audit"
	"konkit/internal/auth"
	"konkit/internal/banner"
	"konkit/internal/bast"
	"konkit/internal/config"
	"konkit/internal/database"
	"konkit/internal/dcp3"
	"konkit/internal/distmap"
	"konkit/internal/distribution"
	"konkit/internal/finalreport"
	finalreporttemplate "konkit/internal/finalreport/template"
	"konkit/internal/finance"
	"konkit/internal/geo"
	"konkit/internal/health"
	"konkit/internal/media"
	"konkit/internal/monitoring"
	"konkit/internal/notifications"
	"konkit/internal/pertamina"
	"konkit/internal/profile"
	"konkit/internal/programs"
	"konkit/internal/realtime"
	"konkit/internal/recipients"
	"konkit/internal/reports"
	"konkit/internal/settings"
	"konkit/internal/slotexamples"
	"konkit/internal/uploads"
	"konkit/internal/web"
)

func main() {
	cfg, err := config.Load()
	if err != nil {
		log.Fatal(err)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, cfg); err != nil {
		log.Fatal(err)
	}
}

// pushSender reads the FCM key. Without one the inbox and realtime still work,
// only pushes to closed apps do not.
func pushSender(ctx context.Context, cfg config.Config) notifications.Sender {
	if cfg.FCMServiceAccountFile == "" {
		log.Printf("notifications: FCM_SERVICE_ACCOUNT_FILE not set, pushes are off")
		return nil
	}
	key, err := os.ReadFile(cfg.FCMServiceAccountFile)
	if err != nil {
		log.Printf("notifications: read FCM key: %v", err)
		return nil
	}
	sender, err := notifications.NewFCMSender(ctx, key)
	if err != nil {
		log.Printf("notifications: %v", err)
		return nil
	}
	return sender
}

func run(ctx context.Context, cfg config.Config) error {
	pool, err := database.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()

	// The distribution map is non-critical: a failed (or stuck, e.g. behind a lock) boundary import
	// is logged, not fatal, and may not hold up startup for more than a minute.
	boundaryCtx, cancelBoundaries := context.WithTimeout(ctx, 60*time.Second)
	boundaries, err := geo.EnsureRegencyBoundaries(boundaryCtx, pool)
	cancelBoundaries()
	if err != nil {
		log.Printf("regency boundaries: import failed: %v", err)
	} else {
		log.Printf("regency boundaries: imported=%d matched=%d unmatched=%d", boundaries.Imported, boundaries.Matched, len(boundaries.Unmatched))
		if len(boundaries.Unmatched) > 0 {
			log.Printf("regency boundaries: master regencies without a boundary: %v", boundaries.Unmatched)
		}
	}

	repository := auth.NewRepository(pool)
	authService := auth.NewService(repository, cfg.SessionTTL, cfg.RememberTTL)
	var mediaStorage media.Storage
	switch cfg.StorageBackend {
	case "gdrive":
		driveCache := media.NewPostgresFolderCache(pool)
		drive, err := media.NewGoogleDriveStorage(ctx, cfg.GDriveOAuthClientID, cfg.GDriveOAuthClientSecret, cfg.GDriveOAuthTokenJSON, cfg.GDriveRootFolderID, driveCache)
		if err != nil {
			return fmt.Errorf("initialize google drive storage: %w", err)
		}
		// Drive takes seconds to start each download: keep recent files
		// (final BA, scans, photos) in memory. 256 MB total, 40 MB per file.
		mediaStorage = media.NewCachedDriveStorage(drive, 256<<20, 40<<20)
	default:
		mediaStorage, err = media.NewLocalStorage(cfg.StoragePath)
		if err != nil {
			return err
		}
	}
	programService := programs.NewService(programs.NewRepository(pool))
	// Zone boundaries are cached per programme; any change to zones or assignments drops that cache.
	distmapRepository := distmap.NewRepository(pool)
	programService.OnZoneAssignmentsChanged(distmapRepository.InvalidateZones)
	videoLimiter := media.NewVideoLimiter(cfg.MaxConcurrentVideoUploads)
	distributionRepository := distribution.NewRepository(pool)
	mediaMoveWorkerActive := startMediaMoveWorker(ctx, distributionRepository, mediaStorage)
	applicationLocation, err := time.LoadLocation("Asia/Jakarta")
	if err != nil {
		return fmt.Errorf("load application timezone: %w", err)
	}
	bastRepository := bast.NewRepository(pool)
	bastRepository.SetScanStorage(mediaStorage)
	fullScanWorker := bast.NewFullScanWorker(bastRepository)
	go fullScanWorker.Run(ctx)
	finalReportRepository := finalreport.NewRepository(pool)
	finalReportService := finalreport.NewService(finalReportRepository, programService, mediaStorage, finalreporttemplate.PPTX)
	bastService := bast.NewBundleService(bastRepository, mediaStorage, applicationLocation)
	fullScanWorker.SetIndexer(bastService.IndexScanPages)
	bastBrandingService := bast.NewBrandingService(bastRepository, mediaStorage)
	bastScheduleSettingsService := bast.NewScheduleSettingsService(bastRepository)
	bastDP3Service := bast.NewDP3Service(bastRepository, mediaStorage, applicationLocation)
	// Laporan DP3 per kabupaten: workbook dibangun ulang berkala dan disimpan langsung di folder kabupaten.
	reportsService := reports.NewService(reports.NewRepository(pool), bastRepository, mediaStorage, applicationLocation)
	go reportsService.Run(ctx, reports.DriveSyncInterval)
	bastDailyRecapService := bast.NewDailyRecapService(bastRepository, mediaStorage, applicationLocation)
	bastClosingService := bast.NewClosingTitikSerahService(bastRepository, mediaStorage, applicationLocation)
	bastClosingKabupatenService := bast.NewClosingKabupatenService(bastRepository, mediaStorage, applicationLocation)
	bastServisBerkalaService := bast.NewServisBerkalaService(bastRepository, mediaStorage, applicationLocation)
	bastGasElpijiService := bast.NewGasElpijiService(bastRepository, mediaStorage)
	bastTKDNService := bast.NewTKDNService(bastRepository, mediaStorage)
	bastPemeriksaanService := bast.NewPemeriksaanService(bastRepository, mediaStorage)
	bastItemService := bast.NewItemService(bastRepository)
	bastRakordaService := bast.NewRakordaService(bastRepository, mediaStorage)
	bastSosialisasiService := bast.NewSosialisasiService(bastRepository, mediaStorage)
	bastTraining10Service := bast.NewTraining10Service(bastRepository, mediaStorage)
	bastTraining100Service := bast.NewTraining100Service(bastRepository, mediaStorage)
	bastTraining10RecapService := bast.NewTraining10RecapService(bastRepository, mediaStorage)
	activityService := activities.NewService(activities.NewRepository(pool), mediaStorage, programService, videoLimiter)
	// Training photos from distribution -> Training 100% / 10% documentation.
	go activities.NewTrainingPhotoWorker(activityService).Run(ctx)
	// Mobile app releases (APK updates outside the Play Store) always stay on
	// the server's own disk, whatever the media backend.
	appReleaseStorage, err := media.NewLocalStorage(filepath.Join(cfg.StoragePath, "app-releases"))
	if err != nil {
		return err
	}
	appReleaseService := appreleases.NewService(pool, appReleaseStorage)
	// Example photos for the documentation slots are small and read on every
	// distribution page, so they also stay on the server's own disk.
	documentationExampleStorage, err := media.NewLocalStorage(filepath.Join(cfg.StoragePath, "documentation-examples"))
	if err != nil {
		return err
	}
	go appReleaseService.RunPatches(ctx)
	notificationService := notifications.NewService(pool, pushSender(ctx, cfg))
	financeService := finance.NewService(pool, mediaStorage, notificationService)
	go notificationService.RunPush(ctx)
	go financeService.RunReminders(ctx)
	// Change signals for the mobile app: Postgres NOTIFY -> WebSocket clients.
	realtimeHub := realtime.NewHub()
	go realtime.Listen(ctx, cfg.DatabaseURL, realtimeHub)

	distributionService := distribution.NewService(distributionRepository, mediaStorage, videoLimiter)
	monitoringService := monitoring.NewService(pool, distributionRepository, notificationService).WithStorage(mediaStorage).WithEditor(distributionService)
	go monitoringService.RunProgress(ctx)
	// Files phones send in pieces, on the server's own disk until complete.
	uploadStore, err := uploads.New(filepath.Join(cfg.StoragePath, "uploads"), 1536<<20)
	if err != nil {
		return err
	}
	// Laporan Pertamina: the company's own Google account (OAuth) fills Pertamina's
	// monitoring workbook and copies photos to Pertamina's Drive folders.
	pertaminaRepository := pertamina.NewRepository(pool)
	pertaminaConnection, err := pertamina.NewConnectionService(pertaminaRepository, cfg.BaseURL, string(cfg.SessionSecret))
	if err != nil {
		return fmt.Errorf("initialize pertamina google connection: %w", err)
	}
	pertaminaService := pertamina.NewService(pertaminaRepository, pertaminaConnection, mediaStorage)
	go pertaminaService.Run(ctx)
	// Documents with a content code: pindai lengkap, and the check that makes a
	// stale BA active again when its content did not change.
	fullScanDocuments := map[string]bast.FullScanDocument{
		"dp3":                 {Preview: bastDP3Service.Preview, Code: bast.WetPageCode(bastDP3Service)},
		"rekap-harian":        {Preview: bastDailyRecapService.Preview, Code: bast.WetPageCode(bastDailyRecapService)},
		"closing-titik-serah": {Preview: bastClosingService.Preview, Code: bast.WetPageCode(bastClosingService)},
		"closing-kabupaten":   {Preview: bastClosingKabupatenService.Preview, Code: bast.WetPageCode(bastClosingKabupatenService)},
		"servis-berkala":      {Preview: bastServisBerkalaService.Preview, Code: bast.WetPageCode(bastServisBerkalaService)},
		"tkdn":                {Preview: bastTKDNService.Preview, Code: bast.WetPageCode(bastTKDNService)},
		"ba-perorangan":       {Preview: bastService.SchedulePreview, Code: bastService.ScheduleFingerprint, Dates: bastService.ScheduleDates},
		"gas-elpiji":          {Preview: bastGasElpijiService.SignaturePreview, Code: bast.WetPageCode(bast.PreviewFunc(bastGasElpijiService.SignaturePreview))},
		"ba-pemeriksaan":      {Preview: bastPemeriksaanService.SignaturePreview, Code: bast.WetPageCode(bast.PreviewFunc(bastPemeriksaanService.SignaturePreview))},
	}
	// A BA is final only with its signed scan (stamps are always wet).
	bast.RequireSignedScan = true
	// Uploading the signed scan is finalizing: the worker finalizes each date
	// once its scan is stored (user, 2026-12-08).
	scanFinalizer := func(ctx context.Context, actor auth.Principal, scheduleID, documentKey, date string) error {
		scope := auth.RegencyScope{Unrestricted: true}
		meta := auth.ClientMeta{UserAgent: "pindaian-otomatis"}
		base, location, _ := strings.Cut(documentKey, "@")
		var err error
		switch base {
		case "dp3":
			_, err = bastDP3Service.Finalize(ctx, actor, scheduleID, date, scope, meta)
		case "rekap-harian":
			_, err = bastDailyRecapService.Finalize(ctx, actor, scheduleID, date, scope, meta)
		case "closing-titik-serah":
			_, err = bastClosingService.Finalize(bast.WithHandoverLocation(ctx, location), actor, scheduleID, date, scope, meta)
		case "closing-kabupaten":
			_, err = bastClosingKabupatenService.Finalize(ctx, actor, scheduleID, date, scope, meta)
		case "servis-berkala":
			_, err = bastServisBerkalaService.Finalize(ctx, actor, scheduleID, date, scope, meta)
		case "tkdn":
			_, err = bastTKDNService.Finalize(ctx, actor, scheduleID, date, scope, meta)
		case "gas-elpiji":
			_, err = bastGasElpijiService.FinalizeDraft(ctx, actor, scheduleID, date, scope, meta)
		}
		return err
	}
	fullScanWorker.SetFinalizer(scanFinalizer)
	// Moving a BA to its right date finalizes it there; Pemeriksaan (all its
	// forms share one scan) is finalized by hand after an upload, but a move
	// finalizes it too.
	moveFinalizer := func(ctx context.Context, actor auth.Principal, scheduleID, documentKey, date string) error {
		if documentKey == "ba-pemeriksaan" {
			_, err := bastPemeriksaanService.Finalize(ctx, actor, scheduleID, date, nil, auth.RegencyScope{Unrestricted: true}, auth.ClientMeta{UserAgent: "pindah-tanggal"})
			return err
		}
		return scanFinalizer(ctx, actor, scheduleID, documentKey, date)
	}
	moveDocuments := map[string]bast.MovePrepare{"gas-elpiji": bastGasElpijiService.MoveInput}
	go bast.NewStaleChecker(bastRepository, fullScanDocuments).Run(ctx, 2*time.Minute)
	apiHandler := apihttp.NewHandler(apihttp.Dependencies{
		Auth:                  authService,
		AppReleases:           appReleaseService,
		DocumentationExamples: slotexamples.NewService(pool, documentationExampleStorage),
		FinalReport:           finalReportService,
		Geo:                   geo.NewReverser(cfg.GeocoderURL, &http.Client{Timeout: 5 * time.Second}, "Konkit/1.0 (Konverter Kit Gas; PT Kian Santang Muliatama Tbk)"),
		Profile:               profile.NewService(profile.NewRepository(pool)),
		Administration:        administration.NewService(administration.NewRepository(pool)),
		Settings:              settings.NewService(settings.NewRepository(pool)),
		Health:                health.NewService(health.NewPostgresProbe(pool), cfg.Env, "dev", cfg.StorageBackend, mediaMoveWorkerActive, time.Now()),
		Audit:                 audit.NewRepository(pool),
		Programs:              programService,
		DCP3:                  dcp3.NewImportService(dcp3.NewRepository(pool), dcp3.ParseLimits{MaxBytes: 10 << 20, MaxRows: 5000, MaxColumns: 100}),
		Distribution:          distributionService,
		Reports:               reportsService,
		Recipients:            recipients.NewService(recipients.NewRepository(pool)),
		DistributionMap:       distmap.NewService(distmapRepository),
		MapConfig: distmap.ClientConfig{
			StyleURL: cfg.MapStyleURL, SatelliteTiles: cfg.MapSatelliteTiles, HybridOverlayTiles: cfg.MapHybridOverlayTiles,
			Attribution: cfg.MapAttribution, APIKey: cfg.MapTileAPIKey,
		},
		Activities:    activityService,
		BAST:          bastService,
		BASTBranding:  bastBrandingService,
		BASTSettings:  bastScheduleSettingsService,
		BASTSignatory: bast.NewSignatoryService(bastRepository),
		BASTSignatureLayout: bast.NewSignatureLayoutService(map[string]bast.WetPreviewer{
			"dp3":                 bastDP3Service,
			"ba-perorangan":       bast.PreviewFunc(bastService.SchedulePreview),
			"rekap-harian":        bastDailyRecapService,
			"closing-titik-serah": bastClosingService,
			"closing-kabupaten":   bastClosingKabupatenService,
			"sosialisasi":         bastSosialisasiService,
			"training-10":         bastTraining10Service,
			"training-100":        bastTraining100Service,
			"ba-pemeriksaan":      bast.PreviewFunc(bastPemeriksaanService.SignaturePreview),
			"servis-berkala":      bastServisBerkalaService,
			"tkdn":                bastTKDNService,
			"gas-elpiji":          bast.PreviewFunc(bastGasElpijiService.SignaturePreview),
		}),
		BASTOverview: bastRepository,
		BASTHandover: bast.NewHandoverService(bastRepository),
		BASTPrint:    bast.NewPrintService(bastRepository, mediaStorage),
		BASTFullScan: bastFullScanService(fullScanWorker, bastRepository, fullScanDocuments, moveFinalizer, moveDocuments),
		BASTWetSignature: bast.NewWetSignatureService(bastRepository, map[string]bast.WetPreviewer{
			"dp3":                 bastDP3Service,
			"rekap-harian":        bastDailyRecapService,
			"closing-titik-serah": bastClosingService,
			"closing-kabupaten":   bastClosingKabupatenService,
			"servis-berkala":      bastServisBerkalaService,
			"tkdn":                bastTKDNService,
			"gas-elpiji":          bast.PreviewFunc(bastGasElpijiService.SignaturePreview),
			"sosialisasi":         bastSosialisasiService,
			"training-10":         bastTraining10Service,
			"training-100":        bastTraining100Service,
			"ba-pemeriksaan":      bast.PreviewFunc(bastPemeriksaanService.SignaturePreview),
		}),
		DP3:               bastDP3Service,
		DailyRecap:        bastDailyRecapService,
		ClosingTitikSerah: bastClosingService,
		ClosingKabupaten:  bastClosingKabupatenService,
		ServisBerkala:     bastServisBerkalaService,
		GasElpiji:         bastGasElpijiService,
		Finance:           financeService,
		Banner:            banner.NewService(pool),
		Monitoring:        monitoringService,
		Dashboard:         monitoringService,
		Notifications:     notificationService,
		TKDN:              bastTKDNService,
		Pemeriksaan:       bastPemeriksaanService,
		Items:             bastItemService,
		Rakorda:           bastRakordaService,
		Sosialisasi:       bastSosialisasiService,
		Training10:        bastTraining10Service,
		Training100:       bastTraining100Service,
		Training10Recap:   bastTraining10RecapService,
		Pertamina:         pertaminaService,
		SessionSecret:     cfg.SessionSecret,
		Realtime:          realtimeHub,
		Uploads:           uploadStore,
	})
	handler := web.NewHandler(web.Dependencies{
		Auth:                authService,
		API:                 apiHandler,
		SessionSecret:       cfg.SessionSecret,
		SessionCookieSecure: cfg.SessionCookieSecure,
		SessionTTL:          cfg.SessionTTL,
		RememberTTL:         cfg.RememberTTL,
	})
	server := newHTTPServer(cfg.Addr, handler)

	serverErrors := make(chan error, 1)
	go func() {
		log.Printf("Konkit web server listening on %s", cfg.BaseURL)
		serverErrors <- server.ListenAndServe()
	}()

	select {
	case err := <-serverErrors:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return fmt.Errorf("serve HTTP: %w", err)
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := server.Shutdown(shutdownCtx); err != nil {
			return fmt.Errorf("shutdown HTTP server: %w", err)
		}
		if err := <-serverErrors; !errors.Is(err, http.ErrServerClosed) {
			return fmt.Errorf("serve HTTP during shutdown: %w", err)
		}
		return nil
	}
}

// bastFullScanService: unggahan pindaian membangunkan pekerja pemecahnya.
func bastFullScanService(worker *bast.FullScanWorker, repository *bast.Repository, documents map[string]bast.FullScanDocument, moveFinalize bast.ScanFinalizer, movePrepare map[string]bast.MovePrepare) *bast.FullScanService {
	service := bast.NewFullScanService(repository, documents)
	service.SetWorker(worker.Wake)
	service.SetMover(moveFinalize, movePrepare)
	return service
}

func startMediaMoveWorker(ctx context.Context, repository distribution.MediaMoveRepository, storage media.Storage) bool {
	movable, ok := storage.(media.MovableStorage)
	if !ok {
		return false
	}
	worker := distribution.NewMediaMoveWorker(repository, movable, distribution.MediaMoveWorkerOptions{})
	go worker.Run(ctx)
	return true
}

func newHTTPServer(addr string, handler http.Handler) *http.Server {
	return &http.Server{
		Addr:              addr,
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       31 * time.Minute,
		WriteTimeout:      31 * time.Minute,
		IdleTimeout:       60 * time.Second,
	}
}
