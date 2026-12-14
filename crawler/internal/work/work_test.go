package work

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"
)

func TestMapAndForEach(t *testing.T) {
	ctx := t.Context()

	got, err := Map(ctx, []int{1, 2, 3, 4, 5}, 3, func(_ context.Context, v int) (int, error) {
		return v * 10, nil
	})
	if err != nil {
		t.Fatalf("Map error: %v", err)
	}
	if !slices.Equal(got, []int{10, 20, 30, 40, 50}) {
		t.Errorf("Map = %v, want [10 20 30 40 50]", got)
	}

	empty, err := Map(ctx, []int{}, 4, func(_ context.Context, v int) (int, error) {
		return v, nil
	})
	if err != nil || empty == nil || len(empty) != 0 {
		t.Errorf("empty Map = (%v, %v), want non-nil empty slice", empty, err)
	}

	canceled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := Map(canceled, []int{1}, 1, func(_ context.Context, v int) (int, error) {
		return v, nil
	}); !errors.Is(err, context.Canceled) {
		t.Errorf("pre-canceled Map err = %v, want context.Canceled", err)
	}

	sentinel := errors.New("boom")
	err = ForEach(ctx, []int{1, 2, 3}, 2, func(_ context.Context, v int) error {
		if v == 2 {
			return sentinel
		}
		return nil
	})
	if !errors.Is(err, sentinel) {
		t.Errorf("ForEach err = %v, want %v", err, sentinel)
	}
}

func TestDoAndDoValue(t *testing.T) {
	ctx := t.Context()
	attempts := 0
	val, err := DoValue(ctx, RetryOptions{
		MaxAttempts: 3,
		BaseDelay:   time.Millisecond,
		MaxDelay:    2 * time.Millisecond,
	}, func(context.Context) (string, error) {
		attempts++
		if attempts < 3 {
			return "", errors.New("transient")
		}
		return "ok", nil
	})
	if err != nil || val != "ok" || attempts != 3 {
		t.Fatalf("DoValue = (%q, %v, attempts=%d)", val, err, attempts)
	}

	nonRetryable := errors.New("fatal")
	attempts = 0
	err = Do(ctx, RetryOptions{
		MaxAttempts: 5,
		BaseDelay:   time.Millisecond,
		IsRetryable: func(error) bool { return false },
	}, func(context.Context) error {
		attempts++
		return nonRetryable
	})
	if !errors.Is(err, nonRetryable) || attempts != 1 {
		t.Fatalf("non-retryable Do = (%v, attempts=%d), want 1 attempt", err, attempts)
	}

	var recordedDelay time.Duration
	attempts = 0
	err = Do(ctx, RetryOptions{
		MaxAttempts: 2,
		BaseDelay:   time.Second,
		RetryDelay:  func(_ error, _ time.Duration) time.Duration { return 2 * time.Millisecond },
		OnRetry:     func(_ error, _ int, delay time.Duration) { recordedDelay = delay },
	}, func(context.Context) error {
		attempts++
		if attempts == 1 {
			return errors.New("rate limited")
		}
		return nil
	})
	if err != nil || recordedDelay != 2*time.Millisecond {
		t.Fatalf("RetryDelay Do = (err=%v, recordedDelay=%v), want 2ms", err, recordedDelay)
	}
}

func TestLinesAndDedupe(t *testing.T) {
	gotLines := slices.Collect(Lines("a\r\nb\nc\r\n"))
	wantLines := []string{"a", "b", "c", ""}
	if !slices.Equal(gotLines, wantLines) {
		t.Errorf("Lines = %q, want %q", gotLines, wantLines)
	}

	deduped := DedupeByKey([]string{"a1", "b1", "a2"}, func(s string) byte { return s[0] })
	if !slices.Equal(deduped, []string{"a1", "b1"}) {
		t.Errorf("DedupeByKey = %v", deduped)
	}
}
