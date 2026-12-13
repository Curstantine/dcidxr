package collections

import (
	"context"
	"errors"
	"io"
	"net"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/config"
	"github.com/Curstantine/dcidxr/crawler/internal/jsonfile"
	"github.com/Curstantine/dcidxr/crawler/internal/mega"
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
	if a.ModifiedAt == nil || *a.ModifiedAt != "2025-03-01T00:00:00Z" {
		t.Errorf("Circle A ModifiedAt = %v, want 2025-03-01T00:00:00Z", a.ModifiedAt)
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

func TestCrawlEmptyLinks(t *testing.T) {
	dir := t.TempDir()
	inputPath := filepath.Join(dir, "transformed.json")
	outputPath := filepath.Join(dir, "releases.json")

	modAt := "2025-04-01T12:00:00Z"
	payload := model.TransformOutputPayload{
		Groups: []model.GroupBase{
			{
				Circle:           "Circle Missing",
				Links:            []string{},
				MessageID:        new("202"),
				MissingMessageID: new("888"),
				Status:           new("missing"),
				ModifiedAt:       &modAt,
			},
		},
	}
	if err := jsonfile.Write(inputPath, payload); err != nil {
		t.Fatalf("write input error: %v", err)
	}

	cfg := config.Config{BaseDir: dir}
	if err := Crawl(t.Context(), cfg, inputPath, outputPath, nil); err != nil {
		t.Fatalf("Crawl error: %v", err)
	}

	out, err := jsonfile.Read[model.CrawlOutputPayload](outputPath)
	if err != nil {
		t.Fatalf("read output error: %v", err)
	}
	if len(out.Groups) != 1 {
		t.Fatalf("expected 1 crawled group, got %d", len(out.Groups))
	}

	g := out.Groups[0]
	if g.Circle != "Circle Missing" {
		t.Errorf("Circle = %q, want Circle Missing", g.Circle)
	}
	if g.Links == nil || len(g.Links) != 0 {
		t.Errorf("Links = %#v, want non-nil empty slice", g.Links)
	}
	if g.Releases == nil || len(g.Releases) != 0 {
		t.Errorf("Releases = %#v, want non-nil empty slice", g.Releases)
	}
	if g.Errors == nil || len(g.Errors) != 0 {
		t.Errorf("Errors = %#v, want non-nil empty slice", g.Errors)
	}
}

func TestPushHelpersAndRetryableMegaErrors(t *testing.T) {
	if got := bytesToMB(0); got != 0 {
		t.Errorf("bytesToMB(0) = %d, want 0", got)
	}
	if got := bytesToMB(1); got != 1 {
		t.Errorf("bytesToMB(1) = %d, want 1", got)
	}
	if got := bytesToMB(1024*1024 + 1); got != 2 {
		t.Errorf("bytesToMB(1MiB+1) = %d, want 2", got)
	}

	if got := normalizeStatus(new("completed")); got != model.StatusComplete {
		t.Errorf("normalizeStatus(completed) = %q", got)
	}
	if got := buildStatusText(model.CrawledGroup{
		GroupBase: model.GroupBase{Status: new("Completed"), StatusMeta: new("FLAC")},
	}, model.StatusComplete); got != "Completed - [FLAC]" {
		t.Errorf("buildStatusText = %q", got)
	}

	if isRetryableMegaLoadError(mega.ErrHashcash) {
		t.Error("ErrHashcash should not be retryable")
	}
	if isRetryableMegaLoadError(context.Canceled) {
		t.Error("context.Canceled should not be retryable")
	}
	if !isRetryableMegaLoadError(&mega.APIError{Code: -3}) {
		t.Error("EAGAIN (-3) should be retryable")
	}
	if isRetryableMegaLoadError(&mega.APIError{Code: -9}) {
		t.Error("ENOENT (-9) should not be retryable")
	}
	if !isRetryableMegaLoadError(&mega.HTTPError{StatusCode: 502}) {
		t.Error("HTTP 502 should be retryable")
	}
	if !isRetryableMegaLoadError(io.EOF) {
		t.Error("io.EOF should be retryable")
	}
	var netErr error = &net.OpError{Op: "read", Err: errors.New("reset")}
	if !isRetryableMegaLoadError(netErr) {
		t.Error("net.Error should be retryable")
	}

	modAt := "2025-03-01T00:00:00Z"
	norm, err := normalizeCircle(model.CrawledGroup{
		GroupBase: model.GroupBase{
			Circle:     "  Circle X ",
			Links:      []string{"https://mega.nz/folder/x#1"},
			ModifiedAt: &modAt,
		},
	})
	if err != nil {
		t.Fatalf("normalizeCircle error: %v", err)
	}
	if norm.ModifiedAt == nil || *norm.ModifiedAt != modAt {
		t.Errorf("normalizeCircle ModifiedAt = %v, want %q", norm.ModifiedAt, modAt)
	}

	existing := existingCircleRow{
		id:         1,
		name:       "Circle X",
		megaLinks:  []string{"https://mega.nz/folder/x#1"},
		status:     model.StatusIncomplete,
		statusText: "Incomplete",
	}
	group := model.CrawledGroup{
		GroupBase: model.GroupBase{
			Circle:     "Circle X",
			Links:      []string{"https://mega.nz/folder/x#1"},
			ModifiedAt: &modAt,
		},
	}

	plan, err := planCircleSync(group, existing, nil, nil, false)
	if err != nil {
		t.Fatalf("planCircleSync backfill error: %v", err)
	}
	if plan == nil || !plan.modifiedAtOnly || plan.nextModifiedAt == nil {
		t.Fatalf("expected modifiedAtOnly plan, got %+v", plan)
	}

	parsedModAt := time.Date(2025, 3, 1, 0, 0, 0, 0, time.UTC)
	existing.modifiedAt = &parsedModAt
	plan, err = planCircleSync(group, existing, nil, nil, false)
	if err != nil {
		t.Fatalf("planCircleSync unchanged error: %v", err)
	}
	if plan != nil {
		t.Fatalf("expected nil plan when modifiedAt already matches, got %+v", plan)
	}

	plan, err = planCircleSync(group, existing, nil, nil, true)
	if err != nil {
		t.Fatalf("planCircleSync isNew error: %v", err)
	}
	if plan == nil || plan.modifiedAtOnly {
		t.Fatalf("expected full plan for isNew=true, got %+v", plan)
	}
}

func TestPlanCircleSyncEmptyLinksAndReleases(t *testing.T) {
	modAt := "2025-04-01T12:00:00Z"
	norm, err := normalizeCircle(model.CrawledGroup{
		GroupBase: model.GroupBase{
			Circle:     "  Circle Missing ",
			Links:      []string{},
			Status:     new("missing"),
			ModifiedAt: &modAt,
		},
		Releases: []model.Release{},
	})
	if err != nil {
		t.Fatalf("normalizeCircle error: %v", err)
	}
	if norm.Circle != "Circle Missing" || len(norm.Links) != 0 || len(norm.Releases) != 0 {
		t.Fatalf("unexpected normalized group: %+v", norm)
	}

	plan, err := planCircleSync(norm, existingCircleRow{}, nil, nil, true)
	if err != nil {
		t.Fatalf("planCircleSync isNew error: %v", err)
	}
	if plan == nil || !plan.isNew || plan.modifiedAtOnly {
		t.Fatalf("expected full new plan, got %+v", plan)
	}
	if len(plan.nextLinks) != 0 {
		t.Errorf("nextLinks = %v, want empty", plan.nextLinks)
	}
	if len(plan.releasesToInsert) != 0 || len(plan.releasesToUpdate) != 0 || len(plan.toDeleteIDs) != 0 {
		t.Errorf("unexpected release changes: insert=%d update=%d delete=%d", len(plan.releasesToInsert), len(plan.releasesToUpdate), len(plan.toDeleteIDs))
	}
	if plan.search.AText != "Circle Missing" {
		t.Errorf("search.AText = %q, want 'Circle Missing'", plan.search.AText)
	}

	existing := existingCircleRow{
		id:         42,
		name:       "Circle Missing",
		megaLinks:  []string{"https://mega.nz/folder/old#1"},
		status:     model.StatusIncomplete,
		statusText: "Incomplete",
	}
	existingRels := []existingReleaseRow{
		{
			ID:       101,
			Name:     "Old Release",
			SizeMB:   100,
			MegaLink: "https://mega.nz/folder/old#1/folder/abc",
			CircleID: 42,
		},
	}

	plan, err = planCircleSync(norm, existing, existingRels, map[int32][]string{}, false)
	if err != nil {
		t.Fatalf("planCircleSync transition error: %v", err)
	}
	if plan == nil {
		t.Fatal("expected non-nil plan when transitioning to empty links and releases")
	}
	if !plan.metaChanged {
		t.Error("expected metaChanged=true")
	}
	if !slices.Equal(plan.toDeleteIDs, []int32{101}) {
		t.Errorf("toDeleteIDs = %v, want [101]", plan.toDeleteIDs)
	}
}
