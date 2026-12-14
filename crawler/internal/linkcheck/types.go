package linkcheck

import (
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/model"
)

const (
	DefaultAliveTTL    = 7 * 24 * time.Hour
	DefaultUnknownTTL  = 24 * time.Hour
	DefaultConcurrency = 32
)

// Result holds the outcome of probing a single download link.
type Result struct {
	Status      model.LinkCheckStatus
	Reason      string
	CheckedAt   time.Time
	RateLimited bool
	RetryAfter  time.Duration
}

// Options configures link-checking TTLs, concurrency, and run limits.
type Options struct {
	AliveTTL    time.Duration
	UnknownTTL  time.Duration
	RecheckDead bool
	Force       bool
	Concurrency int
	Limit       int
}

// DefaultOptions returns the standard incremental link-check configuration.
func DefaultOptions() Options {
	return Options{
		AliveTTL:    DefaultAliveTTL,
		UnknownTTL:  DefaultUnknownTTL,
		Concurrency: DefaultConcurrency,
	}
}

// Normalized returns a copy of opts with zero durations/concurrency filled with defaults.
func (opts Options) Normalized() Options {
	if opts.AliveTTL <= 0 {
		opts.AliveTTL = DefaultAliveTTL
	}
	if opts.UnknownTTL <= 0 {
		opts.UnknownTTL = DefaultUnknownTTL
	}
	if opts.Concurrency <= 0 {
		opts.Concurrency = DefaultConcurrency
	}
	return opts
}

// ParseCheckedAt parses a stored RFC3339Nano/RFC3339 timestamp string.
func ParseCheckedAt(raw *string) (time.Time, bool) {
	if raw == nil || *raw == "" {
		return time.Time{}, false
	}
	if t, err := time.Parse(time.RFC3339Nano, *raw); err == nil {
		return t.UTC(), true
	}
	if t, err := time.Parse(time.RFC3339, *raw); err == nil {
		return t.UTC(), true
	}
	return time.Time{}, false
}

// ShouldCheck reports whether link should be probed given current time and options.
func ShouldCheck(link model.SharedDownloadLinkEntry, now time.Time, opts Options) bool {
	opts = opts.Normalized()
	if opts.Force {
		return true
	}
	if link.Status == "" {
		return true
	}
	checkedAt, ok := ParseCheckedAt(link.CheckedAt)
	if !ok {
		return true
	}

	switch link.Status {
	case model.LinkStatusDead:
		return opts.RecheckDead
	case model.LinkStatusAlive:
		return now.Sub(checkedAt) >= opts.AliveTTL
	case model.LinkStatusUnknown:
		return now.Sub(checkedAt) >= opts.UnknownTTL
	default:
		return true
	}
}
