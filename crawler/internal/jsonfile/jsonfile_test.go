package jsonfile

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWriteAndReadRoundTrip(t *testing.T) {
	type sample struct {
		Name string `json:"name"`
		URL  string `json:"url"`
	}

	p := filepath.Join(t.TempDir(), "nested", "data.json")
	in := sample{Name: "A & B", URL: "https://example.com?a=1&b=2"}
	if err := Write(p, in); err != nil {
		t.Fatalf("Write failed: %v", err)
	}

	raw, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), `\u0026`) {
		t.Errorf("expected HTML escaping disabled, got %s", raw)
	}

	got, err := Read[sample](p)
	if err != nil {
		t.Fatalf("Read failed: %v", err)
	}
	if got != in {
		t.Errorf("Read = %+v, want %+v", got, in)
	}

	// Overwrite atomically.
	in.Name = "Updated"
	if err := Write(p, in); err != nil {
		t.Fatalf("overwrite failed: %v", err)
	}
	got, err = Read[sample](p)
	if err != nil || got.Name != "Updated" {
		t.Fatalf("after overwrite: got=%+v, err=%v", got, err)
	}
}

func TestReadOptional(t *testing.T) {
	dir := t.TempDir()

	_, ok, err := ReadOptional[map[string]string](filepath.Join(dir, "missing.json"))
	if err != nil || ok {
		t.Fatalf("missing file: ok=%v, err=%v; want ok=false, err=nil", ok, err)
	}

	badPath := filepath.Join(dir, "bad.json")
	if err := os.WriteFile(badPath, []byte("{not-json"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := ReadOptional[map[string]string](badPath); err == nil || ok {
		t.Fatalf("expected invalid JSON error, got ok=%v, err=%v", ok, err)
	}
}
