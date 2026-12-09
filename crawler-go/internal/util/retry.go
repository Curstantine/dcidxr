package util

import (
	"context"
	"math/rand/v2"
	"time"
)

type RetryOptions struct {
	MaxAttempts int
	BaseDelay   time.Duration
	IsRetryable func(error) bool
	OnRetry     func(err error, nextAttempt int, delay time.Duration)
}

// WithRetry executes fn up to MaxAttempts with exponential backoff and [0, 250ms) jitter.
func WithRetry[T any](ctx context.Context, opts RetryOptions, fn func(context.Context) (T, error)) (T, error) {
	var zero T
	maxAttempts := opts.MaxAttempts
	if maxAttempts < 1 {
		maxAttempts = 1
	}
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

		jitter := time.Duration(rand.IntN(250)) * time.Millisecond
		delay := (baseDelay << (attempt - 1)) + jitter
		if opts.OnRetry != nil {
			opts.OnRetry(err, attempt+1, delay)
		}

		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return zero, ctx.Err()
		case <-timer.C:
		}
	}
}
