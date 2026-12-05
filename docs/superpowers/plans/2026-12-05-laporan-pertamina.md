# Laporan Pertamina: Google Sheet sync + Drive photo copy

Status: analysis done, backend foundation written and unit-tested; paused 2026-12-05 ~02:40 at the user's
request (stop by 02:55). Nothing committed.

## 0. Progress log

Done (all in `internal/pertamina`, `go vet` + `gofmt` clean, `go test ./internal/pertamina/` green,
`go build ./...` green, migration dry-run up+down OK in a rolled-back transaction on the local DB):
- `00131_laporan_pertamina.sql`: tables `pertamina_google_connection`, `pertamina_oauth_states`,
  `pertamina_report_targets`, `pertamina_report_rows`, `pertamina_row_photos`, `pertamina_jobs`,
  `pertamina_drive_copies`; permissions `pertamina.view` / `pertamina.manage` for `super_admin`.
  Re-check the number against main before the PR (BA branch may take 00131).
- `crypto.go`: AES-256-GCM sealer, key = HKDF(SESSION_SECRET), purpose-bound (+ tests).
- `google.go`, `connection_repository.go`, `connection_service.go`: OAuth Web client save (secret write-only),
  consent URL with hashed single-use state per user (10 min), callback exchange + account email via Drive
  `about`, encrypted refresh token, disconnect, `clients()` for Drive/Sheets, revoked-grant detection
  (+ tests with a fake store).
- `workbook.go`: sheet layouts (white columns only), region name normalisation, date serials, Drive/Sheet ID
  parsing, file base names (+ tests).
- `workbook_map.go`: Master_KabKota + Folder_Dokumentasi -> regions, targets, folder IDs (+ tests).
- `placement.go`: where each report row lands (previous row / natural key / next free row) and its Termin,
  never overwriting manual rows (+ tests).
- `sheet_write.go`: typed `updateCells` requests for column A and the white block, link cells, clear
  requests (+ tests).
- `sheets.go`: Sheets wrapper + `verifyWorkbook` (required tabs, map) (+ test). `drive.go`: Drive wrapper
  (get/list/findChild/createFolder/upload, all-drives flags) + `ensureFolder`.

2026-12-05 (later the same morning, user: "langsung buat untuk UI nya"; confirmed 1 Pendistribusian row =
1 BA Closing Titik Serah, which holds a per-day recap):
- Backend complete: targets (save/verify, Kab/Kota matching), rows (CRUD + validation + duplicate document
  check), photos (pick from system sources, upload JPG/PNG/WEBP/PDF <= 25 MB stored under
  `.../DOKUMEN PENDUKUNG/LAPORAN PERTAMINA`), suggestions (closing titik serah, BA pemeriksaan, BA sosialisasi
  scans), sources browser (13 activity groups + BA sosialisasi/closing/pemeriksaan + foto penyerahan),
  jobs + worker (`go pertaminaService.Run(ctx)` in main.go, lease pattern), sheet sync, file-manager copy,
  Drive browser limited to the Folder_Dokumentasi roots, API `internal/api/pertamina_routes.go`.
- Frontend complete: `features/pertamina` (Laporan / Salin ke Drive / Pengaturan tabs), lazy route
  `/laporan-pertamina` (`pertamina.view`), sidebar item under Laporan, tests `PertaminaPanels.test.tsx`.
- Checks green: gofmt, `go vet ./...`, `go test -p 1 ./...`, typecheck, eslint, vitest (new + app), build.
- Local smoke test on a cloned DB `konkit_pertamina` (127.0.0.1:8086, `.env` in the worktree) passed for
  every endpoint except the live Google calls (need the user's OAuth client).

2026-12-05 ~11:10, transfer page reworked on the user's request ("kiri drive Konkit, kanan drive Pertamina"):
- `konkit_tree.go`: virtual "Drive Konkit" tree from the DB (Kab/Kota > Pendistribusian > tanggal > NB n - nama,
  Dokumentasi Kegiatan > jenis, Berita Acara, Dokumen Pendukung); folders selectable whole; expansion keeps
  subfolders; random sample of fully approved nomor bagi (completed + every accepted photo approved by the
  central team, as in monitoring), seeded so preview == copy; copy job recreates subfolders.
- UI `TransferPanel` (KonkitBrowser / SamplePicker / PertaminaBrowser / TransferPreviewDialog, lightbox =
  `MediaPreviewDialog`), card style of the Pendistribusian page, reports/settings tabs restyled the same.
- Reporter name defaults to the regency leader (monitoring_assignments kind 'leader'); zone default is a fallback.
- Live check with the user's connected Zona 1 account: OAuth, sheet verify (23 Kab/Kota + folder links) and
  Drive listing of "Dokumentasi Lapangan Zona 1" all work. Not yet run live: sheet sync write and Drive upload.

Not verified yet (needs the user's Google project): consent flow end to end, sheet verify against the real
workbook, sync write + Cek Kelengkapan read-back, Drive upload/listing. Then PR, then thin deploy.
Branch/worktree: `feat/laporan-pertamina` in `Konverter_Kit_Gas/website-pertamina` (kept apart from the
user's own `feat/ba-sederhana` work in `website/`). Nothing committed yet; per project rules the user tests
locally first, then the change goes through a PR.

## 1. What the user asked for

1. One click in Konkit fills Pertamina's monitoring workbook
   "Monitoring Konversi BBM-BBG Petani 2026 - Zona 1" (a Google Sheet; local copy in
   `C:\Users\User\Downloads\Monitoring Konversi BBM-BBG Petani 2026 - Zona 1.xlsx`), following the sheet's
   filling rules, without breaking its formulas.
2. A file-manager-like page that copies chosen system photos into the Pertamina Google Drive folders
   ("Dokumentasi Lapangan Zona 1", owned by `gaschanneldevelopment`, shared with the user), neatly named.
3. Uses the user's own Google account (Google One storage). Do NOT reuse anything from the Aergas project;
   the user creates the Google Cloud credentials themselves.

## 2. The workbook (read from the xlsx)

Sheets: Petunjuk, Dashboard_Provinsi, Dashboard_KabKota, Input_Pengiriman, Input_Sosialisasi,
Input_Pendistribusian, Contoh_Pengisian, Master_KabKota, Daftar_Desa, Folder_Dokumentasi.
"Proteksi: hanya kolom putih di sheet Input_* yang dapat diisi. Sheet lain dikunci admin Pusat (GCD)."

Data rows start at row 6, up to row 1005. Header row 5. Only WHITE columns may be written:

| Sheet | White (write) | Gray formulas (never touch) |
|---|---|---|
| Input_Pengiriman | A Kab/Kota, E Tanggal Paket Tiba, F No. Surat Jalan/DO, G Jumlah Paket Diterima, H Link Foto Surat Jalan, I Link Foto Bongkar Muat, J Catatan, K Nama Pelapor | B Provinsi, C Target, D Termin, L Kumulatif, M Cek Kelengkapan |
| Input_Sosialisasi | A, E Tanggal Sosialisasi, F Jumlah Peserta, G Link Foto Surat Kegiatan, H Link Foto Absensi, I Catatan, J Nama Pelapor | B, C, D, K Kumulatif Peserta, L Cek Kelengkapan |
| Input_Pendistribusian | A, E Tanggal Penyerahan, F Nomor BAST, G Jumlah Paket Diserahkan, H Link Foto BAST, I Link Foto Penyerahan, J Catatan, K Nama Pelapor | B, C, D, L Kumulatif, M Cek Kelengkapan |

Rules (from formulas + data validation):
- A must equal a Master_KabKota!A5:A27 name exactly, no leading/trailing spaces (e.g. `Kab. Bireuen`,
  `Kota Langsa`). Konkit stores `KAB. BIREUEN` / `KOTA LANGSA`: match case-insensitively after trimming and
  collapsing spaces, always write the sheet's spelling.
- E: a real date between 2026-01-01 and 2027-12-31 (format dd/mm/yyyy). Write as a date serial number
  (days since 1899-12-30) with `updateCells` `numberValue`, not text.
- Quantity: number 1..100000.
- Pengiriman M errors: Kab/Kota tidak valid, spasi, Tanggal belum diisi, No. SJ belum diisi, Jumlah belum
  diisi, "Kumulatif paket tiba melebihi target Kab/Kota", "Foto belum lengkap" (H or I empty), Nama pelapor.
- Pendistribusian adds "Kumulatif diserahkan melebihi paket tiba" (needs Pengiriman rows first).
- Termin (D) = COUNTIF of the same Kab/Kota above, i.e. rows are terms in order.
- Master_KabKota: 23 Kab/Kota for Zona 1 with Target Paket (col I). Same 23 regencies as Konkit's
  `ZONA-1` assignment on prod (12 Sumatra + 11 Jawa Tengah).
- Folder_Dokumentasi: D4 = root folder link; E5/F5/G5 = HYPERLINK to "A. Pengiriman", "B. Sosialisasi",
  "C. Pendistribusian"; rows 7..29: D = Kab/Kota, E/F/G = HYPERLINK formulas to the per-Kab/Kota folder of
  each activity. Read with `valueRenderOption=FORMULA` and pull the folder id out of
  `drive.google.com/drive/folders/<id>`. Root id 1GkgWZRtsbh2ZUQvSfndKB_sQhHAhsJYB,
  A. Pengiriman 1O9HlkTvEbTCFqZBe5EhH6bDZrr9VQpld (matches the user's screenshot).
- Suggested file name: `Kab_Kegiatan_Termin_Tanggal`, e.g. `Bireuen_SuratJalan_T1_2026-12-05.jpg`.
  The Link Foto cells expect a FILE link.

## 3. Google auth decision

- Service accounts cannot upload into a My Drive folder (no storage quota; Drive answers
  "Service Accounts do not have storage quota"). Konkit's own `internal/media/gdrive.go` says the same.
  The Pertamina folders are a normal shared My Drive folder, so uploads must run as the user's account.
- Decision: one OAuth 2.0 user connection (Web application client) used for both Drive and Sheets, scopes
  `https://www.googleapis.com/auth/drive` + `https://www.googleapis.com/auth/spreadsheets`,
  `access_type=offline`, `prompt=consent`. Account email from Drive `about.get(user)`.
  Konkit's existing storage OAuth (`GDRIVE_OAUTH_*`, scope `drive.file`) is a different account and stays untouched.
- Consent screen must be published "In production" (Testing mode refresh tokens die after 7 days).
  Unverified + restricted scope is fine for our own account: Google shows "app not verified" -> Advanced -> continue.
- Client ID/secret entered in the Konkit UI (super admin only), secret and refresh token encrypted at rest
  (key derived from an env secret; check what internal/settings or auth already offer before adding one).
- Redirect URI shown in the UI for the user to paste into Google Cloud:
  `{APP_BASE_URL}/api/v1/pertamina/google/callback` (prod `https://konkit.ptkiansantang.com/...`,
  local `http://localhost:8080/...`). OAuth `state` = random, bound to the session, 10 min expiry.

What the user does once (to include in the UI help text):
1. Google Cloud console: new project, enable Google Drive API and Google Sheets API.
2. OAuth consent screen: External, add own email as test user is NOT enough -> click "Publish app".
3. Credentials -> OAuth client ID -> Web application -> add the redirect URI above.
4. Paste client ID/secret in Konkit -> "Hubungkan akun Google" -> sign in -> allow.
5. Paste the spreadsheet link (one per zone) -> "Verifikasi" (checks tabs, Master_KabKota, Folder_Dokumentasi,
   write access to one probe cell? no: verify write by reading permissions via Drive `files.get(capabilities.canEdit)`).

## 4. Konkit data available per report (prod, read-only check 2026-12-05)

- Regions: `regencies` (name `KAB. X`), `program_zones` (`ZONA-1`, `ZONA-2`), `program_regency_assignments`.
  Programme `KONKIT-2026`.
- Pengiriman: NO surat jalan / DO table. Usable: `bast_aggregate_documents` type `pemeriksaan:*`
  (BA Pemeriksaan barang: document_date, snapshot `po_number`, `total_packages`), `gas_elpiji`
  (cylinder receipts), activity photos `unloading_konkit|unloading_mesin_pompa|unloading_oli|unloading_selang|
  unloading_tabung_gas` (bongkar muat), `gudang_titik_serah`, `pemeriksaan_barang`.
  -> SJ/DO number and qty must be typed by the admin; system suggests date/qty from BA Pemeriksaan.
- Sosialisasi: `bast_rakorda_uploads` document_kind `sosialisasi` (scans per schedule + event_date),
  `bast_schedule_settings.sosialisasi_location / sosialisasi_row_count`, BA Sosialisasi service
  (`bast.NewSosialisasiService`), activity photos `ceremony_sosialisasi`, `rakor`.
  -> participants count typed (suggest row_count), photos: surat kegiatan + absensi (scan upload).
- Pendistribusian: `bast_aggregate_documents` type `closing_titik_serah:<location_id>` status `active`:
  document_date, snapshot `document_number` (e.g. `001/220/DLS/KKT/CTS/XII/2026`), recipient_count,
  storage_key (PDF). Also `closing_kabupaten` (CK). Photos: activity `kegiatan_distribusi`,
  `closing_kabupaten`, distribution slot photos (`media_files` via `documentation_slots`, slot code
  `recipient_with_package`).
  -> rows can be prefilled almost completely from closing titik serah documents.
- Photo bytes: `media.Storage.Open(ctx, storageKey)` works for every source (prod backend = gdrive via
  `CachedDriveStorage`, local = disk). Sizes 0.5-3 MB per photo.

Precise sources (domain map, 2026-12-05):
- Target paket per regency: `program_schedules.slot_quota` (the workbook's Master_KabKota target wins for the
  sheet; show a warning when they differ).
- Surat Jalan/DO scans: `activity_media` `activity_type='dokumen_pendukung'` (PDF only). The document name
  lives only in `display_name` = `{document_code}-{SANITIZED-NAME}-{YYYYMMDD-HHMMSS}`, e.g.
  `KPR-DO-MESIN-20261120-101112`; names come from `supporting_document_slots` ("DO Konkit, Oli, Bracket",
  "DO Mesin", "DO Selang Buang", "DO Selang Hisap", "LO Gas <REG>", "SPP Tabung Gas <REG>"). Parse with the same
  logic as `monitoring.documentSegment` (`internal/monitoring/activities.go:109-115`). -> picker for Link Foto
  Surat Jalan offers these PDFs; Bongkar Muat offers the five `unloading_*` albums (date = `uploaded_at`).
- No SJ number / quantity received / arrival date anywhere: admin types them. BA Pemeriksaan
  (`pemeriksaan:<form>`) `document_date` is a fair arrival date hint; its `total_packages` is the plan, not
  the received count.
- Sosialisasi: date + scan from `bast_rakorda_uploads` `document_kind='sosialisasi'` (PDF/JPEG/PNG, no checksum;
  open via `bast.RakordaService.Open`). Participants: NOT stored (`sosialisasi_row_count` = blank rows printed)
  -> admin types it. Surat kegiatan: not stored -> upload in the row or pick a `ceremony_sosialisasi` photo.
- Pendistribusian: `closing_titik_serah:<location uuid>` aggregate BA, status `active`: `document_date`,
  `snapshot_json->>'document_number'` (`{seq}/{total}/{code}/KKT/CTS/{roman}/{yyyy}`), `recipient_count`,
  `storage_key` = generated PDF (link for "Foto BAST"). Handover photos: `activity_media`
  `kegiatan_distribusi` or slot photos `media_files` + `documentation_slots.slot_code='recipient_with_package'`
  (date = `COALESCE(distribution_date, distributed_at::date in Asia/Jakarta)`).
- Thumbnails in the picker can reuse the existing content endpoints:
  `/api/v1/activities/media/{id}/content` (activities.view), `/api/v1/distribution/media/{id}/content`
  (distribution.view), `/api/v1/bast/sosialisasi/uploads/{id}/content` (bast.view, attachment).

## 5. Design

### Tables (new goose migration, next free number)
- `pertamina_google_connection` (single row): client_id, client_secret_enc, refresh_token_enc,
  account_email, scopes, connected_by, connected_at, last_error, updated_at.
- `pertamina_report_targets`: id, program_id, zone_id (unique), spreadsheet_id, spreadsheet_title,
  default_reporter_name, kab_map jsonb (sheet name, target, folder ids per activity), verified_at, updated_by/at.
- `pertamina_report_rows`: id, target_id, report_type (`pengiriman|sosialisasi|pendistribusian`),
  regency_id, event_date, document_number, quantity, note, reporter_name, source_ref (e.g.
  `bast_aggregate:<id>` for prefilled rows, unique per target), status (`draft|ready|synced|error`),
  sheet_row, sheet_check (text from col M/L after sync), synced_at, last_error, created_by/at, updated_by/at.
- `pertamina_row_photos`: id, row_id, field (`foto_1|foto_2` = SJ/Bongkar, Surat Kegiatan/Absensi,
  BAST/Penyerahan), source_type (`activity_media|media_file|rakorda_upload|aggregate_document|upload`),
  source_id, storage_key, filename, mime_type, byte_size, sort_order.
- `pertamina_drive_copies`: id, job_id, source_type, source_id, dest_folder_id, dest_name, drive_file_id,
  web_link, status, error, created_at; unique (source_type, source_id, dest_folder_id) for done copies (dedupe).
- `pertamina_jobs`: id, kind (`sync_sheet|copy_files`), target_id, payload jsonb, status
  (`queued|running|done|failed`), total, done, failed, message, created_by, created_at, started_at, finished_at.

### Backend package `internal/pertamina`
- `google.go`: oauth2.Config, token source persisting refreshed tokens, Drive v3 + Sheets v4 clients
  (`google.golang.org/api` v0.298.0 already in go.mod, sheets/v4 included). invalid_grant -> mark
  connection broken, UI asks to reconnect.
- `workbook.go`: layout constants per sheet (white columns), read Master_KabKota + Folder_Dokumentasi,
  name normalisation, date serial conversion, typed `updateCells` requests (A and E..K as two ranges so B..D
  are never touched), read back the Cek Kelengkapan column.
- `sync.go`: per target: read A6:M1005 (UNFORMATTED_VALUE, SERIAL_NUMBER); match each row by
  sheet_row if cell A/F still match, else by natural key (Pengiriman: kab+SJ, Pendistribusian: kab+BAST,
  Sosialisasi: kab+date), else first empty row; compute termin = count of same kab above; copy photos
  (name `{Kab}_{Kegiatan}_T{n}_{yyyy-mm-dd}[_{i}].{ext}`, Kab without "Kab. ", spaces removed;
  Kegiatan SuratJalan/BongkarMuat/SuratKegiatan/Absensi/BAST/Penyerahan); 1 photo -> file link,
  several photos -> subfolder with that base name and its link; write cells; read back check column.
  Rows never written by Konkit are never touched. Deleting a synced row clears only its white cells.
- `suggest.go`: "Ambil dari sistem" per type (section 4).
- `drive_browser.go`: list children of a folder (inside the target's root only), create folder.
- `worker.go`: single goroutine started in cmd/server/main.go like `TrainingPhotoWorker`
  (`go worker.Run(ctx)`), picks queued jobs in order, resets `running` to `queued` on start, progress in
  the job row, idempotent re-runs (dedupe on copies).
- Routes `/api/v1/pertamina/...`: connection (get/save client/connect/callback/disconnect), targets
  (list/save/verify), rows (list/create/update/delete/suggest), photos (attach/detach/upload), sources
  (activity media + slot photos + documents for a regency/date range, thumbnails via existing content URLs),
  drive (list/create folder), jobs (create sync/copy, status, history). Permission: reuse the admin /
  settings permission (to confirm from the infra map), regency scope respected for photo sources.

### Frontend `frontend/src/features/pertamina`
- Page "Laporan Pertamina" with tabs: Pengaturan Google (client id/secret, connect, account, redirect
  URI help), Laporan (3 sub-tabs with rows table, inline edit, status from sheet, photo picker dialog,
  "Ambil dari sistem", "Sinkron ke Sheet" with progress), Salin ke Drive (left: system photo browser by
  Kab/Kota + activity type + date; right: Drive folder browser starting at the Folder_Dokumentasi root;
  "Salin ke folder ini" with progress + history).
- Sidebar entry visible only with the admin permission.

### Conventions to follow (mapped from the code, 2026-12-05)
- Config: `internal/config/config.go` `loadFrom(lookup)`; optional features switch on value presence
  (like `FCM_SERVICE_ACCOUNT_FILE`). This feature needs no new env var except reuse of `APP_BASE_URL`
  (redirect URI) and `SESSION_SECRET` (encryption key derivation).
- Secrets: nothing in the app is encrypted at rest today and `system_settings` is readable by anyone with
  `settings.view` -> keep the Google client secret + refresh token in the feature's own table, AES-256-GCM,
  key = HKDF-SHA256(SESSION_SECRET, info "konkit pertamina google v1"). Never return them to the browser.
  Persist refreshed tokens (the storage Drive code keeps them in memory only).
- Routing: `internal/api/handler.go` `routeProtected` switch; add
  `case strings.HasPrefix(path, "pertamina/"): h.handlePertamina(...)` and a `pertamina_routes.go` with a
  narrow service interface in `Dependencies` (nil -> `writeUnavailable`), doc comment listing
  `METHOD path (permission)`, own error mapper falling back to `writeServiceError`. Helpers: `h.authorize`,
  `decodeJSON` (1 MiB, DisallowUnknownFields), `writeData`, `writeError`, `clientMeta`.
  The OAuth callback is a browser GET under `/api/v1/` (session cookie present, no CSRF needed for GET);
  it validates `state` and redirects to `/dashboard/laporan-pertamina?google=connected|error`.
- Permissions: seed `pertamina.view` + `pertamina.manage` in the migration, granted to `super_admin`
  (pattern of `00112_dashboard_permission.sql`). Last migration on main is `00130`; re-check before naming
  (the BA branch may add migrations too).
- Jobs: copy the lease pattern of `bast_full_scan_jobs` (`internal/bast/full_scan_storage.go:145-200`):
  status `pending|processing|done|failed`, `locked_at` lease 15 min, `attempts` <= 3, claim with
  `FOR UPDATE SKIP LOCKED`, heartbeat on progress, `Wake()` channel (buffer 1) + timer loop, failures written
  with `context.WithoutCancel`. Start with `go worker.Run(ctx)` in `cmd/server/main.go`.
- Progress to the browser: TanStack Query polling with `refetchInterval` while a job is open (like
  `FullScanBar.tsx`).
- Audit: `audit.Record(ctx, tx, audit.Event{...})` with actions `pertamina.google_connected`,
  `pertamina.google_disconnected`, `pertamina.target_saved`, `pertamina.sync_requested`,
  `pertamina.copy_requested`, `pertamina.row_deleted`.
- Frontend: route in `frontend/src/app/routes.tsx` with `ProtectedPage permission="pertamina.view"`;
  sidebar item in `AppShell.tsx` groups (update `AppShell.test.tsx` + `e2e/navigation.ts` if the item lands in
  Administrasi); API via `apiRequest` (CSRF automatic); TanStack Query hooks in `features/pertamina/api.ts`;
  shadcn primitives in `components/ui`, `PageHeader`, `DataTable`, `StatusBadge`, sonner toasts; tests with
  `vi.mock('../../lib/api')` like `SettingsPage.test.tsx`.
- Checks before PR: `go vet ./...`, `gofmt -l .`, `go test -p 1 -count=1 ./...` (integration tests need
  `TEST_DATABASE_URL` on `konkit_test`), `npm run typecheck`, `npm run lint`, `npm test -- --run`, `npm run build`.
- Local run: `go run ./cmd/migrate up` then `go run ./cmd/server` (DB `konkit-pg` container on 127.0.0.1:5433).

## 6. Testing / delivery
- Go unit tests: name matching, date serials, row matching, file naming, request building (fake Sheets/Drive).
- Integration test for repository (existing test DB conventions).
- Run locally on a branch worktree, user tests with their own Google project, then PR (never push straight to
  main), deploy with `deploy/deploy.sh` after approval (prod disk ~1 GB free: thin deploy only).

## 7. Open points to confirm with the user later
- Pendistribusian granularity: one row per closing titik serah BA (proposed) vs per day.
- Zona 2: same feature supports a second spreadsheet once Pertamina sends it.
