package linkcheck

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/mega"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
	"github.com/Curstantine/dcidxr/crawler/internal/work"
)

const (
	httpCheckTimeout = 15 * time.Second
	maxBodyProbeSize = 64 * 1024
	browserUserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36"
)

var defunctHosts = map[string]struct{}{
	"zippyshare.com": {},
	"anonfiles.com":  {},
	"bayfiles.com":   {},
}

// CheckerOptions allows injecting custom clients or API endpoints (primarily for testing).
type CheckerOptions struct {
	HTTPClient       *http.Client
	MegaClient       *mega.Client
	PixeldrainAPIURL string
	MediaFireAPIURL  string
	GoFileAPIURL     string
}

// Checker verifies public download links across supported hosts.
type Checker struct {
	http             *http.Client
	mega             *mega.Client
	pixeldrainAPIURL string
	mediafireAPIURL  string
	gofileAPIURL     string

	gofileMu    sync.Mutex
	gofileToken string
}

// NewChecker creates a Checker with production defaults and optional overrides.
func NewChecker(opts CheckerOptions) *Checker {
	httpClient := opts.HTTPClient
	if httpClient == nil {
		httpClient = work.NewHTTPClient(httpCheckTimeout, 128, 32)
	}
	megaClient := opts.MegaClient
	if megaClient == nil {
		megaClient = mega.NewClient()
	}
	pdBase := strings.TrimRight(opts.PixeldrainAPIURL, "/")
	if pdBase == "" {
		pdBase = "https://pixeldrain.com"
	}
	mfBase := strings.TrimRight(opts.MediaFireAPIURL, "/")
	if mfBase == "" {
		mfBase = "https://www.mediafire.com"
	}
	gfBase := strings.TrimRight(opts.GoFileAPIURL, "/")
	if gfBase == "" {
		gfBase = "https://api.gofile.io"
	}
	return &Checker{
		http:             httpClient,
		mega:             megaClient,
		pixeldrainAPIURL: pdBase,
		mediafireAPIURL:  mfBase,
		gofileAPIURL:     gfBase,
	}
}

func isDefunctHost(host string) bool {
	if _, ok := defunctHosts[host]; ok {
		return true
	}
	return strings.HasSuffix(host, ".zippyshare.com")
}

func normalizeHost(rawURL string) (string, *url.URL, error) {
	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return "", nil, err
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return "", nil, fmt.Errorf("unsupported scheme %q", parsed.Scheme)
	}
	host := strings.TrimPrefix(strings.ToLower(parsed.Hostname()), "www.")
	if host == "" {
		return "", nil, errors.New("missing hostname")
	}
	return host, parsed, nil
}

// Check probes rawURL and returns its status, concise reason, and timestamp.
func (c *Checker) Check(ctx context.Context, rawURL string) Result {
	now := time.Now().UTC()
	host, parsed, err := normalizeHost(rawURL)
	if err != nil {
		return Result{
			Status:    model.LinkStatusDead,
			Reason:    fmt.Sprintf("invalid URL: %v", err),
			CheckedAt: now,
		}
	}

	if isDefunctHost(host) {
		return Result{
			Status:    model.LinkStatusDead,
			Reason:    "host shut down",
			CheckedAt: now,
		}
	}

	var res Result
	switch HostFamily(host) {
	case "mega":
		res = c.checkMEGA(ctx, rawURL)
	case "pixeldrain":
		res = c.checkPixeldrain(ctx, rawURL, host, parsed)
	case "mediafire":
		res = c.checkMediaFire(ctx, rawURL, parsed)
	case "gdrive":
		res = c.checkGDrive(ctx, rawURL)
	case "wetransfer":
		res = c.checkWeTransfer(ctx, rawURL)
	case "gofile":
		res = c.checkGoFile(ctx, rawURL, parsed)
	case "sharepoint":
		res = c.checkSharePoint(ctx, rawURL, parsed)
	case "vk":
		res = c.checkVK(ctx, rawURL)
	default:
		res = c.checkGenericHTTP(ctx, rawURL, host)
	}
	res.CheckedAt = now
	return res
}

func (c *Checker) checkMEGA(ctx context.Context, rawURL string) Result {
	err := c.mega.CheckPublicLink(ctx, rawURL)
	if err == nil {
		return Result{Status: model.LinkStatusAlive}
	}
	if errors.Is(err, mega.ErrInvalidURL) ||
		errors.Is(err, mega.ErrBadKey) ||
		errors.Is(err, mega.ErrNodeNotFound) ||
		errors.Is(err, mega.ErrEmptyFolder) {
		return Result{Status: model.LinkStatusDead, Reason: err.Error()}
	}
	if errors.Is(err, mega.ErrHashcash) {
		return Result{Status: model.LinkStatusUnknown, Reason: "MEGA: X-Hashcash challenge", RateLimited: true}
	}
	if apiErr, ok := errors.AsType[*mega.APIError](err); ok {
		switch apiErr.Code {
		case -2, -8, -9, -11, -14, -16:
			// EARGS, EEXPIRED, ENOENT, EACCESS, EKEY, EBLOCKED
			return Result{Status: model.LinkStatusDead, Reason: apiErr.Message}
		case -4, -6, -19:
			// ERATELIMIT, ETOOMANY, ETOOMANYCONNECTIONS
			return Result{Status: model.LinkStatusUnknown, Reason: apiErr.Message, RateLimited: true}
		default:
			return Result{Status: model.LinkStatusUnknown, Reason: apiErr.Message}
		}
	}
	if httpErr, ok := errors.AsType[*mega.HTTPError](err); ok {
		return Result{
			Status:      model.LinkStatusUnknown,
			Reason:      httpErr.Error(),
			RateLimited: httpErr.StatusCode == http.StatusTooManyRequests,
			RetryAfter:  httpErr.RetryAfter,
		}
	}
	return Result{Status: model.LinkStatusUnknown, Reason: err.Error()}
}

func (c *Checker) newRequest(ctx context.Context, method, rawURL string) (*http.Request, error) {
	req, err := http.NewRequestWithContext(ctx, method, rawURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", browserUserAgent)
	req.Header.Set("Accept", "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8")
	req.Header.Set("Accept-Language", "en-US,en;q=0.9")
	return req, nil
}

func parseRateLimitDelay(resp *http.Response) time.Duration {
	if resp == nil {
		return 0
	}
	if d, ok := work.ParseRetryAfterHeader(resp.Header.Get("Retry-After")); ok {
		return max(0, d)
	}
	for _, hdr := range []string{"X-RateLimit-Reset", "RateLimit-Reset"} {
		raw := strings.TrimSpace(resp.Header.Get(hdr))
		if raw == "" {
			continue
		}
		if n, err := strconv.ParseInt(raw, 10, 64); err == nil && n > 0 {
			if n > 1_000_000_000 {
				return max(0, time.Until(time.Unix(n, 0)))
			}
			return time.Duration(n) * time.Second
		}
	}
	return 0
}

func readCappedBodyBytes(resp *http.Response) []byte {
	if resp == nil || resp.Body == nil {
		return nil
	}
	b, _ := io.ReadAll(io.LimitReader(resp.Body, maxBodyProbeSize))
	return b
}

func readCappedBody(resp *http.Response) string {
	return string(readCappedBodyBytes(resp))
}

type htmlCheckOpts struct {
	label             string
	skipBodyIfNonHTML bool
	checkRedirect     func(resp *http.Response) (Result, bool)
	checkBody         func(resp *http.Response, lowerBody string) (Result, bool)
}

func (c *Checker) checkHTMLPage(ctx context.Context, rawURL string, opts htmlCheckOpts) Result {
	req, err := c.newRequest(ctx, http.MethodGet, rawURL)
	if err != nil {
		return Result{Status: model.LinkStatusUnknown, Reason: err.Error()}
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return Result{Status: model.LinkStatusUnknown, Reason: err.Error()}
	}
	defer resp.Body.Close()

	if opts.checkRedirect != nil {
		if res, handled := opts.checkRedirect(resp); handled {
			return res
		}
	}
	if resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusGone {
		return Result{Status: model.LinkStatusDead, Reason: fmt.Sprintf("%s: HTTP %d", opts.label, resp.StatusCode)}
	}
	if resp.StatusCode == http.StatusTooManyRequests {
		return Result{Status: model.LinkStatusUnknown, Reason: fmt.Sprintf("%s: HTTP 429 rate limited", opts.label), RateLimited: true, RetryAfter: parseRateLimitDelay(resp)}
	}
	if opts.skipBodyIfNonHTML && resp.StatusCode >= 200 && resp.StatusCode < 300 && !isHTMLResponse(resp) {
		return Result{Status: model.LinkStatusAlive}
	}

	lowerBody := strings.ToLower(readCappedBody(resp))
	if opts.checkBody != nil {
		if res, handled := opts.checkBody(resp, lowerBody); handled {
			return res
		}
	}
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return Result{Status: model.LinkStatusAlive}
	}
	return Result{Status: model.LinkStatusUnknown, Reason: fmt.Sprintf("%s: HTTP %d", opts.label, resp.StatusCode)}
}

func isCloudflareChallenge(resp *http.Response, lowerBody string) bool {
	if resp != nil && strings.EqualFold(resp.Header.Get("cf-mitigated"), "challenge") {
		return true
	}
	return strings.Contains(lowerBody, "<title>just a moment...</title>") ||
		strings.Contains(lowerBody, "cf_chl_opt") ||
		strings.Contains(lowerBody, "attention required! | cloudflare")
}

func isHTMLResponse(resp *http.Response) bool {
	if resp == nil {
		return false
	}
	ct := strings.ToLower(resp.Header.Get("Content-Type"))
	return ct == "" || strings.Contains(ct, "text/html") || strings.Contains(ct, "application/xhtml")
}

func (c *Checker) checkPixeldrain(ctx context.Context, rawURL, host string, parsed *url.URL) Result {
	parts := strings.Split(strings.Trim(parsed.Path, "/"), "/")
	var apiURL string
	if len(parts) >= 2 && parts[1] != "" {
		switch parts[0] {
		case "u":
			apiURL = c.pixeldrainAPIURL + "/api/file/" + url.PathEscape(parts[1]) + "/info"
		case "l":
			apiURL = c.pixeldrainAPIURL + "/api/list/" + url.PathEscape(parts[1])
		}
	}
	if apiURL == "" {
		return c.checkGenericHTTP(ctx, rawURL, host)
	}

	req, err := c.newRequest(ctx, http.MethodGet, apiURL)
	if err != nil {
		return Result{Status: model.LinkStatusUnknown, Reason: err.Error()}
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return Result{Status: model.LinkStatusUnknown, Reason: err.Error()}
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, maxBodyProbeSize))
		resp.Body.Close()
	}()

	switch {
	case resp.StatusCode >= 200 && resp.StatusCode < 300:
		return Result{Status: model.LinkStatusAlive}
	case resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusGone:
		return Result{Status: model.LinkStatusDead, Reason: fmt.Sprintf("Pixeldrain: HTTP %d", resp.StatusCode)}
	case resp.StatusCode == http.StatusTooManyRequests:
		return Result{Status: model.LinkStatusUnknown, Reason: "Pixeldrain: HTTP 429 rate limited", RateLimited: true, RetryAfter: parseRateLimitDelay(resp)}
	default:
		return Result{Status: model.LinkStatusUnknown, Reason: fmt.Sprintf("Pixeldrain: HTTP %d", resp.StatusCode)}
	}
}

func extractMediaFireKey(parsed *url.URL) (kind, key string) {
	parts := strings.Split(strings.Trim(parsed.Path, "/"), "/")
	if len(parts) >= 2 && parts[1] != "" {
		switch parts[0] {
		case "file", "file_premium", "download", "view":
			k := strings.Split(parts[1], ",")[0]
			if k != "" {
				return "file", k
			}
		case "folder":
			k := strings.Split(parts[1], ",")[0]
			if k != "" {
				return "folder", k
			}
		}
	}
	if parsed.RawQuery != "" && !strings.Contains(parsed.RawQuery, "=") {
		k := strings.Split(strings.TrimSpace(parsed.RawQuery), ",")[0]
		if len(k) >= 8 {
			return "file", k
		}
	}
	return "", ""
}

func (c *Checker) checkMediaFire(ctx context.Context, rawURL string, parsed *url.URL) Result {
	kind, key := extractMediaFireKey(parsed)
	if kind != "" && key != "" {
		paramName := "quick_key"
		endpoint := "/api/1.5/file/get_info.php"
		if kind == "folder" {
			paramName = "folder_key"
			endpoint = "/api/1.5/folder/get_info.php"
		}
		apiURL := fmt.Sprintf("%s%s?%s=%s&response_format=json", c.mediafireAPIURL, endpoint, paramName, url.QueryEscape(key))
		if req, err := c.newRequest(ctx, http.MethodGet, apiURL); err == nil {
			if resp, err := c.http.Do(req); err == nil {
				body := readCappedBodyBytes(resp)
				resp.Body.Close()

				if resp.StatusCode == http.StatusTooManyRequests {
					return Result{Status: model.LinkStatusUnknown, Reason: "MediaFire: HTTP 429 rate limited", RateLimited: true, RetryAfter: parseRateLimitDelay(resp)}
				}
				var mfResp struct {
					Response struct {
						Result  string `json:"result"`
						Error   int    `json:"error"`
						Message string `json:"message"`
					} `json:"response"`
				}
				if json.Unmarshal(body, &mfResp) == nil && mfResp.Response.Result != "" {
					if strings.EqualFold(mfResp.Response.Result, "Success") {
						return Result{Status: model.LinkStatusAlive}
					}
					switch mfResp.Response.Error {
					case 110, 111, 112, 114:
						// 110: Unknown/invalid quickkey, 111: file removed/missing, 112/114: deleted/invalid folder
						reason := mfResp.Response.Message
						if reason == "" {
							reason = fmt.Sprintf("MediaFire error %d", mfResp.Response.Error)
						}
						return Result{Status: model.LinkStatusDead, Reason: "MediaFire: " + reason}
					}
				}
			}
		}
	}

	// Fallback to HTML GET inspection
	return c.checkHTMLPage(ctx, rawURL, htmlCheckOpts{
		label: "MediaFire",
		checkRedirect: func(resp *http.Response) (Result, bool) {
			finalPath := strings.ToLower(resp.Request.URL.Path)
			if strings.Contains(finalPath, "error.php") || resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusGone {
				return Result{Status: model.LinkStatusDead, Reason: "MediaFire: file removed or invalid"}, true
			}
			return Result{}, false
		},
		checkBody: func(resp *http.Response, lowerBody string) (Result, bool) {
			if isCloudflareChallenge(resp, lowerBody) {
				return Result{Status: model.LinkStatusUnknown, Reason: "MediaFire: Cloudflare challenge", RateLimited: true, RetryAfter: parseRateLimitDelay(resp)}, true
			}
			if strings.Contains(lowerBody, "invalid or deleted file") ||
				strings.Contains(lowerBody, "something appears to be missing") ||
				strings.Contains(lowerBody, "this file is currently set to private") {
				return Result{Status: model.LinkStatusDead, Reason: "MediaFire: file deleted or unavailable"}, true
			}
			return Result{}, false
		},
	})
}

func (c *Checker) checkGDrive(ctx context.Context, rawURL string) Result {
	return c.checkHTMLPage(ctx, rawURL, htmlCheckOpts{
		label:             "Google Drive",
		skipBodyIfNonHTML: true,
		checkRedirect: func(resp *http.Response) (Result, bool) {
			finalURL := resp.Request.URL
			finalHost := strings.ToLower(finalURL.Hostname())
			if finalHost == "accounts.google.com" {
				return Result{Status: model.LinkStatusDead, Reason: "Google Drive: private or access required"}, true
			}
			if strings.HasSuffix(finalHost, "google.com") && strings.HasPrefix(strings.ToLower(finalURL.Path), "/sorry") {
				return Result{Status: model.LinkStatusUnknown, Reason: "Google Drive: automated traffic block", RateLimited: true, RetryAfter: parseRateLimitDelay(resp)}, true
			}
			return Result{}, false
		},
		checkBody: func(_ *http.Response, lowerBody string) (Result, bool) {
			if strings.Contains(lowerBody, "sorry, the file you have requested does not exist") ||
				strings.Contains(lowerBody, "file is in the owner's trash") ||
				strings.Contains(lowerBody, "violation of our terms of service") {
				return Result{Status: model.LinkStatusDead, Reason: "Google Drive: file deleted or unavailable"}, true
			}
			return Result{}, false
		},
	})
}

func (c *Checker) checkWeTransfer(ctx context.Context, rawURL string) Result {
	return c.checkHTMLPage(ctx, rawURL, htmlCheckOpts{
		label: "WeTransfer",
		checkBody: func(resp *http.Response, lowerBody string) (Result, bool) {
			if isCloudflareChallenge(resp, lowerBody) {
				return Result{Status: model.LinkStatusUnknown, Reason: "WeTransfer: Cloudflare challenge", RateLimited: true, RetryAfter: parseRateLimitDelay(resp)}, true
			}
			finalHost := strings.TrimPrefix(strings.ToLower(resp.Request.URL.Hostname()), "www.")
			finalPath := strings.ToLower(resp.Request.URL.Path)
			if finalHost == "wetransfer.com" && !strings.Contains(finalPath, "/downloads/") && (finalPath == "" || finalPath == "/" || strings.HasPrefix(finalPath, "/explore")) {
				return Result{Status: model.LinkStatusDead, Reason: "WeTransfer: transfer expired"}, true
			}
			if strings.Contains(lowerBody, "transfer expired") ||
				strings.Contains(lowerBody, "this transfer has expired") ||
				strings.Contains(lowerBody, "transfer wasn't found") ||
				strings.Contains(lowerBody, "no longer available") {
				return Result{Status: model.LinkStatusDead, Reason: "WeTransfer: transfer expired"}, true
			}
			return Result{}, false
		},
	})
}

func (c *Checker) ensureGoFileToken(ctx context.Context, staleToken string) (string, bool, time.Duration, error) {
	c.gofileMu.Lock()
	defer c.gofileMu.Unlock()

	if c.gofileToken != "" && c.gofileToken != staleToken {
		return c.gofileToken, false, 0, nil
	}
	req, err := c.newRequest(ctx, http.MethodPost, c.gofileAPIURL+"/accounts")
	if err != nil {
		return "", false, 0, err
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return "", false, 0, err
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusTooManyRequests {
		return "", true, parseRateLimitDelay(resp), errors.New("GoFile: HTTP 429 on guest account creation")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", false, 0, fmt.Errorf("GoFile: account HTTP %d", resp.StatusCode)
	}

	var accResp struct {
		Status string `json:"status"`
		Data   struct {
			Token string `json:"token"`
		} `json:"data"`
	}
	body := readCappedBodyBytes(resp)
	if err := json.Unmarshal(body, &accResp); err != nil {
		return "", false, 0, err
	}
	if accResp.Status != "ok" || accResp.Data.Token == "" {
		return "", false, 0, fmt.Errorf("GoFile: account error (%s)", accResp.Status)
	}
	c.gofileToken = accResp.Data.Token
	return c.gofileToken, false, 0, nil
}

func (c *Checker) checkGoFile(ctx context.Context, rawURL string, parsed *url.URL) Result {
	parts := strings.Split(strings.Trim(parsed.Path, "/"), "/")
	if len(parts) < 2 || parts[0] != "d" || parts[1] == "" {
		return c.checkGenericHTTP(ctx, rawURL, "gofile.io")
	}
	contentID := parts[1]
	contentURL := c.gofileAPIURL + "/contents/" + url.PathEscape(contentID) + "?wt=4fd6sg89d7s6"

	token, rateLimited, retryAfter, err := c.ensureGoFileToken(ctx, "")
	if err != nil {
		return Result{Status: model.LinkStatusUnknown, Reason: err.Error(), RateLimited: rateLimited, RetryAfter: retryAfter}
	}

	req, err := c.newRequest(ctx, http.MethodGet, contentURL)
	if err != nil {
		return Result{Status: model.LinkStatusUnknown, Reason: err.Error()}
	}
	req.Header.Set("Authorization", "Bearer "+token)

	resp, err := c.http.Do(req)
	if err != nil {
		return Result{Status: model.LinkStatusUnknown, Reason: err.Error()}
	}
	body := readCappedBodyBytes(resp)
	resp.Body.Close()

	if resp.StatusCode == http.StatusTooManyRequests {
		return Result{Status: model.LinkStatusUnknown, Reason: "GoFile: HTTP 429 rate limited", RateLimited: true, RetryAfter: parseRateLimitDelay(resp)}
	}
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		// Refresh token once per stale token across concurrent workers.
		refreshed, rl, ra, err := c.ensureGoFileToken(ctx, token)
		if err != nil {
			return Result{Status: model.LinkStatusUnknown, Reason: err.Error(), RateLimited: rl, RetryAfter: ra}
		}
		if refreshed != "" {
			retryReq, err := c.newRequest(ctx, http.MethodGet, contentURL)
			if err != nil {
				return Result{Status: model.LinkStatusUnknown, Reason: err.Error()}
			}
			retryReq.Header.Set("Authorization", "Bearer "+refreshed)
			retryResp, err := c.http.Do(retryReq)
			if err != nil {
				return Result{Status: model.LinkStatusUnknown, Reason: err.Error()}
			}
			body = readCappedBodyBytes(retryResp)
			resp = retryResp
			retryResp.Body.Close()
			if resp.StatusCode == http.StatusTooManyRequests {
				return Result{Status: model.LinkStatusUnknown, Reason: "GoFile: HTTP 429 rate limited", RateLimited: true, RetryAfter: parseRateLimitDelay(resp)}
			}
		}
	}

	var gfResp struct {
		Status string `json:"status"`
	}
	if json.Unmarshal(body, &gfResp) == nil && gfResp.Status != "" {
		switch gfResp.Status {
		case "ok":
			return Result{Status: model.LinkStatusAlive}
		case "error-notFound", "error-notPublic":
			return Result{Status: model.LinkStatusDead, Reason: "GoFile: " + gfResp.Status}
		case "error-rateLimit":
			return Result{Status: model.LinkStatusUnknown, Reason: "GoFile: rate limited", RateLimited: true, RetryAfter: parseRateLimitDelay(resp)}
		default:
			return Result{Status: model.LinkStatusUnknown, Reason: "GoFile: " + gfResp.Status}
		}
	}

	if resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusGone {
		return Result{Status: model.LinkStatusDead, Reason: fmt.Sprintf("GoFile: HTTP %d", resp.StatusCode)}
	}
	return Result{Status: model.LinkStatusUnknown, Reason: fmt.Sprintf("GoFile: HTTP %d", resp.StatusCode)}
}

func isAnonymousSharePointURL(parsed *url.URL) bool {
	if strings.TrimPrefix(strings.ToLower(parsed.Hostname()), "www.") == "1drv.ms" {
		return true
	}
	p := strings.ToLower(parsed.Path)
	return strings.Contains(p, "/:f:/g/") ||
		strings.Contains(p, "/:u:/g/") ||
		strings.Contains(p, "/:x:/g/") ||
		strings.Contains(p, "/:b:/g/") ||
		strings.Contains(p, "/:w:/g/") ||
		strings.Contains(p, "/:p:/g/")
}

func (c *Checker) checkSharePoint(ctx context.Context, rawURL string, parsed *url.URL) Result {
	return c.checkHTMLPage(ctx, rawURL, htmlCheckOpts{
		label:             "SharePoint",
		skipBodyIfNonHTML: true,
		checkRedirect: func(resp *http.Response) (Result, bool) {
			if resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusGone || resp.StatusCode == http.StatusTooManyRequests {
				return Result{}, false
			}
			finalHost := strings.ToLower(resp.Request.URL.Hostname())
			if isAnonymousSharePointURL(parsed) && (finalHost == "login.microsoftonline.com" || finalHost == "login.live.com") {
				return Result{Status: model.LinkStatusDead, Reason: "SharePoint: link expired or login required"}, true
			}
			return Result{}, false
		},
		checkBody: func(_ *http.Response, lowerBody string) (Result, bool) {
			if strings.Contains(lowerBody, "item might not exist") ||
				strings.Contains(lowerBody, "itemnotfound") ||
				strings.Contains(lowerBody, "link has been removed") ||
				strings.Contains(lowerBody, "file was deleted") ||
				strings.Contains(lowerBody, "link isn't available anymore") ||
				strings.Contains(lowerBody, "no longer available") {
				return Result{Status: model.LinkStatusDead, Reason: "SharePoint: item missing or link removed"}, true
			}
			return Result{}, false
		},
	})
}

func (c *Checker) checkVK(ctx context.Context, rawURL string) Result {
	return c.checkHTMLPage(ctx, rawURL, htmlCheckOpts{
		label:             "VK",
		skipBodyIfNonHTML: true,
		checkBody: func(resp *http.Response, lowerBody string) (Result, bool) {
			if strings.Contains(lowerBody, "captcha") {
				return Result{Status: model.LinkStatusUnknown, Reason: "VK: captcha challenge", RateLimited: true, RetryAfter: parseRateLimitDelay(resp)}, true
			}
			if strings.Contains(lowerBody, "removed from public access") ||
				strings.Contains(lowerBody, "document has been deleted") ||
				strings.Contains(lowerBody, "документ был удалён") ||
				strings.Contains(lowerBody, "документ удален") ||
				strings.Contains(lowerBody, "доступ к документу ограничен") {
				return Result{Status: model.LinkStatusDead, Reason: "VK: document removed"}, true
			}
			return Result{}, false
		},
	})
}

func isSoft404HTMLHost(host string) bool {
	return host == "dropbox.com" || strings.HasSuffix(host, ".gigafile.nu")
}

func (c *Checker) checkGenericHTTP(ctx context.Context, rawURL, host string) Result {
	method := http.MethodHead
	if isSoft404HTMLHost(host) {
		method = http.MethodGet
	}
	req, err := c.newRequest(ctx, method, rawURL)
	if err != nil {
		return Result{Status: model.LinkStatusUnknown, Reason: err.Error()}
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return Result{Status: model.LinkStatusUnknown, Reason: err.Error()}
	}

	if method == http.MethodHead && (resp.StatusCode == http.StatusMethodNotAllowed ||
		resp.StatusCode == http.StatusNotImplemented ||
		resp.StatusCode == http.StatusForbidden) {
		resp.Body.Close()
		getReq, err := c.newRequest(ctx, http.MethodGet, rawURL)
		if err != nil {
			return Result{Status: model.LinkStatusUnknown, Reason: err.Error()}
		}
		getReq.Header.Set("Range", "bytes=0-0")
		getResp, err := c.http.Do(getReq)
		if err != nil {
			return Result{Status: model.LinkStatusUnknown, Reason: err.Error()}
		}
		resp = getResp
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusNotFound ||
		resp.StatusCode == http.StatusGone ||
		resp.StatusCode == http.StatusUnavailableForLegalReasons {
		return Result{Status: model.LinkStatusDead, Reason: fmt.Sprintf("HTTP %d", resp.StatusCode)}
	}
	if resp.StatusCode == http.StatusTooManyRequests {
		return Result{Status: model.LinkStatusUnknown, Reason: "HTTP 429 rate limited", RateLimited: true, RetryAfter: parseRateLimitDelay(resp)}
	}

	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		if resp.Request.Method == http.MethodGet && isHTMLResponse(resp) {
			lowerBody := strings.ToLower(readCappedBody(resp))
			if isCloudflareChallenge(resp, lowerBody) {
				return Result{Status: model.LinkStatusUnknown, Reason: "Cloudflare challenge", RateLimited: true, RetryAfter: parseRateLimitDelay(resp)}
			}
			if strings.Contains(lowerBody, "that file isn't here anymore") ||
				strings.Contains(lowerBody, "that file isn’t here anymore") ||
				strings.Contains(lowerBody, "this link was deleted") ||
				strings.Contains(lowerBody, "ファイルの保持期限が切れました") {
				return Result{Status: model.LinkStatusDead, Reason: "host reported missing or expired file"}
			}
		}
		return Result{Status: model.LinkStatusAlive}
	}

	if resp.Request.Method == http.MethodGet && isHTMLResponse(resp) {
		lowerBody := strings.ToLower(readCappedBody(resp))
		if isCloudflareChallenge(resp, lowerBody) {
			return Result{Status: model.LinkStatusUnknown, Reason: "Cloudflare challenge", RateLimited: true, RetryAfter: parseRateLimitDelay(resp)}
		}
	}

	return Result{Status: model.LinkStatusUnknown, Reason: fmt.Sprintf("HTTP %d", resp.StatusCode)}
}
