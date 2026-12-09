package db

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/model"
	"github.com/Curstantine/dcidxr/crawler/internal/romaji"
	"github.com/Curstantine/dcidxr/crawler/internal/work"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	ManualMessageIDPrefix = "manual-"
	dbPoolMax             = 16
)

type Querier interface {
	Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag, error)
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

func IsManualMessageID(messageID string) bool {
	return strings.HasPrefix(messageID, ManualMessageIDPrefix)
}

func EntryKey(messageID string, messageIndex int) string {
	return fmt.Sprintf("%s:%d", messageID, messageIndex)
}

func OpenPool(ctx context.Context, databaseURL string) (*pgxpool.Pool, error) {
	connStr := strings.TrimSpace(databaseURL)
	if connStr == "" {
		return nil, errors.New("db: DATABASE_URL is not set")
	}

	poolCfg, err := pgxpool.ParseConfig(connStr)
	if err != nil {
		return nil, fmt.Errorf("db: invalid DATABASE_URL: %w", err)
	}
	poolCfg.MaxConns = dbPoolMax
	poolCfg.MinConns = 1

	pool, err := pgxpool.NewWithConfig(ctx, poolCfg)
	if err != nil {
		return nil, err
	}

	if err := Wakeup(ctx, pool, 3); err != nil {
		pool.Close()
		return nil, err
	}
	if err := romaji.Init(); err != nil {
		pool.Close()
		return nil, err
	}
	return pool, nil
}

func WithPool(ctx context.Context, existing *pgxpool.Pool, databaseURL string, fn func(*pgxpool.Pool) error) error {
	if existing != nil {
		return fn(existing)
	}
	pool, err := OpenPool(ctx, databaseURL)
	if err != nil {
		return err
	}
	defer func() {
		romaji.ClearCache()
		pool.Close()
	}()
	return fn(pool)
}

func Wakeup(ctx context.Context, pool *pgxpool.Pool, retries int) error {
	for i := range retries {
		slog.Info("checking database connection (waking up if asleep)")
		if err := pool.Ping(ctx); err == nil {
			slog.Info("database is awake and ready")
			return nil
		} else {
			slog.Warn("database ping failed, retrying in 1s", "attempt", i+1, "maxAttempts", retries, "err", err)
		}
		if err := work.Sleep(ctx, time.Second); err != nil {
			return err
		}
	}
	return errors.New("db: failed to wake up the database after multiple attempts")
}

func UpdateServerMeta(ctx context.Context, q Querier, key model.ServerMetaKey) error {
	value := time.Now().UTC().Format(time.RFC3339Nano)
	_, err := q.Exec(ctx, `
		INSERT INTO server_meta (key, value)
		VALUES ($1, $2)
		ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
	`, string(key), value)
	return err
}

func DeleteByIDsInChunks(ctx context.Context, q Querier, table, idCol string, ids []int32, chunkSize int) error {
	if len(ids) == 0 {
		return nil
	}
	if chunkSize <= 0 {
		chunkSize = len(ids)
	}
	query := fmt.Sprintf(
		"DELETE FROM %s WHERE %s = ANY($1::int4[])",
		pgx.Identifier{table}.Sanitize(),
		pgx.Identifier{idCol}.Sanitize(),
	)
	for chunk := range slices.Chunk(ids, chunkSize) {
		if _, err := q.Exec(ctx, query, chunk); err != nil {
			return err
		}
	}
	return nil
}

type StaleRow struct {
	ID        int32
	MessageID string
	Keep      bool
}

func DeleteStaleNonManualRows(ctx context.Context, q Querier, table, idCol string, rows []StaleRow, chunkSize int) (int, error) {
	var staleIDs []int32
	for _, row := range rows {
		if !IsManualMessageID(row.MessageID) && !row.Keep {
			staleIDs = append(staleIDs, row.ID)
		}
	}
	if len(staleIDs) == 0 {
		return 0, nil
	}
	if err := DeleteByIDsInChunks(ctx, q, table, idCol, staleIDs, chunkSize); err != nil {
		return 0, err
	}
	return len(staleIDs), nil
}

type CircleLookup struct {
	byName map[string]int32
}

func LoadCircleIDLookup(ctx context.Context, q Querier) (*CircleLookup, error) {
	rows, err := q.Query(ctx, "SELECT id, name FROM collection_circle")
	if err != nil {
		return nil, err
	}
	type circleRow struct {
		ID   int32
		Name string
	}
	collected, err := pgx.CollectRows(rows, pgx.RowToStructByPos[circleRow])
	if err != nil {
		return nil, err
	}

	byName := make(map[string]int32, len(collected))
	for _, r := range collected {
		byName[strings.ToLower(strings.TrimSpace(r.Name))] = r.ID
	}
	return &CircleLookup{byName: byName}, nil
}

func (l *CircleLookup) Resolve(circleName string) (int32, bool) {
	if l == nil {
		return 0, false
	}
	normalized := strings.ToLower(strings.TrimSpace(circleName))
	if normalized == "" {
		return 0, false
	}
	if id, ok := l.byName[normalized]; ok {
		return id, true
	}
	if base, _, found := strings.Cut(normalized, " ("); found && base != "" {
		if id, ok := l.byName[strings.TrimSpace(base)]; ok {
			return id, true
		}
	}
	return 0, false
}

func (l *CircleLookup) ResolvePtr(circleName *string) *int32 {
	if circleName == nil {
		return nil
	}
	if id, ok := l.Resolve(*circleName); ok {
		return new(id)
	}
	return nil
}
