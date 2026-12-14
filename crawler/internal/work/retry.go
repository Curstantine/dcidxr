package work

import (
	"context"
	"math/rand/v2"
	"time"
)

// Sleep waits for d or returns early if ctx is canceled.
func Sleep(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return ctx.Err()
	}
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

// RetryOptions configures exponential backoff retries.
type RetryOptions struct {
	MaxAttempts int
	BaseDelay   time.Duration
	MaxDelay    time.Duration
	IsRetryable func(error) bool
	RetryDelay  func(err error, defaultDelay time.Duration) time.Duration
	OnRetry     func(err error, nextAttempt int, delay time.Duration)
}

// DoValue executes fn up to MaxAttempts with exponential backoff and [0, 250ms) jitter.
func DoValue[T any](ctx context.Context, opts RetryOptions, fn func(context.Context) (T, error)) (T, error) {
	var zero T
	maxAttempts := max(opts.MaxAttempts, 1)
	baseDelay := opts.BaseDelay
	if baseDelay <= 0 {
		baseDelay = 750 * time.Millisecond
	}
	isRetryable := opts.IsRetryable
	if isRetryable == nil {
		isRetryable = func(error) bool { return true }
	}

	for attempt := 1; ; attempt++ {
		if err := ctx.Err(); err != nil {
			return zero, err
		}
		res, err := fn(ctx)
		if err == nil {
			return res, nil
		}
		if attempt >= maxAttempts || !isRetryable(err) {
			return zero, err
		}

		delay := baseDelay << min(attempt-1, 30)
		if opts.MaxDelay > 0 {
			delay = min(delay, opts.MaxDelay)
		}
		delay += time.Duration(rand.IntN(250)) * time.Millisecond
		if opts.RetryDelay != nil {
			delay = opts.RetryDelay(err, delay)
		}

		if opts.OnRetry != nil {
			opts.OnRetry(err, attempt+1, delay)
		}
		if err := Sleep(ctx, delay); err != nil {
			return zero, err
		}
	}
}

// Do executes fn up to MaxAttempts with exponential backoff and [0, 250ms) jitter.
func Do(ctx context.Context, opts RetryOptions, fn func(context.Context) error) error {
	_, err := DoValue(ctx, opts, func(ctx context.Context) (struct{}, error) {
		return struct{}{}, fn(ctx)
	})
	return err
}
