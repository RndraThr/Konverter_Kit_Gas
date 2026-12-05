package bast

import (
	"context"
	"fmt"
	"testing"
	"time"

	"konkit/internal/auth"
)

// DP3, Rekap Harian, dan Training: nomor urut berlanjut lintas hari distribusi (hari
// kedua mulai setelah nomor terakhir hari pertama), hari mengikuti Tanggal
// distribusi yang diisi petugas (bukan saat Selesaikan diproses), dan
// ketiganya memakai nomor yang sama.
func TestDP3AndDailyRecapNumberRowsAcrossDistributionDays(t *testing.T) {
	pool := bastIntegrationPool(t)
	ctx := context.Background()
	suffix := fmt.Sprintf("%d", time.Now().UnixNano())
	code := freeRegencyCode(t, pool)
	var programID, regencyID, packageID, documentationID, scheduleID string
	mustQuery := func(query string, args []any, dest *string) {
		t.Helper()
		if err := pool.QueryRow(ctx, query, args...).Scan(dest); err != nil {
			t.Fatal(err)
		}
	}
	mustQuery(`INSERT INTO programs(code,name,program_type,fiscal_year,status) VALUES($1,'Tender Nomor Urut','farmer',2026,'active') RETURNING id::text`, []any{"BANUM-" + suffix}, &programID)
	mustQuery(`INSERT INTO regencies(province_name,name,document_code,is_active) VALUES('Jawa Tengah',$1,$2,true) RETURNING id::text`, []any{"Nomor Urut " + suffix, code}, &regencyID)
	mustQuery(`INSERT INTO package_template_versions(template_code,version,name,program_type,values_json,status) VALUES($1,1,'Paket','farmer','{"machine_options":[{"code":"m-1","brand":"SHARK","type":"SPWP","power":"5.5 HP","fuel_type":"Bensin"}]}','published') RETURNING id::text`, []any{"BANUMPKG-" + suffix}, &packageID)
	mustQuery(`INSERT INTO documentation_template_versions(template_code,version,name,program_type,status) VALUES($1,1,'Dok','farmer','published') RETURNING id::text`, []any{"BANUMDOC-" + suffix}, &documentationID)
	mustQuery(`INSERT INTO program_schedules(program_id,regency_id,package_template_version_id,documentation_template_version_id,name,start_date,end_date,status,slot_quota,receipt_policy_json) VALUES($1,$2,$3,$4,'Jadwal','2024-12-01','2024-12-31','active',50,'{}') RETURNING id::text`, []any{programID, regencyID, packageID, documentationID}, &scheduleID)

	people := []string{}
	t.Cleanup(func() {
		bg := context.Background()
		_, _ = pool.Exec(bg, `DELETE FROM distribution_slots WHERE schedule_id=$1`, scheduleID)
		for _, id := range people {
			_, _ = pool.Exec(bg, `DELETE FROM people WHERE id=$1`, id)
		}
		_, _ = pool.Exec(bg, `DELETE FROM program_schedules WHERE id=$1`, scheduleID)
		_, _ = pool.Exec(bg, `DELETE FROM programs WHERE id=$1`, programID)
		_, _ = pool.Exec(bg, `DELETE FROM package_template_versions WHERE id=$1`, packageID)
		_, _ = pool.Exec(bg, `DELETE FROM documentation_template_versions WHERE id=$1`, documentationID)
		_, _ = pool.Exec(bg, `DELETE FROM regencies WHERE id=$1`, regencyID)
	})
	// Hari 1 (1 Des): nomor bagi 5 dan 2. Hari 2 (2 Des): nomor bagi 7 dan 1.
	// Nomor 2 baru diselesaikan 9 Des dan nomor 7 diselesaikan ulang 5 Des
	// (revisi): keduanya tetap di hari Tanggal distribusinya.
	for i, slot := range []struct {
		number int
		day    string
		at     time.Time
	}{
		{5, "2024-12-01", time.Date(2024, 12, 1, 3, 0, 0, 0, time.UTC)},
		{2, "2024-12-01", time.Date(2024, 12, 9, 4, 0, 0, 0, time.UTC)},
		{7, "2024-12-02", time.Date(2024, 12, 5, 18, 0, 0, 0, time.UTC)},
		{1, "2024-12-02", time.Date(2024, 12, 2, 5, 0, 0, 0, time.UTC)},
	} {
		var personID string
		mustQuery(`INSERT INTO people(full_name,nik,address,village,district,verification_status) VALUES($1,$2,'Jl. Contoh','Desa','Kecamatan','verified') RETURNING id::text`,
			[]any{fmt.Sprintf("Penerima %d", slot.number), fmt.Sprintf("33%014d", (time.Now().UnixNano()+int64(i))%100000000000000)}, &personID)
		people = append(people, personID)
		if _, err := pool.Exec(ctx, `INSERT INTO distribution_slots(schedule_id,slot_number,status,distribution_date,distributed_at,completed_at,recipient_person_id,machine_option_code,machine_serial_number) VALUES($1,$2,'completed',$3::date,$4,$4,$5,'m-1',$6)`,
			scheduleID, slot.number, slot.day, slot.at, personID, fmt.Sprintf("SN-%d", slot.number)); err != nil {
			t.Fatal(err)
		}
	}

	repository := NewRepository(pool)
	scope := auth.RegencyScope{RegencyIDs: []string{regencyID}}
	type row struct{ number, slot int }
	expect := map[string][]row{
		"2024-12-01": {{1, 2}, {2, 5}},
		"2024-12-02": {{3, 1}, {4, 7}},
	}
	for date, want := range expect {
		recap, err := repository.ListDailyRecapRecipients(ctx, scheduleID, date, scope)
		if err != nil {
			t.Fatal(err)
		}
		dp3, err := repository.ListDP3Recipients(ctx, scheduleID, date, scope)
		if err != nil {
			t.Fatal(err)
		}
		training, err := repository.ListTrainingParticipants(ctx, scheduleID, date, scope)
		if err != nil {
			t.Fatal(err)
		}
		if len(recap) != len(want) || len(dp3) != len(want) || len(training) != len(want) {
			t.Fatalf("%s: recap=%+v dp3=%+v training=%+v", date, recap, dp3, training)
		}
		for i, w := range want {
			if recap[i].RowNumber != w.number || recap[i].SlotNumber != w.slot {
				t.Fatalf("%s recap row %d = %+v, want %+v", date, i, recap[i], w)
			}
			if dp3[i].RowNumber != w.number || dp3[i].DistributionNumber == nil || *dp3[i].DistributionNumber != w.slot || dp3[i].SlotID == "" {
				t.Fatalf("%s dp3 row %d = %+v, want %+v", date, i, dp3[i], w)
			}
			if training[i].RowNumber != w.number || training[i].SignatureKey != dp3[i].SlotID {
				t.Fatalf("%s training row %d = %+v, want %+v", date, i, training[i], w)
			}
			if dp3[i].MachinePower != "5.5 HP" || dp3[i].MachineFuelType != "Bensin" || dp3[i].MachineBrand != "SHARK" {
				t.Fatalf("%s dp3 machine from package template = %+v", date, dp3[i])
			}
		}
	}
	all, err := repository.ListDP3Recipients(ctx, scheduleID, "", scope)
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 4 || all[0].RowNumber != 1 || all[3].RowNumber != 4 {
		t.Fatalf("all days = %+v", all)
	}
	// Rekap Training 10% membaca semua tanggal sekaligus, urut seperti DP3.
	everyone, err := repository.ListTrainingParticipants(ctx, scheduleID, "", scope)
	if err != nil {
		t.Fatal(err)
	}
	if len(everyone) != 4 || everyone[0].LocalDate != "2024-12-01" || everyone[3].LocalDate != "2024-12-02" || everyone[3].RowNumber != 4 {
		t.Fatalf("training all days = %+v", everyone)
	}
}
