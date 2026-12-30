package collections

import (
	"cmp"
	"encoding/base64"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"github.com/Curstantine/dcidxr/crawler/internal/mega"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
)

const (
	DefaultMaxCoversPerRelease = 4
	maxCoverDownloadBytes      = 20 << 20 // 20 MiB
)

var coverImageExtensions = map[string]struct{}{
	".jpg":  {},
	".jpeg": {},
	".png":  {},
	".webp": {},
	".gif":  {},
	".avif": {},
	".bmp":  {},
}

var (
	artworkSubdirRe = regexp.MustCompile(
		`(?i)^(?:scans?|booklets?|art(?:works?)?|covers?|jackets?|images?|pics?|pictures?|photos?|illustrations?|ジャケット|画像|スキャン|表紙)(?:\s*[\(\[0-9].*)?$`,
	)
	primaryCoverNameRe = regexp.MustCompile(
		`(?i)(?:^|[\s._\-()\[\]])(?:cover|front|folder|jacket|albumart|album[\s._\-]?cover|main|表|表紙|ジャケット)(?:$|[\s._\-()\[\]0-9])`,
	)
	secondaryCoverNameRe = regexp.MustCompile(
		`(?i)(?:^|[\s._\-()\[\]])(?:back|rear|inside|inner|inlay|disc|disk|cd|obi|tray|booklet|bk|scan|page)(?:$|[\s._\-()\[\]0-9])`,
	)
)

func isCoverImageFileName(name string) bool {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" || strings.HasPrefix(trimmed, "._") {
		return false
	}
	lower := strings.ToLower(trimmed)
	if lower == "thumbs.db" || lower == "desktop.ini" {
		return false
	}
	_, ok := coverImageExtensions[filepath.Ext(lower)]
	return ok
}

func isArtworkSubdirName(name string) bool {
	return artworkSubdirRe.MatchString(strings.TrimSpace(name))
}

func coverCandidateScore(fileName string, depth int) int {
	base := strings.TrimSuffix(strings.TrimSpace(fileName), filepath.Ext(fileName))
	if secondaryCoverNameRe.MatchString(base) {
		return 10 + depth
	}
	if primaryCoverNameRe.MatchString(base) {
		return depth // 0 (root primary) or 1 (artwork subdir primary)
	}
	if depth == 0 {
		return 20
	}
	return 30
}

type scoredCover struct {
	candidate model.CoverCandidate
	score     int
	lowerName string
}

// selectCoverCandidates inspects a directory release node (depth 0 plus depth 1
// artwork/scans/booklet/cover subfolders) and returns up to maxCovers prioritized
// image candidates with their decrypted MEGA file keys.
func selectCoverCandidates(node *mega.Node, maxCovers int) []model.CoverCandidate {
	if node == nil || !node.Directory || maxCovers <= 0 {
		return nil
	}

	var scored []scoredCover
	seenHandles := make(map[string]struct{})

	collect := func(dir *mega.Node, depth int) {
		for _, child := range dir.Children {
			if child.Directory {
				continue
			}
			if child.Handle == "" || child.DownloadID[0] == "" || len(child.Key) < 24 {
				continue
			}
			if child.Size <= 0 || child.Size > maxCoverDownloadBytes {
				continue
			}
			name := strings.TrimSpace(child.Name)
			if !isCoverImageFileName(name) {
				continue
			}
			if _, dup := seenHandles[child.Handle]; dup {
				continue
			}
			seenHandles[child.Handle] = struct{}{}
			scored = append(scored, scoredCover{
				candidate: model.CoverCandidate{
					FolderID:  child.DownloadID[0],
					Handle:    child.Handle,
					FileName:  name,
					SizeBytes: child.Size,
					Key:       base64.RawURLEncoding.EncodeToString(child.Key),
				},
				score:     coverCandidateScore(name, depth),
				lowerName: strings.ToLower(name),
			})
		}
	}

	collect(node, 0)
	for _, child := range node.Children {
		if child.Directory && isArtworkSubdirName(child.Name) {
			collect(child, 1)
		}
	}

	if len(scored) == 0 {
		return nil
	}

	slices.SortFunc(scored, func(a, b scoredCover) int {
		if c := cmp.Compare(a.score, b.score); c != 0 {
			return c
		}
		if c := cmp.Compare(a.lowerName, b.lowerName); c != 0 {
			return c
		}
		return cmp.Compare(a.candidate.Handle, b.candidate.Handle)
	})

	if len(scored) > maxCovers {
		scored = scored[:maxCovers]
	}

	out := make([]model.CoverCandidate, len(scored))
	for i, s := range scored {
		out[i] = s.candidate
	}
	return out
}

func coverTaskKey(folderID, handle string) string {
	return folderID + "/" + handle
}
