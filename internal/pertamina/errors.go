package pertamina

import (
	"errors"
	"net/http"
	"strings"

	"google.golang.org/api/googleapi"
)

// FriendlyError turns a feature or Google error into a short Indonesian
// message for the UI and the job history.
func FriendlyError(err error) string {
	if err == nil {
		return ""
	}
	var missing ErrWorkbookTabsMissing
	var apiError *googleapi.Error
	switch {
	case errors.As(err, &missing):
		return "Sheet tidak sesuai format Pertamina, tab berikut tidak ada: " + strings.Join(missing.Missing, ", ")
	case errors.Is(err, ErrGoogleReconnect):
		return "Akses Google kedaluwarsa atau dicabut. Hubungkan ulang akun Google."
	case errors.Is(err, ErrGoogleNotConnected):
		return "Akun Google belum dihubungkan."
	case errors.Is(err, ErrGoogleClientMissing):
		return "Client ID dan Client Secret Google belum diisi."
	case errors.Is(err, ErrSecretUnreadable):
		return "Kredensial Google tersimpan tidak bisa dibuka (SESSION_SECRET berubah). Isi ulang Client Secret lalu hubungkan ulang."
	case errors.Is(err, ErrWorkbookNoRegions):
		return "Master_KabKota di sheet tidak berisi Kab/Kota."
	case errors.Is(err, ErrTargetNotVerified):
		return "Sheet belum diverifikasi. Klik Verifikasi di tab Pengaturan."
	case errors.Is(err, ErrSheetFull):
		return "Sheet sudah penuh sampai baris 1005."
	case errors.Is(err, ErrFolderOutsideRoot):
		return "Folder di luar folder Dokumentasi Pertamina."
	case errors.As(err, &apiError):
		switch apiError.Code {
		case http.StatusForbidden:
			if strings.Contains(strings.ToLower(apiError.Message), "protected") {
				return "Sel yang ditulis dikunci (protected) di sheet Pertamina."
			}
			if strings.Contains(strings.ToLower(apiError.Message), "storage quota") {
				return "Penyimpanan Google Drive akun ini penuh."
			}
			return "Akun Google tidak punya akses edit ke sheet/folder ini. Minta Pertamina membagikan sebagai Editor."
		case http.StatusNotFound:
			return "Sheet atau folder tidak ditemukan, atau belum dibagikan ke akun Google yang terhubung."
		case http.StatusTooManyRequests:
			return "Batas permintaan Google tercapai. Coba lagi beberapa menit lagi."
		}
		return "Google menolak permintaan: " + apiError.Message
	}
	return err.Error()
}
