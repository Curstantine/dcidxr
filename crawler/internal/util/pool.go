package util

import (
	"context"
	"fmt"
	"log"
	"sync"
	"sync/atomic"
	"time"
)

// MapConcurrent processes items with a bounded worker pool, preserving output order.
func MapConcurrent[In, Out any](
	ctx context.Context,
	items []In,
	concurrency int,
	retries int,
	isRetryable func(error) bool,
	fn func(context.Context, In, int) (Out, error),
) ([]Out, error) {
	if len(items) == 0 {
		return []Out{}, nil
	}
	if concurrency < 1 {
		concurrency = 1
	}
	if concurrency > len(items) {
		concurrency = len(items)
	}
	if isRetryable == nil {
		isRetryable = func(error) bool { return true }
	}

	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	results := make([]Out, len(items))
	var nextIdx atomic.Int64
	var firstErr error
	var errOnce sync.Once

	var wg sync.WaitGroup
	wg.Add(concurrency)
	for range concurrency {
		go func() {
			defer wg.Done()
			for {
				if ctx.Err() != nil {
					return
				}
				idx := int(nextIdx.Add(1) - 1)
				if idx >= len(items) {
					return
				}

				attempts := 0
				for {
					out, err := fn(ctx, items[idx], idx)
					if err == nil {
						results[idx] = out
						break
					}

					if attempts < retries && ctx.Err() == nil && isRetryable(err) {
						attempts++
						log.Printf("[mapConcurrent] Mapper failed at index %d. Retrying (attempt %d/%d): %v", idx, attempts, retries, err)
						timer := time.NewTimer(1 * time.Second)
						select {
						case <-ctx.Done():
							timer.Stop()
							return
						case <-timer.C:
						}
						continue
					}

					errOnce.Do(func() {
						firstErr = fmt.Errorf("[mapConcurrent] failed at index %d: %w", idx, err)
						cancel()
					})
					return
				}
			}
		}()
	}

	wg.Wait()
	if firstErr != nil {
		return nil, firstErr
	}
	return results, nil
}
