package bast

import (
	"bytes"
	"fmt"
	"strings"
	"time"
	"unicode"

	"konkit/internal/textnorm"

	"github.com/go-pdf/fpdf"
)

// Font BA kegiatan: Arial asli yang disematkan (lihat fonts.go).
const activityFont = arialFamily

// Ukuran huruf BA kegiatan (pt): judul 14, sub judul 12, blok teks (lokasi
// sampai "Dihadiri oleh") 12, header tabel hadir 11, isi tabel 10, dan tabel
// tanda tangan 10.
const (
	activityTitlePt     = 14.0
	activitySubtitlePt  = 12.0
	activityTextPt      = 12.0
	activityTableHeadPt = 11.0
	activityTableBodyPt = 10.0
	activitySignaturePt = 10.0

	activityHeaderRowMM    = 9.0
	activityRowMM          = 8.2
	activityTopGapMM       = 4.0
	activitySignatureGap   = 10.0
	activitySignatureSpace = 28.0

	// Tabel tanda tangan empat kolom sama lebar, persis selebar tabel utama
	// (4 × 44,5 mm). Nama/NIP 9,5 pt agar NIP 18 digit muat satu baris.
	activitySignatureTableMM = pageWidthMM - 2*marginMM
	activitySignatureNamePt  = 9.5
	activitySignaturePadXMM  = 1.2
	activitySignaturePadYMM  = 1.0
)

// Kolom: No., Nama, Pekerjaan, No. Telepon, Alamat, Ttd. Pekerjaan dan
// No. Telepon cukup selebar judul/isinya; sisa dari Pekerjaan ke Alamat,
// sisa dari No. Telepon ke Nama. Jumlahnya persis lebar
// konten (pageWidthMM-2*marginMM).
var activityColumnWidths = []float64{12, 38, 22, 28, 61, 17}

// activityDocument membedakan BA kegiatan yang berbagi tata letak daftar
// hadir: judul (satu baris per elemen), kata kegiatan, dan sasaran peserta
// pada narasi pembuka (kosong: tanpa "kepada ...").
type activityDocument struct {
	title    []string
	activity string
	audience string
	// leadFormat mengikuti format terbaru dari lead (Ceremony dan Sosialisasi,
	// Sosialisasi dan Training 10%): "Tanggal 27 November Tahun 2026", tanpa
	// "(Termasuk Pendistribusian Dan Pemasangan)", dan "Zona 1 (satu)".
	leadFormat bool
}

var (
	sosialisasiDocument = activityDocument{
		title:    []string{"BERITA ACARA TELAH DILAKSANAKANNYA", "CEREMONY DAN SOSIALISASI"},
		activity: "Ceremony dan Sosialisasi", leadFormat: true,
	}
	training10Document = activityDocument{
		title:    []string{"BERITA ACARA TELAH DILAKSANAKANNYA", "SOSIALISASI DAN TRAINING 10%"},
		activity: "Sosialisasi dan Training", audience: "10% penerima", leadFormat: true,
	}
	training100Document = activityDocument{title: []string{"BERITA ACARA TELAH DILAKSANAKANNYA TRAINING"}, activity: "Training", audience: "penerima"}
)

func RenderSosialisasi(snapshot RakordaSnapshot, logoBytes map[string][]byte) (RenderedAggregate, error) {
	return renderActivityAttendance(sosialisasiDocument, snapshot, logoBytes)
}

func RenderTraining10(snapshot RakordaSnapshot, logoBytes map[string][]byte) (RenderedAggregate, error) {
	return renderActivityAttendance(training10Document, snapshot, logoBytes)
}

func RenderTraining100(snapshot RakordaSnapshot, logoBytes map[string][]byte) (RenderedAggregate, error) {
	return renderActivityAttendance(training100Document, snapshot, logoBytes)
}

// renderActivityAttendance membuat lembar BA kegiatan kosong: halaman pertama
// memuat kop, narasi, dan awal tabel hadir; halaman lanjutan hanya logo dan
// baris bernomor; kolom tanda tangan empat pihak menyusul di bawah baris
// terakhir, atau di halaman baru bila ruangnya tidak cukup.
func renderActivityAttendance(document activityDocument, snapshot RakordaSnapshot, logoBytes map[string][]byte) (RenderedAggregate, error) {
	if len(snapshot.Participants) == 0 && (snapshot.RowCount < 5 || snapshot.RowCount > maxActivityRows) {
		return RenderedAggregate{}, ErrInvalidInput
	}
	pdf := fpdf.New("P", "mm", "A4", "")
	fixPDFDates(pdf, snapshot.DocumentDate)
	pdf.SetMargins(marginMM, topMarginMM, marginMM)
	pdf.SetAutoPageBreak(false, bottomMarginMM)
	pdf.SetTitle(strings.Join(document.title, " "), false)
	pdf.SetAuthor("KONKIT", false)
	registerArial(pdf)

	logos, err := registerLogos(pdf, snapshot.Logos, logoBytes, 0)
	if err != nil {
		return RenderedAggregate{}, err
	}
	registerSignatures(pdf, logoBytes)
	registerSignatoryImages(pdf, logoBytes)
	registerWetScan(pdf, logoBytes)

	inline := snapshot.Signatories.Inline
	signature := layoutActivitySignatures(pdf, snapshot.Signatories, activitySignatureHeaders).withMarks(fourSignatories, snapshot.SignatureMarks)
	room := signatureRoom(inline, signature.height())
	// Cetak halaman tanda tangan saja: isi dokumen dilewati (kecuali tanda
	// tangan menyambung dengan isi).
	if !snapshot.Wet.PageOnly || inline {
		pdf.AddPage()
		renderActivityHeader(pdf, document, snapshot, logos)
		renderActivityTableHeader(pdf)
		rows := snapshot.RowCount
		if len(snapshot.Participants) > 0 {
			rows = len(snapshot.Participants)
		}
		rowHeight := func(number int) float64 {
			if len(snapshot.Participants) == 0 {
				return activityRowMM
			}
			_, height := layoutParticipantRow(pdf, snapshot.Participants[number-1])
			return height
		}
		// The last rows go with the signatures (a few, so the list does not
		// end with a single row over them).
		tailFrom, tail := rows+1, 0.0
		if room > 0 {
			tailFrom = maxInt(1, rows-inlineTailRows+1)
			for number := tailFrom; number <= rows; number++ {
				tail += rowHeight(number)
			}
		}
		for number := 1; number <= rows; number++ {
			height := activityRowMM
			var lines [][]string
			if len(snapshot.Participants) > 0 {
				lines, height = layoutParticipantRow(pdf, snapshot.Participants[number-1])
			}
			needed := height
			if number == tailFrom {
				needed = tail + room
			} else if number == rows {
				needed += room
			}
			if pdf.GetY()+needed > pageHeightMM-bottomMarginMM {
				pdf.AddPage()
				pdf.SetXY(marginMM, renderRakordaLogoStrip(pdf, logos)+activityTopGapMM)
			}
			if len(snapshot.Participants) > 0 {
				renderActivityParticipantRow(pdf, rowNumber(snapshot.Participants[number-1].RowNumber, number-1), snapshot.Participants[number-1], lines, height)
			} else {
				renderActivityBlankRow(pdf, number)
			}
		}
	}

	// Tanda tangan di halaman terakhir tersendiri, terpisah dari tabel hadir,
	// atau tepat di bawahnya bila jadwal memintanya; dengan tanda tangan
	// basah, halaman pindaian menggantikan halaman tersendiri itu.
	if snapshot.Wet.Scanned && !inline {
		drawWetScanPage(pdf, "P")
	} else {
		placeSignatures(pdf, logos, inline, signature.height())
		renderActivitySignatures(pdf, signature)
	}

	var output bytes.Buffer
	if err := pdf.Output(&output); err != nil {
		return RenderedAggregate{}, err
	}
	return RenderedAggregate{PDF: output.Bytes(), PageCount: pdf.PageNo()}, nil
}

func renderActivityHeader(pdf *fpdf.Fpdf, document activityDocument, snapshot RakordaSnapshot, logos []registeredLogo) {
	contentWidth := pageWidthMM - 2*marginMM
	stripBottom := renderRakordaLogoStrip(pdf, logos)

	pdf.SetXY(marginMM, stripBottom+3)
	pdf.SetFont(activityFont, "BU", activityTitlePt)
	// Judul dua baris (seperti referensi) lebih rapat agar halaman pertama
	// tetap memuat 20 baris hadir.
	titleLineMM := 7.0
	if len(document.title) > 1 {
		titleLineMM = 5.8
	}
	for _, line := range document.title {
		pdf.CellFormat(contentWidth, titleLineMM, line, "", 1, "C", false, 0, "")
	}
	pdf.Ln(1)
	renderActivityProcurementHeading(pdf, contentWidth, snapshot.FiscalYear, activitySubtitlePt)
	pdf.Ln(3)

	// Blok teks (metadata, pernyataan, "Dihadiri oleh") selebar tabel hadir:
	// sejajar garis kiri dan kanannya, seperti Closing.
	textLeft := marginMM
	textWidth := contentWidth
	const metadataRowMM, narrativeLineMM, labelWidthMM = 6.0, 5.4, 40.0

	metadata := []struct{ label, value string }{
		{"Lokasi", textnorm.DisplayTitle(snapshot.Location)},
		{"Kabupaten / Kota", textnorm.DisplayTitle(snapshot.RegencyName)},
		{"Provinsi", textnorm.DisplayTitle(snapshot.ProvinceName)},
	}
	pdf.SetFont(activityFont, "", activityTextPt)
	y := pdf.GetY()
	for _, item := range metadata {
		y = drawMetaRow(pdf, textLeft, labelWidthMM, textLeft+textWidth, y, metadataRowMM, activityTextPt, item.label, item.value)
	}
	pdf.SetXY(textLeft, y+1)

	renderJustifiedSegments(pdf, textLeft, textWidth, narrativeLineMM, activityTextPt, activityNarrative(document, snapshot.DocumentDate, snapshot.FiscalYear, snapshot.ZoneName))
	pdf.Ln(1.5)

	pdf.SetFont(activityFont, "", activityTextPt)
	y = pdf.GetY()
	pdf.Text(textLeft, textBaseline(y, metadataRowMM, activityTextPt), "Dihadiri oleh :")
	pdf.SetXY(marginMM, y+metadataRowMM+1.5)
}

// renderActivityProcurementHeading menulis sub judul pengadaan dengan huruf
// besar-kecil seperti dokumen referensi BA kegiatan (berbeda dari BA lain
// yang memakai huruf kapital seluruhnya).
func renderActivityProcurementHeading(pdf *fpdf.Fpdf, contentWidth float64, fiscalYear int, fontSize float64) {
	lines := [][]textSegment{
		{{text: "Pengadaan Barang Penyediaan dan Pendistribusian Paket Perdana", style: "B"}},
		{{text: "Liquefied Petroleum Gas", style: "BI"}, {text: " (LPG) untuk Mesin Pompa Air bagi Petani", style: "B"}},
		{{text: fmt.Sprintf("Sasaran Tahun Anggaran %d di PT Pertamina Patra Niaga", fiscalYear), style: "B"}},
	}
	lineHeight := fontSize * 0.3528 * 1.37
	y := pdf.GetY()
	for _, line := range lines {
		width := 0.0
		for _, segment := range line {
			pdf.SetFont(activityFont, segment.style, fontSize)
			width += pdf.GetStringWidth(segment.text)
		}
		x := marginMM + (contentWidth-width)/2
		for _, segment := range line {
			pdf.SetFont(activityFont, segment.style, fontSize)
			pdf.Text(x, textBaseline(y, lineHeight, fontSize), segment.text)
			x += pdf.GetStringWidth(segment.text)
		}
		y += lineHeight
	}
	pdf.SetXY(marginMM, y)
}

// activityNarrative menyusun paragraf pembuka sesuai dokumen referensi:
// bagian pembuka huruf biasa, uraian pengadaan sampai nama zona ditebalkan,
// dan "Liquefied Petroleum Gas" dimiringkan. Tahun anggaran dari
// programs.fiscal_year dan nama zona dari program_zones.name.
func activityNarrative(document activityDocument, documentDate string, fiscalYear int, zoneName string) []textSegment {
	date, err := time.Parse("2006-01-02", documentDate)
	if err != nil {
		date = time.Now()
	}
	days := [...]string{"Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"}
	months := [...]string{"", "Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"}
	year, scope, zone := fmt.Sprint(date.Year()), " (Termasuk Pendistribusian Dan Pemasangan)", zoneWithWords(titleCaseWords(zoneName))
	if document.leadFormat {
		year, scope = "Tahun "+year, ""
		if i := strings.LastIndex(zone, " ("); i >= 0 {
			zone = zone[:i] + strings.ToLower(zone[i:])
		}
	}
	audience := ""
	if document.audience != "" {
		audience = " kepada " + document.audience
	}
	return []textSegment{
		{text: fmt.Sprintf("Pada Hari ini, %s, Tanggal %d %s %s, Telah dilakukan %s%s ", days[date.Weekday()], date.Day(), months[date.Month()], year, document.activity, audience), style: ""},
		{text: "Pengadaan Barang Penyediaan dan Pendistribusian Paket Perdana ", style: "B"},
		{text: "Liquefied Petroleum Gas", style: "BI"},
		{text: fmt.Sprintf(" (LPG) untuk Mesin Pompa Air Bagi Petani Sasaran Tahun Anggaran %d di PT Pertamina Patra Niaga%s %s", fiscalYear, scope, zone), style: "B"},
	}
}

// renderJustifiedSegments menulis paragraf rata kiri-kanan yang gaya hurufnya
// berganti per segmen (biasa/tebal/miring). Batas segmen harus jatuh pada
// spasi; baris terakhir rata kiri.
func renderJustifiedSegments(pdf *fpdf.Fpdf, x, width, lineHeight, fontSize float64, segments []textSegment) {
	type styledWord struct {
		text, style string
		width       float64
	}
	var words []styledWord
	for _, segment := range segments {
		pdf.SetFont(activityFont, segment.style, fontSize)
		for _, word := range strings.Fields(segment.text) {
			words = append(words, styledWord{text: word, style: segment.style, width: pdf.GetStringWidth(word)})
		}
	}
	pdf.SetFont(activityFont, "", fontSize)
	space := pdf.GetStringWidth(" ")
	y := pdf.GetY()
	for start := 0; start < len(words); {
		end, lineWidth := start, 0.0
		for end < len(words) {
			add := words[end].width
			if end > start {
				add += space
			}
			if end > start && lineWidth+add > width {
				break
			}
			lineWidth += add
			end++
		}
		gap := space
		if end < len(words) && end-start > 1 {
			gap += (width - lineWidth) / float64(end-start-1)
		}
		cursor := x
		for i := start; i < end; i++ {
			pdf.SetFont(activityFont, words[i].style, fontSize)
			pdf.Text(cursor, textBaseline(y, lineHeight, fontSize), words[i].text)
			cursor += words[i].width + gap
		}
		y += lineHeight
		start = end
	}
	pdf.SetXY(x, y)
}

// textBaseline memusatkan teks setinggi fontSize (pt) secara vertikal dalam
// baris setinggi lineHeight (mm) untuk dipakai pdf.Text.
func textBaseline(top, lineHeight, fontSize float64) float64 {
	capHeight := fontSize * 0.3528 * 0.72
	return top + (lineHeight+capHeight)/2
}

func titleCaseWords(value string) string {
	words := strings.Fields(strings.ToLower(value))
	for i, word := range words {
		runes := []rune(word)
		runes[0] = unicode.ToUpper(runes[0])
		words[i] = string(runes)
	}
	return strings.Join(words, " ")
}

func renderActivityTableHeader(pdf *fpdf.Fpdf) {
	headers := []string{"No.", "Nama", "Pekerjaan", "No. Telepon", "Alamat", "Ttd"}
	x, y := marginMM, pdf.GetY()
	for i, header := range headers {
		drawActivityCell(pdf, x, y, activityColumnWidths[i], activityHeaderRowMM, header, "B", activityTableHeadPt)
		x += activityColumnWidths[i]
	}
	pdf.SetXY(marginMM, y+activityHeaderRowMM)
}

// renderActivityBlankRow menulis nomor urut rata kiri di bagian atas sel,
// dimulai sejajar huruf "N" pada header "No."; sel lain dibiarkan kosong
// untuk tulisan tangan.
func renderActivityBlankRow(pdf *fpdf.Fpdf, number int) {
	x, y := marginMM, pdf.GetY()
	for _, width := range activityColumnWidths {
		pdf.Rect(x, y, width, activityRowMM, "")
		x += width
	}
	pdf.SetFont(activityFont, "B", activityTableHeadPt)
	numberLeft := marginMM + (activityColumnWidths[0]-pdf.GetStringWidth("No."))/2
	pdf.SetFont(activityFont, "", activityTableBodyPt)
	pdf.Text(numberLeft, textBaseline(y+0.4, 4.6, activityTableBodyPt), fmt.Sprintf("%d", number))
	pdf.SetXY(marginMM, y+activityRowMM)
}

var activitySignatureHeaders = []string{"DINAS YANG\nMEMBIDANGI\nPERTANIAN DAERAH", "PELAKSANA\nPEMASANGAN &\nPENDISTRIBUSIAN", "KONSULTAN\nPENGAWAS", "PT PERTAMINA\nPATRA NIAGA"}

// activitySignatureLayout menyimpan lebar kolom serta baris teks header dan
// Nama/NIP yang sudah dibungkus, sehingga tinggi sel mengikuti isinya dengan
// jarak tipis ke garis seperti referensi.
type activitySignatureLayout struct {
	widths  []float64
	headers [][]string
	names   [][]string
	// nipPt adalah ukuran huruf baris NIP (baris terakhir kolom Dinas); sama
	// dengan nama kecuali NIP luar biasa panjang sehingga perlu diperkecil.
	nipPt float64
	// namePt adalah ukuran huruf nama: diperkecil (sampai signatureNameMinPt)
	// bila nama yang dicetak apa adanya, sering huruf kapital, butuh lebih
	// banyak baris daripada versi huruf judulnya.
	namePt float64
	// roles dan marks: pihak per kolom dan tanda tangan digital/stempel yang
	// dicetak di ruang tanda tangannya.
	roles []string
	marks SignatureMarks
}

// withMarks menambahkan tanda tangan digital/stempel pada kolom sesuai urutan pihak.
func (layout activitySignatureLayout) withMarks(roles []string, marks SignatureMarks) activitySignatureLayout {
	layout.roles, layout.marks = roles, marks
	return layout
}

// layoutActivitySignatures menyusun empat kolom tanda tangan sama lebar,
// persis selebar tabel utama. Header 10 pt; Nama/NIP 9,5 pt. Nama panjang
// dibungkus per kata dan baris lanjutannya dimulai dari tepi kiri kolom. NIP
// selalu satu baris: bila tetap tidak muat, hanya baris NIP yang diperkecil.
func layoutActivitySignatures(pdf *fpdf.Fpdf, signatories closingSignatories, headers []string) activitySignatureLayout {
	return layoutSignatures(pdf, activitySignatureTableMM, headers, closingSignatureNames(signatories), signatories.AgricultureOfficeNIP)
}

func closingSignatureNames(signatories closingSignatories) []string {
	return []string{signatoryName(signatories.AgricultureOfficeName), signatoryName(signatories.InstallerName), signatoryName(signatories.SupervisorName), signatoryName(signatories.PertaminaRepName)}
}

// layoutSignatures menyusun kolom tanda tangan sama lebar sepanjang
// tableWidth: satu kolom per header, Nama (dan NIP pada kolom pertama) dalam
// satu sel tanpa garis pemisah. Dipakai Sosialisasi, Training, TKDN,
// Pemeriksaan, DP3, Rekap Harian, dan Closing agar tampilannya seragam.
func layoutSignatures(pdf *fpdf.Fpdf, tableWidth float64, headers, names []string, agricultureNIP string) activitySignatureLayout {
	column := tableWidth / float64(len(headers))
	usable := column - 2*activitySignaturePadXMM
	nip := strings.TrimSpace("NIP : " + strings.TrimSpace(agricultureNIP))
	// Names are printed as typed (signatoryName); long capitalized names are
	// set a little smaller so they keep to two lines and the table keeps its
	// height (an inline TKDN stays on one page).
	// The lines each name took in title case (as printed before) are the
	// limit, so the table is never taller than it was.
	pdf.SetFont(activityFont, "", activitySignatureNamePt)
	limits := make([]int, len(headers))
	for i := range headers {
		limits[i] = len(wrapWords(pdf, strings.TrimSpace("Nama : "+textnorm.DisplayTitle(names[i])), usable))
	}
	namePt := activitySignatureNamePt
	for ; namePt > signatureNameMinPt; namePt -= 0.5 {
		pdf.SetFont(activityFont, "", namePt)
		fits := true
		for i := range headers {
			if len(wrapWords(pdf, strings.TrimSpace("Nama : "+strings.TrimSpace(names[i])), usable)) > limits[i] {
				fits = false
				break
			}
		}
		if fits {
			break
		}
	}
	layout := activitySignatureLayout{nipPt: fitFontSize(pdf, nip, usable, activitySignatureNamePt, 7), namePt: namePt}
	for i := range headers {
		layout.widths = append(layout.widths, column)
		layout.headers = append(layout.headers, splitCellLines(pdf, headers[i], usable))
		pdf.SetFont(activityFont, "", namePt)
		lines := wrapWords(pdf, strings.TrimSpace("Nama : "+strings.TrimSpace(names[i])), usable)
		if i == 0 {
			lines = append(lines, nip)
		}
		layout.names = append(layout.names, lines)
	}
	return layout
}

// signatureNameMinPt is the smallest size a long name is set in.
const signatureNameMinPt = 7.0

// nameSize is the size of the names (the full size for a layout made
// without layoutSignatures).
func (layout activitySignatureLayout) nameSize() float64 {
	if layout.namePt > 0 {
		return layout.namePt
	}
	return activitySignatureNamePt
}

// fitFontSize mengembalikan ukuran terbesar (dari maxPt turun 0,5 pt, minimal
// minPt) agar text muat dalam width.
func fitFontSize(pdf *fpdf.Fpdf, text string, width, maxPt, minPt float64) float64 {
	size := maxPt
	for ; size > minPt; size -= 0.5 {
		pdf.SetFont(activityFont, "", size)
		if pdf.GetStringWidth(text) <= width {
			break
		}
	}
	return size
}

// wrapWords membungkus teks per kata pada lebar tertentu tanpa memotong kata.
func wrapWords(pdf *fpdf.Fpdf, text string, width float64) []string {
	var lines []string
	current := ""
	for _, word := range strings.Fields(text) {
		// Satu "kata" tanpa spasi yang lebih lebar dari sel (nomor kartu, nomor
		// seri) dipecah per karakter agar tidak keluar dari garis sel.
		for _, piece := range splitLongWord(pdf, word, width) {
			candidate := strings.TrimSpace(current + " " + piece)
			if current != "" && pdf.GetStringWidth(candidate) > width {
				lines = append(lines, current)
				current = piece
				continue
			}
			current = candidate
		}
	}
	return append(lines, current)
}

// splitLongWord memotong kata yang lebih lebar dari width menjadi potongan
// yang muat; kata yang muat dikembalikan utuh.
func splitLongWord(pdf *fpdf.Fpdf, word string, width float64) []string {
	if width <= 0 || pdf.GetStringWidth(word) <= width {
		return []string{word}
	}
	var pieces []string
	current := ""
	for _, r := range word {
		candidate := current + string(r)
		if current != "" && pdf.GetStringWidth(candidate) > width {
			pieces = append(pieces, current)
			current = string(r)
			continue
		}
		current = candidate
	}
	return append(pieces, current)
}

// splitCellLines memecah teks header di "\n" lalu membungkusnya per kata bila
// sebuah baris masih lebih lebar dari sel.
func splitCellLines(pdf *fpdf.Fpdf, text string, width float64) []string {
	pdf.SetFont(activityFont, "", activitySignaturePt)
	var lines []string
	for _, part := range strings.Split(text, "\n") {
		lines = append(lines, wrapWords(pdf, part, width)...)
	}
	return lines
}

func activitySignatureLineHeight() float64 {
	return signatureLineHeight(activitySignaturePt)
}

func signatureLineHeight(sizePt float64) float64 {
	return sizePt * 0.3528 * 1.15
}

func tightCellHeight(columns [][]string) float64 {
	return tightCellHeightAt(columns, activitySignatureLineHeight())
}

func tightCellHeightAt(columns [][]string, lineHeight float64) float64 {
	lines := 0
	for _, column := range columns {
		lines = maxInt(lines, len(column))
	}
	return float64(lines)*lineHeight + 2*activitySignaturePadYMM
}

func (layout activitySignatureLayout) height() float64 {
	return tightCellHeight(layout.headers) + activitySignatureSpace + tightCellHeightAt(layout.names, signatureLineHeight(layout.nameSize()))
}

func renderActivitySignatures(pdf *fpdf.Fpdf, layout activitySignatureLayout) {
	tableWidth := 0.0
	for _, width := range layout.widths {
		tableWidth += width
	}
	renderSignaturesAt(pdf, layout, (pageWidthMM-tableWidth)/2)
}

// renderSignaturesAt menggambar tabel tanda tangan mulai dari tepi kiri left
// pada posisi Y saat ini.
func renderSignaturesAt(pdf *fpdf.Fpdf, layout activitySignatureLayout, left float64) {
	nameLine := signatureLineHeight(layout.nameSize())
	headHeight, nameHeight := tightCellHeight(layout.headers), tightCellHeightAt(layout.names, nameLine)
	lineHeight := activitySignatureLineHeight()

	y := pdf.GetY()
	x := left
	pdf.SetFont(activityFont, "", activitySignaturePt)
	for i, width := range layout.widths {
		pdf.Rect(x, y, width, headHeight, "")
		headTop := y + (headHeight-float64(len(layout.headers[i]))*lineHeight)/2
		for j, text := range layout.headers[i] {
			pdf.Text(x+(width-pdf.GetStringWidth(text))/2, textBaseline(headTop+float64(j)*lineHeight, lineHeight, activitySignaturePt), text)
		}
		pdf.Rect(x, y+headHeight, width, activitySignatureSpace, "")
		if i < len(layout.roles) {
			drawSignatoryMark(pdf, layout.roles[i], layout.marks[layout.roles[i]], x, y+headHeight, width, activitySignatureSpace)
		}
		nameTop := y + headHeight + activitySignatureSpace
		pdf.Rect(x, nameTop, width, nameHeight, "")
		for j, text := range layout.names[i] {
			size := layout.nameSize()
			if i == 0 && j == len(layout.names[i])-1 {
				size = layout.nipPt
			}
			pdf.SetFont(activityFont, "", size)
			pdf.Text(x+activitySignaturePadXMM, textBaseline(nameTop+activitySignaturePadYMM+float64(j)*nameLine, nameLine, size), text)
		}
		pdf.SetFont(activityFont, "", activitySignaturePt)
		x += width
	}
	pdf.SetXY(left, y+headHeight+activitySignatureSpace+nameHeight)
}

// drawActivityCell menggambar sel bergaris dengan teks satu baris terpusat
// horizontal dan vertikal pada ukuran huruf yang ditentukan.
func drawActivityCell(pdf *fpdf.Fpdf, x, y, w, h float64, text, style string, sizePt float64) {
	pdf.Rect(x, y, w, h, "")
	pdf.SetFont(activityFont, style, sizePt)
	pdf.Text(x+(w-pdf.GetStringWidth(text))/2, textBaseline(y, h, sizePt), text)
}
