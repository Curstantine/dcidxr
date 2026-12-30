package collections

import (
	"slices"
	"testing"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/db"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
)

func TestPlanCircleSyncSkipsUnnecessaryTrackAndSearchRebuilds(t *testing.T) {
	statusComplete := "complete"
	statusText := "complete"
	existingCircle := existingCircleRow{
		id:         10,
		name:       "IOSYS",
		megaLinks:  []string{"https://mega.nz/folder/abc"},
		status:     model.StatusIncomplete,
		statusText: "Incomplete",
	}
	existingReleases := []existingReleaseRow{
		{
			ID:       100,
			Name:     "Album A",
			MegaLink: "https://mega.nz/file/1",
			CircleID: 10,
		},
	}
	tracksByRelease := map[int32][]string{
		100: {"01 Track One.flac", "02 Track Two.flac"},
	}

	// Case 1: Only circle status changed (tracks and search text unchanged).
	group := model.CrawledGroup{
		GroupBase: model.GroupBase{
			Circle: "IOSYS",
			Links:  []string{"https://mega.nz/folder/abc"},
			Status: &statusComplete,
		},
		Releases: []model.Release{
			{
				Name:      "Album A",
				Link:      "https://mega.nz/file/1",
				SizeBytes: 250 * 1024 * 1024,
				Files: []model.ReleaseFile{
					{Name: "02 Track Two.flac"},
					{Name: "01 Track One.flac"},
				},
			},
		},
	}

	plan, err := planCircleSync(group, existingCircle, existingReleases, tracksByRelease, false, false, nil)
	if err != nil {
		t.Fatalf("planCircleSync error: %v", err)
	}
	if plan == nil {
		t.Fatalf("expected non-nil plan")
	}
	if plan.nextStatusText != statusText {
		t.Errorf("nextStatusText = %q, want %q", plan.nextStatusText, statusText)
	}
	if len(plan.releasesToUpdate) != 0 {
		t.Errorf("releasesToUpdate = %d, want 0", len(plan.releasesToUpdate))
	}
	if len(plan.releaseIDsClearTrk) != 0 {
		t.Errorf("releaseIDsClearTrk = %v, want empty when tracks unchanged", plan.releaseIDsClearTrk)
	}
	if len(plan.tracksForUpdatedRel) != 0 {
		t.Errorf("tracksForUpdatedRel = %v, want empty when tracks unchanged", plan.tracksForUpdatedRel)
	}
	if plan.searchChanged {
		t.Errorf("searchChanged = true, want false when only status changed")
	}

	// Case 2: Release name changed -> searchChanged must be true, but tracks still not wiped.
	groupRenamed := group
	groupRenamed.Releases = []model.Release{
		{
			Name:      "Album A (Remastered)",
			Link:      "https://mega.nz/file/1",
			SizeBytes: 200 * 1024 * 1024,
			Files: []model.ReleaseFile{
				{Name: "01 Track One.flac"},
				{Name: "02 Track Two.flac"},
			},
		},
	}
	planRenamed, err := planCircleSync(groupRenamed, existingCircle, existingReleases, tracksByRelease, false, false, nil)
	if err != nil {
		t.Fatalf("planCircleSync renamed error: %v", err)
	}
	if !planRenamed.searchChanged {
		t.Errorf("searchChanged = false, want true when release name changed")
	}
	if len(planRenamed.releaseIDsClearTrk) != 0 {
		t.Errorf("releaseIDsClearTrk = %v, want empty when tracks unchanged", planRenamed.releaseIDsClearTrk)
	}
}

func TestModifiedAtBackfill(t *testing.T) {
	modAt := "2025-03-01T00:00:00Z"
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

	plan, err := planCircleSync(group, existing, nil, nil, false, false, nil)
	if err != nil {
		t.Fatalf("planCircleSync backfill error: %v", err)
	}
	if plan == nil || !plan.modifiedAtOnly || plan.nextModifiedAt == nil {
		t.Fatalf("expected modifiedAtOnly plan, got %+v", plan)
	}

	parsedModAt := time.Date(2025, 3, 1, 0, 0, 0, 0, time.UTC)
	existing.modifiedAt = &parsedModAt
	existing.createdAt = parsedModAt
	plan, err = planCircleSync(group, existing, nil, nil, false, false, nil)
	if err != nil {
		t.Fatalf("planCircleSync unchanged error: %v", err)
	}
	if plan != nil {
		t.Fatalf("expected nil plan when modifiedAt already matches, got %+v", plan)
	}

	plan, err = planCircleSync(group, existing, nil, nil, true, false, nil)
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

	plan, err := planCircleSync(norm, existingCircleRow{}, nil, nil, true, false, nil)
	if err != nil {
		t.Fatalf("planCircleSync isNew error: %v", err)
	}
	if plan == nil || !plan.isNew || plan.modifiedAtOnly {
		t.Fatalf("expected full new plan, got %+v", plan)
	}
	if len(plan.nextLinks) != 0 || len(plan.releasesToInsert) != 0 || len(plan.releasesToUpdate) != 0 || len(plan.toDeleteIDs) != 0 {
		t.Errorf("unexpected release/link changes: %+v", plan)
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
			MegaLink: "https://mega.nz/folder/old#1/folder/abc",
			CircleID: 42,
		},
	}

	plan, err = planCircleSync(norm, existing, existingRels, map[int32][]string{}, false, false, nil)
	if err != nil {
		t.Fatalf("planCircleSync transition error: %v", err)
	}
	if plan == nil || !plan.metaChanged {
		t.Fatalf("expected non-nil plan with metaChanged=true, got %+v", plan)
	}
	if !slices.Equal(plan.toDeleteIDs, []int32{101}) {
		t.Errorf("toDeleteIDs = %v, want [101]", plan.toDeleteIDs)
	}
}

func TestMatchExistingCirclesAndRenamePlan(t *testing.T) {
	existingByName := map[string]existingCircleRow{
		"16次元レコード": {
			id:         10,
			name:       "16次元レコード",
			megaLinks:  []string{"https://mega.nz/folder/16d#1"},
			status:     model.StatusComplete,
			statusText: "Completed",
			messageID:  new("100"),
		},
		"みるくかふぇ": {
			id:         20,
			name:       "みるくかふぇ",
			megaLinks:  []string{"https://mega.nz/folder/mc_voc#1"},
			status:     model.StatusComplete,
			statusText: "Completed",
			messageID:  new("200"),
		},
		"Black Onyx": {
			id:         30,
			name:       "Black Onyx",
			megaLinks:  []string{"https://mega.nz/folder/bo_bare#1"},
			status:     model.StatusComplete,
			statusText: "Completed",
			messageID:  new("300"),
		},
		"Foo": {
			id:         40,
			name:       "Foo",
			megaLinks:  []string{"https://mega.nz/folder/foo_old#1"},
			status:     model.StatusComplete,
			statusText: "Completed",
			messageID:  new("400"),
		},
	}

	circles := []model.CrawledGroup{
		{
			GroupBase: model.GroupBase{
				Circle:    "16次元レコード (16dimensional records)",
				Links:     []string{"https://mega.nz/folder/16d#1"},
				Status:    new("completed"),
				MessageID: new("100"),
			},
		},
		{
			GroupBase: model.GroupBase{
				Circle:    "みるくかふぇ (Milkcafe) [vgm]",
				Links:     []string{},
				Status:    new("missing"),
				MessageID: new("201"),
			},
		},
		{
			GroupBase: model.GroupBase{
				Circle:    "みるくかふぇ (Milkcafe) [vocaloid]",
				Links:     []string{"https://mega.nz/folder/mc_voc#1"},
				Status:    new("completed"),
				MessageID: new("200"),
			},
		},
		{
			GroupBase: model.GroupBase{
				Circle:    "Black Onyx (東方)",
				Links:     []string{"https://mega.nz/folder/bo_bare#1"},
				Status:    new("completed"),
				MessageID: new("300"),
			},
		},
		{
			GroupBase: model.GroupBase{
				Circle:    "Black Onyx",
				Links:     []string{"https://mega.nz/folder/bo_new#1"},
				Status:    new("completed"),
				MessageID: new("301"),
			},
		},
		{
			GroupBase: model.GroupBase{
				Circle:    "Foo (New)",
				Links:     []string{"https://mega.nz/folder/foo_new#1"},
				Status:    new("completed"),
				MessageID: new("999"),
			},
		},
	}

	matched := matchExistingCircles(circles, existingByName)

	// 1. Single renamed circle matches in-place and triggers metaChanged=true
	row16, ok := matched["16次元レコード (16dimensional records)"]
	if !ok || row16.id != 10 {
		t.Fatalf("expected 16次元レコード rename match id=10, got ok=%v row=%+v", ok, row16)
	}
	plan, err := planCircleSync(circles[0], row16, nil, nil, false, false, nil)
	if err != nil {
		t.Fatalf("planCircleSync rename error: %v", err)
	}
	if plan == nil || !plan.metaChanged || plan.modifiedAtOnly || plan.circleName != "16次元レコード (16dimensional records)" {
		t.Fatalf("expected full rename plan, got %+v", plan)
	}

	// 2. Split twins: [vocaloid] inherits DB row 20, [vgm] is unmatched (inserted as new)
	if _, ok := matched["みるくかふぇ (Milkcafe) [vgm]"]; ok {
		t.Error("expected [vgm] twin to be unmatched")
	}
	if rowMC, ok := matched["みるくかふぇ (Milkcafe) [vocaloid]"]; !ok || rowMC.id != 20 {
		t.Errorf("expected [vocaloid] twin to match id=20, got ok=%v row=%+v", ok, rowMC)
	}

	// 3. Exact match wins Pass 1 even when appearing after a qualified variant
	if rowBO, ok := matched["Black Onyx"]; !ok || rowBO.id != 30 {
		t.Errorf("expected exact Black Onyx match id=30, got ok=%v row=%+v", ok, rowBO)
	}
	if _, ok := matched["Black Onyx (東方)"]; ok {
		t.Error("expected Black Onyx (東方) to be unmatched when exact Black Onyx exists")
	}

	// 4. Unrelated circle with same base but different links & messageID does not steal DB row
	if _, ok := matched["Foo (New)"]; ok {
		t.Error("expected Foo (New) with differing links/messageID not to match id=40")
	}
}

func TestDiffReleasesCapturesDeletedNamesForNotificationFiltering(t *testing.T) {
	existing := []existingReleaseRow{
		{ID: 1, Name: "[C103] Existing Album", MegaLink: "https://mega.nz/folder/old#1/folder/a", CircleID: 7},
		{ID: 2, Name: "[C104] Stable Album", MegaLink: "https://mega.nz/folder/stable#1/folder/b", CircleID: 7},
	}
	incoming := []model.Release{
		{Name: "[C103] Existing Album", Link: "https://mega.nz/folder/new#2/folder/a"},
		{Name: "[C104] Stable Album", Link: "https://mega.nz/folder/stable#1/folder/b"},
		{Name: "[C105] Truly New Album", Link: "https://mega.nz/folder/new#2/folder/c"},
	}

	diff := diffReleasesAndTracks(7, incoming, existing, map[int32][]string{}, false, nil)
	if !slices.Equal(diff.toDeleteNames, []string{"[C103] Existing Album"}) {
		t.Fatalf("toDeleteNames = %v, want [[C103] Existing Album]", diff.toDeleteNames)
	}

	insertedNames := make([]string, len(diff.releasesToInsert))
	for i, r := range diff.releasesToInsert {
		insertedNames[i] = r.name
	}
	trulyNew := db.FilterTrulyNewReleases(insertedNames, diff.toDeleteNames)
	if !slices.Equal(trulyNew, []string{"[C105] Truly New Album"}) {
		t.Fatalf("FilterTrulyNewReleases = %v, want [[C105] Truly New Album]", trulyNew)
	}
}

func TestPlanCircleSyncMegaLinksOrderInsensitive(t *testing.T) {
	existing := existingCircleRow{
		id:         5,
		name:       "Circle Z",
		megaLinks:  []string{"https://mega.nz/folder/a", "https://mega.nz/folder/b"},
		status:     model.StatusIncomplete,
		statusText: "Incomplete",
	}
	group := model.CrawledGroup{
		GroupBase: model.GroupBase{
			Circle: "Circle Z",
			Links:  []string{"https://mega.nz/folder/b", "https://mega.nz/folder/a"},
		},
	}

	plan, err := planCircleSync(group, existing, nil, nil, false, false, nil)
	if err != nil {
		t.Fatalf("planCircleSync error: %v", err)
	}
	if plan != nil {
		t.Fatalf("expected nil plan for reordered megaLinks, got %+v", plan)
	}
}
