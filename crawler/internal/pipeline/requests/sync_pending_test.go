package requests

import (
	"strings"
	"testing"

	"github.com/Curstantine/dcidxr/crawler/internal/db"
)

func TestPrepareRequestSearchFields(t *testing.T) {
	artist := "東京アクティブNEETs"
	event := "C104"
	catalog := "ABCD-0001"
	genre := "Touhou Jazz"
	notes := "Looking for CD rip"

	fields, err := db.PrepareReleaseSearchVector("東方爆音ジャズ", &artist, &event, &catalog, &genre, &notes)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if fields.AText != "東方爆音ジャズ" {
		t.Errorf("AText = %q, want %q", fields.AText, "東方爆音ジャズ")
	}
	if fields.ARomaji == "" {
		t.Error("expected non-empty ARomaji for Japanese title")
	}
	if fields.BText != artist {
		t.Errorf("BText = %q, want %q", fields.BText, artist)
	}
	if fields.BRomaji == "" {
		t.Error("expected non-empty BRomaji for Japanese artist")
	}
	if fields.CText != "C104" {
		t.Errorf("CText = %q, want %q", fields.CText, "C104")
	}
	for _, want := range []string{catalog, genre, notes} {
		if !strings.Contains(fields.DText, want) {
			t.Errorf("DText = %q, want substring %q", fields.DText, want)
		}
	}
}

func TestPrepareRequestSearchFieldsNilOptionals(t *testing.T) {
	empty := ""
	fields, err := db.PrepareReleaseSearchVector("Test Album", &empty, nil, nil, nil, nil)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if fields.AText != "Test Album" {
		t.Errorf("AText = %q, want %q", fields.AText, "Test Album")
	}
	if fields.BText != "" || fields.CText != "" || fields.DText != "" {
		t.Errorf("expected empty optional fields, got B=%q C=%q D=%q", fields.BText, fields.CText, fields.DText)
	}
}
