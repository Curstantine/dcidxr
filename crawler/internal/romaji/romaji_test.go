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

	got, err := GetRomaji("東方")
	if err != nil {
		t.Fatalf("GetRomaji failed: %v", err)
	}
	if got != "touhou" {
		t.Errorf("GetRomaji(\"東方\") = %q, want \"touhou\"", got)
	}

	var wg sync.WaitGroup
	inputs := []string{"東方紅魔郷", "上海アリス幻樂団", "東京", "English Title", "幻想郷"}
	for range 16 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for _, in := range inputs {
				out, err := GetRomaji(in)
				if err != nil {
					t.Errorf("concurrent GetRomaji(%q) error: %v", in, err)
				}
				if out == "" {
					t.Errorf("concurrent GetRomaji(%q) returned empty", in)
				}
			}
		}()
	}
	wg.Wait()
}
