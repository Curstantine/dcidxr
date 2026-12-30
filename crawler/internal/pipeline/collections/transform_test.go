package collections

import (
	"slices"
	"testing"

	"github.com/Curstantine/dcidxr/crawler/internal/model"
)

func TestCollectGroups(t *testing.T) {
	edited := "2025-02-01T00:00:00Z"
	messages := []model.DiscordMessage{
		{
			ID:              "100",
			Timestamp:       "2025-01-01T00:00:00Z",
			TimestampEdited: &edited,
			Content:         "**Circle A**\nStatus: Completed [FLAC] - Last Update: 01/02/2025\nLinks:\nhttps://mega.nz/folder/aaa#111\nMissing: https://discord.com/channels/1/790914061066829824/999\n\n**Circle B**\nStatus: Incomplete\nhttps://mega.nz/folder/bbb#222",
		},
		{
			ID:        "101",
			Timestamp: "2025-03-01T00:00:00Z",
			Content:   "**Circle A**\nLinks:\nhttps://mega.nz/folder/aaa#111\nhttps://mega.nz/folder/aaa2#333",
		},
	}

	groups, err := CollectGroups(t.Context(), messages)
	if err != nil {
		t.Fatalf("CollectGroups error: %v", err)
	}
	if len(groups) != 2 {
		t.Fatalf("expected 2 groups, got %d", len(groups))
	}

	a := groups[0]
	if a.Circle != "Circle A" || !slices.Equal(a.Links, []string{"https://mega.nz/folder/aaa#111", "https://mega.nz/folder/aaa2#333"}) {
		t.Errorf("unexpected Circle A: %+v", a)
	}
	if a.Status == nil || *a.Status != "completed" || a.StatusMeta == nil || *a.StatusMeta != "FLAC" {
		t.Errorf("unexpected Circle A status: %v / %v", a.Status, a.StatusMeta)
	}
	if a.MissingMessageID == nil || *a.MissingMessageID != "999" {
		t.Errorf("unexpected Circle A missingMessageId: %v", a.MissingMessageID)
	}
	if a.CreatedAt == nil || *a.CreatedAt != "2025-01-01T00:00:00Z" {
		t.Errorf("Circle A CreatedAt = %v, want 2025-01-01T00:00:00Z", a.CreatedAt)
	}
	if a.ModifiedAt == nil || *a.ModifiedAt != "2025-03-01T00:00:00Z" {
		t.Errorf("Circle A ModifiedAt = %v, want 2025-03-01T00:00:00Z", a.ModifiedAt)
	}
	if groups[1].CreatedAt == nil || *groups[1].CreatedAt != "2025-01-01T00:00:00Z" {
		t.Errorf("Circle B CreatedAt = %v, want 2025-01-01T00:00:00Z", groups[1].CreatedAt)
	}
	if groups[1].ModifiedAt == nil || *groups[1].ModifiedAt != edited {
		t.Errorf("Circle B ModifiedAt = %v, want %q", groups[1].ModifiedAt, edited)
	}
}

func TestCollectGroupsEmptyLinksAndPinned(t *testing.T) {
	tsMissing := "2025-04-01T12:00:00Z"
	messages := []model.DiscordMessage{
		{
			ID:        "200",
			IsPinned:  true,
			Timestamp: "2025-01-01T00:00:00Z",
			Content:   "**Guide**\nStatus: Completed\nLinks: none",
		},
		{
			ID:        "201",
			Type:      "ChannelPinnedMessage",
			Timestamp: "2025-01-02T00:00:00Z",
			Content:   "**Guide**\nStatus: Completed\nLinks: none",
		},
		{
			ID:        "202",
			Timestamp: tsMissing,
			Content:   "**Circle Missing**\nStatus: Missing\nLinks:\nMissing: https://discord.com/channels/1/790914061066829824/888",
		},
		{
			ID:        "203",
			Timestamp: "2025-04-02T00:00:00Z",
			Content:   "**Circle**\nStatus: __Status Goes Here__ [Brief Explanation] - Last Updated MM/DD/YYYY\nLink: `download link`\nMissing: `discord link to #missing-discogs`\n\n**社团名称**\nStatus (状态): __状态__ [简要说明] - 最后更新 月/日/年\nLink (链接): `下载链接`\nMissing (缺失): `跳转至 #missing-discogs`",
		},
		{
			ID:        "204",
			Timestamp: tsMissing,
			Content:   "**Circle Typo**\nStatus: __Misisng__ [We have no releases from this circle]\nMissing: https://discord.com/channels/1/790914061066829824/889",
		},
	}

	groups, err := CollectGroups(t.Context(), messages)
	if err != nil {
		t.Fatalf("CollectGroups error: %v", err)
	}
	if len(groups) != 2 {
		t.Fatalf("expected 2 groups (pinned and template messages skipped), got %d: %+v", len(groups), groups)
	}

	g := groups[0]
	if g.Circle != "Circle Missing" {
		t.Errorf("Circle = %q, want Circle Missing", g.Circle)
	}
	if g.Links == nil || len(g.Links) != 0 {
		t.Errorf("Links = %#v, want non-nil empty slice", g.Links)
	}
	if g.Status == nil || *g.Status != "missing" {
		t.Errorf("Status = %v, want missing", g.Status)
	}
	if g.MissingMessageID == nil || *g.MissingMessageID != "888" {
		t.Errorf("MissingMessageID = %v, want 888", g.MissingMessageID)
	}
	if g.MessageID == nil || *g.MessageID != "202" {
		t.Errorf("MessageID = %v, want 202", g.MessageID)
	}
	if g.ModifiedAt == nil || *g.ModifiedAt != tsMissing {
		t.Errorf("ModifiedAt = %v, want %q", g.ModifiedAt, tsMissing)
	}

	typo := groups[1]
	if typo.Circle != "Circle Typo" {
		t.Errorf("Circle = %q, want Circle Typo", typo.Circle)
	}
	if typo.Status == nil || *typo.Status != "missing" {
		t.Errorf("Circle Typo Status = %v, want missing", typo.Status)
	}
	if typo.MissingMessageID == nil || *typo.MissingMessageID != "889" {
		t.Errorf("Circle Typo MissingMessageID = %v, want 889", typo.MissingMessageID)
	}
}

func TestCollectGroupsTrailingQualifiers(t *testing.T) {
	messages := []model.DiscordMessage{
		{
			ID:        "500",
			Timestamp: "2025-05-01T00:00:00Z",
			Content:   "**Rules**:\nStatus: Completed\n\n**ルール**:\nStatus: Missing\n\n**2151** (東方)\nStatus: __Missing__\n\n**2151** (MR2151)\nStatus: __Missing__\n\n**Black Onyx**\nStatus: __Missing__\n\n**Black Onyx** (東方)\nStatus: __Completed__\nLink: https://mega.nz/folder/bo1#1\n\n**みるくかふぇ** (Milkcafe) [vgm]\nStatus: __Missing__\n\n**みるくかふぇ** (Milkcafe) [vocaloid]\nStatus: __Completed__\nLink: https://mega.nz/folder/mc1#1\n\n**舞風** -Maikaze\nStatus: __Completed__\nLink: https://mega.nz/folder/mk1#1\n\n**とらのあな(虎の穴)** [TORANOANA]\nStatus: __Completed__\nLink: https://mega.nz/folder/tr1#1\n\n**Circle Inline** Status: Completed\nLink: https://mega.nz/folder/ci1#1",
		},
	}

	groups, err := CollectGroups(t.Context(), messages)
	if err != nil {
		t.Fatalf("CollectGroups error: %v", err)
	}

	wantCircles := []string{
		"2151 (東方)",
		"2151 (MR2151)",
		"Black Onyx",
		"Black Onyx (東方)",
		"みるくかふぇ (Milkcafe) [vgm]",
		"みるくかふぇ (Milkcafe) [vocaloid]",
		"舞風 -Maikaze",
		"とらのあな(虎の穴) [TORANOANA]",
		"Circle Inline",
	}

	if len(groups) != len(wantCircles) {
		gotNames := make([]string, len(groups))
		for i, g := range groups {
			gotNames[i] = g.Circle
		}
		t.Fatalf("got %d groups (%v), want %d (%v)", len(groups), gotNames, len(wantCircles), wantCircles)
	}
	for i, want := range wantCircles {
		if groups[i].Circle != want {
			t.Errorf("groups[%d].Circle = %q, want %q", i, groups[i].Circle, want)
		}
	}
	if groups[2].Status == nil || *groups[2].Status != "missing" || len(groups[2].Links) != 0 {
		t.Errorf("Black Onyx bare should stay missing with 0 links, got %+v", groups[2])
	}
	if groups[3].Status == nil || *groups[3].Status != "completed" || len(groups[3].Links) != 1 {
		t.Errorf("Black Onyx (東方) should stay completed with 1 link, got %+v", groups[3])
	}
}

func TestExtractMissingMessageIDIgnoresOtherChannels(t *testing.T) {
	if got := extractMissingMessageID("Missing: https://discord.com/channels/1/123456789012345678/999"); got != nil {
		t.Errorf("extractMissingMessageID = %v, want nil for non-missing channel link", *got)
	}
	if got := extractMissingMessageID("Missing: https://discord.com/channels/1/790914061066829824/888"); got == nil || *got != "888" {
		t.Errorf("extractMissingMessageID = %v, want 888 for missing channel link", got)
	}
}
