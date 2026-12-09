package r2

import (
	"strings"
	"testing"

	"github.com/Curstantine/dcidxr/crawler/internal/config"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
)

func TestBuildImageKeyAndMissingConfig(t *testing.T) {
	if got := BuildImageKey(model.ShareMisc, "123", "456"); got != "misc/123/456.webp" {
		t.Errorf("BuildImageKey = %q, want misc/123/456.webp", got)
	}

	_, err := NewClient(t.Context(), config.R2Config{AccountID: "acc"})
	if err == nil || !strings.Contains(err.Error(), "R2_ACCESS_KEY_ID") {
		t.Fatalf("expected missing R2 env error, got %v", err)
	}
}
