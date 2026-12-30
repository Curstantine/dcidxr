package r2

import (
	"strings"
	"testing"
)

func TestHashAndContentAddressedKey(t *testing.T) {
	hash := HashBytesSHA256([]byte("dcidxr"))
	if len(hash) != 64 {
		t.Fatalf("hash length = %d, want 64", len(hash))
	}
	if hash != strings.ToLower(hash) {
		t.Errorf("expected lowercase hex hash, got %q", hash)
	}

	key := BuildContentAddressedKey(hash)
	want := "covers/" + hash[:2] + "/" + hash + ".webp"
	if key != want {
		t.Errorf("BuildContentAddressedKey = %q, want %q", key, want)
	}
	if !IsContentAddressedKey(key) {
		t.Errorf("expected IsContentAddressedKey(%q) to be true", key)
	}

	if got := BuildContentAddressedKey(strings.ToUpper(hash)); got != want {
		t.Errorf("uppercase input normalized to %q, want %q", got, want)
	}

	invalid := []string{
		"",
		"misc/123/456.webp",
		"covers/ab/short.webp",
		"covers/AB/" + hash + ".webp",
		"covers/" + hash[:2] + "/" + hash + ".jpg",
		"covers/../" + hash[:2] + "/" + hash + ".webp",
		"/covers/" + hash[:2] + "/" + hash + ".webp",
	}
	for _, k := range invalid {
		if IsContentAddressedKey(k) {
			t.Errorf("expected IsContentAddressedKey(%q) to be false", k)
		}
	}
}
