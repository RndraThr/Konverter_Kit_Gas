package distribution

import (
	"context"
	"os"
	"testing"
	"time"

	"konkit/internal/auth"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Reading a slot must need one connection at a time. Asking the pool for a
// second one while holding the first stalls every request once as many slots
// are read together as the pool has connections.
func TestReadingASlotNeedsOneConnection(t *testing.T) {
	pool := distributionIntegrationPool(t)
	fixture := seedMediaFixture(t, pool)
	ctx := context.Background()
	var scheduleID string
	var number string
	must(t, pool.QueryRow(ctx, `SELECT ds.schedule_id::text, ds.slot_number::text FROM distribution_slots ds
		JOIN documentation_slots d ON d.distribution_slot_id = ds.id WHERE d.id = $1`, fixture.documentationSlotID).Scan(&scheduleID, &number))
	var second string
	must(t, pool.QueryRow(ctx, `INSERT INTO documentation_slots(distribution_slot_id,slot_code,label_snapshot,is_required,min_files,max_files,input_source,require_location,require_captured_at,status,sort_order,stage,media_kind)
		SELECT distribution_slot_id,'pool_second','Kedua',is_required,min_files,max_files,input_source,require_location,require_captured_at,status,sort_order+1,stage,media_kind FROM documentation_slots WHERE id=$1 RETURNING id::text`, fixture.documentationSlotID).Scan(&second))
	want := map[string][]string{}
	for _, f := range []struct{ slot, key string }{{second, "b"}, {fixture.documentationSlotID, "a1"}, {fixture.documentationSlotID, "a2"}} {
		var id string
		must(t, pool.QueryRow(ctx, `INSERT INTO media_files(documentation_slot_id,storage_key,original_filename,mime_type,byte_size,checksum,source,uploaded_at)
			VALUES($1,$2,'x.jpg','image/jpeg',1,repeat('a',64),'camera',clock_timestamp()) RETURNING id::text`, f.slot, "pool-"+f.key+f.slot).Scan(&id))
		want[f.slot] = append(want[f.slot], id)
	}

	config, err := pgxpool.ParseConfig(os.Getenv("TEST_DATABASE_URL"))
	must(t, err)
	config.MaxConns = 1
	single, err := pgxpool.NewWithConfig(ctx, config)
	must(t, err)
	defer single.Close()
	limited, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	slot, err := NewRepository(single).SearchSlot(limited, scheduleID, number, auth.RegencyScope{Unrestricted: true})
	must(t, err)
	got := map[string][]string{}
	for _, doc := range slot.Documentation {
		for _, file := range doc.Files {
			got[doc.ID] = append(got[doc.ID], file.ID)
		}
	}
	for doc, ids := range want {
		if len(got[doc]) < len(ids) {
			t.Fatalf("slot %s files = %v, want %v", doc, got[doc], ids)
		}
		tail := got[doc][len(got[doc])-len(ids):]
		for i := range ids {
			if tail[i] != ids[i] {
				t.Fatalf("slot %s files = %v, want %v in order", doc, got[doc], ids)
			}
		}
	}
}
