package pertamina

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"path"
	"sort"
	"strings"
	"time"

	"konkit/internal/auth"

	"google.golang.org/api/sheets/v4"
)

// Run processes queued sync and copy jobs until ctx ends.
func (s *Service) Run(ctx context.Context) {
	for {
		busy, err := s.runOnce(ctx)
		if err != nil && ctx.Err() == nil {
			log.Printf("pertamina worker: %v", err)
		}
		if busy && err == nil {
			continue
		}
		timer := time.NewTimer(time.Minute)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-s.wake:
			timer.Stop()
		case <-timer.C:
		}
	}
}

func (s *Service) runOnce(ctx context.Context) (bool, error) {
	job, ok, err := s.repo.claimJob(ctx)
	if err != nil || !ok {
		return false, err
	}
	finishCtx := context.WithoutCancel(ctx)
	if job.Attempts > jobMaxAttempts {
		return true, s.repo.finishJob(finishCtx, job.ID, "failed", "", "Dihentikan setelah 3 kali percobaan.")
	}
	var message string
	switch job.Kind {
	case "sync_sheet":
		message, err = s.runSync(ctx, job)
	case "copy_files":
		message, err = s.runCopy(ctx, job)
	default:
		err = fmt.Errorf("unknown job kind %q", job.Kind)
	}
	if ctx.Err() != nil {
		// Shutting down: the lease expires and another run picks the job up again.
		return false, ctx.Err()
	}
	if err != nil {
		log.Printf("pertamina worker: job %s: %v", job.ID, err)
		return true, s.repo.finishJob(finishCtx, job.ID, "failed", message, FriendlyError(err))
	}
	return true, s.repo.finishJob(finishCtx, job.ID, "done", message, "")
}

type jobCounter struct {
	repo                *Repository
	jobID               string
	total, done, failed int
	message             string
	lastSave            time.Time
}

func (c *jobCounter) save(ctx context.Context, force bool) {
	if !force && time.Since(c.lastSave) < 2*time.Second {
		return
	}
	c.lastSave = time.Now()
	if err := c.repo.jobProgress(context.WithoutCancel(ctx), c.jobID, c.total, c.done, c.failed, c.message); err != nil {
		log.Printf("pertamina worker: progress: %v", err)
	}
}

// copyTarget copies one Konkit file into a Drive folder (or reuses an earlier copy).
type copyTarget struct {
	JobID, CreatedBy string
	Source           resolvedSource
	FolderID, Name   string
}

func (s *Service) copyFile(ctx context.Context, api driveAPI, target copyTarget) (string, error) {
	if _, link, found, err := s.repo.findCopy(ctx, target.Source.SourceType, target.Source.SourceID, target.FolderID); err != nil {
		return "", err
	} else if found && link != "" {
		return link, nil
	}
	reader, err := s.storage.Open(ctx, target.Source.StorageKey)
	if err != nil {
		return "", fmt.Errorf("open %s: %w", target.Source.Name, err)
	}
	defer reader.Close()
	item, err := api.upload(ctx, target.FolderID, target.Name, target.Source.MimeType, reader)
	record := copyRecord{
		JobID: target.JobID, CreatedBy: target.CreatedBy, SourceType: target.Source.SourceType, SourceID: target.Source.SourceID,
		FolderID: target.FolderID, Name: target.Name,
	}
	if err != nil {
		record.Status, record.Error = "failed", FriendlyError(err)
		_ = s.repo.recordCopy(context.WithoutCancel(ctx), record)
		return "", err
	}
	record.Status, record.FileID, record.Link = "done", item.ID, itemLink(item)
	if err := s.repo.recordCopy(ctx, record); err != nil {
		return "", err
	}
	return record.Link, nil
}

// ---------- sheet sync ----------

type writtenRow struct {
	row          ReportRow
	sheetRow     int
	link1, link2 string
}

func (s *Service) runSync(ctx context.Context, job claimedJob) (string, error) {
	var payload syncPayload
	if err := json.Unmarshal(job.Payload, &payload); err != nil {
		return "", fmt.Errorf("decode sync payload: %w", err)
	}
	types := payload.Types
	if len(types) == 0 {
		types = []ReportType{ReportPengiriman, ReportSosialisasi, ReportPendistribusian}
	}
	target, err := s.repo.getTarget(ctx, job.TargetID)
	if err != nil {
		return "", err
	}
	clients, err := s.connection.clients(ctx, target.ZoneID)
	if err != nil {
		return "", err
	}
	sheetsClient := realSheets{service: clients.Sheets}
	driveClient := realDrive{service: clients.Drive}
	verified, err := verifyWorkbook(ctx, sheetsClient, target.SpreadsheetID)
	if err != nil {
		return "", s.connection.noteGoogleError(ctx, target.ZoneID, err)
	}
	if err := s.repo.saveVerification(ctx, target.ID, verified.Title, &verified.Map, ""); err != nil {
		return "", err
	}
	target.Map = verified.Map

	counter := &jobCounter{repo: s.repo, jobID: job.ID}
	plans := map[ReportType][]ReportRow{}
	skipped, held := 0, 0
	finished, err := s.repo.finishedRegencies(ctx, target)
	if err != nil {
		return "", err
	}
	for _, reportType := range types {
		rows, err := s.repo.listRows(ctx, target.ID, reportType, auth.RegencyScope{Unrestricted: true})
		if err != nil {
			return "", err
		}
		for _, row := range rows {
			row = decorateRow(target, row)
			row.DistributionDone = finished[row.RegencyID]
			if row.State == StateIncomplete {
				skipped++
				continue
			}
			if heldUntilDistributionDone(row) {
				held++
				continue
			}
			plans[reportType] = append(plans[reportType], row)
			counter.total++
		}
	}
	counter.message = "Menyiapkan sinkron"
	counter.save(ctx, true)

	written := 0
	for _, reportType := range types {
		rows := plans[reportType]
		if len(rows) == 0 {
			continue
		}
		count, err := s.syncSheet(ctx, job, target, verified.Tabs, sheetsClient, driveClient, reportType, rows, payload.Sort, counter)
		written += count
		if err != nil {
			return fmt.Sprintf("%d baris ditulis sebelum gagal", written), s.connection.noteGoogleError(ctx, target.ZoneID, err)
		}
	}
	message := fmt.Sprintf("%d baris ditulis ke sheet", written)
	if counter.failed > 0 {
		message += fmt.Sprintf(", %d gagal", counter.failed)
	}
	if skipped > 0 {
		message += fmt.Sprintf(", %d dilewati (Kab/Kota tidak ada di Master_KabKota)", skipped)
	}
	if held > 0 {
		message += fmt.Sprintf(", %d ditahan sampai distribusi Kab/Kota selesai", held)
	}
	counter.message = message
	counter.save(ctx, true)
	return message, nil
}

// heldUntilDistributionDone: Sosialisasi and Pendistribusian rows go to the
// sheet only once the distribution of their Kab/Kota is finished, so the report
// lists finished Kab/Kota. They are written then even with gaps, which the
// sheet's Cek Kelengkapan column flags. Pengiriman rows are always written. A
// row already in the sheet keeps being updated there.
func heldUntilDistributionDone(row ReportRow) bool {
	if row.ReportType == ReportPengiriman || row.SheetRow != nil {
		return false
	}
	return !row.DistributionDone
}

func (s *Service) syncSheet(ctx context.Context, job claimedJob, target Target, tabs map[string]int64, sheetsClient sheetsAPI, driveClient driveAPI,
	reportType ReportType, rows []ReportRow, sortBy string, counter *jobCounter) (int, error) {
	layout := layouts[reportType]
	labels := [2]string{layout.Photo1Label, layout.Photo2Label}
	counter.message = "Membaca " + layout.Title
	counter.save(ctx, true)
	values, err := sheetsClient.readValues(ctx, target.SpreadsheetID, dataRange(layout), false)
	if err != nil {
		return 0, err
	}
	existing := parseSheetRows(layout, values)
	sortRows(rows, sortBy)
	inputs := make([]placementInput, 0, len(rows))
	for _, row := range rows {
		input, err := placementFor(target, row)
		if err != nil {
			return 0, err
		}
		inputs = append(inputs, input)
	}
	placements, err := planPlacements(layout, existing, inputs)
	if err != nil {
		return 0, err
	}

	written := []writtenRow{}
	requests := []*sheets.Request{}
	for i, row := range rows {
		placement := placements[i]
		region, _ := target.Map.Region(row.RegencyName)
		counter.message = fmt.Sprintf("%s: %s termin %d", layout.Title, region.SheetName, placement.Term)
		counter.save(ctx, false)
		date, _ := time.Parse("2006-01-02", row.EventDate)
		links := [2]string{}
		var rowErr error
		folderID, err := s.regionFolder(ctx, driveClient, target, region, reportType)
		if err != nil {
			rowErr = err
		}
		for index, field := range []string{"photo_1", "photo_2"} {
			if rowErr != nil {
				break
			}
			base := FileBaseName(region.SheetName, labels[index], placement.Term, date)
			links[index], rowErr = s.copyField(ctx, job, driveClient, target, row, field, folderID, base)
		}
		if rowErr != nil {
			if ctx.Err() != nil {
				return len(written), ctx.Err()
			}
			counter.failed++
			_ = s.repo.markRowError(context.WithoutCancel(ctx), row.ID, FriendlyError(rowErr))
			continue
		}
		requests = append(requests, buildRowRequests(tabs[layout.Title], layout, placement.Row, rowValues{
			RegionName: region.SheetName, Date: date, Document: row.DocumentNumber, Quantity: row.Quantity,
			Photo1Link: links[0], Photo2Link: links[1], Note: row.Note, Reporter: row.ReporterName,
		})...)
		written = append(written, writtenRow{row: row, sheetRow: placement.Row, link1: links[0], link2: links[1]})
	}
	if len(written) == 0 {
		return 0, nil
	}
	counter.message = "Menulis " + layout.Title
	counter.save(ctx, true)
	for start := 0; start < len(requests); start += 400 {
		end := min(start+400, len(requests))
		if err := sheetsClient.batchUpdate(ctx, target.SpreadsheetID, requests[start:end]); err != nil {
			return 0, err
		}
	}
	for _, item := range written {
		if err := s.repo.markRowSynced(ctx, item.row.ID, item.sheetRow, item.link1, item.link2, job.StartedAt); err != nil {
			return len(written), err
		}
		counter.done++
	}
	counter.save(ctx, true)

	// Read back what the sheet's own "Cek Kelengkapan" formula says.
	checkRange := fmt.Sprintf("%s!%s%d:%s%d", layout.Title, layout.CheckColumn, firstDataRow, layout.CheckColumn, lastDataRow)
	checks, err := sheetsClient.readValues(ctx, target.SpreadsheetID, checkRange, false)
	if err == nil {
		for _, item := range written {
			index := item.sheetRow - firstDataRow
			check := ""
			if index < len(checks) {
				check = cellString(checks[index], 0)
			}
			_ = s.repo.setSheetCheck(ctx, item.row.ID, check)
		}
	} else {
		log.Printf("pertamina worker: read check column: %v", err)
	}
	return len(written), nil
}

// regionFolder is the Kab/Kota folder of one activity from Folder_Dokumentasi;
// when the sheet has no link, the folder is found or made under the activity folder.
func (s *Service) regionFolder(ctx context.Context, api driveAPI, target Target, region WorkbookRegion, reportType ReportType) (string, error) {
	if id := region.FolderIDs[reportType]; id != "" {
		return id, nil
	}
	parent := target.Map.ActivityFolderIDs[reportType]
	if parent == "" {
		return "", errors.New("folder Drive " + region.SheetName + " tidak ada di Folder_Dokumentasi")
	}
	folder, err := ensureFolder(ctx, api, parent, region.SheetName)
	if err != nil {
		return "", err
	}
	return folder.ID, nil
}

// copyField copies the files of one Link Foto field: one file gives a file
// link; several files go into a subfolder named after the row and give the
// subfolder's link.
func (s *Service) copyField(ctx context.Context, job claimedJob, api driveAPI, target Target, row ReportRow, field, folderID, base string) (string, error) {
	sources := []resolvedSource{}
	for _, photo := range row.Photos {
		if photo.Field == field && photo.SourceType == SourceDrive {
			return photo.StorageKey, nil // already in the Pertamina Drive: its own link
		}
	}
	for _, photo := range row.Photos {
		if photo.Field != field {
			continue
		}
		if photo.SourceType == SourceFolder {
			files := []ExpandedFile{}
			if err := s.repo.expandKonkitNode(ctx, target, photo.SourceID, nil, &files, auth.RegencyScope{Unrestricted: true}); err != nil {
				return "", err
			}
			for _, file := range files {
				source, err := s.photoSource(ctx, target, RowPhoto{SourceType: file.Item.SourceType, SourceID: file.Item.SourceID, Filename: file.Item.Name})
				if err != nil {
					return "", err
				}
				sources = append(sources, source)
			}
			continue
		}
		source, err := s.photoSource(ctx, target, photo)
		if err != nil {
			return "", err
		}
		sources = append(sources, source)
	}
	if len(sources) == 0 {
		return "", nil // nothing chosen (or the folders are still empty): the sheet flags "Foto belum lengkap"
	}
	if len(sources) == 1 {
		return s.copyFile(ctx, api, copyTarget{
			JobID: job.ID, CreatedBy: job.CreatedBy, Source: sources[0], FolderID: folderID,
			Name: base + extensionOf(sources[0]),
		})
	}
	folder, err := ensureFolder(ctx, api, folderID, base)
	if err != nil {
		return "", err
	}
	seen := map[string]bool{}
	for _, source := range sources {
		key := source.SourceType + "/" + source.SourceID
		if seen[key] {
			continue
		}
		seen[key] = true
		if _, err := s.copyFile(ctx, api, copyTarget{
			JobID: job.ID, CreatedBy: job.CreatedBy, Source: source, FolderID: folder.ID, Name: source.Name,
		}); err != nil {
			return "", err
		}
	}
	return itemLink(folder), nil
}

// photoSource re-reads the source of a chosen file, so a file deleted in
// Konkit after it was chosen is reported instead of copied.
func (s *Service) photoSource(ctx context.Context, target Target, photo RowPhoto) (resolvedSource, error) {
	if photo.SourceType == SourceUpload {
		return resolvedSource{
			SourceItem: SourceItem{SourceType: photo.SourceType, SourceID: photo.SourceID, Name: photo.Filename, MimeType: photo.MimeType, ByteSize: photo.ByteSize},
			StorageKey: photo.StorageKey,
		}, nil
	}
	source, err := s.repo.resolveSource(ctx, target, PhotoRef{SourceType: photo.SourceType, SourceID: photo.SourceID}, auth.RegencyScope{Unrestricted: true})
	if errors.Is(err, ErrNotFound) {
		return resolvedSource{}, errors.New("file " + photo.Filename + " sudah dihapus dari Konkit; pilih ulang foto")
	}
	return source, err
}

func extensionOf(source resolvedSource) string {
	if extension := extensionFor(source.MimeType); extension != "" {
		return extension
	}
	return strings.ToLower(path.Ext(source.Name))
}

// ---------- file manager copy ----------

func (s *Service) runCopy(ctx context.Context, job claimedJob) (string, error) {
	var payload copyPayload
	if err := json.Unmarshal(job.Payload, &payload); err != nil {
		return "", fmt.Errorf("decode copy payload: %w", err)
	}
	target, err := s.repo.getTarget(ctx, job.TargetID)
	if err != nil {
		return "", err
	}
	clients, err := s.connection.clients(ctx, target.ZoneID)
	if err != nil {
		return "", err
	}
	api := realDrive{service: clients.Drive}
	if _, err := s.checkWithinRoot(ctx, api, target, payload.FolderID); err != nil {
		return "", err
	}
	counter := &jobCounter{repo: s.repo, jobID: job.ID, total: len(payload.Items), message: "Menyalin file"}
	counter.save(ctx, true)
	folders := map[string]string{"": payload.FolderID}
	folderFor := func(subPath []string) (string, error) {
		parent := payload.FolderID
		for i := range subPath {
			key := strings.Join(subPath[:i+1], "/")
			if id, ok := folders[key]; ok {
				parent = id
				continue
			}
			folder, err := ensureFolder(ctx, api, parent, subPath[i])
			if err != nil {
				return "", err
			}
			folders[key] = folder.ID
			parent = folder.ID
		}
		return parent, nil
	}
	for _, item := range payload.Items {
		ref := PhotoRef{SourceType: item.SourceType, SourceID: item.SourceID}
		source, err := s.repo.resolveSource(ctx, target, ref, auth.RegencyScope{Unrestricted: true})
		if err == nil {
			var folderID string
			if folderID, err = folderFor(item.SubPath); err == nil {
				_, err = s.copyFile(ctx, api, copyTarget{JobID: job.ID, CreatedBy: job.CreatedBy, Source: source, FolderID: folderID, Name: source.Name})
			}
		}
		if err != nil {
			if ctx.Err() != nil {
				return "", ctx.Err()
			}
			apiReconnect := isRevokedTokenError(err)
			if apiReconnect {
				_ = s.connection.noteGoogleError(ctx, target.ZoneID, err)
			}
			counter.failed++
			if source.SourceID == "" {
				_ = s.repo.recordCopy(context.WithoutCancel(ctx), copyRecord{
					JobID: job.ID, CreatedBy: job.CreatedBy, SourceType: item.SourceType, SourceID: item.SourceID,
					FolderID: payload.FolderID, Name: item.SourceID, Status: "failed", Error: FriendlyError(err),
				})
			}
			if apiReconnect {
				return fmt.Sprintf("%d file tersalin", counter.done), ErrGoogleReconnect
			}
		} else {
			counter.done++
		}
		counter.message = fmt.Sprintf("%d dari %d file", counter.done+counter.failed, counter.total)
		counter.save(ctx, false)
	}
	message := fmt.Sprintf("%d file tersalin", counter.done)
	if counter.failed > 0 {
		message += fmt.Sprintf(", %d gagal", counter.failed)
	}
	counter.message = message
	counter.save(ctx, true)
	return message, nil
}

// sortRows orders new rows before they are written: by date then Kab/Kota
// (default, the report reads chronologically) or by Kab/Kota then date.
func sortRows(rows []ReportRow, sortBy string) {
	sort.SliceStable(rows, func(i, j int) bool {
		a, b := rows[i], rows[j]
		if sortBy == "regency" {
			if a.RegencyName != b.RegencyName {
				return a.RegencyName < b.RegencyName
			}
			return a.EventDate < b.EventDate
		}
		if a.EventDate != b.EventDate {
			return a.EventDate < b.EventDate
		}
		return a.RegencyName < b.RegencyName
	})
}
