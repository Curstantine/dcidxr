package collections

import (
	"testing"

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
			SizeMB:   200,
			MegaLink: "https://mega.nz/file/1",
			CircleID: 10,
		},
	}
	tracksByRelease := map[int32][]string{
		100: {"01 Track One.flac", "02 Track Two.flac"},
	}

	// Case 1: Only circle status + release sizeMB changed (tracks and search text unchanged).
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

	plan, err := planCircleSync(group, existingCircle, existingReleases, tracksByRelease, false)
	if err != nil {
		t.Fatalf("planCircleSync error: %v", err)
	}
	if plan == nil {
		t.Fatalf("expected non-nil plan")
	}
	if plan.nextStatusText != statusText {
		t.Errorf("nextStatusText = %q, want %q", plan.nextStatusText, statusText)
	}
	if len(plan.releasesToUpdate) != 1 {
		t.Errorf("releasesToUpdate = %d, want 1", len(plan.releasesToUpdate))
	}
	if len(plan.releaseIDsClearTrk) != 0 {
		t.Errorf("releaseIDsClearTrk = %v, want empty when tracks unchanged", plan.releaseIDsClearTrk)
	}
	if len(plan.tracksForUpdatedRel) != 0 {
		t.Errorf("tracksForUpdatedRel = %v, want empty when tracks unchanged", plan.tracksForUpdatedRel)
	}
	if plan.searchChanged {
		t.Errorf("searchChanged = true, want false when only status and sizeMB changed")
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
	planRenamed, err := planCircleSync(groupRenamed, existingCircle, existingReleases, tracksByRelease, false)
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
