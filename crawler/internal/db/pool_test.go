package db

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/model"
	"github.com/Curstantine/dcidxr/crawler/internal/work"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

func TestCircleBaseNamesAndLookup(t *testing.T) {
	if got := CircleBaseNames("IOSYS"); len(got) != 0 {
		t.Errorf("CircleBaseNames(IOSYS) = %v, want empty", got)
	}
	if got := CircleBaseNames("16次元レコード (16dimensional records)"); !slices.Equal(got, []string{"16次元レコード"}) {
		t.Errorf("CircleBaseNames single = %v", got)
	}
	if got := CircleBaseNames("みるくかふぇ (Milkcafe) [vocaloid]"); !slices.Equal(got, []string{"みるくかふぇ (Milkcafe)", "みるくかふぇ"}) {
		t.Errorf("CircleBaseNames multi = %v", got)
	}
	if got := CircleBaseNames("彩音 ～xi-on～ (彩音 〜xi-on〜)"); !slices.Equal(got, []string{"彩音 ～xi-on～", "彩音"}) {
		t.Errorf("CircleBaseNames fullwidth tilde = %v", got)
	}
	if got := CircleBaseNames("市ノ宮電音工房 -A.I.E.S.S.- (Akiha Ichinomiya)"); !slices.Equal(got, []string{"市ノ宮電音工房 -A.I.E.S.S.-", "市ノ宮電音工房"}) {
		t.Errorf("CircleBaseNames inner dash = %v", got)
	}

	lookup := NewCircleLookup([]CircleLookupRow{
		{ID: 1, Name: "Black Onyx"},
		{ID: 2, Name: "Black Onyx (東方)"},
		{ID: 3, Name: "16次元レコード (16dimensional records)"},
		{ID: 4, Name: "彩音 ～xi-on～ (彩音 〜xi-on〜)"},
		{ID: 5, Name: "2151 (東方)"},
		{ID: 6, Name: "2151 (MR2151)"},
		{ID: 7, Name: "IOSYS"},
	})

	if id, ok := lookup.Resolve("  Black Onyx "); !ok || id != 1 {
		t.Errorf("Resolve exact bare = (%d, %v), want (1, true)", id, ok)
	}
	if id, ok := lookup.Resolve("Black Onyx (東方)"); !ok || id != 2 {
		t.Errorf("Resolve exact qualified = (%d, %v), want (2, true)", id, ok)
	}
	if id, ok := lookup.Resolve("16次元レコード"); !ok || id != 3 {
		t.Errorf("Resolve unambiguous bare = (%d, %v), want (3, true)", id, ok)
	}
	if id, ok := lookup.Resolve("彩音 ～xi-on～"); !ok || id != 4 {
		t.Errorf("Resolve inner-delim bare = (%d, %v), want (4, true)", id, ok)
	}
	if id, ok := lookup.Resolve("2151"); ok {
		t.Errorf("Resolve ambiguous bare = (%d, %v), want (0, false)", id, ok)
	}
	if id, ok := lookup.Resolve("2151 (東方)"); !ok || id != 5 {
		t.Errorf("Resolve ambiguous qualified 1 = (%d, %v), want (5, true)", id, ok)
	}
	if id, ok := lookup.Resolve("2151 (MR2151)"); !ok || id != 6 {
		t.Errorf("Resolve ambiguous qualified 2 = (%d, %v), want (6, true)", id, ok)
	}
	if id, ok := lookup.Resolve("iosys (Missing 2)"); !ok || id != 7 {
		t.Errorf("Resolve case-insensitive base = (%d, %v), want (7, true)", id, ok)
	}
	if _, ok := lookup.Resolve("Unknown"); ok {
		t.Error("expected Unknown to return false")
	}

	if ptr := lookup.ResolvePtr(nil); ptr != nil {
		t.Errorf("ResolvePtr(nil) = %v, want nil", ptr)
	}
	if ptr := lookup.ResolvePtr(new("iosys")); !work.PtrEqual(ptr, new(int32(7))) {
		t.Errorf("ResolvePtr(iosys) = %v, want 7", ptr)
	}
}

func TestPrepareWeightedSearchVector(t *testing.T) {
	vec, err := PrepareWeightedSearchVector(
		[]string{"東方", "東方"},
		[]string{"Album"},
		[]string{"Note"},
	)
	if err != nil {
		t.Fatalf("PrepareWeightedSearchVector error: %v", err)
	}
	if vec.AText != "東方" || vec.ARomaji != "touhou" || vec.BText != "Album" || vec.BRomaji != "" || vec.CText != "Note" || vec.DText != "" || vec.DRomaji != "" {
		t.Errorf("unexpected WeightedSearchFields: %+v", vec)
	}

	vec4, err := PrepareWeightedSearchVector4(
		[]string{"Title"},
		[]string{"東方"},
		[]string{"例大祭"},
		[]string{"C100", "Note"},
	)
	if err != nil {
		t.Fatalf("PrepareWeightedSearchVector4 error: %v", err)
	}
	if vec4.AText != "Title" || vec4.BText != "東方" || vec4.BRomaji != "touhou" || vec4.CText != "例大祭" || vec4.CRomaji != "reitaisai" || vec4.DText != "C100 Note" || vec4.DRomaji != "" {
		t.Errorf("unexpected 4-weight WeightedSearchFields: %+v", vec4)
	}

	expr4 := SearchVectorSQLExprPrefix4("v")
	if !strings.Contains(expr4, "'D'") || !strings.Contains(expr4, "v.d_text") || !strings.Contains(expr4, "v.d_romaji") {
		t.Errorf("SearchVectorSQLExprPrefix4 missing D weight fields: %s", expr4)
	}
	if !strings.Contains(expr4, "CASE WHEN strpos(v.a_text, '.') > 0 OR strpos(v.a_text, '_') > 0") {
		t.Errorf("SearchVectorSQLExprPrefix4 missing conditional regexp_replace guard: %s", expr4)
	}

	nonEmpty := NonEmptyStrings(nil, new(""), new("A"), new("B"))
	if !slices.Equal(nonEmpty, []string{"A", "B"}) {
		t.Errorf("NonEmptyStrings = %v, want [A B]", nonEmpty)
	}

	relVec, err := PrepareReleaseSearchVector("東方", new("Circle"), new(""), new("CAT-01"), nil, new("Note"))
	if err != nil {
		t.Fatalf("PrepareReleaseSearchVector error: %v", err)
	}
	if relVec.AText != "東方" || relVec.ARomaji != "touhou" || relVec.BText != "Circle" || relVec.CText != "" || relVec.DText != "CAT-01 Note" {
		t.Errorf("unexpected PrepareReleaseSearchVector fields: %+v", relVec)
	}
}

func TestWakeupWithPing(t *testing.T) {
	var buf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, &slog.HandlerOptions{Level: slog.LevelWarn})))
	t.Cleanup(func() { slog.SetDefault(prev) })

	sentinel := errors.New("connection refused")
	attempts := 0
	start := time.Now()
	err := wakeupWithPing(context.Background(), 1, func(context.Context) error {
		attempts++
		return sentinel
	})
	elapsed := time.Since(start)

	if !errors.Is(err, sentinel) {
		t.Fatalf("wakeupWithPing err = %v, want wrapped %v", err, sentinel)
	}
	if attempts != 1 {
		t.Fatalf("attempts = %d, want 1", attempts)
	}
	if elapsed >= 500*time.Millisecond {
		t.Fatalf("wakeupWithPing slept on final attempt: elapsed=%v", elapsed)
	}
	if strings.Contains(buf.String(), "retrying in 1s") {
		t.Fatalf("unexpected retry log on final attempt: %q", buf.String())
	}

	// Succeed on second attempt.
	buf.Reset()
	attempts = 0
	err = wakeupWithPing(context.Background(), 2, func(context.Context) error {
		attempts++
		if attempts == 1 {
			return sentinel
		}
		return nil
	})
	if err != nil {
		t.Fatalf("expected nil on second attempt, got %v", err)
	}
	if attempts != 2 {
		t.Fatalf("attempts = %d, want 2", attempts)
	}
	if !strings.Contains(buf.String(), "retrying in 1s") {
		t.Fatalf("expected retry log on first failure, got %q", buf.String())
	}
}

type fakeQuerier struct {
	deletedIDs []int32
}

func (f *fakeQuerier) Exec(_ context.Context, _ string, arguments ...any) (pgconn.CommandTag, error) {
	if len(arguments) > 0 {
		if ids, ok := arguments[0].([]int32); ok {
			f.deletedIDs = append(f.deletedIDs, ids...)
		}
	}
	return pgconn.CommandTag{}, nil
}

func (f *fakeQuerier) Query(_ context.Context, _ string, _ ...any) (pgx.Rows, error) {
	return nil, nil
}

func (f *fakeQuerier) QueryRow(_ context.Context, _ string, _ ...any) pgx.Row {
	return nil
}

func TestDeleteStaleDiscord(t *testing.T) {
	type row struct {
		id     int32
		source model.EntrySource
		key    string
	}
	existing := []row{
		{id: 1, source: model.SourceDiscord, key: "keep"},
		{id: 2, source: model.SourceDiscord, key: "stale"},
		{id: 3, source: model.SourceWeb, key: ""},
		{id: 4, source: model.SourceWeb, key: "absent-web-with-msg-id"},
	}
	incoming := map[string]struct{}{
		"keep": {},
	}
	q := &fakeQuerier{}
	deleted, err := DeleteStaleDiscord(context.Background(), q, "shared_release", "id", existing, incoming, func(r row) (int32, model.EntrySource, string) {
		return r.id, r.source, r.key
	}, 100)
	if err != nil {
		t.Fatalf("DeleteStaleDiscord error: %v", err)
	}
	if deleted != 1 {
		t.Errorf("deleted = %d, want 1", deleted)
	}
	if !slices.Equal(q.deletedIDs, []int32{2}) {
		t.Errorf("deletedIDs = %v, want [2]", q.deletedIDs)
	}
}
