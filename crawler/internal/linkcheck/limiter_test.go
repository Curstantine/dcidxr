package linkcheck

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestHostFamily(t *testing.T) {
	cases := map[string]string{
		"mega.nz":                      "mega",
		"www.mega.co.nz":               "mega",
		"pixeldrain.com":               "pixeldrain",
		"pixeldra.in":                  "pixeldrain",
		"mediafire.com":                "mediafire",
		"drive.google.com":             "gdrive",
		"docs.google.com":              "gdrive",
		"1drv.ms":                      "sharepoint",
		"thdisc-my.sharepoint.com":     "sharepoint",
		"we.tl":                        "wetransfer",
		"go.wetransfer.com":            "wetransfer",
		"gofile.io":                    "gofile",
		"vk.com":                       "vk",
		"vk.ru":                        "vk",
		"files.catbox.moe":             "files.catbox.moe",
		"nx30248.your-storageshare.de": "nx30248.your-storageshare.de",
	}
	for host, want := range cases {
		if got := HostFamily(host); got != want {
			t.Errorf("HostFamily(%q) = %q, want %q", host, got, want)
		}
	}
}

func TestHostLimiterCircuitBreaker(t *testing.T) {
	lim := &HostLimiter{
		buckets:   make(map[string]*hostBucket),
		threshold: 3,
		overrides: map[string]hostLimitConfig{
			"pixeldrain": {concurrency: 4, rps: 1000, burst: 10},
		},
	}

	release, fam, err := lim.Acquire(t.Context(), "pixeldrain.com")
	if err != nil {
		t.Fatalf("Acquire error: %v", err)
	}
	release()
	if fam != "pixeldrain" {
		t.Fatalf("family = %q, want pixeldrain", fam)
	}

	clearCooldown := func() {
		b := lim.bucketFor("pixeldrain")
		b.mu.Lock()
		b.cooldownUntil = time.Time{}
		b.mu.Unlock()
	}

	// 2 rate limits in separate waves then a reset should not trip.
	if _, tripped := lim.RecordOutcome("pixeldrain", true, 0); tripped {
		t.Fatal("unexpected trip on 1st rate limit")
	}
	clearCooldown()
	if _, tripped := lim.RecordOutcome("pixeldrain", true, 0); tripped {
		t.Fatal("unexpected trip on 2nd rate limit")
	}
	if _, tripped := lim.RecordOutcome("pixeldrain", false, 0); tripped {
		t.Fatal("unexpected trip on reset")
	}
	clearCooldown()

	// 3 consecutive rate-limit waves trips the breaker.
	lim.RecordOutcome("pixeldrain", true, 0)
	clearCooldown()
	lim.RecordOutcome("pixeldrain", true, 0)
	clearCooldown()
	if _, tripped := lim.RecordOutcome("pixeldrain", true, 0); !tripped {
		t.Fatal("expected breaker to trip on 3rd consecutive rate limit")
	}
	if !lim.IsOpen("pixeldrain.com") {
		t.Fatal("expected IsOpen to be true")
	}

	if _, _, err := lim.Acquire(t.Context(), "pixeldrain.com"); !errors.Is(err, ErrHostCircuitOpen) {
		t.Errorf("Acquire after trip err = %v, want ErrHostCircuitOpen", err)
	}

	// Other host families remain unaffected.
	relOther, famOther, err := lim.Acquire(t.Context(), "example.com")
	if err != nil {
		t.Fatalf("Acquire(example.com) unexpected error: %v", err)
	}
	relOther()
	if famOther != "example.com" {
		t.Errorf("famOther = %q, want example.com", famOther)
	}

	// Canceled context while waiting on limiter releases semaphore cleanly.
	cancelCtx, cancel := context.WithTimeout(t.Context(), time.Millisecond)
	defer cancel()
	<-cancelCtx.Done()
	if _, _, err := lim.Acquire(cancelCtx, "example.com"); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("Acquire(canceled) = %v, want DeadlineExceeded", err)
	}
}

func TestHostLimiterSharedCooldownAndAdaptiveRPS(t *testing.T) {
	lim := &HostLimiter{
		buckets:   make(map[string]*hostBucket),
		threshold: 5,
		overrides: map[string]hostLimitConfig{
			"mediafire": {concurrency: 4, rps: 4, burst: 4},
		},
	}

	// Recording a rate limit halves RPS (4 -> 2) and enforces at least 1s cooldown.
	cooldown, tripped := lim.RecordOutcome("mediafire", true, 50*time.Millisecond)
	if tripped {
		t.Fatal("did not expect trip on first rate limit")
	}
	if cooldown != time.Second {
		t.Errorf("cooldown = %v, want 1s minimum", cooldown)
	}
	b := lim.bucketFor("mediafire")
	b.mu.Lock()
	if b.currentRPS != 2 {
		t.Errorf("currentRPS = %v, want 2", b.currentRPS)
	}
	// Shorten cooldown for fast Acquire test.
	b.cooldownUntil = time.Now().Add(40 * time.Millisecond)
	b.mu.Unlock()

	start := time.Now()
	rel, _, err := lim.Acquire(t.Context(), "mediafire.com")
	if err != nil {
		t.Fatalf("Acquire after cooldown error: %v", err)
	}
	rel()
	if elapsed := time.Since(start); elapsed < 30*time.Millisecond {
		t.Errorf("Acquire returned too early (%v), expected cooldown sleep", elapsed)
	}

	// 20 consecutive successes step RPS back up (2 -> 3).
	for range recoverySuccessThreshold {
		lim.RecordOutcome("mediafire", false, 0)
	}
	b.mu.Lock()
	gotRPS := b.currentRPS
	b.mu.Unlock()
	if gotRPS != 3 {
		t.Errorf("currentRPS after recovery = %v, want 3", gotRPS)
	}

	// Long Retry-After (> maxRetryAfterWait) immediately trips the breaker on first call only.
	if _, tripped = lim.RecordOutcome("mediafire", true, 2*time.Minute); !tripped || !lim.IsOpen("mediafire.com") {
		t.Fatal("expected immediate circuit breaker trip for long Retry-After")
	}
	if _, tripped = lim.RecordOutcome("mediafire", true, 2*time.Minute); tripped {
		t.Fatal("expected tripped=false when breaker was already open")
	}
}

func TestHostLimiterCoalescesConcurrent429WaveAndIsOpenNonMutating(t *testing.T) {
	lim := &HostLimiter{
		buckets:   make(map[string]*hostBucket),
		threshold: 3,
		overrides: map[string]hostLimitConfig{
			"gofile": {concurrency: 4, rps: 8, burst: 4},
		},
	}

	if lim.IsOpen("never-seen.example") {
		t.Fatal("expected IsOpen false for unseen host")
	}
	lim.mu.RLock()
	_, exists := lim.buckets["never-seen.example"]
	lim.mu.RUnlock()
	if exists {
		t.Fatal("expected IsOpen not to insert bucket for unseen host")
	}

	// Simulate 5 concurrent 429 responses within the same cooldown wave.
	for i := range 5 {
		_, tripped := lim.RecordOutcome("gofile", true, 0)
		if tripped {
			t.Fatalf("wave 429 #%d unexpectedly tripped breaker", i+1)
		}
	}
	b := lim.bucketFor("gofile")
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.consecutiveLimits != 1 {
		t.Errorf("consecutiveLimits = %d, want 1 (coalesced)", b.consecutiveLimits)
	}
	if b.currentRPS != 4 {
		t.Errorf("currentRPS = %v, want 4 (halved once)", b.currentRPS)
	}
}
