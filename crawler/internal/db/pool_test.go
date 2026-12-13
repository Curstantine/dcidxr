package db

import (
	"slices"
	"strings"
	"testing"

	"github.com/Curstantine/dcidxr/crawler/internal/work"
)

func TestIsManualMessageIDAndEntryKey(t *testing.T) {
	if !IsManualMessageID("manual-123") || IsManualMessageID("123456") {
		t.Error("IsManualMessageID mismatch")
	}
	if got := EntryKey("msg1", 2); got != "msg1:2" {
		t.Errorf("EntryKey = %q, want msg1:2", got)
	}
}

func TestCircleLookupResolve(t *testing.T) {
	lookup := &CircleLookup{
		byName: map[string]int32{
			"alice margatroid": 10,
			"iosys":            20,
		},
	}

	if id, ok := lookup.Resolve("  Alice Margatroid "); !ok || id != 10 {
		t.Errorf("Resolve exact = (%d, %v), want (10, true)", id, ok)
	}
	if id, ok := lookup.Resolve("IOSYS (Missing 2)"); !ok || id != 20 {
		t.Errorf("Resolve base = (%d, %v), want (20, true)", id, ok)
	}
	if _, ok := lookup.Resolve("Unknown"); ok {
		t.Error("expected Unknown to return false")
	}

	if ptr := lookup.ResolvePtr(nil); ptr != nil {
		t.Errorf("ResolvePtr(nil) = %v, want nil", ptr)
	}
	if ptr := lookup.ResolvePtr(new("iosys")); !work.PtrEqual(ptr, new(int32(20))) {
		t.Errorf("ResolvePtr(iosys) = %v, want 20", ptr)
	}
}

func TestCircleBaseNamesAndNewCircleLookup(t *testing.T) {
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
	})

	if id, ok := lookup.Resolve("Black Onyx"); !ok || id != 1 {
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
}

func TestSearchVectorAndPrepare(t *testing.T) {
	expr := SearchVectorSQLExpr("$1", "$2", "$3", "$4", "$5", "$6")
	if !strings.Contains(expr, "setweight(to_tsvector('simple', $1), 'A')") ||
		!strings.Contains(expr, "setweight(to_tsvector('simple', $6), 'C')") {
		t.Errorf("unexpected SearchVectorSQLExpr: %s", expr)
	}

	vec, err := PrepareWeightedSearchVector(
		[]string{"東方", "東方"},
		[]string{"Album"},
		[]string{"Note"},
	)
	if err != nil {
		t.Fatalf("PrepareWeightedSearchVector error: %v", err)
	}
	if vec.AText != "東方" || vec.ARomaji != "touhou" || vec.BText != "Album" || vec.BRomaji != "" || vec.CText != "Note" {
		t.Errorf("unexpected WeightedSearchFields: %+v", vec)
	}
}
