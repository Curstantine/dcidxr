package db

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// ParseTimestamp parses an RFC3339Nano timestamp string and normalizes it to UTC microsecond precision.
func ParseTimestamp(raw *string) *time.Time {
	if raw == nil {
		return nil
	}
	trimmed := strings.TrimSpace(*raw)
	if trimmed == "" {
		return nil
	}
	t, err := time.Parse(time.RFC3339Nano, trimmed)
	if err != nil {
		return nil
	}
	norm := t.UTC().Truncate(time.Microsecond)
	return &norm
}

// ShouldSkipByModifiedAt reports whether an existing DB row can be skipped because
// its modified_at timestamp is present and at least as new as the source timestamp.
func ShouldSkipByModifiedAt(dbModifiedAt *time.Time, rawSourceModifiedAt *string, forceFull bool) bool {
	if forceFull || dbModifiedAt == nil {
		return false
	}
	src := ParseTimestamp(rawSourceModifiedAt)
	if src == nil {
		return false
	}
	dst := dbModifiedAt.UTC().Truncate(time.Microsecond)
	return !src.After(dst)
}

// NeedsModifiedAtUpdate reports whether a row whose content is unchanged should still
// have its modified_at column updated to match src.
func NeedsModifiedAtUpdate(dbModifiedAt *time.Time, src *time.Time) bool {
	if src == nil {
		return false
	}
	if dbModifiedAt == nil {
		return true
	}
	return !src.UTC().Truncate(time.Microsecond).Equal(dbModifiedAt.UTC().Truncate(time.Microsecond))
}

// NeedsCreatedAtUpdate reports whether an existing row's created_at column should be
// backfilled or updated to match src.
func NeedsCreatedAtUpdate(dbCreatedAt time.Time, src *time.Time) bool {
	if src == nil {
		return false
	}
	return !src.UTC().Truncate(time.Microsecond).Equal(dbCreatedAt.UTC().Truncate(time.Microsecond))
}

type TimestampUpdate struct {
	ID   int32
	Time time.Time
}

func execChunkedPairs[Item, Val any](
	ctx context.Context,
	q Querier,
	items []Item,
	chunkSize int,
	sql string,
	extract func(Item) (int32, Val),
	prefixArgs ...any,
) error {
	if len(items) == 0 {
		return nil
	}
	if chunkSize <= 0 {
		chunkSize = len(items)
	}
	for chunk := range slices.Chunk(items, chunkSize) {
		ids := make([]int32, len(chunk))
		vals := make([]Val, len(chunk))
		for i, item := range chunk {
			ids[i], vals[i] = extract(item)
		}
		args := make([]any, len(prefixArgs)+2)
		copy(args, prefixArgs)
		args[len(prefixArgs)] = ids
		args[len(prefixArgs)+1] = vals
		if _, err := q.Exec(ctx, sql, args...); err != nil {
			return err
		}
	}
	return nil
}

func batchUpdateTimestampColumn(ctx context.Context, q Querier, table, idCol, tsCol string, updates []TimestampUpdate, chunkSize int) error {
	if len(updates) == 0 {
		return nil
	}
	tsSanitized := pgx.Identifier{tsCol}.Sanitize()
	query := fmt.Sprintf(
		`UPDATE %s AS t SET %s = v.ts FROM unnest($1::int4[], $2::timestamptz[]) AS v(id, ts) WHERE t.%s = v.id`,
		pgx.Identifier{table}.Sanitize(),
		tsSanitized,
		pgx.Identifier{idCol}.Sanitize(),
	)
	return execChunkedPairs(ctx, q, updates, chunkSize, query, func(u TimestampUpdate) (int32, time.Time) {
		return u.ID, u.Time
	})
}

// BatchUpdateModifiedAt updates modified_at in chunks using unnest.
func BatchUpdateModifiedAt(ctx context.Context, q Querier, table, idCol string, updates []TimestampUpdate, chunkSize int) error {
	return batchUpdateTimestampColumn(ctx, q, table, idCol, "modified_at", updates, chunkSize)
}

// BatchUpdateCreatedAt updates created_at in chunks using unnest.
func BatchUpdateCreatedAt(ctx context.Context, q Querier, table, idCol string, updates []TimestampUpdate, chunkSize int) error {
	return batchUpdateTimestampColumn(ctx, q, table, idCol, "created_at", updates, chunkSize)
}

type CircleLinkUpdate struct {
	ID       int32
	CircleID int32
}

// BatchLinkCircleIDs sets circle_id on unlinked rows in chunks using unnest.
func BatchLinkCircleIDs(ctx context.Context, q Querier, table, idCol string, updates []CircleLinkUpdate, chunkSize int) error {
	if len(updates) == 0 {
		return nil
	}
	query := fmt.Sprintf(
		`UPDATE %s AS t SET circle_id = v.circle_id FROM unnest($1::int4[], $2::int4[]) AS v(id, circle_id) WHERE t.%s = v.id AND t.circle_id IS NULL`,
		pgx.Identifier{table}.Sanitize(),
		pgx.Identifier{idCol}.Sanitize(),
	)
	return execChunkedPairs(ctx, q, updates, chunkSize, query, func(u CircleLinkUpdate) (int32, int32) {
		return u.ID, u.CircleID
	})
}
