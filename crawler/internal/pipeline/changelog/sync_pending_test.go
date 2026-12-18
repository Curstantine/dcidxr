package changelog

import "testing"

func TestPrepareChangeLogSearchFields(t *testing.T) {
	circle := "東方"
	prev := "MP3 320"
	note := "テスト"
	fields, err := prepareChangeLogSearchFields(&circle, []string{"紅魔郷"}, &prev, &note)
	if err != nil {
		t.Fatalf("prepareChangeLogSearchFields error: %v", err)
	}
	if fields.AText != "東方" || fields.ARomaji != "touhou" {
		t.Errorf("A fields = (%q, %q), want (東方, touhou)", fields.AText, fields.ARomaji)
	}
	if fields.BText != "紅魔郷" || fields.BRomaji == "" {
		t.Errorf("B fields = (%q, %q), want non-empty romaji", fields.BText, fields.BRomaji)
	}
	if fields.CText != "MP3 320 テスト" || fields.CRomaji != "tesuto" {
		t.Errorf("C fields = (%q, %q), want (MP3 320 テスト, tesuto)", fields.CText, fields.CRomaji)
	}
}
