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
