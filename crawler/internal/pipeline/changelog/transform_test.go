package changelog

import (
	"testing"

	"github.com/Curstantine/dcidxr/crawler/internal/model"
)

func TestCollectEntries(t *testing.T) {
	edited := "2025-02-02T10:00:00Z"
	messages := []model.DiscordMessage{
		{
			ID:              "300",
			Type:            "Default",
			Timestamp:       "2025-02-01T10:00:00Z",
			TimestampEdited: &edited,
			Content:         "Added:\n\n> **IOSYS**\n> [2024] IOSYS — Album One\n\nprev = MP3 | Upgraded to lossless\n\nhttps://discord.com/channels/1/701432222187782174/555666",
		},
		{
			ID:        "301",
			Type:      "ChannelPinnedMessage",
			Timestamp: "2025-02-01T10:05:00Z",
			Content:   "Pinned message",
		},
	}

	entries, err := CollectEntries(t.Context(), messages)
	if err != nil {
		t.Fatalf("CollectEntries error: %v", err)
	}
	if len(entries) != 1 {
		t.Fatalf("expected 1 entry, got %d", len(entries))
	}

	e := entries[0]
	if e.Action != model.ActionAdded {
		t.Errorf("Action = %q, want added", e.Action)
	}
	if e.CircleName == nil || *e.CircleName != "IOSYS" {
		t.Errorf("CircleName = %v, want IOSYS", e.CircleName)
	}
	if e.CollectionMessageID == nil || *e.CollectionMessageID != "555666" {
		t.Errorf("CollectionMessageID = %v, want 555666", e.CollectionMessageID)
	}
	if e.PreviousFormat == nil || *e.PreviousFormat != "MP3" {
		t.Errorf("PreviousFormat = %v, want MP3", e.PreviousFormat)
	}
	if e.Notes == nil || *e.Notes != "Upgraded to lossless" {
		t.Errorf("Notes = %v, want 'Upgraded to lossless'", e.Notes)
	}
	if e.ModifiedAt == nil || *e.ModifiedAt != edited {
		t.Errorf("ModifiedAt = %v, want %q", e.ModifiedAt, edited)
	}
}

func TestCollectEntriesKeepsSubsequentBoldQuoteLines(t *testing.T) {
	messages := []model.DiscordMessage{
		{
			ID:        "400",
			Type:      "Default",
			Timestamp: "2025-03-01T10:00:00Z",
			Content:   "Added:\n> **IOSYS**\n> **Bonus Disc**\n> [2025] IOSYS — Album Two",
		},
		{
			ID:        "401",
			Type:      "Default",
			Timestamp: "2025-03-02T10:00:00Z",
			Content:   "Updated info:\n> **IOSYS**\n> **Important Note**",
		},
	}

	entries, err := CollectEntries(t.Context(), messages)
	if err != nil {
		t.Fatalf("CollectEntries error: %v", err)
	}
	if len(entries) != 2 {
		t.Fatalf("expected 2 entries, got %d: %+v", len(entries), entries)
	}

	added := entries[0]
	if added.CircleName == nil || *added.CircleName != "IOSYS" {
		t.Errorf("added.CircleName = %v, want IOSYS", added.CircleName)
	}
	if len(added.Releases) != 2 || added.Releases[0] != "**Bonus Disc**" || added.Releases[1] != "[2025] IOSYS — Album Two" {
		t.Errorf("added.Releases = %+v, want [**Bonus Disc**, [2025] IOSYS — Album Two]", added.Releases)
	}

	updated := entries[1]
	if updated.CircleName == nil || *updated.CircleName != "IOSYS" {
		t.Errorf("updated.CircleName = %v, want IOSYS", updated.CircleName)
	}
	if updated.Notes == nil || *updated.Notes != "Updated info:\n**Important Note**" {
		t.Errorf("updated.Notes = %v, want 'Updated info:\\n**Important Note**'", updated.Notes)
	}
}
