package sharing

import (
	"testing"

	"github.com/Curstantine/dcidxr/crawler/internal/model"
)

func TestParseSharingMessages(t *testing.T) {
	parentEdited := "2025-03-02T12:00:00Z"
	messages := []model.DiscordMessage{
		{
			ID:              "400",
			Type:            "Default",
			Timestamp:       "2025-03-01T12:00:00Z",
			TimestampEdited: &parentEdited,
			Author:          &model.DiscordAuthor{Name: "user1", Nickname: "Uploader"},
			Content:         "[C105] [Circle Z] Best Album [FLAC] {CZ-001}\nGenre: Electronic\nDL: https://mega.nz/file/abc#xyz\nInfo: https://vgmdb.net/album/42\nArchive pass: secret\n@someuser",
			Attachments: []model.DiscordAttachment{
				{ID: "att1", URL: "https://cdn.discordapp.com/attachments/1/2/cover.png", FileName: "cover.png", FileSizeBytes: 1234},
				{ID: "att2", URL: "https://cdn.discordapp.com/attachments/1/2/booklet.pdf", FileName: "booklet.pdf", FileSizeBytes: 5678},
			},
		},
		{
			ID:        "401",
			Type:      "Reply",
			Timestamp: "2025-03-01T12:05:00Z",
			Reference: &model.DiscordReference{MessageID: "400"},
			Content:   "Mirror: https://pixeldrain.com/u/123456",
		},
	}

	releases, err := ParseSharingMessages(t.Context(), messages)
	if err != nil {
		t.Fatalf("ParseSharingMessages error: %v", err)
	}
	if len(releases) != 2 {
		t.Fatalf("expected 2 releases, got %d", len(releases))
	}

	r := releases[0]
	if r.Event == nil || *r.Event != "C105" {
		t.Errorf("Event = %v, want C105", r.Event)
	}
	if r.Artist == nil || *r.Artist != "Circle Z" {
		t.Errorf("Artist = %v, want Circle Z", r.Artist)
	}
	if r.Album == nil || *r.Album != "Best Album" {
		t.Errorf("Album = %v, want Best Album", r.Album)
	}
	if r.Catalog == nil || *r.Catalog != "CZ-001" {
		t.Errorf("Catalog = %v, want CZ-001", r.Catalog)
	}
	if r.FormatKind != model.FormatLossless {
		t.Errorf("FormatKind = %q, want lossless", r.FormatKind)
	}
	if r.Genre == nil || *r.Genre != "Electronic" {
		t.Errorf("Genre = %v, want Electronic", r.Genre)
	}
	if len(r.DownloadLinks) != 1 || len(r.InfoLinks) != 1 || len(r.Attachments) != 1 {
		t.Errorf("unexpected links/attachments counts: dl=%d info=%d att=%d", len(r.DownloadLinks), len(r.InfoLinks), len(r.Attachments))
	}
	if r.Notes == nil || *r.Notes != "Archive pass: secret" {
		t.Errorf("Notes = %v, want 'Archive pass: secret'", r.Notes)
	}

	if releases[1].Title != "Re: "+r.Title {
		t.Errorf("reply Title = %q, want Re: %q", releases[1].Title, r.Title)
	}
	if r.ModifiedAt == nil || *r.ModifiedAt != parentEdited {
		t.Errorf("parent ModifiedAt = %v, want %q", r.ModifiedAt, parentEdited)
	}
	if releases[1].ModifiedAt == nil || *releases[1].ModifiedAt != parentEdited {
		t.Errorf("reply ModifiedAt = %v, want %q", releases[1].ModifiedAt, parentEdited)
	}
}
