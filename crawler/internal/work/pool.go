package work

import (
	"context"
	"fmt"
	"runtime"
	"sync/atomic"

	"golang.org/x/sync/errgroup"
)

// SubConcurrency returns a bounded inner-pool worker count given outerWorkers active goroutines.
func SubConcurrency(outerWorkers int) int {
	return max(1, runtime.GOMAXPROCS(0)/max(1, outerWorkers))
}

func runPool(ctx context.Context, n, concurrency int, fn func(context.Context, int) error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if n == 0 {
		return nil
	}

	workers := min(max(concurrency, 1), n)
	var nextIdx atomic.Int64

	g, gctx := errgroup.WithContext(ctx)
	for range workers {
		g.Go(func() error {
			for {
				if err := gctx.Err(); err != nil {
					return err
				}
				idx := int(nextIdx.Add(1) - 1)
				if idx >= n {
					return nil
				}
				if err := fn(gctx, idx); err != nil {
					return fmt.Errorf("work: item %d: %w", idx, err)
				}
			}
		})
	}

	return g.Wait()
}

// Map processes items with a bounded worker pool, preserving output order.
func Map[In, Out any](
	ctx context.Context,
	items []In,
	concurrency int,
	fn func(context.Context, In) (Out, error),
) ([]Out, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if len(items) == 0 {
		return []Out{}, nil
	}

	results := make([]Out, len(items))
	err := runPool(ctx, len(items), concurrency, func(gctx context.Context, idx int) error {
		out, err := fn(gctx, items[idx])
		if err != nil {
			return err
		}
		results[idx] = out
		return nil
	})
	if err != nil {
		return nil, err
	}
	return results, nil
}

// ForEach processes items with a bounded worker pool when no result slice is needed.
func ForEach[T any](
	ctx context.Context,
	items []T,
	concurrency int,
	fn func(context.Context, T) error,
) error {
	return runPool(ctx, len(items), concurrency, func(gctx context.Context, idx int) error {
		return fn(gctx, items[idx])
	})
}
