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

	// 2 rate limits then a reset should not trip.
	if tripped := lim.RecordOutcome("pixeldrain", true); tripped {
		t.Fatal("unexpected trip on 1st rate limit")
	}
	if tripped := lim.RecordOutcome("pixeldrain", true); tripped {
		t.Fatal("unexpected trip on 2nd rate limit")
	}
	if tripped := lim.RecordOutcome("pixeldrain", false); tripped {
		t.Fatal("unexpected trip on reset")
	}

	// 3 consecutive rate limits trips the breaker.
	lim.RecordOutcome("pixeldrain", true)
	lim.RecordOutcome("pixeldrain", true)
	if tripped := lim.RecordOutcome("pixeldrain", true); !tripped {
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
