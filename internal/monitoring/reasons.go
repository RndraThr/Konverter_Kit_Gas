package monitoring

// QuickReasons are the ready-made revision reasons the review offers next to
// the free note, on the website and in the app. BySlot holds the reasons for
// one documentation slot code, Photo the reasons for any photo and Data the
// reasons for a piece of handover data.
type QuickReasons struct {
	BySlot map[string][]string `json:"by_slot"`
	Photo  []string            `json:"photo"`
	Data   []string            `json:"data"`
	// SlotLabels names each photo kind of BySlot for the reason editor.
	SlotLabels map[string]string `json:"slot_labels,omitempty"`
}

// RevisionReasons is the built-in list of quick reasons. The central team
// can replace any group from the website (monitoring_reason_lists); a group
// never changed keeps these. Changes need no app release.
var RevisionReasons = QuickReasons{
	BySlot: map[string][]string{
		"farmer_card_or_certificate":  {"Bukan SK pengganti Kartu Tani"},
		"land_area_certificate":       {"Luas lahan berbeda dengan SPPT", "Pemilik lahan bukan keluarga di KK"},
		"profession_certificate":      {"Bukan surat keterangan profesi petani"},
		"power_of_attorney":           {"Surat kuasa tidak lengkap / tanpa meterai"},
		"recipient_id_card":           {"Bukan orang yang bersangkutan", "Nama berbeda dengan KTP", "KTP penerima kuasa tidak ada di foto"},
		"name_difference_certificate": {"Nama tidak sesuai KTP / data", "Bukan suket beda nama"},
		"substitute_certificate":      {"Nama pengganti tidak sesuai", "Bukan suket pengganti"},
		"family_card":                 {"Bukan orang yang bersangkutan"},
		"recipient_with_id_card":      {"Bukan orang yang bersangkutan"},
		"recipient_with_package":      {"Bukan orang yang bersangkutan", "Paket tidak lengkap"},
		"recipient_with_technician":   {"Bukan orang yang bersangkutan", "Teknisi tidak memakai sepatu"},
		"recipient_with_old_machine":  {"Bukan orang yang bersangkutan"},
		"recipient_training":          {"Bukan orang yang bersangkutan"},
		"ba":                          {"Stempel / tanda tangan belum lengkap", "Tanggal tidak sesuai", "Isi BA tidak sesuai"},
	},
	Photo: []string{"Foto buram / gelap", "Nomor urut tidak terlihat", "Salah slot", "Dokumen terpotong"},
	Data:  []string{"Bukan orang yang bersangkutan", "Tidak sesuai KTP", "Salah ketik", "Luas lahan berbeda dengan SPPT"},
}
