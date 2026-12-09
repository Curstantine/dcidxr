package discord

import (
	"testing"

	"github.com/Curstantine/dcidxr/crawler-go/internal/model"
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
