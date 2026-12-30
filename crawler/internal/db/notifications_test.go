package db

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/config"
)

func TestFilterTrulyNewReleases(t *testing.T) {
	inserted := []string{
		" [C105] Brand New Album ",
		"[C104] Migrated Album",
		"[C105] brand new album",
		"   ",
		"[M3-54] Another New EP",
	}
	deleted := []string{
		"[C104] migrated album",
		"[C100] Removed Album",
	}

	got := FilterTrulyNewReleases(inserted, deleted)
	want := []string{"[C105] Brand New Album", "[M3-54] Another New EP"}
	if !slices.Equal(got, want) {
		t.Fatalf("FilterTrulyNewReleases() = %#v, want %#v", got, want)
	}
}

func TestFormatCollectionReleaseBody(t *testing.T) {
	tests := []struct {
		name  string
		input []string
		want  string
	}{
		{name: "empty", input: nil, want: "New releases added"},
		{name: "one", input: []string{"Album A"}, want: "New release: Album A"},
		{name: "two", input: []string{"Album A", "Album B"}, want: "2 new releases: Album A, Album B"},
		{name: "four", input: []string{"A", "B", "C", "D"}, want: "4 new releases: A, B +2 more"},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := FormatCollectionReleaseBody(tc.input); got != tc.want {
				t.Fatalf("FormatCollectionReleaseBody(%v) = %q, want %q", tc.input, got, tc.want)
			}
		})
	}
}

func TestBuildCollectionReleaseDedupeKeyOrderIndependent(t *testing.T) {
	now := time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC)
	k1 := BuildCollectionReleaseDedupeKey(42, []string{"Album B", "Album A"}, now)
	k2 := BuildCollectionReleaseDedupeKey(42, []string{" album a ", "ALBUM B"}, now)
	if k1 != k2 {
		t.Fatalf("expected identical dedupe keys, got %q vs %q", k1, k2)
	}
}

func TestDispatchNotificationsRetriesAndSucceeds(t *testing.T) {
	var attempts atomic.Int32
	var gotAuth string

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/internal/notifications/dispatch" {
			t.Errorf("unexpected path: %s", r.URL.Path)
		}
		if r.Method != http.MethodPost {
			t.Errorf("unexpected method: %s", r.Method)
		}
		gotAuth = r.Header.Get("Authorization")
		n := attempts.Add(1)
		if n == 1 {
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte("temporary outage"))
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true,"claimed":2}`))
	}))
	defer srv.Close()

	cfg := config.Config{
		WebBaseURL:                 srv.URL,
		NotificationDispatchSecret: "test-secret",
	}

	if err := DispatchNotifications(context.Background(), cfg, srv.Client()); err != nil {
		t.Fatalf("DispatchNotifications() returned unexpected error: %v", err)
	}
	if attempts.Load() != 2 {
		t.Fatalf("expected 2 attempts, got %d", attempts.Load())
	}
	if gotAuth != "Bearer test-secret" {
		t.Fatalf("unexpected Authorization header: %q", gotAuth)
	}
}

func TestDispatchNotificationsSkipsWhenUnconfigured(t *testing.T) {
	if err := DispatchNotifications(context.Background(), config.Config{}, nil); err != nil {
		t.Fatalf("expected nil when unconfigured, got %v", err)
	}
}

type fakeTimeoutErr struct{}

func (fakeTimeoutErr) Error() string   { return "i/o timeout" }
func (fakeTimeoutErr) Timeout() bool   { return true }
func (fakeTimeoutErr) Temporary() bool { return true }

func TestIsRetryableDispatchError(t *testing.T) {
	cases := []struct {
		name string
		err  error
		want bool
	}{
		{name: "nil", err: nil, want: false},
		{name: "retryable_503", err: retryableDispatchError{status: http.StatusServiceUnavailable, body: "down"}, want: true},
		{name: "retryable_429", err: retryableDispatchError{status: http.StatusTooManyRequests, body: "slow"}, want: true},
		{name: "non_retryable_400", err: fmt.Errorf("%w: HTTP 400", errNonRetryableDispatch), want: false},
		{name: "context_canceled", err: context.Canceled, want: false},
		{name: "context_deadline", err: context.DeadlineExceeded, want: false},
		{name: "url_context_canceled", err: &url.Error{Op: "Post", URL: "https://x", Err: context.Canceled}, want: false},
		{name: "url_context_deadline", err: &url.Error{Op: "Post", URL: "https://x", Err: context.DeadlineExceeded}, want: false},
		{name: "url_bad_scheme", err: &url.Error{Op: "Post", URL: "ftp://x", Err: errors.New(`unsupported protocol scheme "ftp"`)}, want: false},
		{name: "url_redirects", err: &url.Error{Op: "Post", URL: "https://x", Err: errors.New("stopped after 10 redirects")}, want: false},
		{name: "url_timeout", err: &url.Error{Op: "Post", URL: "https://x", Err: fakeTimeoutErr{}}, want: true},
		{name: "url_op_error", err: &url.Error{Op: "Post", URL: "https://x", Err: &net.OpError{Op: "dial", Net: "tcp", Err: errors.New("connection refused")}}, want: true},
		{name: "url_eof", err: &url.Error{Op: "Post", URL: "https://x", Err: io.EOF}, want: true},
		{name: "direct_op_error", err: &net.OpError{Op: "read", Net: "tcp", Err: errors.New("reset by peer")}, want: true},
		{name: "plain_error", err: errors.New("unexpected"), want: false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := isRetryableDispatchError(tc.err); got != tc.want {
				t.Errorf("isRetryableDispatchError(%v) = %v, want %v", tc.err, got, tc.want)
			}
		})
	}
}
