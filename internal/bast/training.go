package bast

import (
	"context"
	"fmt"
	"math"
	"strings"

	"konkit/internal/auth"
	"konkit/internal/textnorm"

	"github.com/go-pdf/fpdf"
)

// ActivityParticipant adalah satu baris daftar hadir Training yang terisi dari
// penerima distribusi (urutan nomor bagi DP3) pada satu tanggal BA perorangan.
type ActivityParticipant struct {
	// RowNumber adalah nomor urut berjalan lintas hari, sama dengan DP3 dan
	// Rekap Harian. Kosong pada BA lama: nomor dihitung dari urutan baris.
	RowNumber  int    `json:"row_number,omitempty"`
	Name       string `json:"name"`
	Occupation string `json:"occupation"`
	Phone      string `json:"phone"`
	Address    string `json:"address"`
	// SignatureKey = ID slot distribusi (satu penerimaan), sama dengan BA
	// perorangan, sehingga dokumen penerimaan tersebut memakai tanda tangan sama.
	SignatureKey string `json:"signature_key"`
	// HandoverLocation adalah titik serah penerimaan peserta (POS Dokumen).
	HandoverLocation string `json:"handover_location,omitempty"`
	// LocalDate adalah Tanggal distribusi peserta (dipakai rekap Training 10%).
	LocalDate string `json:"local_date,omitempty"`
}

// participantMode menentukan peserta daftar hadir kegiatan.
type participantMode int

const (
	participantsNone       participantMode = iota // lembar kosong (RAKORDA, Sosialisasi)
	participantsAll                               // Training 100%: semua penerima tanggal tsb.
	participantsTenPercent                        // Training 10%: 10% pertama dari daftar 100%.
)

// tenPercentCount membulatkan ke atas agar tanggal dengan sedikit penerima
// tetap punya peserta (15 penerima -> 2 peserta).
func tenPercentCount(total int) int {
	if total <= 0 {
		return 0
	}
	return int(math.Ceil(float64(total) / 10))
}

// selectRecapParticipants memilih peserta rekap Training 10%: 10% dari total
// semua pembagian, diambil dari tanggal distribusi terakhir mulai dari atas
// (nomor bagi terkecil); bila belum cukup, ditambah dari tanggal sebelumnya.
// Nomornya dimulai dari 1. all berurutan seperti DP3 (tanggal lalu nomor).
func selectRecapParticipants(all []ActivityParticipant) []ActivityParticipant {
	need := tenPercentCount(len(all))
	picked := make([]ActivityParticipant, 0, need)
	for end := len(all); end > 0 && len(picked) < need; {
		start := end
		for start > 0 && all[start-1].LocalDate == all[end-1].LocalDate {
			start--
		}
		for _, participant := range all[start:end] {
			if len(picked) == need {
				break
			}
			participant.RowNumber = len(picked) + 1
			picked = append(picked, participant)
		}
		end = start
	}
	return picked
}

func selectParticipants(mode participantMode, all []ActivityParticipant) []ActivityParticipant {
	if mode == participantsTenPercent {
		return append([]ActivityParticipant(nil), all[:tenPercentCount(len(all))]...)
	}
	return all
}

// TrainingDate adalah satu tanggal distribusi beserta jumlah peserta Training.
type TrainingDate struct {
	LocalDate        string `json:"local_date"`
	RecipientCount   int    `json:"recipient_count"`
	ParticipantCount int    `json:"participant_count"`
	// HandoverLocation: titik serah penerima tanggal itu (dicetak sebagai lokasi).
	HandoverLocation string `json:"handover_location,omitempty"`
}

// ListTrainingParticipants mengembalikan penerima yang distribusinya selesai
// dengan Tanggal distribusi tersebut, berurutan dan bernomor seperti DP3
// (nomor berjalan lintas hari, tidak mulai dari 1 tiap tanggal). localDate
// kosong berarti semua tanggal.
func (r *Repository) ListTrainingParticipants(ctx context.Context, scheduleID, localDate string, scope auth.RegencyScope) ([]ActivityParticipant, error) {
	rows, err := r.pool.Query(ctx, completedSlotsNumbered+`
		SELECT n.row_number, n.local_date::text, ds.id::text, p.full_name, COALESCE(p.phone_number,''), COALESCE(p.address,''), COALESCE(p.village,''), COALESCE(p.district,''), pr.program_type,
		       COALESCE(hl.name,'')
		FROM numbered n
		JOIN distribution_slots ds ON ds.id = n.id
		LEFT JOIN bast_handover_locations hl ON hl.id = ds.handover_location_id
		JOIN program_schedules ps ON ps.id = ds.schedule_id
		JOIN programs pr ON pr.id = ps.program_id
		JOIN people p ON p.id = ds.recipient_person_id
		WHERE ($2 = '' OR n.local_date::text = $2)
		  AND ($3 OR ps.regency_id::text = ANY($4))
		ORDER BY n.row_number
	`, scheduleID, localDate, scope.Unrestricted, scope.RegencyIDs)
	if err != nil {
		return nil, fmt.Errorf("list training participants: %w", err)
	}
	defer rows.Close()
	participants := []ActivityParticipant{}
	for rows.Next() {
		var rowNumber int
		var day, slotID, name, phone, address, village, district, programType, location string
		if err := rows.Scan(&rowNumber, &day, &slotID, &name, &phone, &address, &village, &district, &programType, &location); err != nil {
			return nil, err
		}
		occupation := "Petani"
		if programType == "fisherman" {
			occupation = "Nelayan"
		}
		parts := []string{strings.TrimSpace(address)}
		if v := strings.TrimSpace(village); v != "" {
			parts = append(parts, "Desa "+v)
		}
		if d := strings.TrimSpace(district); d != "" {
			parts = append(parts, "Kec. "+d)
		}
		participants = append(participants, ActivityParticipant{RowNumber: rowNumber, Name: strings.TrimSpace(name), Occupation: occupation, Phone: strings.TrimSpace(phone), Address: strings.Trim(strings.Join(parts, ", "), ", "), SignatureKey: slotID, HandoverLocation: location, LocalDate: day})
	}
	return participants, rows.Err()
}

// renderActivityParticipantRow menulis satu peserta: nomor, nama, pekerjaan,
// telepon, alamat, dan tanda tangan. Teks dibungkus utuh (tanpa dipotong),
// tinggi baris mengikuti sel dengan baris terbanyak, dan isi tiap sel rata
// tengah mendatar maupun tegak.
func renderActivityParticipantRow(pdf *fpdf.Fpdf, number int, participant ActivityParticipant, lines [][]string, height float64) {
	x, y := marginMM, pdf.GetY()
	for _, width := range activityColumnWidths {
		pdf.Rect(x, y, width, height, "")
		x += width
	}
	pdf.SetFont(activityFont, "", participantTextPt)
	writeCentered(pdf, marginMM, y, activityColumnWidths[0], height, []string{fmt.Sprintf("%d", number)})
	x = marginMM + activityColumnWidths[0]
	for i, cell := range lines {
		width := activityColumnWidths[i+1]
		writeCentered(pdf, x, y, width, height, cell)
		x += width
	}
	signatureWidth := activityColumnWidths[len(activityColumnWidths)-1]
	drawSignature(pdf, x, y+(height-activityRowMM)/2, signatureWidth, activityRowMM, participant.SignatureKey)
	pdf.SetXY(marginMM, y+height)
}

// writeCentered menulis baris-baris teks di tengah sel (mendatar dan tegak).
func writeCentered(pdf *fpdf.Fpdf, x, y, width, height float64, lines []string) {
	top := y + (height-float64(len(lines))*participantLineMM)/2
	for j, line := range lines {
		pdf.Text(x+(width-pdf.GetStringWidth(line))/2, textBaseline(top+float64(j)*participantLineMM, participantLineMM, participantTextPt), line)
	}
}

const (
	// Isi tabel sama dengan ukuran nomor urut (10 pt).
	participantTextPt = activityTableBodyPt
	participantLineMM = 4.2
	participantPadMM  = 1.0
)

// layoutParticipantRow membungkus Nama, Pekerjaan, Telepon, dan Alamat sesuai
// lebar kolom dan menghitung tinggi baris.
func layoutParticipantRow(pdf *fpdf.Fpdf, participant ActivityParticipant) ([][]string, float64) {
	pdf.SetFont(activityFont, "", participantTextPt)
	cells := []string{textnorm.DisplayTitle(participant.Name), participant.Occupation, participant.Phone, textnorm.DisplayTitle(participant.Address)}
	lines := make([][]string, len(cells))
	maxLines := 1
	for i, text := range cells {
		text = strings.Join(strings.Fields(text), " ")
		if text != "" {
			lines[i] = wrapWords(pdf, text, activityColumnWidths[i+1]-2*participantPadMM)
		}
		if len(lines[i]) > maxLines {
			maxLines = len(lines[i])
		}
	}
	return lines, math.Max(activityRowMM, float64(maxLines)*participantLineMM+2*participantPadMM)
}
