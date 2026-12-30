package sharing

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/model"
)

func TestDiffSharedEntriesModifiedAt(t *testing.T) {
	createdAt := time.Date(2025, 3, 1, 12, 0, 0, 0, time.UTC)
	dbOld := time.Date(2025, 3, 1, 12, 0, 0, 0, time.UTC)
	dbNewer := time.Date(2025, 4, 1, 12, 0, 0, 0, time.UTC)

	labelA := "MEGA"
	labelB := "MEGA"
	labelC := "Mirror 2"
	dlExisting := []model.SharedDownloadLinkEntry{{Label: &labelA, URL: "https://mega.nz/file/abc#xyz", Host: "mega.nz"}}
	dlIncoming := []model.SharedDownloadLinkEntry{{Label: &labelB, URL: "https://mega.nz/file/abc#xyz", Host: "mega.nz"}}
	dlLabelChanged := []model.SharedDownloadLinkEntry{{Label: &labelC, URL: "https://mega.nz/file/abc#xyz", Host: "mega.nz"}}
	inExisting := []model.SharedInfoLinkEntry{{Label: "VGMdb", URL: "https://vgmdb.net/album/1"}}
	inIncoming := []model.SharedInfoLinkEntry{{Label: "VGMdb", URL: "https://vgmdb.net/album/1"}}

	baseEntry := func(msgID, title, modAt string) model.SharedReleaseEntry {
		return model.SharedReleaseEntry{
			MessageID:     msgID,
			CreatedAt:     createdAt.Format(time.RFC3339Nano),
			Title:         title,
			FormatKind:    model.FormatOther,
			DownloadLinks: dlIncoming,
			InfoLinks:     inIncoming,
			ModifiedAt:    &modAt,
		}
	}

	existing := map[string]existingSharedRow{
		"same": {
			id: 1, source: model.SourceDiscord, messageID: new("same"), createdAt: createdAt, title: "Title",
			formatKind: model.FormatOther, downloadLinks: dlExisting, infoLinks: inExisting,
			images: []string{}, modifiedAt: &dbOld,
		},
		"admin-newer": {
			id: 2, source: model.SourceDiscord, messageID: new("admin-newer"), createdAt: createdAt, title: "Admin Edited Title",
			formatKind: model.FormatOther, downloadLinks: dlExisting, infoLinks: inExisting,
			images: []string{}, modifiedAt: &dbNewer,
		},
		"discord-newer": {
			id: 3, source: model.SourceDiscord, messageID: new("discord-newer"), createdAt: createdAt, title: "Old Title",
			formatKind: model.FormatOther, downloadLinks: dlExisting, infoLinks: inExisting,
			images: []string{}, modifiedAt: &dbOld,
		},
		"backfill-nil": {
			id: 4, source: model.SourceDiscord, messageID: new("backfill-nil"), createdAt: createdAt, title: "Unchanged Title",
			formatKind: model.FormatOther, downloadLinks: dlExisting, infoLinks: inExisting,
			images: []string{}, modifiedAt: nil,
		},
		"changed-link-label": {
			id: 5, source: model.SourceDiscord, messageID: new("changed-link-label"), createdAt: createdAt, title: "Title",
			formatKind: model.FormatOther, downloadLinks: dlExisting, infoLinks: inExisting,
			images: []string{}, modifiedAt: nil,
		},
		"web-owned": {
			id: 6, source: model.SourceWeb, messageID: new("web-owned"), createdAt: createdAt, title: "Web Title",
			formatKind: model.FormatOther, downloadLinks: dlExisting, infoLinks: inExisting,
			images: []string{}, modifiedAt: nil,
		},
	}

	changedLabelEntry := baseEntry("changed-link-label", "Title", "2025-03-01T12:00:00Z")
	changedLabelEntry.DownloadLinks = dlLabelChanged

	entries := []model.SharedReleaseEntry{
		baseEntry("same", "Changed Title Ignored Because Timestamp Matches", "2025-03-01T12:00:00Z"),
		baseEntry("admin-newer", "Discord Title", "2025-03-01T12:00:00Z"),
		baseEntry("discord-newer", "Updated Discord Title", "2025-03-02T12:00:00Z"),
		baseEntry("backfill-nil", "Unchanged Title", "2025-03-01T12:00:00Z"),
		changedLabelEntry,
		baseEntry("web-owned", "Discord Overwrite Attempt", "2025-04-01T12:00:00Z"),
	}

	changed, modAtOnly, skipped, err := diffSharedEntries(entries, existing, false, nil, false)
	if err != nil {
		t.Fatalf("diffSharedEntries error: %v", err)
	}
	if skipped != 3 {
		t.Errorf("skipped = %d, want 3", skipped)
	}
	if len(changed) != 2 || changed[0].entry.MessageID != "discord-newer" || changed[1].entry.MessageID != "changed-link-label" {
		t.Errorf("changed = %+v, want discord-newer and changed-link-label", changed)
	}
	if len(modAtOnly) != 1 || modAtOnly[0].ID != 4 {
		t.Errorf("modAtOnly = %+v, want only ID 4", modAtOnly)
	}

	changedFull, _, skippedFull, err := diffSharedEntries(entries, existing, false, nil, true)
	if err != nil {
		t.Fatalf("diffSharedEntries forceFull error: %v", err)
	}
	if skippedFull != 1 {
		t.Errorf("forceFull skipped = %d, want 1 (web-owned)", skippedFull)
	}
	if len(changedFull) != 4 {
		t.Errorf("forceFull changed = %d, want 4", len(changedFull))
	}
}

func TestDiffSharedEntriesPreservesLinkStatus(t *testing.T) {
	createdAt := time.Date(2025, 3, 1, 12, 0, 0, 0, time.UTC)
	dbOld := time.Date(2025, 3, 1, 12, 0, 0, 0, time.UTC)
	checkedAt := "2026-06-01T12:00:00Z"
	reason := "HTTP 404"
	label := "MEGA"
	mirrorLabel := "Mirror"

	existing := map[string]existingSharedRow{
		"rel-1": {
			id:         10,
			source:     model.SourceDiscord,
			messageID:  new("rel-1"),
			createdAt:  createdAt,
			title:      "Old Title",
			formatKind: model.FormatLossless,
			downloadLinks: []model.SharedDownloadLinkEntry{
				{
					Label:     &label,
					URL:       "https://mega.nz/file/dead#key",
					Host:      "mega.nz",
					Status:    model.LinkStatusDead,
					CheckedAt: &checkedAt,
					Reason:    &reason,
				},
			},
			infoLinks:  []model.SharedInfoLinkEntry{},
			images:     []string{},
			modifiedAt: &dbOld,
		},
	}

	modNew := "2025-04-01T12:00:00Z"
	entries := []model.SharedReleaseEntry{
		{
			MessageID:  "rel-1",
			CreatedAt:  createdAt.Format(time.RFC3339Nano),
			ModifiedAt: &modNew,
			Title:      "Updated Title",
			FormatKind: model.FormatLossless,
			DownloadLinks: []model.SharedDownloadLinkEntry{
				{Label: &label, URL: "https://mega.nz/file/dead#key", Host: "mega.nz"},
				{Label: &mirrorLabel, URL: "https://pixeldrain.com/u/new", Host: "pixeldrain.com"},
			},
			InfoLinks: []model.SharedInfoLinkEntry{},
		},
	}

	changed, _, _, err := diffSharedEntries(entries, existing, false, nil, false)
	if err != nil {
		t.Fatalf("diffSharedEntries error: %v", err)
	}
	if len(changed) != 1 {
		t.Fatalf("changed len = %d, want 1", len(changed))
	}
	if changed[0].linkStatus != model.ReleaseLinksUnknown {
		t.Errorf("linkStatus = %s, want unknown (dead + unchecked)", changed[0].linkStatus)
	}
	var merged []model.SharedDownloadLinkEntry
	if err := json.Unmarshal(changed[0].dlJSON, &merged); err != nil {
		t.Fatal(err)
	}
	if len(merged) != 2 || merged[0].Status != model.LinkStatusDead || merged[1].Status != "" {
		t.Errorf("merged links = %+v, expected preserved dead status on link 0 and empty on link 1", merged)
	}
}

func TestBuildBulkUpsertSharedReleaseSQLParams(t *testing.T) {
	for _, tc := range []struct {
		name string
		sql  string
	}{
		{"withImages", upsertSharedWithImagesSQL},
		{"withoutImages", upsertSharedWithoutImagesSQL},
	} {
		if !strings.Contains(tc.sql, "$25::text[]") {
			t.Errorf("%s SQL missing $25::text[]", tc.name)
		}
		if strings.Contains(tc.sql, "$26") {
			t.Errorf("%s SQL unexpectedly references $26", tc.name)
		}
		if !strings.Contains(tc.sql, "d_text") || !strings.Contains(tc.sql, "d_romaji") {
			t.Errorf("%s SQL missing d_text/d_romaji", tc.name)
		}
	}
}

func TestDiffSharedEntriesCreatedAtMicrosecondAndInvalid(t *testing.T) {
	dbCreatedAt := time.Date(2025, 3, 1, 12, 0, 0, 123456000, time.UTC)
	label := "MEGA"
	dl := []model.SharedDownloadLinkEntry{{Label: &label, URL: "https://mega.nz/file/a#b", Host: "mega.nz"}}

	existing := map[string]existingSharedRow{
		"ns-same": {
			id: 1, source: model.SourceDiscord, messageID: new("ns-same"),
			createdAt: dbCreatedAt, title: "Title", formatKind: model.FormatOther,
			downloadLinks: dl, infoLinks: []model.SharedInfoLinkEntry{}, images: []string{},
		},
	}

	// Discord timestamp with extra nanoseconds matches Postgres microsecond-truncated timestamp.
	entries := []model.SharedReleaseEntry{
		{
			MessageID:     "ns-same",
			CreatedAt:     "2025-03-01T12:00:00.123456789Z",
			Title:         "Title",
			FormatKind:    model.FormatOther,
			DownloadLinks: dl,
			InfoLinks:     []model.SharedInfoLinkEntry{},
		},
	}

	changed, modAtOnly, skipped, err := diffSharedEntries(entries, existing, false, nil, false)
	if err != nil {
		t.Fatalf("diffSharedEntries error: %v", err)
	}
	if len(changed) != 0 || len(modAtOnly) != 0 || skipped != 0 {
		t.Errorf("got changed=%d modAtOnly=%d skipped=%d, want all 0", len(changed), len(modAtOnly), skipped)
	}

	// Invalid createdAt on an existing row returns an error instead of being ignored.
	badEntries := []model.SharedReleaseEntry{
		{
			MessageID:     "ns-same",
			CreatedAt:     "not-a-timestamp",
			Title:         "Title",
			FormatKind:    model.FormatOther,
			DownloadLinks: dl,
			InfoLinks:     []model.SharedInfoLinkEntry{},
		},
	}
	if _, _, _, err := diffSharedEntries(badEntries, existing, false, nil, false); err == nil {
		t.Errorf("expected error for invalid createdAt, got nil")
	}
}
