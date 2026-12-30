package db

import (
	"context"
	"slices"
	"testing"
	"time"
)

func TestParseTimestamp(t *testing.T) {
	if got := ParseTimestamp(nil); got != nil {
		t.Fatalf("ParseTimestamp(nil) = %v, want nil", got)
	}
	empty := "   "
	if got := ParseTimestamp(&empty); got != nil {
		t.Fatalf("ParseTimestamp(empty) = %v, want nil", got)
	}
	invalid := "not-a-date"
	if got := ParseTimestamp(&invalid); got != nil {
		t.Fatalf("ParseTimestamp(invalid) = %v, want nil", got)
	}

	raw := "2025-06-08T18:56:14.123456789+05:30"
	got := ParseTimestamp(&raw)
	if got == nil {
		t.Fatal("ParseTimestamp(valid) = nil, want timestamp")
	}
	want := time.Date(2025, 6, 8, 13, 26, 14, 123456000, time.UTC)
	if !got.Equal(want) {
		t.Errorf("ParseTimestamp = %v, want %v", got, want)
	}
}

func TestShouldSkipByModifiedAt(t *testing.T) {
	dbTime := time.Date(2025, 6, 8, 18, 56, 14, 123456000, time.UTC)
	exact := "2025-06-08T18:56:14.123456Z"
	offsetEq := "2025-06-09T00:26:14.123456999+05:30"
	older := "2025-06-08T18:56:13Z"
	newer := "2025-06-08T18:56:15Z"
	invalid := "invalid"

	if !ShouldSkipByModifiedAt(&dbTime, &exact, false) {
		t.Error("expected exact match to skip")
	}
	if !ShouldSkipByModifiedAt(&dbTime, &offsetEq, false) {
		t.Error("expected offset + sub-microsecond equivalent timestamp to skip")
	}
	if !ShouldSkipByModifiedAt(&dbTime, &older, false) {
		t.Error("expected older Discord timestamp (admin-edited DB) to skip")
	}
	if ShouldSkipByModifiedAt(&dbTime, &newer, false) {
		t.Error("expected newer Discord timestamp not to skip")
	}
	if ShouldSkipByModifiedAt(nil, &exact, false) {
		t.Error("expected nil DB modified_at not to skip")
	}
	if ShouldSkipByModifiedAt(&dbTime, nil, false) {
		t.Error("expected nil source modifiedAt not to skip")
	}
	if ShouldSkipByModifiedAt(&dbTime, &invalid, false) {
		t.Error("expected invalid source modifiedAt not to skip")
	}
	if ShouldSkipByModifiedAt(&dbTime, &exact, true) {
		t.Error("expected forceFull=true not to skip")
	}
}

func TestNeedsTimestampUpdate(t *testing.T) {
	t1 := time.Date(2025, 6, 8, 18, 56, 14, 123456000, time.UTC)
	t1SubNs := time.Date(2025, 6, 8, 18, 56, 14, 123456789, time.UTC)
	t2 := time.Date(2025, 6, 8, 18, 56, 15, 0, time.UTC)

	if NeedsModifiedAtUpdate(nil, nil) {
		t.Error("expected nil src not to need update")
	}
	if !NeedsModifiedAtUpdate(nil, &t1) {
		t.Error("expected nil DB with non-nil src to need update")
	}
	if NeedsModifiedAtUpdate(&t1, &t1SubNs) {
		t.Error("expected equal at microsecond precision not to need update")
	}
	if !NeedsModifiedAtUpdate(&t1, &t2) {
		t.Error("expected different timestamps to need update")
	}

	if NeedsCreatedAtUpdate(t1, nil) {
		t.Error("expected nil src created_at not to need update")
	}
	if NeedsCreatedAtUpdate(t1, &t1SubNs) {
		t.Error("expected equal created_at at microsecond precision not to need update")
	}
	if !NeedsCreatedAtUpdate(t1, &t2) {
		t.Error("expected different created_at timestamps to need update")
	}
}

func TestBatchUpdateAndLinkChunked(t *testing.T) {
	q := &recordingExecQuerier{}
	t1 := time.Date(2025, 6, 8, 18, 0, 0, 0, time.UTC)
	t2 := t1.Add(time.Minute)
	t3 := t2.Add(time.Minute)

	updates := []TimestampUpdate{{ID: 1, Time: t1}, {ID: 2, Time: t2}, {ID: 3, Time: t3}}
	if err := BatchUpdateModifiedAt(context.Background(), q, "shared_release", "id", updates, 2); err != nil {
		t.Fatalf("BatchUpdateModifiedAt error: %v", err)
	}
	if len(q.calls) != 2 {
		t.Fatalf("expected 2 calls, got %d", len(q.calls))
	}
	if got := q.calls[0][0].([]int32); !slices.Equal(got, []int32{1, 2}) {
		t.Errorf("chunk 0 ids = %v, want [1 2]", got)
	}
	if got := q.calls[1][0].([]int32); !slices.Equal(got, []int32{3}) {
		t.Errorf("chunk 1 ids = %v, want [3]", got)
	}

	q.calls = nil
	links := []CircleLinkUpdate{{ID: 10, CircleID: 100}, {ID: 20, CircleID: 200}, {ID: 30, CircleID: 300}}
	if err := BatchLinkCircleIDs(context.Background(), q, "change_log", "id", links, 2); err != nil {
		t.Fatalf("BatchLinkCircleIDs error: %v", err)
	}
	if len(q.calls) != 2 {
		t.Fatalf("expected 2 calls, got %d", len(q.calls))
	}
	if got := q.calls[0][1].([]int32); !slices.Equal(got, []int32{100, 200}) {
		t.Errorf("chunk 0 circleIDs = %v, want [100 200]", got)
	}
	if got := q.calls[1][1].([]int32); !slices.Equal(got, []int32{300}) {
		t.Errorf("chunk 1 circleIDs = %v, want [300]", got)
	}
}
