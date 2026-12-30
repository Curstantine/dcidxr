package discord

import (
	"testing"

	"github.com/Curstantine/dcidxr/crawler/internal/model"
)

func TestStripMentionsFromContent(t *testing.T) {
	mentions := []model.DiscordMention{
		{Name: "alice", Nickname: "Alice"},
	}

	in := "<@!123>\n@Alice check this out\n@Deleted User @unknown user\nHello world"
	got := StripMentionsFromContent(in, mentions)
	want := "check this out\nHello world"
	if got != want {
		t.Errorf("StripMentionsFromContent = %q, want %q", got, want)
	}

	// Unmatched mentions and multi-mention lines with different casings.
	multi := []model.DiscordMention{
		{Name: "bob", Nickname: "Bobby"},
		{Name: "unused", Nickname: "NeverPresent"},
	}
	got2 := StripMentionsFromContent("@bobby @ALICE hi there", append(mentions, multi...))
	if got2 != "hi there" {
		t.Errorf("StripMentionsFromContent(multi) = %q, want %q", got2, "hi there")
	}

	// Pure mention line with CJK tail: 10 runes (30 bytes) must be treated as pure mention line (<= 20 runes).
	if !isPureMentionLine("@a @b あいうえおかきくけこ") {
		t.Error("expected isPureMentionLine to use rune count (10 <= 20) instead of byte len (30)")
	}
	// 21 runes should not be treated as a pure mention line.
	if isPureMentionLine("@a @b あいうえおかきくけこさしすせそたちつてとな") {
		t.Error("expected isPureMentionLine to return false when tail > 20 runes")
	}
}

func TestResolveInlineMentions(t *testing.T) {
	mentions := []apiUser{
		{ID: "123", Username: "alice", GlobalName: new("Alice")},
		{ID: "456", Username: "bob"},
	}
	got := resolveInlineMentions("hi <@123> and <@!456> and <@999>", mentions)
	want := "hi @Alice and @bob and <@999>"
	if got != want {
		t.Errorf("resolveInlineMentions = %q, want %q", got, want)
	}
}

func TestExtractURLsWithContext(t *testing.T) {
	type wantURL struct {
		url   string
		label string
	}

	cases := []struct {
		name string
		line string
		want []wantURL
	}{
		{
			name: "mixed markdown angle-bracket and bare url with balanced parens",
			line: "DL: [MEGA](https://mega.nz/folder/abc#def) and <https://vgmdb.net/album/123> and https://example.com/path_(1).",
			want: []wantURL{
				{url: "https://mega.nz/folder/abc#def", label: "MEGA"},
				{url: "https://vgmdb.net/album/123"},
				{url: "https://example.com/path_(1)"},
			},
		},
		{
			name: "embed-suppressed angle bracket markdown link",
			line: "Infos: [MusicBrainz](<https://musicbrainz.org/release/1>) | [Discogs](<https://www.discogs.com/release/2>)",
			want: []wantURL{
				{url: "https://musicbrainz.org/release/1", label: "MusicBrainz"},
				{url: "https://www.discogs.com/release/2", label: "Discogs"},
			},
		},
		{
			name: "parentheses inside url for standard and angle-bracket markdown links",
			line: "[Wiki](https://en.wikipedia.org/wiki/Music_(album)) and [File](<https://example.com/file_(1).7z>)",
			want: []wantURL{
				{url: "https://en.wikipedia.org/wiki/Music_(album)", label: "Wiki"},
				{url: "https://example.com/file_(1).7z", label: "File"},
			},
		},
		{
			name: "markdown links wrapped in outer parentheses",
			line: "Preview: ([1](<https://soundcloud.com/a>)) ([2](https://soundcloud.com/b))",
			want: []wantURL{
				{url: "https://soundcloud.com/a", label: "1"},
				{url: "https://soundcloud.com/b", label: "2"},
			},
		},
		{
			name: "nested brackets in label",
			line: "[[C105] Album [FLAC]](https://mega.nz/file/abc#xyz)",
			want: []wantURL{
				{url: "https://mega.nz/file/abc#xyz", label: "[C105] Album [FLAC]"},
			},
		},
		{
			name: "paired outer markdown formatting stripped from label while unbalanced asterisk preserved",
			line: "[**MEGA**](https://mega.nz/file/abc#xyz) [TANO*C](https://example.com/tanoc)",
			want: []wantURL{
				{url: "https://mega.nz/file/abc#xyz", label: "MEGA"},
				{url: "https://example.com/tanoc", label: "TANO*C"},
			},
		},
		{
			name: "optional hover title",
			line: `[MEGA](https://mega.nz/file/abc#xyz "Full album") and [Mirror](<https://pixeldrain.com/u/123> 'Alt')`,
			want: []wantURL{
				{url: "https://mega.nz/file/abc#xyz", label: "MEGA"},
				{url: "https://pixeldrain.com/u/123", label: "Mirror"},
			},
		},
		{
			name: "non-url markdown-like brackets ignored",
			line: "[CD-FLAC](range)",
			want: nil,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := ExtractURLsWithContext(tc.line)
			if len(got) != len(tc.want) {
				t.Fatalf("got %d urls (%+v), want %d", len(got), got, len(tc.want))
			}
			for i, w := range tc.want {
				if got[i].URL != w.url {
					t.Errorf("url[%d] = %q, want %q", i, got[i].URL, w.url)
				}
				gotLabel := ""
				if got[i].Label != nil {
					gotLabel = *got[i].Label
				}
				if gotLabel != w.label {
					t.Errorf("label[%d] = %q, want %q", i, gotLabel, w.label)
				}
				if got[i].Start < 0 || got[i].End > len(tc.line) || tc.line[got[i].Start:got[i].End] != got[i].RawMatch {
					t.Errorf("span[%d] [%d:%d] = %q, want RawMatch %q", i, got[i].Start, got[i].End, tc.line[got[i].Start:got[i].End], got[i].RawMatch)
				}
			}
		})
	}
}

func TestHostClassification(t *testing.T) {
	cases := []struct {
		name   string
		url    string
		wantDL bool
		wantIn bool
	}{
		{"mega", "https://www.mega.nz/folder/a#b", true, false},
		{"pixeldrain net", "https://pixeldrain.net/u/abc", true, false},
		{"drive usercontent", "https://drive.usercontent.google.com/download?id=123", true, false},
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
}

func TestTimestamps(t *testing.T) {
	edited := "2025-02-01T12:00:00Z"
	created := "2025-01-01T12:00:00Z"
	later := "2025-03-01T00:00:00Z"
	invalid := "not-a-timestamp"

	msgCases := []struct {
		name        string
		msg         model.DiscordMessage
		wantCreated *string
		wantEff     *string
	}{
		{"edited overrides created", model.DiscordMessage{Timestamp: created, TimestampEdited: &edited}, &created, &edited},
		{"invalid edited falls back to created", model.DiscordMessage{Timestamp: created, TimestampEdited: &invalid}, &created, &created},
		{"invalid created returns nil", model.DiscordMessage{Timestamp: invalid}, nil, nil},
	}
	for _, tc := range msgCases {
		t.Run(tc.name, func(t *testing.T) {
			gotC := CreatedTimestamp(tc.msg)
			if (gotC == nil) != (tc.wantCreated == nil) || (gotC != nil && *gotC != *tc.wantCreated) {
				t.Errorf("CreatedTimestamp = %v, want %v", gotC, tc.wantCreated)
			}
			gotE := EffectiveTimestamp(tc.msg)
			if (gotE == nil) != (tc.wantEff == nil) || (gotE != nil && *gotE != *tc.wantEff) {
				t.Errorf("EffectiveTimestamp = %v, want %v", gotE, tc.wantEff)
			}
		})
	}

	cmpCases := []struct {
		name    string
		a, b    *string
		wantMin *string
		wantMax *string
	}{
		{"ordered", &created, &later, &created, &later},
		{"reversed", &later, &created, &created, &later},
		{"one nil", nil, &created, &created, &created},
		{"one invalid", &invalid, &created, &created, &created},
		{"both nil", nil, nil, nil, nil},
	}
	for _, tc := range cmpCases {
		t.Run("cmp/"+tc.name, func(t *testing.T) {
			gotMin := MinTimestampPtr(tc.a, tc.b)
			if (gotMin == nil) != (tc.wantMin == nil) || (gotMin != nil && *gotMin != *tc.wantMin) {
				t.Errorf("MinTimestampPtr = %v, want %v", gotMin, tc.wantMin)
			}
			gotMax := MaxTimestampPtr(tc.a, tc.b)
			if (gotMax == nil) != (tc.wantMax == nil) || (gotMax != nil && *gotMax != *tc.wantMax) {
				t.Errorf("MaxTimestampPtr = %v, want %v", gotMax, tc.wantMax)
			}
		})
	}
}

func TestMapMessage(t *testing.T) {
	defaultMsg := mapMessage(apiMessage{
		ID:        "1001",
		Type:      0,
		Timestamp: "2025-01-02T03:04:05Z",
		Content:   "Hello world",
		Author: &apiUser{
			ID:         "u1",
			Username:   "sharky",
			GlobalName: new("sharky"),
		},
	})
	if defaultMsg.Type != "" {
		t.Errorf("default Type = %q, want empty", defaultMsg.Type)
	}
	if defaultMsg.Author == nil || defaultMsg.Author.Name != "sharky" || defaultMsg.Author.Nickname != "" {
		t.Errorf("expected identical global_name not to duplicate nickname, got %+v", defaultMsg.Author)
	}

	replyMsg := mapMessage(apiMessage{
		ID:              "1002",
		Type:            19,
		Timestamp:       "2025-01-02T03:04:05Z",
		EditedTimestamp: new(" 2025-01-02T04:05:06Z "),
		Pinned:          true,
		Content:         "Ping <@!999> here",
		Author: &apiUser{
			ID:         "u2",
			Username:   "uploader",
			GlobalName: new("Uploader Nick"),
			Bot:        true,
		},
		Mentions: []apiUser{
			{ID: "999", Username: "bob", GlobalName: new("Bob")},
		},
		Attachments: []apiAttachment{
			{ID: "att1", URL: "https://cdn.example/cover.png", Filename: "cover.png", Size: 512},
		},
		MessageReference: &struct {
			MessageID string `json:"message_id"`
		}{MessageID: "1001"},
	})

	if replyMsg.Type != "Reply" {
		t.Errorf("Type = %q, want Reply", replyMsg.Type)
	}
	if replyMsg.TimestampEdited == nil || *replyMsg.TimestampEdited != "2025-01-02T04:05:06Z" {
		t.Errorf("TimestampEdited = %v, want 2025-01-02T04:05:06Z", replyMsg.TimestampEdited)
	}
	if replyMsg.Content != "Ping @Bob here" {
		t.Errorf("Content = %q, want %q", replyMsg.Content, "Ping @Bob here")
	}
	if !replyMsg.IsPinned {
		t.Error("expected IsPinned = true")
	}
	if replyMsg.Author == nil || replyMsg.Author.Name != "uploader" || replyMsg.Author.Nickname != "Uploader Nick" || !replyMsg.Author.IsBot {
		t.Errorf("unexpected Author: %+v", replyMsg.Author)
	}
	if len(replyMsg.Mentions) != 1 || replyMsg.Mentions[0].Name != "bob" || replyMsg.Mentions[0].Nickname != "Bob" {
		t.Errorf("unexpected Mentions: %+v", replyMsg.Mentions)
	}
	if len(replyMsg.Attachments) != 1 || replyMsg.Attachments[0].ID != "att1" {
		t.Errorf("unexpected Attachments: %+v", replyMsg.Attachments)
	}
	if replyMsg.Reference == nil || replyMsg.Reference.MessageID != "1001" {
		t.Errorf("unexpected Reference: %+v", replyMsg.Reference)
	}
}
