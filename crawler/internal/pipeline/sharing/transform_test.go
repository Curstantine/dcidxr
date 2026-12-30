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

func TestParseSharingMessagesMarkdownHyperlinks(t *testing.T) {
	messages := []model.DiscordMessage{
		{
			ID:        "500",
			Type:      "Default",
			Timestamp: "2025-04-01T10:00:00Z",
			Content: "[Circle A - Hyper Album {CA-001}](https://www.discogs.com/release/123) [CD-FLAC]\n" +
				"DL [MEGA](<https://mega.nz/file/abc_(1)#xyz>)\n" +
				"Infos: [MusicBrainz](<https://musicbrainz.org/release/1>) | [Bandcamp](<https://circle.bandcamp.com/album/hyper>)\n" +
				"Sites: [Official](<https://example.com/site>)\n" +
				"This [release](<https://example.com/a>) matches [Apple Music](<https://music.apple.com/jp/album/1>).",
		},
		{
			ID:        "501",
			Type:      "Default",
			Timestamp: "2025-04-01T11:00:00Z",
			Content: "Circle B — Multi Link [WEB-FLAC]\n" +
				"# [FLAC](https://pixeldrain.com/u/a) • [MP3](https://pixeldrain.com/u/b)\n" +
				"DL:\n" +
				"[MEGA](https://mega.nz/file/def#uvw) | [Mirror](https://custom.example/file.7z)\n" +
				"Check [Mirror](https://custom.example/blog) for details",
		},
		{
			ID:        "502",
			Type:      "Default",
			Timestamp: "2025-04-01T12:00:00Z",
			Content: "Circle C — Standalone Custom DL [WEB-FLAC]\n" +
				"[Download](https://custom.example/album.7z)\n" +
				"[Download](https://circle.bandcamp.com/album/x)",
		},
		{
			ID:        "503",
			Type:      "Reply",
			Timestamp: "2025-04-01T12:05:00Z",
			Reference: &model.DiscordReference{MessageID: "502"},
			Content:   "[Here is FLAC](<https://pixeldrain.com/u/abc>)",
		},
	}

	releases, err := ParseSharingMessages(t.Context(), messages)
	if err != nil {
		t.Fatalf("ParseSharingMessages error: %v", err)
	}
	if len(releases) != 4 {
		t.Fatalf("expected 4 releases, got %d", len(releases))
	}

	// 500: hyperlinked headline + angle-bracket markdown links + prose notes
	r0 := releases[0]
	if r0.Title != "Circle A - Hyper Album {CA-001} [CD-FLAC]" {
		t.Errorf("r0.Title = %q", r0.Title)
	}
	if r0.Artist == nil || *r0.Artist != "Circle A" {
		t.Errorf("r0.Artist = %v, want Circle A", r0.Artist)
	}
	if r0.Catalog == nil || *r0.Catalog != "CA-001" {
		t.Errorf("r0.Catalog = %v, want CA-001", r0.Catalog)
	}
	if r0.Format == nil || *r0.Format != "CD-FLAC" {
		t.Errorf("r0.Format = %v, want CD-FLAC", r0.Format)
	}
	if len(r0.DownloadLinks) != 1 || r0.DownloadLinks[0].URL != "https://mega.nz/file/abc_(1)#xyz" || r0.DownloadLinks[0].Label == nil || *r0.DownloadLinks[0].Label != "MEGA" {
		t.Errorf("r0.DownloadLinks = %+v", r0.DownloadLinks)
	}
	wantInfo0 := []model.SharedInfoLinkEntry{
		{Label: "Circle A - Hyper Album {CA-001}", URL: "https://www.discogs.com/release/123"},
		{Label: "MusicBrainz", URL: "https://musicbrainz.org/release/1"},
		{Label: "Bandcamp", URL: "https://circle.bandcamp.com/album/hyper"},
		{Label: "Official", URL: "https://example.com/site"},
		{Label: "release", URL: "https://example.com/a"},
		{Label: "Apple Music", URL: "https://music.apple.com/jp/album/1"},
	}
	if len(r0.InfoLinks) != len(wantInfo0) {
		t.Fatalf("r0.InfoLinks len = %d, want %d: %+v", len(r0.InfoLinks), len(wantInfo0), r0.InfoLinks)
	}
	for i, w := range wantInfo0 {
		if r0.InfoLinks[i] != w {
			t.Errorf("r0.InfoLinks[%d] = %+v, want %+v", i, r0.InfoLinks[i], w)
		}
	}
	if r0.Notes == nil || *r0.Notes != "This release matches Apple Music." {
		t.Errorf("r0.Notes = %v, want 'This release matches Apple Music.'", r0.Notes)
	}

	// 501: multi-link separators & pending DL section & prose Mirror stays info link
	r1 := releases[1]
	if len(r1.DownloadLinks) != 4 {
		t.Fatalf("r1.DownloadLinks len = %d, want 4: %+v", len(r1.DownloadLinks), r1.DownloadLinks)
	}
	wantDLLabels1 := []string{"FLAC", "MP3", "MEGA", "Mirror"}
	for i, w := range wantDLLabels1 {
		if r1.DownloadLinks[i].Label == nil || *r1.DownloadLinks[i].Label != w {
			t.Errorf("r1.DownloadLinks[%d].Label = %v, want %q", i, r1.DownloadLinks[i].Label, w)
		}
	}
	if len(r1.InfoLinks) != 1 || r1.InfoLinks[0].Label != "Mirror" || r1.InfoLinks[0].URL != "https://custom.example/blog" {
		t.Errorf("r1.InfoLinks = %+v", r1.InfoLinks)
	}
	if r1.Notes == nil || *r1.Notes != "Check Mirror for details" {
		t.Errorf("r1.Notes = %v, want 'Check Mirror for details'", r1.Notes)
	}

	// 502: standalone unlabeled [Download] on custom host vs info-only host
	r2 := releases[2]
	if len(r2.DownloadLinks) != 1 || r2.DownloadLinks[0].URL != "https://custom.example/album.7z" || r2.DownloadLinks[0].Label == nil || *r2.DownloadLinks[0].Label != "Download" {
		t.Errorf("r2.DownloadLinks = %+v", r2.DownloadLinks)
	}
	if len(r2.InfoLinks) != 1 || r2.InfoLinks[0].URL != "https://circle.bandcamp.com/album/x" || r2.InfoLinks[0].Label != "Download" {
		t.Errorf("r2.InfoLinks = %+v", r2.InfoLinks)
	}

	// 503: reply with only markdown download link resolves parent title
	r3 := releases[3]
	if r3.Title != "Re: "+r2.Title {
		t.Errorf("r3.Title = %q, want %q", r3.Title, "Re: "+r2.Title)
	}
	if len(r3.DownloadLinks) != 1 || r3.DownloadLinks[0].Label == nil || *r3.DownloadLinks[0].Label != "Here is FLAC" {
		t.Errorf("r3.DownloadLinks = %+v", r3.DownloadLinks)
	}
}

func TestExtractImageAttachmentsAnchoredProtocol(t *testing.T) {
	got := extractImageAttachments([]model.DiscordAttachment{
		{ID: "bad1", URL: "ftp://example.com/cover.png?ref=https://cdn.discordapp.com/a.png", FileName: "cover.png"},
		{ID: "bad2", URL: "nothttps://cdn.discordapp.com/a.png", FileName: "a.png"},
		{ID: "ok1", URL: "https://cdn.discordapp.com/a.png", FileName: "a.png"},
		{ID: "ok2", URL: "HTTP://cdn.discordapp.com/b.jpg", FileName: "b.jpg"},
	})
	if len(got) != 2 {
		t.Fatalf("len = %d, want 2: %+v", len(got), got)
	}
	if got[0].ID != "ok1" || got[1].ID != "ok2" {
		t.Errorf("IDs = [%s, %s], want [ok1, ok2]", got[0].ID, got[1].ID)
	}
}
