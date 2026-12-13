package sharing

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/model"
)

func TestDiffSharedEntriesModifiedAt(t *testing.T) {
	createdAt := time.Date(2025, 3, 1, 12, 0, 0, 0, time.UTC)
	dbOld := time.Date(2025, 3, 1, 12, 0, 0, 0, time.UTC)
	dbNewer := time.Date(2025, 4, 1, 12, 0, 0, 0, time.UTC)

	dl := []model.SharedDownloadLinkEntry{{URL: "https://mega.nz/file/abc#xyz", Host: "mega.nz"}}
	dlJSON, _ := json.Marshal(dl)
	inJSON, _ := json.Marshal([]model.SharedInfoLinkEntry{})

	baseEntry := func(msgID, title, modAt string) model.SharedReleaseEntry {
		return model.SharedReleaseEntry{
			MessageID:     msgID,
			CreatedAt:     createdAt.Format(time.RFC3339Nano),
			Title:         title,
			FormatKind:    model.FormatOther,
			DownloadLinks: dl,
			InfoLinks:     []model.SharedInfoLinkEntry{},
			ModifiedAt:    &modAt,
		}
	}

	existing := map[string]existingSharedRow{
		"same": {
			id: 1, messageID: "same", createdAt: createdAt, title: "Title",
			formatKind: model.FormatOther, downloadLinks: dlJSON, infoLinks: inJSON,
			images: []string{}, modifiedAt: &dbOld,
		},
		"admin-newer": {
			id: 2, messageID: "admin-newer", createdAt: createdAt, title: "Admin Edited Title",
			formatKind: model.FormatOther, downloadLinks: dlJSON, infoLinks: inJSON,
			images: []string{}, modifiedAt: &dbNewer,
		},
		"discord-newer": {
			id: 3, messageID: "discord-newer", createdAt: createdAt, title: "Old Title",
			formatKind: model.FormatOther, downloadLinks: dlJSON, infoLinks: inJSON,
			images: []string{}, modifiedAt: &dbOld,
		},
		"backfill-nil": {
			id: 4, messageID: "backfill-nil", createdAt: createdAt, title: "Unchanged Title",
			formatKind: model.FormatOther, downloadLinks: dlJSON, infoLinks: inJSON,
			images: []string{}, modifiedAt: nil,
		},
	}

	entries := []model.SharedReleaseEntry{
		baseEntry("same", "Changed Title Ignored Because Timestamp Matches", "2025-03-01T12:00:00Z"),
		baseEntry("admin-newer", "Discord Title", "2025-03-01T12:00:00Z"),
		baseEntry("discord-newer", "Updated Discord Title", "2025-03-02T12:00:00Z"),
		baseEntry("backfill-nil", "Unchanged Title", "2025-03-01T12:00:00Z"),
	}

	changed, modAtOnly, skipped, err := diffSharedEntries(entries, existing, false, nil, false)
	if err != nil {
		t.Fatalf("diffSharedEntries error: %v", err)
	}
	if skipped != 2 {
		t.Errorf("skipped = %d, want 2", skipped)
	}
	if len(changed) != 1 || changed[0].entry.MessageID != "discord-newer" {
		t.Errorf("changed = %+v, want only discord-newer", changed)
	}
	if len(modAtOnly) != 1 || modAtOnly[0].ID != 4 {
		t.Errorf("modAtOnly = %+v, want only ID 4", modAtOnly)
	}

	changedFull, _, skippedFull, err := diffSharedEntries(entries, existing, false, nil, true)
	if err != nil {
		t.Fatalf("diffSharedEntries forceFull error: %v", err)
	}
	if skippedFull != 0 {
		t.Errorf("forceFull skipped = %d, want 0", skippedFull)
	}
	if len(changedFull) != 3 {
		t.Errorf("forceFull changed = %d, want 3", len(changedFull))
	}
}
