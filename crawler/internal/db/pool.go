package db

import (
	"context"
	"encoding/json"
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
	dbPoolMax = 16

	SyncConcurrency  = 8
	DefaultChunkSize = 1000
)

var BatchRetryOptions = work.RetryOptions{
	MaxAttempts: 3,
	BaseDelay:   time.Second,
}

type Querier interface {
	Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag, error)
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

func EntryKey(messageID string, messageIndex int) string {
	return fmt.Sprintf("%s:%d", messageID, messageIndex)
}

func openPool(ctx context.Context, databaseURL string) (*pgxpool.Pool, error) {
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

	if err := wakeup(ctx, pool, 3); err != nil {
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
	pool, err := openPool(ctx, databaseURL)
	if err != nil {
		return err
	}
	defer func() {
		romaji.ClearCache()
		pool.Close()
	}()
	return fn(pool)
}

// WithFastTx runs fn inside a transaction with synchronous_commit disabled locally.
func WithFastTx(ctx context.Context, pool *pgxpool.Pool, fn func(pgx.Tx) error) error {
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SET LOCAL synchronous_commit = off"); err != nil {
			return err
		}
		return fn(tx)
	})
}

func MarshalStringArrayJSON(items []string) (string, error) {
	if len(items) == 0 {
		return "[]", nil
	}
	b, err := json.Marshal(items)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

func wakeup(ctx context.Context, pool *pgxpool.Pool, retries int) error {
	return wakeupWithPing(ctx, retries, pool.Ping)
}

func wakeupWithPing(ctx context.Context, retries int, ping func(context.Context) error) error {
	var lastErr error
	for i := range retries {
		slog.Info("checking database connection (waking up if asleep)")
		err := ping(ctx)
		if err == nil {
			slog.Info("database is awake and ready")
			return nil
		}
		lastErr = err
		if i == retries-1 {
			slog.Warn("database ping failed on final attempt", "attempt", i+1, "maxAttempts", retries, "err", err)
			break
		}
		slog.Warn("database ping failed, retrying in 1s", "attempt", i+1, "maxAttempts", retries, "err", err)
		if err := work.Sleep(ctx, time.Second); err != nil {
			return err
		}
	}
	if lastErr != nil {
		return fmt.Errorf("db: failed to wake up the database after multiple attempts: %w", lastErr)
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

// DeleteStaleDiscord deletes discord-sourced existing rows whose key is absent from incomingKeys.
func DeleteStaleDiscord[T any](
	ctx context.Context,
	q Querier,
	table, idCol string,
	existing []T,
	incomingKeys map[string]struct{},
	rowInfo func(T) (id int32, source model.EntrySource, key string),
	chunkSize int,
) (int, error) {
	var staleIDs []int32
	for _, row := range existing {
		id, source, key := rowInfo(row)
		if source != model.SourceDiscord {
			continue
		}
		if _, keep := incomingKeys[key]; !keep {
			staleIDs = append(staleIDs, id)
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

var circleQualifierDelims = []string{" (", " [", " -", " ~", " ～"}

// CircleBaseNames returns distinct trimmed base-name prefixes of name ordered
// longest-first by splitting at space-prefixed trailing qualifier delimiters.
func CircleBaseNames(name string) []string {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" {
		return nil
	}
	var bases []string
	for i := len(trimmed) - 1; i > 0; i-- {
		if trimmed[i] != ' ' {
			continue
		}
		rest := trimmed[i:]
		matched := false
		for _, delim := range circleQualifierDelims {
			if strings.HasPrefix(rest, delim) {
				matched = true
				break
			}
		}
		if !matched {
			continue
		}
		prefix := strings.TrimSpace(trimmed[:i])
		if prefix == "" || prefix == trimmed || slices.Contains(bases, prefix) {
			continue
		}
		bases = append(bases, prefix)
	}
	return bases
}

type CircleLookupRow struct {
	ID   int32
	Name string
}

type CircleLookup struct {
	byName map[string]int32
	byBase map[string]int32
}

func NewCircleLookup(rows []CircleLookupRow) *CircleLookup {
	const ambiguousCircleID int32 = -1
	byName := make(map[string]int32, len(rows))
	rawBase := make(map[string]int32)

	for _, r := range rows {
		norm := strings.ToLower(strings.TrimSpace(r.Name))
		if norm == "" {
			continue
		}
		byName[norm] = r.ID
		for _, base := range CircleBaseNames(norm) {
			if _, exists := rawBase[base]; exists {
				rawBase[base] = ambiguousCircleID
			} else {
				rawBase[base] = r.ID
			}
		}
	}

	byBase := make(map[string]int32)
	for base, id := range rawBase {
		if id == ambiguousCircleID {
			continue
		}
		if _, existsExact := byName[base]; existsExact {
			continue
		}
		byBase[base] = id
	}

	return &CircleLookup{
		byName: byName,
		byBase: byBase,
	}
}

func LoadCircleIDLookup(ctx context.Context, q Querier) (*CircleLookup, error) {
	rows, err := q.Query(ctx, "SELECT id, name FROM collection_circle")
	if err != nil {
		return nil, err
	}
	collected, err := pgx.CollectRows(rows, pgx.RowToStructByPos[CircleLookupRow])
	if err != nil {
		return nil, err
	}
	return NewCircleLookup(collected), nil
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
	if id, ok := l.byBase[normalized]; ok {
		return id, true
	}
	for _, base := range CircleBaseNames(normalized) {
		if id, ok := l.byName[base]; ok {
			return id, true
		}
		if id, ok := l.byBase[base]; ok {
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
