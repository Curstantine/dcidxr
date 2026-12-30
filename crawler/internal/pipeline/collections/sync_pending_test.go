package collections

import (
	"errors"
	"fmt"
	"io"
	"net"
	"slices"
	"strings"
	"testing"

	"github.com/Curstantine/dcidxr/crawler/internal/db"
	"github.com/Curstantine/dcidxr/crawler/internal/mega"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
)

func TestDiffReleasesAndTracks(t *testing.T) {
	existing := []existingReleaseRow{
		{ID: 1, Name: "Album One", MegaLink: "https://mega.nz/folder/1", CircleID: 7},
		{ID: 2, Name: "Album Two", MegaLink: "https://mega.nz/folder/2", CircleID: 7},
		{ID: 3, Name: "Removed Album", MegaLink: "https://mega.nz/folder/3", CircleID: 7},
	}
	tracks := map[int32][]string{
		1: {"01 A.flac", "02 B.flac"},
		2: {"01 Old.flac"},
		3: {"01 Gone.flac"},
	}

	// Case 1: identical releases and tracks (different order) -> no changes
	noop := diffReleasesAndTracks(7, []model.Release{
		{Name: "Album One", Link: "https://mega.nz/folder/1", SizeBytes: 100 * 1024 * 1024, Files: []model.ReleaseFile{{Name: "02 B.flac"}, {Name: "01 A.flac"}}},
		{Name: "Album Two", Link: "https://mega.nz/folder/2", SizeBytes: 200 * 1024 * 1024, Files: []model.ReleaseFile{{Name: "01 Old.flac"}}},
		{Name: "Removed Album", Link: "https://mega.nz/folder/3", SizeBytes: 50 * 1024 * 1024, Files: []model.ReleaseFile{{Name: "01 Gone.flac"}}},
	}, existing, tracks, false, nil)
	if noop.hasChanges() {
		t.Fatalf("expected no changes for identical releases, got %+v", noop)
	}

	// Case 2: insert + delete + rename + track update
	diff := diffReleasesAndTracks(7, []model.Release{
		{Name: "Album One", Link: "https://mega.nz/folder/1", SizeBytes: 100 * 1024 * 1024, Files: []model.ReleaseFile{{Name: "01 A.flac"}, {Name: "02 B.flac"}}},
		{Name: "Album Two (Remastered)", Link: "https://mega.nz/folder/2", SizeBytes: 220 * 1024 * 1024, Files: []model.ReleaseFile{{Name: "01 New.flac"}}},
		{Name: "Album Four", Link: "https://mega.nz/folder/4", SizeBytes: 80 * 1024 * 1024, Files: []model.ReleaseFile{{Name: "01 Four.flac"}}},
	}, existing, tracks, false, nil)

	if !diff.hasChanges() || !diff.relNameChanged {
		t.Fatalf("expected changes and relNameChanged=true, got %+v", diff)
	}
	if !slices.Equal(diff.toDeleteIDs, []int32{3}) {
		t.Errorf("toDeleteIDs = %v, want [3]", diff.toDeleteIDs)
	}
	if len(diff.releasesToUpdate) != 1 || diff.releasesToUpdate[0].id != 2 {
		t.Errorf("releasesToUpdate = %+v, want release id 2", diff.releasesToUpdate)
	}
	if !slices.Equal(diff.releaseIDsClearTrk, []int32{2}) {
		t.Errorf("releaseIDsClearTrk = %v, want [2]", diff.releaseIDsClearTrk)
	}
	if len(diff.tracksForUpdatedRel) != 1 || diff.tracksForUpdatedRel[0].name != "01 New.flac" {
		t.Errorf("tracksForUpdatedRel = %+v, want [01 New.flac]", diff.tracksForUpdatedRel)
	}
	if len(diff.releasesToInsert) != 1 || diff.releasesToInsert[0].link != "https://mega.nz/folder/4" {
		t.Errorf("releasesToInsert = %+v, want folder/4", diff.releasesToInsert)
	}
}

func TestNormalizeMegaLinksAndPrepareCrawledReleases(t *testing.T) {
	links := normalizeMegaLinks([]string{
		"  https://mega.nz/folder/a  ",
		"",
		"   ",
		"https://mega.nz/folder/b",
		"https://mega.nz/folder/a",
	})
	wantLinks := []string{"https://mega.nz/folder/a", "https://mega.nz/folder/b"}
	if !slices.Equal(links, wantLinks) {
		t.Errorf("normalizeMegaLinks = %v, want %v", links, wantLinks)
	}

	releases := prepareCrawledReleases([]model.Release{
		{Name: "Zeta", Link: "https://mega.nz/folder/z", SizeBytes: 10},
		{Name: "Alpha", Link: "https://mega.nz/folder/a", SizeBytes: 20},
		{Name: "Alpha", Link: "https://mega.nz/folder/a", SizeBytes: 20}, // exact duplicate
		{Name: "Beta", Link: "https://mega.nz/folder/a", SizeBytes: 30},  // duplicate link
	})
	if len(releases) != 2 {
		t.Fatalf("prepareCrawledReleases len = %d, want 2 (%+v)", len(releases), releases)
	}
	if releases[0].Name != "Alpha" || releases[1].Name != "Zeta" {
		t.Errorf("prepareCrawledReleases order = [%s, %s], want [Alpha, Zeta]", releases[0].Name, releases[1].Name)
	}
}

func TestClassifyCircleLinkErrors(t *testing.T) {
	cases := []struct {
		name string
		errs []error
		want bool
	}{
		{
			name: "all permanent errors",
			errs: []error{
				fmt.Errorf("link1: %w", &mega.APIError{Code: -9}),
				fmt.Errorf("link2: %w", mega.ErrBadKey),
				fmt.Errorf("link3: %w", mega.ErrInvalidURL),
			},
			want: false,
		},
		{
			name: "mixed permanent and retryable etempunavail",
			errs: []error{
				fmt.Errorf("link1: %w", &mega.APIError{Code: -9}),
				fmt.Errorf("link2: %w", &mega.APIError{Code: -18}),
			},
			want: true,
		},
		{
			name: "http 502",
			errs: []error{&mega.HTTPError{StatusCode: 502}},
			want: true,
		},
		{
			name: "eof",
			errs: []error{io.EOF},
			want: true,
		},
		{
			name: "net error",
			errs: []error{&net.OpError{Op: "read", Err: errors.New("reset")}},
			want: true,
		},
	}

	for _, tc := range cases {
		if got := classifyCircleLinkErrors(tc.errs); got != tc.want {
			t.Errorf("%s: classifyCircleLinkErrors = %v, want %v", tc.name, got, tc.want)
		}
	}
}

func TestSyncPendingSQLUsesSearchVectorExprPrefix(t *testing.T) {
	wantExpr := db.SearchVectorSQLExprPrefix("v")
	for name, sql := range map[string]string{
		"updateCircleSearchVectorSQL": updateCircleSearchVectorSQL,
		"updateTargetedCircleSyncSQL": updateTargetedCircleSyncSQL,
	} {
		if !strings.Contains(sql, wantExpr) {
			t.Errorf("%s missing SearchVectorSQLExprPrefix(%q): %s", name, "v", sql)
		}
		if !strings.Contains(sql, "regexp_replace") {
			t.Errorf("%s missing regexp_replace split guard for '.'/'_': %s", name, sql)
		}
	}
}

func TestSelectReleasesForCoverSyncAndBuildMap(t *testing.T) {
	existing := []existingReleaseRow{
		{ID: 1, Name: "Has Cover", MegaLink: "https://mega.nz/folder/has", Images: []string{"covers/aa/old.webp"}},
		{ID: 2, Name: "No Cover Yet", MegaLink: "https://mega.nz/folder/empty", Images: nil},
	}
	releases := []model.Release{
		{Name: "Has Cover", Link: "https://mega.nz/folder/has", Covers: []model.CoverCandidate{{FolderID: "F", Handle: "h1"}}},
		{Name: "No Cover Yet", Link: "https://mega.nz/folder/empty", Covers: []model.CoverCandidate{{FolderID: "F", Handle: "h2"}}},
		{Name: "New Link", Link: "https://mega.nz/folder/new", Covers: []model.CoverCandidate{{FolderID: "F", Handle: "h3"}, {FolderID: "F", Handle: "h4"}}},
		{Name: "New No Covers", Link: "https://mega.nz/folder/nocovers"},
	}

	toFetch, preserved := selectReleasesForCoverSync(releases, existing, false)
	if len(toFetch) != 2 || toFetch[0].Link != "https://mega.nz/folder/empty" || toFetch[1].Link != "https://mega.nz/folder/new" {
		t.Fatalf("unexpected toFetch (forceFull=false): %+v", toFetch)
	}
	if !slices.Equal(preserved["https://mega.nz/folder/has"], []string{"covers/aa/old.webp"}) {
		t.Fatalf("expected existing cover to be preserved, got %+v", preserved)
	}

	// forceFull=true re-fetches existing releases that already have covers while keeping preserved fallback.
	toFetchFull, preservedFull := selectReleasesForCoverSync(releases, existing, true)
	if len(toFetchFull) != 3 {
		t.Fatalf("expected 3 releases to fetch when forceFull=true, got %d", len(toFetchFull))
	}
	if !slices.Equal(preservedFull["https://mega.nz/folder/has"], []string{"covers/aa/old.webp"}) {
		t.Fatalf("expected fallback preserved cover under forceFull, got %+v", preservedFull)
	}

	// Dedupes identical hashes within a release and keeps fallback when a release download fails.
	mapped := buildSyncedCoversMap(toFetchFull, preservedFull, map[string]string{
		"F/h3": "covers/bb/dup.webp",
		"F/h4": "covers/bb/dup.webp",
	})
	if !slices.Equal(mapped["https://mega.nz/folder/has"], []string{"covers/aa/old.webp"}) {
		t.Errorf("expected failed refresh to keep old cover, got %v", mapped["https://mega.nz/folder/has"])
	}
	if !slices.Equal(mapped["https://mega.nz/folder/new"], []string{"covers/bb/dup.webp"}) {
		t.Errorf("expected deduplicated new cover, got %v", mapped["https://mega.nz/folder/new"])
	}
	if _, exists := mapped["https://mega.nz/folder/empty"]; exists {
		t.Errorf("expected failed empty release to remain absent, got %v", mapped["https://mega.nz/folder/empty"])
	}
}
