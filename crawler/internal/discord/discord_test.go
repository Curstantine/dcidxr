package discord

import (
	"testing"

	"github.com/Curstantine/dcidxr/crawler/internal/model"
)

func TestStripMentionsFromContent(t *testing.T) {
	mentions := []model.DiscordMention{
		{ID: "123", Name: "alice", Nickname: "Alice"},
	}

	in := "<@!123>\n@Alice check this out\n@Deleted User @unknown user\nHello world"
	got := StripMentionsFromContent(in, mentions)
	want := "check this out\nHello world"
	if got != want {
		t.Errorf("StripMentionsFromContent = %q, want %q", got, want)
	}
}

func TestURLClassificationAndExtraction(t *testing.T) {
	line := "DL: [MEGA](https://mega.nz/folder/abc#def) and <https://vgmdb.net/album/123> and https://example.com/path_(1)."
	urls := ExtractURLsWithContext(line)
	if len(urls) != 3 {
		t.Fatalf("expected 3 urls, got %d", len(urls))
	}
	if urls[0].Label == nil || *urls[0].Label != "MEGA" || !IsDownloadHost(urls[0].URL) {
		t.Errorf("unexpected first URL: %+v", urls[0])
	}
	if urls[1].URL != "https://vgmdb.net/album/123" || !IsInfoOnlyHost(urls[1].URL) {
		t.Errorf("unexpected second URL: %+v", urls[1])
	}
	if urls[2].URL != "https://example.com/path_(1)" {
		t.Errorf("expected balanced parens without trailing dot, got %q", urls[2].URL)
	}
}

func TestHostClassificationAndHelpers(t *testing.T) {
	cases := []struct {
		name   string
		url    string
		wantDL bool
		wantIn bool
	}{
		{"mega", "https://www.mega.nz/folder/a#b", true, false},
		{"vk doc", "https://vk.com/doc123_456", true, false},
		{"archive download", "https://archive.org/download/item/file.flac", true, false},
		{"bandcamp subdomain", "https://circle.bandcamp.com/album/test", false, true},
		{"unknown", "https://example.org/page", false, false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			parts := ParseURLParts(tc.url)
			if parts.IsDownloadHost() != tc.wantDL {
				t.Errorf("IsDownloadHost = %v, want %v", parts.IsDownloadHost(), tc.wantDL)
			}
			if parts.IsInfoOnlyHost() != tc.wantIn {
				t.Errorf("IsInfoOnlyHost = %v, want %v", parts.IsInfoOnlyHost(), tc.wantIn)
			}
		})
	}

	if _, ok := ParseTimestamp("2025-01-02T03:04:05.123456Z"); !ok {
		t.Error("expected valid RFC3339Nano timestamp")
	}
	if _, ok := ParseTimestamp("not-a-timestamp"); ok {
		t.Error("expected invalid timestamp to fail")
	}
}
