package dedupe

import (
	"slices"
	"testing"
)

func TestRemapImageKeysPreservesOrderAndCollapsesDuplicates(t *testing.T) {
	mapping := map[string]string{
		"misc/1/a.webp":   "covers/aa/hashA.webp",
		"ost/2/b.webp":    "covers/aa/hashA.webp",
		"upload/3/c.webp": "covers/bb/hashB.webp",
	}

	in := []string{
		"misc/1/a.webp",
		"upload/3/c.webp",
		"ost/2/b.webp",
		"covers/cc/hashC.webp",
		"covers/cc/hashC.webp",
	}
	want := []string{
		"covers/aa/hashA.webp",
		"covers/bb/hashB.webp",
		"covers/cc/hashC.webp",
	}

	got := remapImageKeys(in, mapping)
	if !slices.Equal(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}

	if got := remapImageKeys(nil, mapping); got != nil {
		t.Errorf("expected nil for nil input, got %v", got)
	}
}
