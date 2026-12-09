package work

import (
	"context"
	"fmt"
	"sync/atomic"

	"golang.org/x/sync/errgroup"
)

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

	workers := min(max(concurrency, 1), len(items))
	results := make([]Out, len(items))
	var nextIdx atomic.Int64

	g, gctx := errgroup.WithContext(ctx)
	for range workers {
		g.Go(func() error {
			for {
				if err := gctx.Err(); err != nil {
					return err
				}
				idx := int(nextIdx.Add(1) - 1)
				if idx >= len(items) {
					return nil
				}
				out, err := fn(gctx, items[idx])
				if err != nil {
					return fmt.Errorf("work: item %d: %w", idx, err)
				}
				results[idx] = out
			}
		})
	}

	if err := g.Wait(); err != nil {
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
	if err := ctx.Err(); err != nil {
		return err
	}
	if len(items) == 0 {
		return nil
	}

	workers := min(max(concurrency, 1), len(items))
	var nextIdx atomic.Int64

	g, gctx := errgroup.WithContext(ctx)
	for range workers {
		g.Go(func() error {
			for {
				if err := gctx.Err(); err != nil {
					return err
				}
				idx := int(nextIdx.Add(1) - 1)
				if idx >= len(items) {
					return nil
				}
				if err := fn(gctx, items[idx]); err != nil {
					return fmt.Errorf("work: item %d: %w", idx, err)
				}
			}
		})
	}

	return g.Wait()
}
