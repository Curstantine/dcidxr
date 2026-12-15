package linkcheck

import (
	"context"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/work"
	"golang.org/x/time/rate"
)

const (
	circuitBreakerThreshold  = 5
	minHostRPS               = rate.Limit(0.25)
	maxRetryAfterWait        = 60 * time.Second
	recoverySuccessThreshold = 20
)

// ErrHostCircuitOpen indicates a host family tripped its consecutive rate-limit breaker.
var ErrHostCircuitOpen = errors.New("linkcheck: host circuit breaker open")

type hostLimitConfig struct {
	concurrency int
	rps         rate.Limit
	burst       int
}

var familyLimits = map[string]hostLimitConfig{
	"mega":       {concurrency: 8, rps: 8, burst: 8},
	"pixeldrain": {concurrency: 16, rps: 15, burst: 16},
	"mediafire":  {concurrency: 6, rps: 4, burst: 6},
	"gdrive":     {concurrency: 6, rps: 4, burst: 6},
	"sharepoint": {concurrency: 6, rps: 4, burst: 6},
	"wetransfer": {concurrency: 6, rps: 4, burst: 6},
	"gofile":     {concurrency: 4, rps: 3, burst: 4},
	"vk":         {concurrency: 4, rps: 3, burst: 4},
}

var defaultHostLimit = hostLimitConfig{
	concurrency: 4,
	rps:         3,
	burst:       4,
}

// HostFamily maps a hostname to a shared rate-limit family key.
func HostFamily(host string) string {
	h := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(host)), "www.")
	switch {
	case h == "mega.nz" || h == "mega.co.nz":
		return "mega"
	case h == "pixeldrain.com" || h == "pixeldrain.net" || h == "pixeldra.in":
		return "pixeldrain"
	case h == "mediafire.com":
		return "mediafire"
	case h == "drive.google.com" || h == "drive.usercontent.google.com" || h == "docs.google.com":
		return "gdrive"
	case h == "1drv.ms" || strings.HasSuffix(h, ".sharepoint.com") || h == "sharepoint.com":
		return "sharepoint"
	case h == "we.tl" || h == "wetransfer.com" || strings.HasSuffix(h, ".wetransfer.com"):
		return "wetransfer"
	case h == "gofile.io" || strings.HasSuffix(h, ".gofile.io"):
		return "gofile"
	case h == "vk.com" || h == "vk.ru":
		return "vk"
	case h == "":
		return "unknown"
	default:
		return h
	}
}

type hostBucket struct {
	sem               chan struct{}
	limiter           *rate.Limiter
	baseRPS           rate.Limit
	currentRPS        rate.Limit
	mu                sync.Mutex
	cooldownUntil     time.Time
	consecutiveLimits int
	consecutiveOK     int
	tripped           bool
}

// HostLimiter enforces per-host-family concurrency caps, token-bucket pacing,
// and a consecutive rate-limit circuit breaker.
type HostLimiter struct {
	mu        sync.Mutex
	buckets   map[string]*hostBucket
	threshold int
	overrides map[string]hostLimitConfig
}

// NewHostLimiter constructs a HostLimiter with default per-host-family limits.
func NewHostLimiter() *HostLimiter {
	return &HostLimiter{
		buckets:   make(map[string]*hostBucket),
		threshold: circuitBreakerThreshold,
	}
}

func (l *HostLimiter) bucketFor(family string) *hostBucket {
	l.mu.Lock()
	defer l.mu.Unlock()

	if b, ok := l.buckets[family]; ok {
		return b
	}
	cfg := defaultHostLimit
	if ov, ok := l.overrides[family]; ok {
		cfg = ov
	} else if def, ok := familyLimits[family]; ok {
		cfg = def
	}
	if cfg.concurrency <= 0 {
		cfg.concurrency = 1
	}
	if cfg.burst <= 0 {
		cfg.burst = 1
	}
	b := &hostBucket{
		sem:        make(chan struct{}, cfg.concurrency),
		limiter:    rate.NewLimiter(cfg.rps, cfg.burst),
		baseRPS:    cfg.rps,
		currentRPS: cfg.rps,
	}
	l.buckets[family] = b
	return b
}

// IsOpen reports whether the circuit breaker for host's family has tripped.
func (l *HostLimiter) IsOpen(host string) bool {
	b := l.bucketFor(HostFamily(host))
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.tripped
}

// Acquire waits for any active host cooldown, the host concurrency slot, and a rate-limit token.
// It returns ErrHostCircuitOpen if the host family's circuit breaker is open.
func (l *HostLimiter) Acquire(ctx context.Context, host string) (release func(), family string, err error) {
	family = HostFamily(host)
	b := l.bucketFor(family)

	for {
		b.mu.Lock()
		tripped := b.tripped
		cooldownUntil := b.cooldownUntil
		b.mu.Unlock()
		if tripped {
			return nil, family, ErrHostCircuitOpen
		}

		if wait := time.Until(cooldownUntil); wait > 0 {
			if err := work.Sleep(ctx, wait); err != nil {
				return nil, family, err
			}
			continue
		}

		select {
		case b.sem <- struct{}{}:
		case <-ctx.Done():
			return nil, family, ctx.Err()
		}

		if err := b.limiter.Wait(ctx); err != nil {
			<-b.sem
			return nil, family, err
		}

		b.mu.Lock()
		tripped = b.tripped
		cooldownUntil = b.cooldownUntil
		b.mu.Unlock()
		if tripped {
			<-b.sem
			return nil, family, ErrHostCircuitOpen
		}
		if time.Until(cooldownUntil) > 0 {
			<-b.sem
			continue
		}

		var once sync.Once
		return func() {
			once.Do(func() { <-b.sem })
		}, family, nil
	}
}

// RecordOutcome updates the shared cooldown, adaptive RPS, and circuit breaker for family.
// It returns any newly applied cooldown duration and true if this call tripped the breaker.
func (l *HostLimiter) RecordOutcome(family string, rateLimited bool, retryAfter time.Duration) (cooldown time.Duration, tripped bool) {
	b := l.bucketFor(family)
	b.mu.Lock()
	defer b.mu.Unlock()

	if !rateLimited {
		b.consecutiveLimits = 0
		b.consecutiveOK++
		if b.consecutiveOK >= recoverySuccessThreshold && b.currentRPS < b.baseRPS {
			nextRPS := min(b.baseRPS, b.currentRPS*1.5)
			b.currentRPS = nextRPS
			b.limiter.SetLimit(nextRPS)
			b.consecutiveOK = 0
		}
		return 0, false
	}

	b.consecutiveOK = 0
	b.consecutiveLimits++

	nextRPS := max(minHostRPS, b.currentRPS/2)
	if nextRPS != b.currentRPS {
		b.currentRPS = nextRPS
		b.limiter.SetLimit(nextRPS)
	}

	if retryAfter > maxRetryAfterWait {
		b.tripped = true
		return retryAfter, true
	}

	delay := retryAfter
	if delay > 0 {
		delay = max(time.Second, delay)
	} else {
		delay = min(30*time.Second, (2*time.Second)<<min(b.consecutiveLimits-1, 4))
	}

	until := time.Now().Add(delay)
	if until.After(b.cooldownUntil) {
		b.cooldownUntil = until
	}

	if !b.tripped && b.consecutiveLimits >= l.threshold {
		b.tripped = true
		return delay, true
	}
	return delay, false
}
