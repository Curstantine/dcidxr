package missing

import (
	"testing"

	"github.com/Curstantine/dcidxr/crawler/internal/model"
)

func TestCollectMissingDiscographies(t *testing.T) {
	edited := "2025-04-01T10:00:00Z"
	messages := []model.DiscordMessage{
		{
			ID:        "200",
			Timestamp: "2025-01-01T10:00:00Z",
			Content:   "**Missing from discography of Circle X**\n__Lossless__\n```\n[2020] Album A\n[2021] Album B\n```\nSome note here",
		},
		{
			ID:              "201",
			Timestamp:       "2025-02-01T10:00:00Z",
			TimestampEdited: &edited,
			Content:         "__100% Log (EAC)__\n```\n[2022] Album C\n```",
		},
		{
			ID:        "202",
			Timestamp: "2025-05-01T10:00:00Z",
			Content:   "...",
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
	if d.CreatedAt == nil || *d.CreatedAt != "2025-01-01T10:00:00Z" {
		t.Errorf("CreatedAt = %v, want 2025-01-01T10:00:00Z", d.CreatedAt)
	}
	if d.ModifiedAt == nil || *d.ModifiedAt != edited {
		t.Errorf("ModifiedAt = %v, want %q", d.ModifiedAt, edited)
	}
}

func TestCollectMissingDiscographiesContinuationMessageIDWithNextHeader(t *testing.T) {
	messages := []model.DiscordMessage{
		{
			ID:        "300",
			Timestamp: "2025-01-01T10:00:00Z",
			Content:   "**Missing from discography of Circle A**\n__Lossless__\n```\n[2020] Album A1\n```",
		},
		{
			ID:        "301",
			Timestamp: "2025-01-02T10:00:00Z",
			Content:   "```\n[2021] Album A2\n```\n**Missing from discography of Circle B**\n__Lossless__\n```\n[2022] Album B1\n```",
		},
	}

	got := CollectMissingDiscographies(messages)
	if len(got) != 2 {
		t.Fatalf("expected 2 discographies, got %d: %+v", len(got), got)
	}
	a, b := got[0], got[1]
	if a.CircleName != "Circle A" || len(a.Releases) != 2 {
		t.Fatalf("unexpected Circle A: %+v", a)
	}
	if len(a.MessageIDs) != 2 || a.MessageIDs[0] != "300" || a.MessageIDs[1] != "301" {
		t.Errorf("Circle A MessageIDs = %v, want [300 301]", a.MessageIDs)
	}
	if b.CircleName != "Circle B" || len(b.Releases) != 1 {
		t.Fatalf("unexpected Circle B: %+v", b)
	}
	if len(b.MessageIDs) != 1 || b.MessageIDs[0] != "301" {
		t.Errorf("Circle B MessageIDs = %v, want [301]", b.MessageIDs)
	}
}
