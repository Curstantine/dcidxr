package db

import (
	"testing"
	"time"
)

func TestParseModifiedAt(t *testing.T) {
	if got := ParseModifiedAt(nil); got != nil {
		t.Fatalf("ParseModifiedAt(nil) = %v, want nil", got)
	}
	empty := "   "
	if got := ParseModifiedAt(&empty); got != nil {
		t.Fatalf("ParseModifiedAt(empty) = %v, want nil", got)
	}
	invalid := "not-a-date"
	if got := ParseModifiedAt(&invalid); got != nil {
		t.Fatalf("ParseModifiedAt(invalid) = %v, want nil", got)
	}

	raw := "2025-06-08T18:56:14.123456789+05:30"
	got := ParseModifiedAt(&raw)
	if got == nil {
		t.Fatal("ParseModifiedAt(valid) = nil, want timestamp")
	}
	want := time.Date(2025, 6, 8, 13, 26, 14, 123456000, time.UTC)
	if !got.Equal(want) {
		t.Errorf("ParseModifiedAt = %v, want %v", got, want)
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

func TestNeedsModifiedAtUpdate(t *testing.T) {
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
}

func TestNeedsCreatedAtUpdate(t *testing.T) {
	t1 := time.Date(2025, 6, 8, 18, 56, 14, 123456000, time.UTC)
	t1SubNs := time.Date(2025, 6, 8, 18, 56, 14, 123456789, time.UTC)
	t2 := time.Date(2025, 6, 8, 18, 56, 15, 0, time.UTC)

	if NeedsCreatedAtUpdate(t1, nil) {
		t.Error("expected nil src not to need update")
	}
	if NeedsCreatedAtUpdate(t1, &t1SubNs) {
		t.Error("expected equal at microsecond precision not to need update")
	}
	if !NeedsCreatedAtUpdate(t1, &t2) {
		t.Error("expected different timestamps to need update")
	}
}
