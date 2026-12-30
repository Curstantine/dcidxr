package linkcheck

import (
	"crypto/aes"
	"crypto/cipher"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/mega"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
)

func TestShouldCheck(t *testing.T) {
	now := time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC)
	opts := DefaultOptions()

	recent := now.Add(-2 * time.Hour).Format(time.RFC3339)
	stale2Days := now.Add(-48 * time.Hour).Format(time.RFC3339)
	stale10Days := now.Add(-10 * 24 * time.Hour).Format(time.RFC3339)
	badTS := "not-a-timestamp"

	cases := []struct {
		name string
		link model.SharedDownloadLinkEntry
		opts Options
		want bool
	}{
		{"unchecked", model.SharedDownloadLinkEntry{URL: "https://a"}, opts, true},
		{"missing timestamp", model.SharedDownloadLinkEntry{Status: model.LinkStatusAlive}, opts, true},
		{"bad timestamp", model.SharedDownloadLinkEntry{Status: model.LinkStatusAlive, CheckedAt: &badTS}, opts, true},
		{"recent alive skipped", model.SharedDownloadLinkEntry{Status: model.LinkStatusAlive, CheckedAt: &recent}, opts, false},
		{"2d alive skipped", model.SharedDownloadLinkEntry{Status: model.LinkStatusAlive, CheckedAt: &stale2Days}, opts, false},
		{"10d alive due", model.SharedDownloadLinkEntry{Status: model.LinkStatusAlive, CheckedAt: &stale10Days}, opts, true},
		{"recent unknown skipped", model.SharedDownloadLinkEntry{Status: model.LinkStatusUnknown, CheckedAt: &recent}, opts, false},
		{"2d unknown due", model.SharedDownloadLinkEntry{Status: model.LinkStatusUnknown, CheckedAt: &stale2Days}, opts, true},
		{"dead skipped by default", model.SharedDownloadLinkEntry{Status: model.LinkStatusDead, CheckedAt: &stale10Days}, opts, false},
		{"dead rechecked with flag", model.SharedDownloadLinkEntry{Status: model.LinkStatusDead, CheckedAt: &recent}, Options{RecheckDead: true}, true},
		{"force overrides alive TTL", model.SharedDownloadLinkEntry{Status: model.LinkStatusAlive, CheckedAt: &recent}, Options{Force: true}, true},
		{"force overrides dead", model.SharedDownloadLinkEntry{Status: model.LinkStatusDead, CheckedAt: &recent}, Options{Force: true}, true},
	}

	for _, tc := range cases {
		if got := ShouldCheck(tc.link, now, tc.opts); got != tc.want {
			t.Errorf("%s: ShouldCheck = %v, want %v", tc.name, got, tc.want)
		}
	}
}

func TestCheckerDefunctAndInvalid(t *testing.T) {
	c := NewChecker(CheckerOptions{})

	for _, u := range []string{
		"https://www12.zippyshare.com/v/abc/file.html",
		"https://anonfiles.com/xyz",
		"https://bayfiles.com/123",
		"not-a-valid-url",
	} {
		res := c.Check(t.Context(), u)
		if res.Status != model.LinkStatusDead {
			t.Errorf("Check(%q) = %s (%s), want dead", u, res.Status, res.Reason)
		}
	}
}

func TestCheckerMEGA(t *testing.T) {
	key := []byte("0123456789abcdef")
	keyB64 := base64.RawURLEncoding.EncodeToString(key)
	plain := make([]byte, 32)
	copy(plain, `MEGA{"n":"Album.zip"}`)
	block, _ := aes.NewCipher(key)
	enc := make([]byte, len(plain))
	cipher.NewCBCEncrypter(block, make([]byte, aes.BlockSize)).CryptBlocks(enc, plain)
	at := base64.RawURLEncoding.EncodeToString(enc)

	folderNodeKey := []byte("nodekey123456789")
	encFolderNodeKey := make([]byte, len(folderNodeKey))
	block.Encrypt(encFolderNodeKey, folderNodeKey)
	folderBlock, _ := aes.NewCipher(folderNodeKey)
	rootPlain := make([]byte, 32)
	copy(rootPlain, `MEGA{"n":"Album Folder"}`)
	rootATBytes := make([]byte, len(rootPlain))
	cipher.NewCBCEncrypter(folderBlock, make([]byte, aes.BlockSize)).CryptBlocks(rootATBytes, rootPlain)
	rootAT := base64.RawURLEncoding.EncodeToString(rootATBytes)
	encNodeKeyB64 := base64.RawURLEncoding.EncodeToString(encFolderNodeKey)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var reqs []map[string]any
		_ = json.NewDecoder(r.Body).Decode(&reqs)
		if reqs[0]["a"] == "f" {
			switch r.URL.Query().Get("n") {
			case "emptyDir":
				_ = json.NewEncoder(w).Encode([]any{map[string]any{
					"f": []map[string]any{
						{"h": "rootH", "p": "", "t": 1, "a": rootAT, "k": "rootH:" + encNodeKeyB64},
					},
				}})
			case "filledDir":
				_ = json.NewEncoder(w).Encode([]any{map[string]any{
					"f": []map[string]any{
						{"h": "rootH", "p": "", "t": 1, "a": rootAT, "k": "rootH:" + encNodeKeyB64},
						{"h": "file1", "p": "rootH", "t": 0, "s": 123, "a": "ignored", "k": ""},
					},
				}})
			}
			return
		}
		switch reqs[0]["p"] {
		case "alive1":
			_ = json.NewEncoder(w).Encode([]any{map[string]any{"s": 100, "at": at}})
		case "dead1":
			_ = json.NewEncoder(w).Encode([]any{-9})
		case "rate1":
			_ = json.NewEncoder(w).Encode([]any{-4})
		case "hash1":
			w.Header().Set("X-Hashcash", "1:1:abc")
			w.WriteHeader(http.StatusPaymentRequired)
		}
	}))
	defer srv.Close()

	c := NewChecker(CheckerOptions{
		MegaClient: mega.NewClientWithGateway(srv.Client(), srv.URL),
	})

	if r := c.Check(t.Context(), "https://mega.nz/file/alive1#"+keyB64); r.Status != model.LinkStatusAlive {
		t.Errorf("alive MEGA = %+v", r)
	}
	if r := c.Check(t.Context(), "https://mega.nz/file/dead1#"+keyB64); r.Status != model.LinkStatusDead {
		t.Errorf("dead MEGA = %+v", r)
	}
	if r := c.Check(t.Context(), "https://mega.nz/folder/emptyDir#"+keyB64); r.Status != model.LinkStatusDead || !strings.Contains(r.Reason, "no files") {
		t.Errorf("empty folder MEGA = %+v, want dead with no files reason", r)
	}
	if r := c.Check(t.Context(), "https://mega.nz/folder/filledDir#"+keyB64); r.Status != model.LinkStatusAlive {
		t.Errorf("filled folder MEGA = %+v, want alive", r)
	}
	if r := c.Check(t.Context(), "https://mega.nz/file/rate1#"+keyB64); r.Status != model.LinkStatusUnknown || !r.RateLimited {
		t.Errorf("ratelimited MEGA = %+v", r)
	}
	if r := c.Check(t.Context(), "https://mega.nz/file/hash1#"+keyB64); r.Status != model.LinkStatusUnknown || !r.RateLimited {
		t.Errorf("hashcash MEGA = %+v", r)
	}
}

func TestCheckerPixeldrainMediaFireGoFile(t *testing.T) {
	var gfAccounts atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/api/file/ok123/info":
			w.WriteHeader(http.StatusOK)
		case r.URL.Path == "/api/file/gone123/info":
			w.WriteHeader(http.StatusNotFound)
		case r.URL.Path == "/api/list/rl123":
			w.WriteHeader(http.StatusTooManyRequests)
		case r.URL.Path == "/api/1.5/file/get_info.php":
			switch r.URL.Query().Get("quick_key") {
			case "mfok":
				_, _ = w.Write([]byte(`{"response":{"result":"Success"}}`))
			case "mfdead":
				_, _ = w.Write([]byte(`{"response":{"result":"Error","error":111,"message":"File removed"}}`))
			}
		case r.URL.Path == "/accounts" && r.Method == http.MethodPost:
			gfAccounts.Add(1)
			_, _ = w.Write([]byte(`{"status":"ok","data":{"token":"tok-1"}}`))
		case r.URL.Path == "/contents/gfok":
			if r.Header.Get("Authorization") != "Bearer tok-1" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			_, _ = w.Write([]byte(`{"status":"ok"}`))
		case r.URL.Path == "/contents/gfdead":
			_, _ = w.Write([]byte(`{"status":"error-notFound"}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	c := NewChecker(CheckerOptions{
		HTTPClient:       srv.Client(),
		PixeldrainAPIURL: srv.URL,
		MediaFireAPIURL:  srv.URL,
		GoFileAPIURL:     srv.URL,
	})

	if r := c.Check(t.Context(), "https://pixeldrain.com/u/ok123"); r.Status != model.LinkStatusAlive {
		t.Errorf("pixeldrain alive = %+v", r)
	}
	if r := c.Check(t.Context(), "https://pixeldrain.com/u/gone123"); r.Status != model.LinkStatusDead {
		t.Errorf("pixeldrain dead = %+v", r)
	}
	if r := c.Check(t.Context(), "https://pixeldrain.com/l/rl123"); r.Status != model.LinkStatusUnknown || !r.RateLimited {
		t.Errorf("pixeldrain rate-limited = %+v", r)
	}

	if r := c.Check(t.Context(), "https://www.mediafire.com/file/mfok/album.zip/file"); r.Status != model.LinkStatusAlive {
		t.Errorf("mediafire alive = %+v", r)
	}
	if r := c.Check(t.Context(), "https://www.mediafire.com/file/mfdead/album.zip/file"); r.Status != model.LinkStatusDead {
		t.Errorf("mediafire dead = %+v", r)
	}

	if r := c.Check(t.Context(), "https://gofile.io/d/gfok"); r.Status != model.LinkStatusAlive {
		t.Errorf("gofile alive = %+v", r)
	}
	if r := c.Check(t.Context(), "https://gofile.io/d/gfdead"); r.Status != model.LinkStatusDead {
		t.Errorf("gofile dead = %+v", r)
	}
	if gfAccounts.Load() != 1 {
		t.Errorf("gofile /accounts calls = %d, want cached 1", gfAccounts.Load())
	}
}

func TestCheckerGoFileConcurrentRefreshDedupe(t *testing.T) {
	var accounts atomic.Int32
	var forceErr atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/accounts":
			if forceErr.Load() {
				w.WriteHeader(http.StatusInternalServerError)
				return
			}
			n := accounts.Add(1)
			if n == 1 {
				_, _ = w.Write([]byte(`{"status":"ok","data":{"token":"stale"}}`))
				return
			}
			_, _ = w.Write([]byte(`{"status":"ok","data":{"token":"fresh"}}`))
		case "/contents/gf":
			if r.Header.Get("Authorization") != "Bearer fresh" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			_, _ = w.Write([]byte(`{"status":"ok"}`))
		case "/contents/gfrl":
			if r.Header.Get("Authorization") != "Bearer fresh" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			w.WriteHeader(http.StatusTooManyRequests)
		}
	}))
	defer srv.Close()

	c := NewChecker(CheckerOptions{HTTPClient: srv.Client(), GoFileAPIURL: srv.URL})
	// Prime stale token.
	tok, _, _, err := c.ensureGoFileToken(t.Context(), "")
	if err != nil || tok != "stale" {
		t.Fatalf("priming failed: tok=%q err=%v", tok, err)
	}

	var wg sync.WaitGroup
	results := make([]Result, 6)
	for i := range results {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			results[idx] = c.Check(t.Context(), "https://gofile.io/d/gf")
		}(i)
	}
	wg.Wait()

	for i, r := range results {
		if r.Status != model.LinkStatusAlive {
			t.Errorf("worker %d = %+v, want alive", i, r)
		}
	}
	if got := accounts.Load(); got != 2 {
		t.Errorf("/accounts calls = %d, want 2 (1 initial + 1 deduped refresh)", got)
	}

	// Retry 429 must be detected.
	c.gofileMu.Lock()
	c.gofileToken = "stale"
	c.gofileMu.Unlock()
	if r := c.Check(t.Context(), "https://gofile.io/d/gfrl"); r.Status != model.LinkStatusUnknown || !r.RateLimited {
		t.Errorf("retry 429 = %+v, want unknown+RateLimited", r)
	}

	// Non-429 refresh error must be propagated.
	forceErr.Store(true)
	c.gofileMu.Lock()
	c.gofileToken = "stale"
	c.gofileMu.Unlock()
	if r := c.Check(t.Context(), "https://gofile.io/d/gf"); r.Status != model.LinkStatusUnknown || !strings.Contains(r.Reason, "account HTTP 500") {
		t.Errorf("refresh 500 = %+v, want account HTTP 500 reason", r)
	}
}

type hostRewriteRoundTripper struct {
	targetBase string
	inner      http.RoundTripper
}

func (rt hostRewriteRoundTripper) RoundTrip(req *http.Request) (*http.Response, error) {
	clone := req.Clone(req.Context())
	target, _ := http.NewRequestWithContext(req.Context(), req.Method, rt.targetBase+req.URL.RequestURI(), nil)
	clone.URL = target.URL
	clone.Host = target.Host
	return rt.inner.RoundTrip(clone)
}

func TestCheckerHostParsersAndGenericHTTP(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/head-405":
			if r.Method == http.MethodHead {
				w.WriteHeader(http.StatusMethodNotAllowed)
				return
			}
			w.Header().Set("Content-Type", "application/zip")
			w.WriteHeader(http.StatusPartialContent)
		case r.URL.Path == "/cf-block":
			w.Header().Set("cf-mitigated", "challenge")
			w.WriteHeader(http.StatusForbidden)
		case r.URL.Path == "/dropbox-soft404":
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte("<html><body>That file isn't here anymore</body></html>"))
		case r.URL.Path == "/wetransfer-expired":
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte("<html><body>This transfer has expired</body></html>"))
		case r.URL.Path == "/downloads/wt-ok":
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte("<html><body>Ready to download</body></html>"))
		case r.URL.Path == "/doc123_456":
			w.Header().Set("Content-Type", "application/octet-stream")
			w.WriteHeader(http.StatusOK)
		case r.URL.Path == "/doc-dead":
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte("<html><body>This document has been removed from public access.</body></html>"))
		case r.URL.Path == "/:f:/g/sp-dead":
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte("<html><body>Sorry, this item might not exist</body></html>"))
		case r.URL.Path == "/:f:/g/sp-ok":
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte("<html><body>Shared Folder Contents</body></html>"))
		case r.URL.Path == "/file/d/gd-dead/view":
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte("<html><body>Sorry, the file you have requested does not exist.</body></html>"))
		case r.URL.Path == "/file/d/gd-ok/view":
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte("<html><body>Google Drive Viewer</body></html>"))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	client := &http.Client{
		Transport: hostRewriteRoundTripper{
			targetBase: srv.URL,
			inner:      srv.Client().Transport,
		},
	}
	c := NewChecker(CheckerOptions{HTTPClient: client})

	if r := c.Check(t.Context(), "https://files.catbox.moe/head-405"); r.Status != model.LinkStatusAlive {
		t.Errorf("head-405 fallback = %+v", r)
	}
	if r := c.Check(t.Context(), "https://example.org/cf-block"); r.Status != model.LinkStatusUnknown || !r.RateLimited {
		t.Errorf("cf-block = %+v", r)
	}
	if r := c.Check(t.Context(), "https://www.dropbox.com/dropbox-soft404"); r.Status != model.LinkStatusDead {
		t.Errorf("dropbox soft 404 = %+v", r)
	}
	if r := c.Check(t.Context(), "https://wetransfer.com/wetransfer-expired"); r.Status != model.LinkStatusDead {
		t.Errorf("wetransfer expired = %+v", r)
	}
	if r := c.Check(t.Context(), "https://wetransfer.com/downloads/wt-ok"); r.Status != model.LinkStatusAlive {
		t.Errorf("wetransfer ok = %+v", r)
	}
	if r := c.Check(t.Context(), "https://vk.com/doc123_456"); r.Status != model.LinkStatusAlive {
		t.Errorf("vk binary ok = %+v", r)
	}
	if r := c.Check(t.Context(), "https://vk.ru/doc-dead"); r.Status != model.LinkStatusDead {
		t.Errorf("vk dead = %+v", r)
	}
	if r := c.Check(t.Context(), "https://thdisc-my.sharepoint.com/:f:/g/sp-dead"); r.Status != model.LinkStatusDead {
		t.Errorf("sharepoint dead = %+v", r)
	}
	if r := c.Check(t.Context(), "https://thdisc-my.sharepoint.com/:f:/g/sp-ok"); r.Status != model.LinkStatusAlive {
		t.Errorf("sharepoint ok = %+v", r)
	}
	if r := c.Check(t.Context(), "https://drive.google.com/file/d/gd-dead/view"); r.Status != model.LinkStatusDead {
		t.Errorf("gdrive dead = %+v", r)
	}
	if r := c.Check(t.Context(), "https://drive.google.com/file/d/gd-ok/view"); r.Status != model.LinkStatusAlive {
		t.Errorf("gdrive ok = %+v", r)
	}
	if r := c.Check(t.Context(), "https://files.catbox.moe/missing-404"); r.Status != model.LinkStatusDead || !strings.Contains(r.Reason, "404") {
		t.Errorf("generic 404 = %+v", r)
	}
}

func TestCheckerRateLimitHeaders(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/file/rl-delta/info":
			w.Header().Set("Retry-After", "12")
			w.WriteHeader(http.StatusTooManyRequests)
		case "/api/file/rl-date/info":
			w.Header().Set("Retry-After", time.Now().UTC().Add(15*time.Second).Format(http.TimeFormat))
			w.WriteHeader(http.StatusTooManyRequests)
		case "/rl-xreset":
			w.Header().Set("X-RateLimit-Reset", "9")
			w.WriteHeader(http.StatusTooManyRequests)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	client := &http.Client{
		Transport: hostRewriteRoundTripper{
			targetBase: srv.URL,
			inner:      srv.Client().Transport,
		},
	}
	c := NewChecker(CheckerOptions{
		HTTPClient:       client,
		PixeldrainAPIURL: srv.URL,
	})

	if r := c.Check(t.Context(), "https://pixeldrain.com/u/rl-delta"); !r.RateLimited || r.RetryAfter != 12*time.Second {
		t.Errorf("Retry-After delta = %+v, want RateLimited=true RetryAfter=12s", r)
	}
	if r := c.Check(t.Context(), "https://pixeldrain.com/u/rl-date"); !r.RateLimited || r.RetryAfter < 10*time.Second || r.RetryAfter > 16*time.Second {
		t.Errorf("Retry-After HTTP-date = %+v, want ~15s", r)
	}
	if r := c.Check(t.Context(), "https://example.org/rl-xreset"); !r.RateLimited || r.RetryAfter != 9*time.Second {
		t.Errorf("X-RateLimit-Reset = %+v, want RateLimited=true RetryAfter=9s", r)
	}
}

func TestExpiredByAgeResult(t *testing.T) {
	now := time.Date(2026, 6, 20, 12, 0, 0, 0, time.UTC)
	olderThan15d := now.Add(-(EphemeralHostMaxAge + time.Second))
	exact15d := now.Add(-EphemeralHostMaxAge)
	within15d := now.Add(-14 * 24 * time.Hour)

	for _, host := range []string{"gofile.io", "www.gofile.io", "store1.gofile.io"} {
		res, ok := ExpiredByAgeResult(host, olderThan15d, now)
		if !ok || res.Status != model.LinkStatusDead || res.Reason != "GoFile: link older than 15 days" {
			t.Errorf("ExpiredByAgeResult(%q, >15d) = (%+v, %v), want dead GoFile", host, res, ok)
		}
	}

	for _, host := range []string{"we.tl", "wetransfer.com", "go.wetransfer.com"} {
		res, ok := ExpiredByAgeResult(host, olderThan15d, now)
		if !ok || res.Status != model.LinkStatusDead || res.Reason != "WeTransfer: link older than 15 days" {
			t.Errorf("ExpiredByAgeResult(%q, >15d) = (%+v, %v), want dead WeTransfer", host, res, ok)
		}
	}

	if res, ok := ExpiredByAgeResult("gofile.io", exact15d, now); ok {
		t.Errorf("exact 15d boundary should not expire, got (%+v, %v)", res, ok)
	}
	if res, ok := ExpiredByAgeResult("wetransfer.com", within15d, now); ok {
		t.Errorf("<15d should not expire, got (%+v, %v)", res, ok)
	}
	if res, ok := ExpiredByAgeResult("gofile.io", time.Time{}, now); ok {
		t.Errorf("zero timestamp should not expire, got (%+v, %v)", res, ok)
	}

	for _, host := range []string{"mega.nz", "pixeldrain.com", "mediafire.com"} {
		if res, ok := ExpiredByAgeResult(host, now.Add(-30*24*time.Hour), now); ok {
			t.Errorf("non-ephemeral host %q should not expire, got (%+v, %v)", host, res, ok)
		}
	}
}
