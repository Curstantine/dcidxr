package collections

import (
	"bytes"
	"slices"
	"testing"

	"github.com/Curstantine/dcidxr/crawler/internal/mega"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
)

func testImageFile(handle, name string, size int64) *mega.Node {
	return &mega.Node{
		Handle:     handle,
		DownloadID: [2]string{"ROOT", handle},
		Name:       name,
		Size:       size,
		Directory:  false,
		Key:        bytes.Repeat([]byte{0x42}, 32),
	}
}

func TestSelectCoverCandidatesPriorityAndFilters(t *testing.T) {
	scans := testDir("SCANS", "Scans",
		testImageFile("BK01", "01.jpg", 100_000),
		testImageFile("SC_FRONT", "front.png", 120_000),
		testImageFile("SC_BACK", "back.jpg", 90_000),
	)
	rel := testDir("REL", "[C99] Circle — Album [CD-FLAC]",
		testImageFile("TRACK", "01. Track.flac", 20_000_000),
		testImageFile("DOT", "._cover.jpg", 4096),
		testImageFile("HUGE", "cover_raw.png", maxCoverDownloadBytes+1),
		testImageFile("ZERO", "empty.jpg", 0),
		testImageFile("THUMBS", "Thumbs.db", 1000),
		testImageFile("TIFF", "scan.tiff", 500_000),
		testImageFile("ROOT_MISC", "random.jpg", 80_000),
		testImageFile("ROOT_BACK", "back_cover_old.jpg", 80_000),
		testImageFile("ROOT_COVER", "cover.jpg", 150_000),
		scans,
	)

	got := selectCoverCandidates(rel, 4)
	gotNames := make([]string, len(got))
	for i, c := range got {
		gotNames[i] = c.FileName
	}

	wantNames := []string{"cover.jpg", "front.png", "back_cover_old.jpg", "back.jpg"}
	if !slices.Equal(gotNames, wantNames) {
		t.Fatalf("got %v, want %v", gotNames, wantNames)
	}

	capped := selectCoverCandidates(rel, 2)
	if len(capped) != 2 {
		t.Fatalf("capped len = %d, want 2", len(capped))
	}

	single := testImageFile("S1", "single.flac", 10_000_000)
	if got := selectCoverCandidates(single, 4); got != nil {
		t.Errorf("expected nil covers for single-file release, got %+v", got)
	}
}

func TestBuildCoversByReleaseLinkDeduplicates(t *testing.T) {
	dupKey := "covers/aa/" + string(bytes.Repeat([]byte{'a'}, 64)) + ".webp"
	otherKey := "covers/bb/" + string(bytes.Repeat([]byte{'b'}, 64)) + ".webp"
	missingKey := "covers/cc/" + string(bytes.Repeat([]byte{'c'}, 64)) + ".webp"

	groups := []model.CrawledGroup{
		{
			Releases: []model.Release{
				{
					Link: "https://mega.nz/folder/R#K/folder/1",
					Covers: []model.CoverCandidate{
						{FolderID: "R", Handle: "c1"},
						{FolderID: "R", Handle: "c2"},
						{FolderID: "R", Handle: "c3"},
						{FolderID: "R", Handle: "c4"},
					},
				},
			},
		},
	}

	manifestImages := map[string]model.DownloadedImageRecord{
		"R/c1": {Key: dupKey},
		"R/c2": {Key: dupKey},
		"R/c3": {Key: missingKey},
		"R/c4": {Key: otherKey},
	}
	existing := map[string]struct{}{
		dupKey:   {},
		otherKey: {},
	}

	got, count := buildCoversByReleaseLink(groups, manifestImages, existing)
	want := []string{dupKey, otherKey}
	if count != 2 || !slices.Equal(got["https://mega.nz/folder/R#K/folder/1"], want) {
		t.Fatalf("got (%v, %d), want (%v, 2)", got, count, want)
	}
}

func TestDiffReleasesAndTracksCovers(t *testing.T) {
	existing := []existingReleaseRow{
		{ID: 10, Name: "Album", MegaLink: "https://mega.nz/folder/R#K/folder/1", CircleID: 1, Images: []string{"covers/aa/old.webp"}},
	}
	incoming := []model.Release{
		{Name: "Album", Link: "https://mega.nz/folder/R#K/folder/1"},
	}

	// When covers.json is absent, existing images are preserved with no update.
	diffNoIndex := diffReleasesAndTracks(1, incoming, existing, nil, false, nil)
	if diffNoIndex.hasChanges() {
		t.Fatalf("expected no changes when hasCoversIndex=false, got %+v", diffNoIndex)
	}

	// When covers.json is present and differs, updateImages is true.
	next := map[string][]string{
		"https://mega.nz/folder/R#K/folder/1": {"covers/bb/new.webp"},
	}
	diffWithIndex := diffReleasesAndTracks(1, incoming, existing, nil, true, next)
	if len(diffWithIndex.releasesToUpdate) != 1 || !diffWithIndex.releasesToUpdate[0].updateImages {
		t.Fatalf("expected images update, got %+v", diffWithIndex.releasesToUpdate)
	}
	if !slices.Equal(diffWithIndex.releasesToUpdate[0].images, []string{"covers/bb/new.webp"}) {
		t.Errorf("unexpected updated images: %+v", diffWithIndex.releasesToUpdate[0].images)
	}
}
