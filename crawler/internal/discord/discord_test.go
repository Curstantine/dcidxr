package discord

import (
	"encoding/json"
	"strings"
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
	for i, u := range urls {
		if u.Start < 0 || u.End > len(line) || line[u.Start:u.End] != u.RawMatch {
			t.Errorf("url[%d] span [%d:%d] = %q, want RawMatch %q", i, u.Start, u.End, line[u.Start:u.End], u.RawMatch)
		}
	}
}

func TestExtractURLsWithContextMarkdownEdgeCases(t *testing.T) {
	cases := []struct {
		name string
		line string
		want []struct {
			url   string
			label string
		}
	}{
		{
			name: "embed-suppressed angle bracket markdown link",
			line: "Infos: [MusicBrainz](<https://musicbrainz.org/release/1>) | [Discogs](<https://www.discogs.com/release/2>)",
			want: []struct {
				url   string
				label string
			}{
				{url: "https://musicbrainz.org/release/1", label: "MusicBrainz"},
				{url: "https://www.discogs.com/release/2", label: "Discogs"},
			},
		},
		{
			name: "parentheses inside url for standard and angle-bracket markdown links",
			line: "[Wiki](https://en.wikipedia.org/wiki/Music_(album)) and [File](<https://example.com/file_(1).7z>)",
			want: []struct {
				url   string
				label string
			}{
				{url: "https://en.wikipedia.org/wiki/Music_(album)", label: "Wiki"},
				{url: "https://example.com/file_(1).7z", label: "File"},
			},
		},
		{
			name: "markdown links wrapped in outer parentheses",
			line: "Preview: ([1](<https://soundcloud.com/a>)) ([2](https://soundcloud.com/b))",
			want: []struct {
				url   string
				label string
			}{
				{url: "https://soundcloud.com/a", label: "1"},
				{url: "https://soundcloud.com/b", label: "2"},
			},
		},
		{
			name: "nested brackets in label",
			line: "[[C105] Album [FLAC]](https://mega.nz/file/abc#xyz)",
			want: []struct {
				url   string
				label string
			}{
				{url: "https://mega.nz/file/abc#xyz", label: "[C105] Album [FLAC]"},
			},
		},
		{
			name: "paired outer markdown formatting stripped from label while unbalanced asterisk preserved",
			line: "[**MEGA**](https://mega.nz/file/abc#xyz) [TANO*C](https://example.com/tanoc)",
			want: []struct {
				url   string
				label string
			}{
				{url: "https://mega.nz/file/abc#xyz", label: "MEGA"},
				{url: "https://example.com/tanoc", label: "TANO*C"},
			},
		},
		{
			name: "optional hover title",
			line: `[MEGA](https://mega.nz/file/abc#xyz "Full album") and [Mirror](<https://pixeldrain.com/u/123> 'Alt')`,
			want: []struct {
				url   string
				label string
			}{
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

func TestEffectiveTimestampAndMax(t *testing.T) {
	edited := "2025-02-01T12:00:00Z"
	created := "2025-01-01T12:00:00Z"

	if got := EffectiveTimestamp(model.DiscordMessage{Timestamp: created, TimestampEdited: &edited}); got == nil || *got != edited {
		t.Errorf("EffectiveTimestamp(edited) = %v, want %q", got, edited)
	}
	if got := EffectiveTimestamp(model.DiscordMessage{Timestamp: created}); got == nil || *got != created {
		t.Errorf("EffectiveTimestamp(created) = %v, want %q", got, created)
	}
	invalid := "not-a-timestamp"
	if got := EffectiveTimestamp(model.DiscordMessage{Timestamp: created, TimestampEdited: &invalid}); got == nil || *got != created {
		t.Errorf("EffectiveTimestamp(invalid edited fallback) = %v, want %q", got, created)
	}
	if got := EffectiveTimestamp(model.DiscordMessage{Timestamp: invalid}); got != nil {
		t.Errorf("EffectiveTimestamp(invalid) = %v, want nil", got)
	}

	later := "2025-03-01T00:00:00Z"
	if got := MaxTimestampPtr(&created, &later); got == nil || *got != later {
		t.Errorf("MaxTimestampPtr(created, later) = %v, want %q", got, later)
	}
	if got := MaxTimestampPtr(&later, &created); got == nil || *got != later {
		t.Errorf("MaxTimestampPtr(later, created) = %v, want %q", got, later)
	}
	if got := MaxTimestampPtr(nil, &created); got == nil || *got != created {
		t.Errorf("MaxTimestampPtr(nil, created) = %v, want %q", got, created)
	}
	if got := MaxTimestampPtr(&invalid, &created); got == nil || *got != created {
		t.Errorf("MaxTimestampPtr(invalid, created) = %v, want %q", got, created)
	}
	if got := MaxTimestampPtr(nil, nil); got != nil {
		t.Errorf("MaxTimestampPtr(nil, nil) = %v, want nil", got)
	}

	if got := CreatedTimestamp(model.DiscordMessage{Timestamp: created, TimestampEdited: &edited}); got == nil || *got != created {
		t.Errorf("CreatedTimestamp(edited) = %v, want %q", got, created)
	}
	if got := CreatedTimestamp(model.DiscordMessage{Timestamp: invalid}); got != nil {
		t.Errorf("CreatedTimestamp(invalid) = %v, want nil", got)
	}
	if got := MinTimestampPtr(&created, &later); got == nil || *got != created {
		t.Errorf("MinTimestampPtr(created, later) = %v, want %q", got, created)
	}
	if got := MinTimestampPtr(&later, &created); got == nil || *got != created {
		t.Errorf("MinTimestampPtr(later, created) = %v, want %q", got, created)
	}
	if got := MinTimestampPtr(nil, &created); got == nil || *got != created {
		t.Errorf("MinTimestampPtr(nil, created) = %v, want %q", got, created)
	}
	if got := MinTimestampPtr(&invalid, &created); got == nil || *got != created {
		t.Errorf("MinTimestampPtr(invalid, created) = %v, want %q", got, created)
	}
	if got := MinTimestampPtr(nil, nil); got != nil {
		t.Errorf("MinTimestampPtr(nil, nil) = %v, want nil", got)
	}
}

func TestMapMessageAndJSONSerialization(t *testing.T) {
	t.Run("default unedited message omits empty and default fields", func(t *testing.T) {
		msg := mapMessage(apiMessage{
			ID:        "1001",
			Type:      0,
			Timestamp: "2025-01-02T03:04:05Z",
			Content:   "Hello world",
			Author: &apiUser{
				ID:         "u1",
				Username:   "sharky",
				GlobalName: new("sharky"),
				Bot:        false,
			},
		})

		payload := model.DiscordExportPayload{
			Guild:    &model.DiscordGuild{ID: "g1"},
			Channel:  &model.DiscordChannel{ID: "c1"},
			Messages: []model.DiscordMessage{msg},
		}

		rawBytes, err := json.Marshal(payload)
		if err != nil {
			t.Fatalf("json.Marshal error: %v", err)
		}
		raw := string(rawBytes)

		for _, forbidden := range []string{
			`"type"`,
			`"timestampEdited"`,
			`"isPinned"`,
			`"mentions"`,
			`"attachments"`,
			`"reference"`,
			`"isBot"`,
			`"nickname"`,
			`"exportedAt"`,
			`"name":"c1"`,
			`"id":"u1"`,
		} {
			if strings.Contains(raw, forbidden) {
				t.Errorf("expected serialized JSON to omit %s, got: %s", forbidden, raw)
			}
		}

		var root map[string]any
		if err := json.Unmarshal(rawBytes, &root); err != nil {
			t.Fatalf("json.Unmarshal error: %v", err)
		}
		msgs := root["messages"].([]any)
		m0 := msgs[0].(map[string]any)
		author := m0["author"].(map[string]any)
		if _, hasID := author["id"]; hasID {
			t.Errorf("expected author.id to be omitted, got: %v", author)
		}
		if author["name"] != "sharky" {
			t.Errorf("author.name = %v, want sharky", author["name"])
		}
	})

	t.Run("edited reply message preserves timestampEdited and non-default fields", func(t *testing.T) {
		msg := mapMessage(apiMessage{
			ID:              "1002",
			Type:            19,
			Timestamp:       "2025-01-02T03:04:05Z",
			EditedTimestamp: new("2025-01-02T04:05:06Z"),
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

		if msg.Type != "Reply" {
			t.Errorf("Type = %q, want Reply", msg.Type)
		}
		if msg.TimestampEdited == nil || *msg.TimestampEdited != "2025-01-02T04:05:06Z" {
			t.Errorf("TimestampEdited = %v, want 2025-01-02T04:05:06Z", msg.TimestampEdited)
		}
		if msg.Content != "Ping @Bob here" {
			t.Errorf("Content = %q, want %q", msg.Content, "Ping @Bob here")
		}
		if !msg.IsPinned {
			t.Error("expected IsPinned = true")
		}
		if msg.Author == nil || msg.Author.Name != "uploader" || msg.Author.Nickname != "Uploader Nick" || !msg.Author.IsBot {
			t.Errorf("unexpected Author: %+v", msg.Author)
		}
		if len(msg.Mentions) != 1 || msg.Mentions[0].Name != "bob" || msg.Mentions[0].Nickname != "Bob" {
			t.Errorf("unexpected Mentions: %+v", msg.Mentions)
		}
		if len(msg.Attachments) != 1 || msg.Attachments[0].ID != "att1" {
			t.Errorf("unexpected Attachments: %+v", msg.Attachments)
		}
		if msg.Reference == nil || msg.Reference.MessageID != "1001" {
			t.Errorf("unexpected Reference: %+v", msg.Reference)
		}

		rawBytes, err := json.Marshal(msg)
		if err != nil {
			t.Fatalf("json.Marshal error: %v", err)
		}
		raw := string(rawBytes)
		for _, required := range []string{
			`"type":"Reply"`,
			`"timestampEdited":"2025-01-02T04:05:06Z"`,
			`"isPinned":true`,
			`"isBot":true`,
			`"nickname":"Uploader Nick"`,
			`"reference":{"messageId":"1001"}`,
		} {
			if !strings.Contains(raw, required) {
				t.Errorf("expected serialized JSON to contain %s, got: %s", required, raw)
			}
		}
	})

	t.Run("legacy DiscordChatExporter JSON still unmarshals cleanly", func(t *testing.T) {
		legacy := `{
			"guild": {"id": "505", "name": "Doujin Cafe", "iconUrl": "https://example.com/icon.png"},
			"channel": {"id": "701", "type": "GuildTextChat", "name": "collections"},
			"exportedAt": "2026-12-06T21:47:17Z",
			"messages": [{
				"id": "775",
				"type": "Default",
				"timestamp": "2020-11-10T15:39:02Z",
				"timestampEdited": null,
				"isPinned": true,
				"content": "hello",
				"author": {"id": "258", "name": "shvrky", "nickname": "sharky", "isBot": false, "roles": []},
				"attachments": [],
				"embeds": [],
				"mentions": []
			}]
		}`

		var payload model.DiscordExportPayload
		if err := json.Unmarshal([]byte(legacy), &payload); err != nil {
			t.Fatalf("json.Unmarshal legacy payload failed: %v", err)
		}
		if payload.Guild == nil || payload.Guild.ID != "505" {
			t.Errorf("unexpected guild: %+v", payload.Guild)
		}
		if payload.Channel == nil || payload.Channel.ID != "701" {
			t.Errorf("unexpected channel: %+v", payload.Channel)
		}
		if len(payload.Messages) != 1 || payload.Messages[0].TimestampEdited != nil || !payload.Messages[0].IsPinned {
			t.Errorf("unexpected messages: %+v", payload.Messages)
		}
	})
}
