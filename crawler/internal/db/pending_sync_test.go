package db

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/model"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

type recordingExecQuerier struct {
	calls [][]any
}

func (q *recordingExecQuerier) Exec(_ context.Context, _ string, arguments ...any) (pgconn.CommandTag, error) {
	q.calls = append(q.calls, arguments)
	return pgconn.CommandTag{}, nil
}

func (q *recordingExecQuerier) Query(_ context.Context, _ string, _ ...any) (pgx.Rows, error) {
	return nil, nil
}

func (q *recordingExecQuerier) QueryRow(_ context.Context, _ string, _ ...any) pgx.Row {
	return nil
}

func TestDeletePendingSync(t *testing.T) {
	q := &recordingExecQuerier{}
	if err := DeletePendingSync(context.Background(), q, model.SyncEntitySharedRelease, nil, 10); err != nil {
		t.Fatalf("empty DeletePendingSync error: %v", err)
	}
	if len(q.calls) != 0 {
		t.Fatalf("expected 0 exec calls for empty slice, got %d", len(q.calls))
	}

	now := time.Date(2026, 12, 18, 12, 0, 0, 0, time.UTC)
	items := []PendingSyncClear{
		{EntityID: 1, RequestedAt: now},
		{EntityID: 2, RequestedAt: now.Add(time.Second)},
		{EntityID: 3, RequestedAt: now.Add(2 * time.Second)},
	}
	if err := DeletePendingSync(context.Background(), q, model.SyncEntityCollectionCircle, items, 2); err != nil {
		t.Fatalf("chunked DeletePendingSync error: %v", err)
	}
	if len(q.calls) != 2 {
		t.Fatalf("expected 2 exec calls for chunkSize=2, got %d", len(q.calls))
	}
	if gotType := q.calls[0][0].(string); gotType != "collection_circle" {
		t.Errorf("entityType arg = %q, want collection_circle", gotType)
	}
	if gotIDs := q.calls[0][1].([]int32); !slices.Equal(gotIDs, []int32{1, 2}) {
		t.Errorf("chunk 0 ids = %v, want [1 2]", gotIDs)
	}
	if gotIDs := q.calls[1][1].([]int32); !slices.Equal(gotIDs, []int32{3}) {
		t.Errorf("chunk 1 ids = %v, want [3]", gotIDs)
	}
}

func TestDeletePendingSyncIDs(t *testing.T) {
	q := &recordingExecQuerier{}
	if err := DeletePendingSyncIDs(context.Background(), q, model.SyncEntityMissingDiscography, nil, 10); err != nil {
		t.Fatalf("empty DeletePendingSyncIDs error: %v", err)
	}
	if len(q.calls) != 0 {
		t.Fatalf("expected 0 exec calls for empty slice, got %d", len(q.calls))
	}

	if err := DeletePendingSyncIDs(context.Background(), q, model.SyncEntityChangeLog, []int32{10, 20, 30}, 2); err != nil {
		t.Fatalf("chunked DeletePendingSyncIDs error: %v", err)
	}
	if len(q.calls) != 2 {
		t.Fatalf("expected 2 exec calls for chunkSize=2, got %d", len(q.calls))
	}
	if gotType := q.calls[0][0].(string); gotType != "change_log" {
		t.Errorf("entityType arg = %q, want change_log", gotType)
	}
	if gotIDs := q.calls[0][1].([]int32); !slices.Equal(gotIDs, []int32{10, 20}) {
		t.Errorf("chunk 0 ids = %v, want [10 20]", gotIDs)
	}
	if gotIDs := q.calls[1][1].([]int32); !slices.Equal(gotIDs, []int32{30}) {
		t.Errorf("chunk 1 ids = %v, want [30]", gotIDs)
	}
}
