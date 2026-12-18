package changelog

import (
	"testing"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/db"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
)

func TestDiffChangeLogEntriesModifiedAt(t *testing.T) {
	createdAt := time.Date(2025, 2, 1, 10, 0, 0, 0, time.UTC)
	dbOld := time.Date(2025, 2, 1, 10, 0, 0, 0, time.UTC)
	dbNewer := time.Date(2025, 3, 1, 10, 0, 0, 0, time.UTC)

	circleName := "IOSYS"
	oldMod := "2025-02-01T10:00:00Z"
	newMod := "2025-02-02T10:00:00Z"

	circleID := int32(10)
	existing := map[string]existingChangeLogRow{
		"1:0": {
			id: 1, source: model.SourceDiscord, messageID: new("1"), messageIndex: 0, createdAt: createdAt,
			action: model.ActionAdded, circleName: &circleName, circleID: nil,
			releases: []string{}, modifiedAt: &dbNewer,
		},
		"2:0": {
			id: 2, source: model.SourceDiscord, messageID: new("2"), messageIndex: 0, createdAt: createdAt,
			action: model.ActionAdded, circleName: &circleName, circleID: &circleID,
			releases: []string{}, modifiedAt: &dbOld,
		},
		"3:0": {
			id: 3, source: model.SourceDiscord, messageID: new("3"), messageIndex: 0, createdAt: createdAt,
			action: model.ActionAdded, circleName: &circleName, circleID: &circleID,
			releases: []string{}, modifiedAt: nil,
		},
		"4:0": {
			id: 4, source: model.SourceWeb, messageID: new("4"), messageIndex: 0, createdAt: createdAt,
			action: model.ActionAdded, circleName: &circleName, circleID: &circleID,
			releases: []string{}, modifiedAt: nil,
		},
	}

	entries := []model.ChangeLogEntryItem{
		{
			MessageID: "1", MessageIndex: 0, CreatedAt: createdAt.Format(time.RFC3339Nano),
			Action: model.ActionUpdated, CircleName: &circleName, Releases: []string{}, ModifiedAt: &oldMod,
		},
		{
			MessageID: "2", MessageIndex: 0, CreatedAt: createdAt.Format(time.RFC3339Nano),
			Action: model.ActionUpdated, CircleName: &circleName, Releases: []string{}, ModifiedAt: &newMod,
		},
		{
			MessageID: "3", MessageIndex: 0, CreatedAt: createdAt.Format(time.RFC3339Nano),
			Action: model.ActionAdded, CircleName: &circleName, Releases: []string{}, ModifiedAt: &oldMod,
		},
		{
			MessageID: "4", MessageIndex: 0, CreatedAt: createdAt.Format(time.RFC3339Nano),
			Action: model.ActionUpdated, CircleName: &circleName, Releases: []string{}, ModifiedAt: &newMod,
		},
	}

	lookup := db.NewCircleLookup([]db.CircleLookupRow{{ID: 10, Name: "IOSYS"}})
	changed, modAtOnly, skippedLinks, skipped := diffChangeLogEntries(entries, existing, lookup, false)
	if skipped != 2 {
		t.Errorf("skipped = %d, want 2", skipped)
	}
	if len(skippedLinks) != 1 || skippedLinks[0] != (db.CircleLinkUpdate{ID: 1, CircleID: 10}) {
		t.Errorf("skippedLinks = %+v, want [{ID:1 CircleID:10}]", skippedLinks)
	}
	if len(changed) != 1 || changed[0].MessageID != "2" {
		t.Errorf("changed = %+v, want only message 2", changed)
	}
	if len(modAtOnly) != 1 || modAtOnly[0].ID != 3 {
		t.Errorf("modAtOnly = %+v, want only ID 3", modAtOnly)
	}

	// Verify forceFull bypasses timestamp skip while still skipping web-sourced rows
	changedFull, _, _, skippedFull := diffChangeLogEntries(entries, existing, lookup, true)
	if skippedFull != 1 {
		t.Errorf("forceFull skipped = %d, want 1 (web-sourced)", skippedFull)
	}
	if len(changedFull) != 2 {
		t.Errorf("forceFull changed = %d, want 2", len(changedFull))
	}
}
