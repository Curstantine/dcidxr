package db

import (
	"context"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	"github.com/Curstantine/dcidxr/crawler-go/internal/config"
	"github.com/Curstantine/dcidxr/crawler-go/internal/model"
	"github.com/Curstantine/dcidxr/crawler-go/internal/romaji"
	"github.com/Curstantine/dcidxr/crawler-go/internal/util"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

const ManualMessageIDPrefix = "manual-"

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

func OpenPool(ctx context.Context) (*pgxpool.Pool, error) {
	connStr := config.GetEnvTrimmed("DATABASE_URL")
	if connStr == "" {
		return nil, errors.New("[pgx]: DATABASE_URL is not set")
	}

	poolCfg, err := pgxpool.ParseConfig(connStr)
	if err != nil {
		return nil, fmt.Errorf("[pgx]: invalid DATABASE_URL: %w", err)
	}
	poolCfg.MaxConns = int32(config.ParsePositiveIntEnv("DB_POOL_MAX", 16))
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

func WithPool(ctx context.Context, existing *pgxpool.Pool, fn func(*pgxpool.Pool) error) error {
	if existing != nil {
		return fn(existing)
	}
	pool, err := OpenPool(ctx)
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
		log.Println("Checking database connection (waking up if asleep)...")
		var one int
		err := pool.QueryRow(ctx, "SELECT 1").Scan(&one)
		if err == nil {
			log.Println("Database is awake and ready!")
			return nil
		}
		log.Printf("Connection failed (Attempt %d/%d): %v. Retrying in 1 second...", i+1, retries, err)
		timer := time.NewTimer(1 * time.Second)
		select {
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-timer.C:
		}
	}
	return errors.New("failed to wake up the database after multiple attempts")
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
	query := fmt.Sprintf("DELETE FROM %s WHERE %s = ANY($1::int4[])", table, idCol)
	for _, chunk := range util.ChunkSlice(ids, chunkSize) {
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
	defer rows.Close()

	byName := make(map[string]int32)
	for rows.Next() {
		var id int32
		var name string
		if err := rows.Scan(&id, &name); err != nil {
			return nil, err
		}
		byName[strings.ToLower(strings.TrimSpace(name))] = id
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return &CircleLookup{byName: byName}, nil
}

func (l *CircleLookup) Resolve(circleName *string) *int32 {
	if l == nil || circleName == nil {
		return nil
	}
	normalized := strings.ToLower(strings.TrimSpace(*circleName))
	if normalized == "" {
		return nil
	}
	if id, ok := l.byName[normalized]; ok {
		return &id
	}
	if idx := strings.Index(normalized, " ("); idx > 0 {
		baseName := strings.TrimSpace(normalized[:idx])
		if id, ok := l.byName[baseName]; ok {
			return &id
		}
	}
	return nil
}
