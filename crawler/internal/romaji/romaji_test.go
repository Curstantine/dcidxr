package romaji

import (
	"sync"
	"testing"
)

func TestHasJapanese(t *testing.T) {
	if HasJapanese("Hello World 123") {
		t.Fatal("expected ASCII to return false")
	}
	for _, s := range []string{"東方", "とうほう", "トウホウ", "カタカナー", "東京Project"} {
		if !HasJapanese(s) {
			t.Fatalf("expected %q to return true", s)
		}
	}
}

func TestKanaToRomaji(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"とうほう", "touhou"},
		{"トウホウ", "touhou"},
		{"きゃきゅきょ", "kyakyukyo"},
		{"ちょっと", "chotto"},
		{"っち", "tchi"},
		{"コーヒー", "kohi"},
	}
	for _, tc := range cases {
		got := KanaToRomaji(tc.in)
		if got != tc.want {
			t.Errorf("KanaToRomaji(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestToRomajiKanjiAndConcurrency(t *testing.T) {
	if err := Init(); err != nil {
		t.Fatalf("Init failed: %v", err)
	}

	got, err := Romaji("東方")
	if err != nil {
		t.Fatalf("Romaji failed: %v", err)
	}
	if got != "touhou" {
		t.Errorf("Romaji(\"東方\") = %q, want \"touhou\"", got)
	}

	var wg sync.WaitGroup
	inputs := []string{"東方紅魔郷", "上海アリス幻樂団", "東京", "English Title", "幻想郷"}
	for range 16 {
		wg.Go(func() {
			for _, in := range inputs {
				out, err := Romaji(in)
				if err != nil {
					t.Errorf("concurrent Romaji(%q) error: %v", in, err)
				}
				if out == "" {
					t.Errorf("concurrent Romaji(%q) returned empty", in)
				}
			}
		})
	}
	wg.Wait()
}

func TestRomajiIfJapanese(t *testing.T) {
	ClearCache()
	if err := Init(); err != nil {
		t.Fatalf("Init failed: %v", err)
	}

	// Non-Japanese string returns ("", false, nil) without caching.
	if got, ok, err := RomajiIfJapanese("English Title 123", true); err != nil || ok || got != "" {
		t.Fatalf("RomajiIfJapanese ASCII = (%q, %v, %v), want (\"\", false, nil)", got, ok, err)
	}

	// Uncached Japanese conversion should not populate cache.
	got, ok, err := RomajiIfJapanese("東京", false)
	if err != nil || !ok || got != "toukyou" {
		t.Fatalf("RomajiIfJapanese uncached = (%q, %v, %v), want (\"toukyou\", true, nil)", got, ok, err)
	}
	if _, cached := cache.Load("東京"); cached {
		t.Fatal("expected useCache=false not to store in cache")
	}

	// Cached Japanese conversion should populate cache and return same result on hit.
	got, ok, err = RomajiIfJapanese("東方", true)
	if err != nil || !ok || got != "touhou" {
		t.Fatalf("RomajiIfJapanese cached = (%q, %v, %v), want (\"touhou\", true, nil)", got, ok, err)
	}
	if _, cached := cache.Load("東方"); !cached {
		t.Fatal("expected useCache=true to store in cache")
	}
	got2, ok2, err2 := RomajiIfJapanese("東方", true)
	if err2 != nil || !ok2 || got2 != "touhou" {
		t.Fatalf("RomajiIfJapanese cache hit = (%q, %v, %v), want (\"touhou\", true, nil)", got2, ok2, err2)
	}
}
