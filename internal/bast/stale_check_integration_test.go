package bast

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"
)

// A stale BA becomes active again only when no newer version of the same
// document is active (StaleChecker).
func TestReactivateStaleAggregate(t *testing.T) {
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
	mustQuery(`INSERT INTO programs(code,name,program_type,fiscal_year,status) VALUES($1,'Tender Stale','farmer',2026,'active') RETURNING id::text`, []any{"STALE-" + suffix}, &programID)
	mustQuery(`INSERT INTO regencies(province_name,name,document_code,is_active) VALUES('Jawa Tengah',$1,$2,true) RETURNING id::text`, []any{"Stale " + suffix, code}, &regencyID)
	mustQuery(`INSERT INTO package_template_versions(template_code,version,name,program_type,values_json,status) VALUES($1,1,'Paket','farmer','{}','published') RETURNING id::text`, []any{"STALEPKG-" + suffix}, &packageID)
	mustQuery(`INSERT INTO documentation_template_versions(template_code,version,name,program_type,status) VALUES($1,1,'Dok','farmer','published') RETURNING id::text`, []any{"STALEDOC-" + suffix}, &documentationID)
	mustQuery(`INSERT INTO program_schedules(program_id,regency_id,package_template_version_id,documentation_template_version_id,name,start_date,end_date,status,slot_quota,receipt_policy_json) VALUES($1,$2,$3,$4,'Jadwal','2026-11-01','2026-11-30','active',5,'{}') RETURNING id::text`, []any{programID, regencyID, packageID, documentationID}, &scheduleID)
	insert := func(date, status string, version int) string {
		var id string
		mustQuery(`INSERT INTO bast_aggregate_documents(schedule_id,program_id,regency_id,document_type,document_date,filename,recipient_count,page_count,version,status,checksum,snapshot_json) VALUES($1,$2,$3,'tkdn',$4,'tkdn.pdf',1,1,$5,$6,$7,'{"a":1}') RETURNING id::text`,
			[]any{scheduleID, programID, regencyID, date, version, status, strings.Repeat("c", 64)}, &id)
		return id
	}
	alone := insert("2026-11-01", "stale", 1)
	older := insert("2026-11-02", "stale", 1)
	insert("2026-11-02", "active", 2)
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM bast_aggregate_documents WHERE schedule_id=$1`, scheduleID)
		_, _ = pool.Exec(context.Background(), `DELETE FROM program_schedules WHERE id=$1`, scheduleID)
	})

	repo := NewRepository(pool)
	items, err := repo.ListStaleAggregates(ctx)
	if err != nil {
		t.Fatal(err)
	}
	found := 0
	for _, item := range items {
		if item.ID == alone || item.ID == older {
			found++
			if item.DocumentDate[:10] == "" || len(item.Snapshot) == 0 {
				t.Fatalf("stale item without date or snapshot: %+v", item)
			}
		}
	}
	if found != 2 {
		t.Fatalf("listed %d of the 2 stale BA", found)
	}
	if ok, err := repo.ReactivateAggregate(ctx, alone); err != nil || !ok {
		t.Fatalf("reactivate alone = %v %v", ok, err)
	}
	if ok, err := repo.ReactivateAggregate(ctx, older); err != nil || ok {
		t.Fatalf("reactivate older with a newer active = %v %v", ok, err)
	}
}
