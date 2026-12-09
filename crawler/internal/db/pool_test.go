package db

import (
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
