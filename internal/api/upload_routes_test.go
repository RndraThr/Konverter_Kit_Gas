package api

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"konkit/internal/activities"
	"konkit/internal/auth"
	"konkit/internal/uploads"
)

// slowActivities reports whether the request was cancelled while storing.
type slowActivities struct {
	*fakeActivitiesService
	stored   string
	times    int
	err      error
	ctxError error
}

func (s *slowActivities) Upload(ctx context.Context, _ auth.Principal, input activities.UploadInput, _ auth.ClientMeta, _ auth.RegencyScope) (activities.ActivityMedia, error) {
	s.times++
	b, err := io.ReadAll(input.Data)
	if err != nil {
		return activities.ActivityMedia{}, err
	}
	time.Sleep(300 * time.Millisecond)
	s.stored, s.ctxError = string(b), ctx.Err()
	return activities.ActivityMedia{ID: "m1", DisplayName: input.OriginalFilename, MimeType: "video/mp4"}, s.err
}

func uploadServer(t *testing.T) (*httptest.Server, *slowActivities, func(method, path, body string) (int, string)) {
	t.Helper()
	previous := uploadStall
	uploadStall = 150 * time.Millisecond
	t.Cleanup(func() { uploadStall = previous })
	store, err := uploads.New(t.TempDir(), 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	secret := []byte("01234567890123456789012345678901")
	service := &slowActivities{fakeActivitiesService: &fakeActivitiesService{}}
	server := httptest.NewServer(NewHandler(Dependencies{
		Auth:          &fakeAuthService{principal: auth.Principal{UserID: "u"}, allowedPermissions: map[string]bool{"activities.manage": true}},
		Activities:    service,
		SessionSecret: secret,
		Uploads:       store,
	}))
	t.Cleanup(server.Close)
	return server, service, func(method, path, body string) (int, string) {
		t.Helper()
		req, _ := http.NewRequest(method, server.URL+path, strings.NewReader(body))
		req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: validSessionToken})
		req.Header.Set("X-CSRF-Token", auth.CSRFToken(secret, validSessionToken))
		res, err := server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		b, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(b)
	}
}

func TestUploadInPieces(t *testing.T) {
	_, service, do := uploadServer(t)
	expect := func(status int, text string, method, path, body string) {
		t.Helper()
		if code, got := do(method, path, body); code != status || !strings.Contains(got, text) {
			t.Fatalf("%s %s = %d %s", method, path, code, got)
		}
	}
	const key = "/api/v1/uploads/op-12345678-0"
	expect(200, `"offset":0`, "GET", key, "")
	expect(200, `"offset":4`, "PUT", key+"?offset=0&total=8", "abcd")
	expect(409, "upload_offset", "PUT", key+"?offset=0&total=8", "abcd")
	expect(200, `"offset":4`, "GET", key, "")
	finish := "/api/v1/activities/media?upload=op-12345678-0&filename=v.mp4"
	expect(409, "upload_offset", "POST", finish, `{"source":"camera"}`)
	expect(200, `"offset":8`, "PUT", key+"?offset=4&total=8", "efgh")
	expect(400, "upload_invalid", "POST", finish, `{"unknown":"x"}`)
	// Busy now: the file stays and is stored by the next request.
	service.err = activities.ErrVideoUploadBusy
	expect(429, "video_upload_busy", "POST", finish, `{"source":"camera"}`)
	service.err = nil
	expect(201, `"display_name":"v.mp4"`, "POST", finish, `{"source":"camera"}`)
	expect(201, `"id":"m1"`, "POST", finish, `{"source":"camera"}`)
	if service.stored != "abcdefgh" || service.times != 2 {
		t.Fatalf("stored %q, %d times", service.stored, service.times)
	}
	expect(200, `"done":true`, "GET", key, "")
	expect(400, "upload_invalid", "GET", "/api/v1/uploads/..%2fx", "")
}

func TestMultipartUploadSurvivesSlowStoring(t *testing.T) {
	// Storing takes longer than uploadStall: the deadline must not cancel it.
	_, service, _ := uploadServer(t)
	secret := []byte("01234567890123456789012345678901")
	handler := NewHandler(Dependencies{
		Auth:       &fakeAuthService{principal: auth.Principal{UserID: "u"}, allowedPermissions: map[string]bool{"activities.manage": true}},
		Activities: service, SessionSecret: secret,
	})
	server := httptest.NewServer(handler)
	defer server.Close()
	conn, head := rawUpload(t, server, secret)
	body := multipartBody("data")
	fmt.Fprintf(conn, head, len(body))
	_, _ = io.WriteString(conn, body)
	if code := readStatus(t, conn); code != http.StatusCreated || service.ctxError != nil || service.stored != "data" {
		t.Fatalf("status %d, context %v, stored %q", code, service.ctxError, service.stored)
	}
}

func TestDeadConnectionIsDropped(t *testing.T) {
	server, service, _ := uploadServer(t)
	conn, head := rawUpload(t, server, []byte("01234567890123456789012345678901"))
	body := multipartBody("data")
	fmt.Fprintf(conn, head, len(body)+5000)
	_, _ = io.WriteString(conn, body[:len(body)-20])
	started := time.Now()
	if code := readStatus(t, conn); code != http.StatusRequestTimeout || time.Since(started) > 3*time.Second {
		t.Fatalf("status %d after %s", code, time.Since(started))
	}
	if service.stored != "" {
		t.Fatalf("stored a partial file: %q", service.stored)
	}
}

func multipartBody(content string) string {
	var b strings.Builder
	for _, field := range [][2]string{{"activity_type", "rakor"}, {"source", "camera"}, {"file_size", "4"}} {
		fmt.Fprintf(&b, "--XX\r\nContent-Disposition: form-data; name=%q\r\n\r\n%s\r\n", field[0], field[1])
	}
	fmt.Fprintf(&b, "--XX\r\nContent-Disposition: form-data; name=\"file\"; filename=\"v.mp4\"\r\n\r\n%s\r\n--XX--\r\n", content)
	return b.String()
}

func rawUpload(t *testing.T, server *httptest.Server, secret []byte) (net.Conn, string) {
	t.Helper()
	conn, err := net.Dial("tcp", server.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
	return conn, "POST /api/v1/activities/media HTTP/1.1\r\nHost: x\r\nContent-Type: multipart/form-data; boundary=XX\r\nCookie: " +
		auth.SessionCookieName + "=" + validSessionToken + "\r\nX-CSRF-Token: " + auth.CSRFToken(secret, validSessionToken) + "\r\nContent-Length: %d\r\n\r\n"
}

func readStatus(t *testing.T, conn net.Conn) int {
	t.Helper()
	res, err := http.ReadResponse(bufio.NewReader(conn), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	return res.StatusCode
}
