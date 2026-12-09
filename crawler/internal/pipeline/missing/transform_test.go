package missing

import (
	"testing"

	"github.com/Curstantine/dcidxr/crawler/internal/model"
)

func TestCollectMissingDiscographies(t *testing.T) {
	messages := []model.DiscordMessage{
		{
			ID:      "200",
			Content: "**Missing from discography of Circle X**\n__Lossless__\n```\n[2020] Album A\n[2021] Album B\n```\nSome note here",
		},
		{
			ID:      "201",
			Content: "__100% Log (EAC)__\n```\n[2022] Album C\n```",
		},
		{
			ID:      "202",
			Content: "...",
		},
	}

	got := CollectMissingDiscographies(messages)
	if len(got) != 1 {
		t.Fatalf("expected 1 discography, got %d", len(got))
	}
	d := got[0]
	if d.CircleName != "Circle X" {
		t.Errorf("CircleName = %q, want Circle X", d.CircleName)
	}
	if len(d.MessageIDs) != 2 || d.MessageIDs[0] != "200" || d.MessageIDs[1] != "201" {
		t.Errorf("MessageIDs = %v, want [200 201]", d.MessageIDs)
	}
	if len(d.Releases) != 3 {
		t.Fatalf("expected 3 releases, got %d", len(d.Releases))
	}
	if d.Releases[0].Format != model.MissingLossless || d.Releases[2].Format != model.MissingLog100 {
		t.Errorf("unexpected release formats: %+v", d.Releases)
	}
	if d.Notes == nil || *d.Notes != "Some note here" {
		t.Errorf("Notes = %v, want 'Some note here'", d.Notes)
	}
}
