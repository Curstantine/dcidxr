package work

import (
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// NewHTTPClient builds an http.Client with a cloned DefaultTransport tuned for connection reuse.
func NewHTTPClient(timeout time.Duration, maxIdle, maxIdlePerHost int) *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.MaxIdleConns = maxIdle
	transport.MaxIdleConnsPerHost = maxIdlePerHost
	transport.IdleConnTimeout = 90 * time.Second
	transport.ForceAttemptHTTP2 = true
	return &http.Client{
		Timeout:   timeout,
		Transport: transport,
	}
}

// ParseRetryAfterHeader parses a Retry-After header (seconds or HTTP-date).
func ParseRetryAfterHeader(raw string) (time.Duration, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return 0, false
	}
	if sec, err := strconv.ParseFloat(trimmed, 64); err == nil && sec >= 0 {
		return time.Duration(math.Ceil(sec*1000)) * time.Millisecond, true
	}
	if ts, err := http.ParseTime(trimmed); err == nil {
		return time.Until(ts), true
	}
	return 0, false
}
