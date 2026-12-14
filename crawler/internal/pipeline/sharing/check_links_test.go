package sharing

import (
	"testing"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/linkcheck"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
)

func TestBuildLinkCheckPlannerDedupeAndPropagation(t *testing.T) {
	now := time.Date(2026, 6, 10, 12, 0, 0, 0, time.UTC)
	freshTS := now.Add(-2 * time.Hour).Format(time.RFC3339)
	oldTS := now.Add(-10 * 24 * time.Hour).Format(time.RFC3339)
	deadReason := "HTTP 404"

	rows := []sharedLinkRow{
		{
			id:         1,
			channel:    model.ShareMisc,
			linkStatus: model.ReleaseLinksUnchecked,
			links: []model.SharedDownloadLinkEntry{
				{URL: "https://mega.nz/file/shared#k", Host: "mega.nz", Status: model.LinkStatusAlive, CheckedAt: &freshTS},
				{URL: "https://pixeldrain.com/u/stale", Host: "pixeldrain.com", Status: model.LinkStatusAlive, CheckedAt: &oldTS},
			},
		},
		{
			id:         2,
			channel:    model.ShareUpload,
			linkStatus: model.ReleaseLinksUnchecked,
			links: []model.SharedDownloadLinkEntry{
				// Duplicate URL with no cached status should inherit the fresher status from row 1.
				{URL: "https://mega.nz/file/shared#k", Host: "mega.nz"},
				{URL: "https://mediafire.com/file/dead/x", Host: "mediafire.com", Status: model.LinkStatusDead, CheckedAt: &oldTS, Reason: &deadReason},
			},
		},
	}

	p := buildLinkCheckPlanner(rows, now, linkcheck.DefaultOptions())

	// Row 2 inherited alive status for mega link + already has dead mediafire link => partial.
	if p.rows[1].links[0].Status != model.LinkStatusAlive {
		t.Errorf("row 2 link 0 status = %s, want alive", p.rows[1].links[0].Status)
	}
	if p.rows[1].linkStatus != model.ReleaseLinksPartial {
		t.Errorf("row 2 linkStatus = %s, want partial", p.rows[1].linkStatus)
	}
	if p.rows[0].linkStatus != model.ReleaseLinksAlive {
		t.Errorf("row 1 linkStatus = %s, want alive", p.rows[0].linkStatus)
	}

	// Only the stale pixeldrain URL should be queued; shared alive MEGA and dead MediaFire are skipped.
	if len(p.tasks) != 1 || p.tasks[0].url != "https://pixeldrain.com/u/stale" {
		t.Fatalf("tasks = %+v, want only stale pixeldrain URL", p.tasks)
	}
	if p.skipped != 2 {
		t.Errorf("skipped = %d, want 2", p.skipped)
	}

	// Both rows had stale DB linkStatus ('unchecked') or propagated metadata so both start dirty.
	indices, updates, err := p.drainDirtyUpdates()
	if err != nil {
		t.Fatalf("drainDirtyUpdates error: %v", err)
	}
	if len(indices) != 2 || len(updates) != 2 {
		t.Fatalf("initial dirty updates = %d, want 2", len(updates))
	}

	// Applying a dead result for pixeldrain marks row 0 dirty and updates link_status to partial.
	p.applyResult("https://pixeldrain.com/u/stale", linkcheck.Result{
		Status:    model.LinkStatusDead,
		Reason:    "Pixeldrain: HTTP 404",
		CheckedAt: now,
	})
	if p.rows[0].linkStatus != model.ReleaseLinksPartial {
		t.Errorf("row 1 linkStatus after dead pixeldrain = %s, want partial", p.rows[0].linkStatus)
	}

	indices, updates, err = p.drainDirtyUpdates()
	if err != nil {
		t.Fatalf("drainDirtyUpdates after apply error: %v", err)
	}
	if len(indices) != 1 || updates[0].id != 1 || updates[0].linkStatus != string(model.ReleaseLinksPartial) {
		t.Errorf("updates after apply = %+v, want id=1 partial", updates)
	}
}

func TestBuildLinkCheckPlannerLimit(t *testing.T) {
	rows := []sharedLinkRow{
		{
			id:      1,
			channel: model.ShareOST,
			links: []model.SharedDownloadLinkEntry{
				{URL: "https://pixeldrain.com/u/1", Host: "pixeldrain.com"},
				{URL: "https://pixeldrain.com/u/2", Host: "pixeldrain.com"},
				{URL: "https://pixeldrain.com/u/3", Host: "pixeldrain.com"},
			},
		},
	}

	opts := linkcheck.DefaultOptions()
	opts.Limit = 2
	p := buildLinkCheckPlanner(rows, time.Now().UTC(), opts)
	if len(p.tasks) != 2 {
		t.Fatalf("tasks len = %d, want 2", len(p.tasks))
	}
}
