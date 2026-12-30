package romaji

import (
	"sync"
	"testing"
	"unicode/utf8"
)

func TestHasJapanese(t *testing.T) {
	if hasJapanese("Hello World 123") {
		t.Fatal("expected ASCII to return false")
	}
	for _, s := range []string{"東方", "とうほう", "トウホウ", "カタカナー", "東京Project"} {
		if !hasJapanese(s) {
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
		{"っちゃ", "tcha"},
		{"っしょ", "ssho"},
		{"ふぁ", "fa"},
		{"コーヒー", "kohi"},
	}
	for _, tc := range cases {
		got := kanaToRomaji(tc.in)
		if got != tc.want {
			t.Errorf("kanaToRomaji(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestKatakanaToHiraganaCapacity(t *testing.T) {
	in := "トウホウプロジェクト"
	got := katakanaToHiragana(in)
	wantCap := utf8.RuneCountInString(in)
	if cap(got) != wantCap {
		t.Errorf("cap(katakanaToHiragana(%q)) = %d, want %d (byte len=%d)", in, cap(got), wantCap, len(in))
	}
	if string(got) != "とうほうぷろじぇくと" {
		t.Errorf("katakanaToHiragana(%q) = %q", in, string(got))
	}
}

func TestRomajiIfJapaneseAndConcurrency(t *testing.T) {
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

	var wg sync.WaitGroup
	inputs := []string{"東方紅魔郷", "上海アリス幻樂団", "東京", "幻想郷"}
	for range 16 {
		wg.Go(func() {
			for _, in := range inputs {
				out, ok, err := RomajiIfJapanese(in, true)
				if err != nil || !ok || out == "" {
					t.Errorf("concurrent RomajiIfJapanese(%q) = (%q, %v, %v)", in, out, ok, err)
				}
			}
		})
	}
	wg.Wait()
}
