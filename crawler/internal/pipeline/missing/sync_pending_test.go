package missing

import "testing"

func TestPrepareMissingSearchFields(t *testing.T) {
	note := "テスト"
	fields, err := prepareMissingSearchFields(
		"東方",
		[]releaseSigItem{
			{content: "紅魔郷"},
			{content: "妖々夢"},
		},
		&note,
	)
	if err != nil {
		t.Fatalf("prepareMissingSearchFields error: %v", err)
	}
	if fields.AText != "東方" || fields.ARomaji != "touhou" {
		t.Errorf("A fields = (%q, %q), want (東方, touhou)", fields.AText, fields.ARomaji)
	}
	if fields.BText != "紅魔郷 妖々夢" || fields.BRomaji == "" {
		t.Errorf("B fields = (%q, %q), want non-empty romaji", fields.BText, fields.BRomaji)
	}
	if fields.CText != "テスト" || fields.CRomaji != "tesuto" {
		t.Errorf("C fields = (%q, %q), want (テスト, tesuto)", fields.CText, fields.CRomaji)
	}
}
