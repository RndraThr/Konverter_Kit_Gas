package distribution

import (
	"context"
	"fmt"
)

// ReviewableField is recipient or equipment data the central monitoring can
// send back for revision, with the stage (POS) that holds it.
type ReviewableField struct {
	Label string
	Stage string
}

// ReviewableFields by their JSON name in DistributionSlot.
var ReviewableFields = map[string]ReviewableField{
	"full_name":               {Label: "Nama", Stage: "dokumen"},
	"nik":                     {Label: "NIK", Stage: "dokumen"},
	"sector_identifier":       {Label: "Nomor kartu tani / KUSUKA", Stage: "dokumen"},
	"phone_number":            {Label: "Nomor HP", Stage: "dokumen"},
	"address":                 {Label: "Alamat", Stage: "dokumen"},
	"village":                 {Label: "Desa/kelurahan", Stage: "dokumen"},
	"district":                {Label: "Kecamatan", Stage: "dokumen"},
	"machine_serial_number":   {Label: "Nomor seri mesin", Stage: "mesin"},
	"converter_serial_number": {Label: "Nomor seri konkit", Stage: "mesin"},
}

// OpenPhotoRevisionSQL is true for a distribution slot (alias ds) with a
// photo the central monitoring marked wrong and nobody replaced yet.
const OpenPhotoRevisionSQL = `EXISTS(
		SELECT 1 FROM media_reviews mr
		JOIN media_files mf ON mf.id = mr.media_id AND mf.status = 'accepted'
		JOIN documentation_slots dcs ON dcs.id = mf.documentation_slot_id
		WHERE dcs.distribution_slot_id = ds.id AND mr.status = 'rejected'
	)`

// OpenRevisionSQL is true for a distribution slot (alias ds) that still has
// a photo or a piece of data the central monitoring marked wrong.
const OpenRevisionSQL = `(` + OpenPhotoRevisionSQL + ` OR ` + OpenDataRevisionSQL + `)`

// OpenDataRevisionSQL is true for a distribution slot (alias ds) with data
// the central monitoring marked wrong that still holds the value marked;
// that data is printed on the BA.
const OpenDataRevisionSQL = `EXISTS(
		SELECT 1 FROM slot_field_reviews f
		LEFT JOIN people rp ON rp.id = ds.recipient_person_id
		LEFT JOIN LATERAL (SELECT normalized_value FROM person_sector_identifiers WHERE person_id = rp.id ORDER BY id LIMIT 1) rpsi ON true
		WHERE f.distribution_slot_id = ds.id AND f.value_snapshot = CASE f.field
			WHEN 'full_name' THEN COALESCE(rp.full_name, '')
			WHEN 'nik' THEN COALESCE(rp.nik, '')
			WHEN 'sector_identifier' THEN COALESCE(rpsi.normalized_value, '')
			WHEN 'phone_number' THEN COALESCE(rp.phone_number, '')
			WHEN 'address' THEN COALESCE(rp.address, '')
			WHEN 'village' THEN COALESCE(rp.village, '')
			WHEN 'district' THEN COALESCE(rp.district, '')
			WHEN 'machine_serial_number' THEN COALESCE(ds.machine_serial_number, '')
			WHEN 'converter_serial_number' THEN COALESCE(ds.converter_serial_number, '')
		END
	)`

// FieldValue is the slot's current value of a reviewable field.
func (s DistributionSlot) FieldValue(field string) string {
	switch field {
	case "full_name":
		return s.FullName
	case "nik":
		return s.NIK
	case "sector_identifier":
		return s.SectorIdentifier
	case "phone_number":
		return s.PhoneNumber
	case "address":
		return s.Address
	case "village":
		return s.Village
	case "district":
		return s.District
	case "machine_serial_number":
		return s.MachineSerialNumber
	case "converter_serial_number":
		return s.ConverterSerialNumber
	}
	return ""
}

// fieldFlags lists the slot's data the central monitoring sent back that
// still holds the value it marked (a corrected field is no longer flagged).
func (r *Repository) fieldFlags(ctx context.Context, slot DistributionSlot) ([]RevisionFlag, error) {
	rows, err := r.pool.Query(ctx, `SELECT field, value_snapshot, reason FROM slot_field_reviews WHERE distribution_slot_id = $1::uuid ORDER BY reviewed_at, field`, slot.ID)
	if err != nil {
		return nil, fmt.Errorf("list field revision flags: %w", err)
	}
	defer rows.Close()
	var flags []RevisionFlag
	for rows.Next() {
		var field, snapshot, reason string
		if err := rows.Scan(&field, &snapshot, &reason); err != nil {
			return nil, fmt.Errorf("scan field revision flag: %w", err)
		}
		def, known := ReviewableFields[field]
		if !known || slot.FieldValue(field) != snapshot {
			continue
		}
		flags = append(flags, RevisionFlag{Field: field, SlotCode: field, Label: def.Label, Stage: def.Stage, Reason: reason})
	}
	return flags, rows.Err()
}
