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

func TestBuildLinkCheckPlannerEphemeralAgeExpiry(t *testing.T) {
	now := time.Date(2026, 6, 20, 12, 0, 0, 0, time.UTC)
	older16d := now.Add(-16 * 24 * time.Hour)
	older20d := now.Add(-20 * 24 * time.Hour)
	recent5d := now.Add(-5 * 24 * time.Hour)
	freshChecked := now.Add(-2 * time.Hour).Format(time.RFC3339)

	rows := []sharedLinkRow{
		{
			id:         1,
			channel:    model.ShareMisc,
			createdAt:  older20d,
			linkStatus: model.ReleaseLinksAlive,
			links: []model.SharedDownloadLinkEntry{
				{URL: "https://gofile.io/d/old-unchecked", Host: "gofile.io"},
				{URL: "https://we.tl/t-old-alive", Host: "we.tl", Status: model.LinkStatusAlive, CheckedAt: &freshChecked},
				{URL: "https://wetransfer.com/downloads/old-unknown", Host: "wetransfer.com", Status: model.LinkStatusUnknown, CheckedAt: &freshChecked},
				{URL: "https://pixeldrain.com/u/old-pd", Host: "pixeldrain.com"},
			},
		},
		{
			id:         2,
			channel:    model.ShareUpload,
			createdAt:  older20d,
			modifiedAt: &recent5d,
			linkStatus: model.ReleaseLinksUnchecked,
			links: []model.SharedDownloadLinkEntry{
				// Modified 5d ago (<15d) -> should NOT expire, should be queued.
				{URL: "https://gofile.io/d/edited-recently", Host: "gofile.io"},
			},
		},
		{
			id:         3,
			channel:    model.ShareOST,
			createdAt:  recent5d,
			modifiedAt: &older16d,
			linkStatus: model.ReleaseLinksUnchecked,
			links: []model.SharedDownloadLinkEntry{
				// Created 5d ago (newer than modifiedAt) -> should NOT expire, should be queued.
				{URL: "https://we.tl/t-created-recently", Host: "we.tl"},
			},
		},
		{
			id:         4,
			channel:    model.ShareMisc,
			createdAt:  older20d,
			linkStatus: model.ReleaseLinksDead,
			links: []model.SharedDownloadLinkEntry{
				// Already dead with valid CheckedAt -> should be skipped without dirtying row 4.
				{URL: "https://gofile.io/d/already-dead", Host: "gofile.io", Status: model.LinkStatusDead, CheckedAt: &freshChecked},
			},
		},
		{
			id:         5,
			channel:    model.ShareMisc,
			createdAt:  older20d,
			linkStatus: model.ReleaseLinksUnchecked,
			links: []model.SharedDownloadLinkEntry{
				// Duplicate URL also present in row 6 (created 5d ago) -> newer row's timestamp wins.
				{URL: "https://gofile.io/d/shared-repost", Host: "gofile.io"},
			},
		},
		{
			id:         6,
			channel:    model.ShareUpload,
			createdAt:  recent5d,
			linkStatus: model.ReleaseLinksUnchecked,
			links: []model.SharedDownloadLinkEntry{
				{URL: "https://gofile.io/d/shared-repost", Host: "gofile.io"},
			},
		},
	}

	p := buildLinkCheckPlanner(rows, now, linkcheck.DefaultOptions())

	if p.expiredByAge != 3 {
		t.Errorf("expiredByAge = %d, want 3", p.expiredByAge)
	}
	if p.skipped != 1 {
		t.Errorf("skipped = %d, want 1", p.skipped)
	}
	for i := range 3 {
		if p.rows[0].links[i].Status != model.LinkStatusDead {
			t.Errorf("row 1 link %d status = %s, want dead", i, p.rows[0].links[i].Status)
		}
	}
	if p.rows[0].linkStatus != model.ReleaseLinksUnknown {
		t.Errorf("row 1 linkStatus = %s, want unknown (3 dead + 1 unchecked)", p.rows[0].linkStatus)
	}

	wantTasks := map[string]bool{
		"https://pixeldrain.com/u/old-pd":       false,
		"https://gofile.io/d/edited-recently":   false,
		"https://we.tl/t-created-recently":      false,
		"https://gofile.io/d/shared-repost":     false,
	}
	if len(p.tasks) != len(wantTasks) {
		t.Fatalf("tasks = %+v, want %d tasks", p.tasks, len(wantTasks))
	}
	for _, task := range p.tasks {
		if _, ok := wantTasks[task.url]; !ok {
			t.Errorf("unexpected task %q", task.url)
		}
		wantTasks[task.url] = true
	}
	for url, seen := range wantTasks {
		if !seen {
			t.Errorf("missing expected task %q", url)
		}
	}

	indices, updates, err := p.drainDirtyUpdates()
	if err != nil {
		t.Fatalf("drainDirtyUpdates error: %v", err)
	}
	if len(indices) != 1 || updates[0].id != 1 {
		t.Errorf("dirty updates = %+v, want only row id=1", updates)
	}
}

func TestBuildLinkCheckPlannerEphemeralAgeExpiryFlagsAndLimit(t *testing.T) {
	now := time.Date(2026, 6, 20, 12, 0, 0, 0, time.UTC)
	older20d := now.Add(-20 * 24 * time.Hour)
	freshChecked := now.Add(-2 * time.Hour).Format(time.RFC3339)

	makeRows := func() []sharedLinkRow {
		return []sharedLinkRow{
			{
				id:         1,
				channel:    model.ShareMisc,
				createdAt:  older20d,
				linkStatus: model.ReleaseLinksDead,
				links: []model.SharedDownloadLinkEntry{
					{URL: "https://gofile.io/d/already-dead", Host: "gofile.io", Status: model.LinkStatusDead, CheckedAt: &freshChecked},
					{URL: "https://pixeldrain.com/u/1", Host: "pixeldrain.com"},
					{URL: "https://pixeldrain.com/u/2", Host: "pixeldrain.com"},
				},
			},
		}
	}

	// RecheckDead should refresh already-dead >15d GoFile locally without queueing it,
	// while Limit=1 still only caps network tasks.
	opts := linkcheck.DefaultOptions()
	opts.RecheckDead = true
	opts.Limit = 1
	p := buildLinkCheckPlanner(makeRows(), now, opts)
	if p.expiredByAge != 1 {
		t.Errorf("RecheckDead expiredByAge = %d, want 1", p.expiredByAge)
	}
	if len(p.tasks) != 1 || p.tasks[0].url != "https://pixeldrain.com/u/1" {
		t.Errorf("RecheckDead tasks = %+v, want only pixeldrain /u/1", p.tasks)
	}

	// Force should also refresh already-dead >15d GoFile locally without queueing it.
	forceOpts := linkcheck.DefaultOptions()
	forceOpts.Force = true
	pForce := buildLinkCheckPlanner(makeRows(), now, forceOpts)
	if pForce.expiredByAge != 1 {
		t.Errorf("Force expiredByAge = %d, want 1", pForce.expiredByAge)
	}
	if len(pForce.tasks) != 2 {
		t.Errorf("Force tasks len = %d, want 2 pixeldrain tasks", len(pForce.tasks))
	}

	// Existing specific dead reasons must be preserved when rechecking expired links.
	specificReason := "GoFile: error-notFound"
	reasonRows := []sharedLinkRow{
		{
			id:         1,
			channel:    model.ShareMisc,
			createdAt:  older20d,
			linkStatus: model.ReleaseLinksDead,
			links: []model.SharedDownloadLinkEntry{
				{URL: "https://gofile.io/d/specific", Host: "gofile.io", Status: model.LinkStatusDead, CheckedAt: &freshChecked, Reason: &specificReason},
				{URL: "https://gofile.io/d/no-reason", Host: "gofile.io", Status: model.LinkStatusDead, CheckedAt: &freshChecked},
			},
		},
	}
	pReason := buildLinkCheckPlanner(reasonRows, now, forceOpts)
	if got := pReason.rows[0].links[0].Reason; got == nil || *got != specificReason {
		t.Errorf("specific dead reason = %v, want %q", got, specificReason)
	}
	if got := pReason.rows[0].links[1].Reason; got == nil || *got != "GoFile: link older than 15 days" {
		t.Errorf("empty dead reason = %v, want %q", got, "GoFile: link older than 15 days")
	}
}

func TestLinkCheckPlannerPendingClearanceLifecycle(t *testing.T) {
	now := time.Date(2026, 6, 20, 12, 0, 0, 0, time.UTC)
	reqAt := now.Add(-5 * time.Minute)
	initialJSON := `[{"url":"https://pixeldrain.com/u/1","host":"pixeldrain.com"},{"url":"https://pixeldrain.com/u/2","host":"pixeldrain.com"}]`

	rows := []sharedLinkRow{
		{
			id:                   10,
			channel:              model.ShareMisc,
			expectedDLJSON:       initialJSON,
			linkStatus:           model.ReleaseLinksUnchecked,
			pendingRequestedAt: &reqAt,
			links: []model.SharedDownloadLinkEntry{
				{URL: "https://pixeldrain.com/u/1", Host: "pixeldrain.com"},
				{URL: "https://pixeldrain.com/u/2", Host: "pixeldrain.com"},
			},
		},
	}

	p := buildLinkCheckPlanner(rows, now, linkcheck.DefaultOptions())
	if len(p.tasks) != 2 {
		t.Fatalf("tasks = %d, want 2", len(p.tasks))
	}

	// Complete first link only -> row is dirty, but clearBefore must remain nil.
	p.applyResult("https://pixeldrain.com/u/1", linkcheck.Result{
		Status:    model.LinkStatusAlive,
		CheckedAt: now,
	})
	_, updates, err := p.drainDirtyUpdates()
	if err != nil {
		t.Fatalf("drainDirtyUpdates 1 error: %v", err)
	}
	if len(updates) != 1 {
		t.Fatalf("updates 1 len = %d, want 1", len(updates))
	}
	if updates[0].clearBefore != nil {
		t.Errorf("clearBefore after 1/2 links = %v, want nil", updates[0].clearBefore)
	}
	if updates[0].expectedDLJSON != initialJSON {
		t.Errorf("expectedDLJSON 1 = %q, want %q", updates[0].expectedDLJSON, initialJSON)
	}

	// Simulate DB flush succeeding for id=10 -> expectedDLJSON advances to flushed JSON.
	p.confirmFlushed(updates, map[int32]struct{}{10: {}})

	// Complete second link -> expectedDLJSON equals first flush, clearBefore matches reqAt.
	p.applyResult("https://pixeldrain.com/u/2", linkcheck.Result{
		Status:    model.LinkStatusAlive,
		CheckedAt: now,
	})
	_, updates2, err := p.drainDirtyUpdates()
	if err != nil {
		t.Fatalf("drainDirtyUpdates 2 error: %v", err)
	}
	if len(updates2) != 1 {
		t.Fatalf("updates 2 len = %d, want 1", len(updates2))
	}
	if updates2[0].clearBefore == nil || !updates2[0].clearBefore.Equal(reqAt) {
		t.Errorf("clearBefore after 2/2 links = %v, want %v", updates2[0].clearBefore, reqAt)
	}
	if updates2[0].expectedDLJSON != updates[0].dlJSON {
		t.Errorf("expectedDLJSON 2 = %q, want %q", updates2[0].expectedDLJSON, updates[0].dlJSON)
	}
}

func TestLinkCheckPlannerPendingZeroOrFreshLinks(t *testing.T) {
	now := time.Date(2026, 6, 20, 12, 0, 0, 0, time.UTC)
	reqAt := now.Add(-1 * time.Minute)
	freshTS := now.Add(-1 * time.Hour).Format(time.RFC3339)

	rows := []sharedLinkRow{
		{
			id:                   1,
			channel:              model.ShareMisc,
			expectedDLJSON:       `[]`,
			linkStatus:           model.ReleaseLinksUnchecked,
			pendingRequestedAt: &reqAt,
			links:                []model.SharedDownloadLinkEntry{},
		},
		{
			id:                   2,
			channel:              model.ShareOST,
			expectedDLJSON:       `[{"url":"https://mega.nz/file/fresh#k","host":"mega.nz","status":"alive"}]`,
			linkStatus:           model.ReleaseLinksAlive,
			pendingRequestedAt: &reqAt,
			links: []model.SharedDownloadLinkEntry{
				{URL: "https://mega.nz/file/fresh#k", Host: "mega.nz", Status: model.LinkStatusAlive, CheckedAt: &freshTS},
			},
		},
	}

	p := buildLinkCheckPlanner(rows, now, linkcheck.DefaultOptions())
	if len(p.tasks) != 0 {
		t.Fatalf("tasks = %+v, want 0", p.tasks)
	}
	if p.hasCheckedChannel(model.ShareMisc) || p.hasCheckedChannel(model.ShareOST) {
		t.Errorf("expected checkedChannels to be empty when no network checks ran")
	}

	_, updates, err := p.drainDirtyUpdates()
	if err != nil {
		t.Fatalf("drainDirtyUpdates error: %v", err)
	}
	if len(updates) != 2 {
		t.Fatalf("updates len = %d, want 2", len(updates))
	}
	for _, u := range updates {
		if u.clearBefore == nil || !u.clearBefore.Equal(reqAt) {
			t.Errorf("row %d clearBefore = %v, want %v", u.id, u.clearBefore, reqAt)
		}
	}
}

func TestLinkCheckPlannerPendingLimitAndUnappliedProtection(t *testing.T) {
	now := time.Date(2026, 6, 20, 12, 0, 0, 0, time.UTC)
	reqAt := now.Add(-1 * time.Minute)

	rows := []sharedLinkRow{
		{
			id:                   1,
			channel:              model.ShareMisc,
			expectedDLJSON:       `[]`,
			linkStatus:           model.ReleaseLinksUnchecked,
			pendingRequestedAt: &reqAt,
			links: []model.SharedDownloadLinkEntry{
				{URL: "https://pixeldrain.com/u/1", Host: "pixeldrain.com"},
				{URL: "https://pixeldrain.com/u/2", Host: "pixeldrain.com"},
			},
		},
		{
			id:                   2,
			channel:              model.ShareUpload,
			expectedDLJSON:       `[]`,
			linkStatus:           model.ReleaseLinksUnchecked,
			pendingRequestedAt: &reqAt,
			links: []model.SharedDownloadLinkEntry{
				{URL: "https://pixeldrain.com/u/3", Host: "pixeldrain.com"},
			},
		},
	}

	opts := linkcheck.DefaultOptions()
	opts.Limit = 1
	p := buildLinkCheckPlanner(rows, now, opts)
	if len(p.tasks) != 1 || p.tasks[0].url != "https://pixeldrain.com/u/1" {
		t.Fatalf("tasks = %+v, want only /u/1", p.tasks)
	}
	if p.skipped != 0 {
		t.Errorf("skipped = %d, want 0 (limit truncation is not TTL skip)", p.skipped)
	}

	// Row 1 had /u/2 truncated by Limit; even after /u/1 completes, clearBefore must remain nil.
	p.applyResult("https://pixeldrain.com/u/1", linkcheck.Result{
		Status:    model.LinkStatusAlive,
		CheckedAt: now,
	})
	_, updates, err := p.drainDirtyUpdates()
	if err != nil {
		t.Fatalf("drainDirtyUpdates error: %v", err)
	}
	if len(updates) != 1 || updates[0].id != 1 {
		t.Fatalf("updates = %+v, want only row 1", updates)
	}
	if updates[0].clearBefore != nil {
		t.Errorf("row 1 clearBefore = %v, want nil when second link was truncated by limit", updates[0].clearBefore)
	}

	// Simulate circuit breaker: task queued without applyResult -> clearBefore remains nil.
	p2 := buildLinkCheckPlanner(rows[1:], now, linkcheck.DefaultOptions())
	if len(p2.tasks) != 1 {
		t.Fatalf("p2 tasks = %d, want 1", len(p2.tasks))
	}
	_, updates2, err := p2.drainDirtyUpdates()
	if err != nil {
		t.Fatalf("p2 drainDirtyUpdates error: %v", err)
	}
	if len(updates2) != 0 {
		t.Errorf("p2 updates = %+v, want 0 when queued task never completed", updates2)
	}
}

func TestLinkCheckPlannerConfirmFlushedSkipsConcurrentEdit(t *testing.T) {
	now := time.Date(2026, 6, 20, 12, 0, 0, 0, time.UTC)
	reqAt := now.Add(-1 * time.Minute)
	initialJSON := `[{"url":"https://pixeldrain.com/u/1","host":"pixeldrain.com"}]`

	rows := []sharedLinkRow{
		{
			id:                   1,
			channel:              model.ShareMisc,
			expectedDLJSON:       initialJSON,
			pendingRequestedAt: &reqAt,
			links: []model.SharedDownloadLinkEntry{
				{URL: "https://pixeldrain.com/u/1", Host: "pixeldrain.com"},
			},
		},
	}

	p := buildLinkCheckPlanner(rows, now, linkcheck.DefaultOptions())
	p.applyResult("https://pixeldrain.com/u/1", linkcheck.Result{
		Status:    model.LinkStatusAlive,
		CheckedAt: now,
	})
	_, updates, err := p.drainDirtyUpdates()
	if err != nil {
		t.Fatalf("drainDirtyUpdates error: %v", err)
	}

	// Empty updatedIDs simulates WHERE download_links = expected_download_links::jsonb returning 0 rows.
	p.confirmFlushed(updates, map[int32]struct{}{})

	if p.rows[0].expectedDLJSON != initialJSON {
		t.Errorf("expectedDLJSON changed to %q, want %q", p.rows[0].expectedDLJSON, initialJSON)
	}
	if p.rows[0].pendingRequestedAt == nil || !p.rows[0].pendingRequestedAt.Equal(reqAt) {
		t.Errorf("pendingRequestedAt = %v, want %v", p.rows[0].pendingRequestedAt, reqAt)
	}
}
