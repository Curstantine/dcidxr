package collections

import (
	"cmp"
	"fmt"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/Curstantine/dcidxr/crawler/internal/mega"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
)

const maxGroupingDepth = 6

var audioExtensions = map[string]struct{}{
	".aac":  {},
	".aif":  {},
	".aiff": {},
	".alac": {},
	".ape":  {},
	".dsf":  {},
	".flac": {},
	".m4a":  {},
	".mp3":  {},
	".ogg":  {},
	".opus": {},
	".wav":  {},
	".wma":  {},
}

var archiveExtensions = map[string]struct{}{
	".7z":  {},
	".zip": {},
	".rar": {},
}

var ripMetaExtensions = map[string]struct{}{
	".cue":     {},
	".log":     {},
	".m3u":     {},
	".m3u8":    {},
	".accurip": {},
}

var (
	releaseFormatTagRe = regexp.MustCompile(
		`(?i)[\[\{][^\]\}]*\b(?:` +
			`flac|mp3|wav|aac|alac|ogg|opus|ape|m4a|wma|mpc|wv|tta|tak|dsd|dsf|` +
			`lossless|lossy|320(?:kbps)?|256(?:kbps)?|192(?:kbps)?|160(?:kbps)?|128(?:kbps)?|` +
			`v0|v2|vbr|cbr|24\s*bit|16\s*bit|hi-?res|` +
			`cd-?rom|cd-?data|cdr|cd|web|dvd|dvdr|bd|bdr|blu-?ray|lp|vinyl|cass(?:ette)?|tape|sacd|` +
			`iso|bin\+cue|data|game|sample\s*pack|pc-?98(?:\s*fd)?|dl\s*card|ringtones?|preset|free` +
			`)\b[^\]\}]*[\]\}]`,
	)
	parenFormatTagRe = regexp.MustCompile(
		`(?i)\((?:(?:cd|cdr|web|dvd|24\s*bit|16\s*bit)[\s\-]+(?:flac|mp3|wav|aac|alac|ogg|opus|320|v0|v2)|flac\s*\+\s*scans?)\b[^)]*\)`,
	)
	leadingBracketRe           = regexp.MustCompile(`^\[([^\]]{2,40})\]\s+\S`)
	nonReleaseLeadingBracketRe = regexp.MustCompile(
		`(?i)^(?:unsorted|untagged|singles?|albums?|extras?|bonus|omake|scans?|booklet|free|misc|other|old|early|temp|wip|corrupt|samples?|pvs?|mvs?|disc\s*\d+|cd\s*\d+)$`,
	)
	catalogBraceRe   = regexp.MustCompile(`\{[A-Za-z0-9][A-Za-z0-9_.\- ／~&+]{1,40}\}`)
	catalogBracketRe = regexp.MustCompile(`\[[A-Z]{2,8}-?\d{2,6}[A-Za-z0-9~-]*\]`)
	emdashYearRe     = regexp.MustCompile(`—.+\((?:19|20)\d{2}\)`)

	groupingEmdashRe = regexp.MustCompile(`^.+?\s+—\s+(.+)$`)
	groupingNameRe   = regexp.MustCompile(
		`(?i)^(?:` +
			`(?:early|old|free|commercial|doujin|non-?doujin|major|indie|web|digital|other|misc|extra|bonus|unsorted|untagged|all|solo|side|archive[ds]?|redundant|duplicate|official|unofficial|bandcamp|booth|soundcloud|diverse\s+system)\s+` +
			`(?:(?:bandcamp|digital|web|free)\s+)?` +
			`(?:releases?|albums?|singles?|eps?|tracks?|songs?|dls?|downloads?|reissues?|re-?releases?|works?|stuff|files?|music|rips?|collections?|mixes?|packs?)` +
			`|(?:digital\s+)?singles?` +
			`|(?:full\s+|mini[\s\-]?)?albums?` +
			`|e\.?p\.?s?` +
			`|compilations?|splits?|collabs?|collaborations?|remixes?|tributes?|discograph(?:y|ies)` +
			`|commercial|doujin|non-?doujin|free|free\s*dls?|extras?|bonus|misc|miscellaneous|other|others|unsorted|untagged|unknown|samples?|non-?music|previews?|pvs?|mvs?` +
			`|from\s+(?:site|website|soundcloud|bandcamp|booth|twitter|youtube|niconico|gdrive|google\s+drive)` +
			`|files?\s+from\b.*` +
			`|(?:password\s+protected|files?\s+in\s+this\s+folder|rips?\s+of\b|watermarked\b|lossy\s+sourced\b|very\s+lossy\b).*` +
			`|(?:19|20)\d{2}(?:s|\s*[-–~]\s*(?:19|20)?\d{2})?` +
			`)(?:\s*(?:[\(\[／/]|w[／/]|on\s+their|that\s+aren).*)?$`,
	)

	releaseSubdirDiscRe = regexp.MustCompile(
		`(?i)^(?:(?:disc|disk|cd|dvd|bd|blu-?ray|side|part|ディスク)\s*(?:[0-9０-９]+|[a-d]|i{1,3}|iv|vi{0,3}|ix|x)(?:\s*[\-–—:._(\[／/].*|\s*$)|(?:1st|2nd|3rd|[4-9]th)\s+(?:disc|disk|cd|side|part)\b.*|(?:bonus|extra|omake|special|data|tokuten|特典|おまけ)\s*(?:disc|disk|cd|dvd|bd|tracks?)\b.*|(?:dvd|bd|blu-?ray|cassette|tape|vinyl|lp|video_ts|audio_ts))$`,
	)
	releaseSubdirFormatRe = regexp.MustCompile(
		`(?i)^(?:flac|mp3|wav|alac|aac|m4a|ogg|opus|ape|dsd|dsf|lossless|lossy|hi-?res|16-?bit|24-?bit|cd-?flac|web-?flac|mp3[\s\-]*(?:320|v0|v2|192|256)|320(?:kbps)?|256(?:kbps)?|192(?:kbps)?|v0|v2|44\.1\s*khz|48\s*khz|96\s*khz|192\s*khz)(?:\s*[\(\[].*)?$`,
	)
	releaseSubdirCompanionRe = regexp.MustCompile(
		`(?i)^(?:instrumentals?|off[\s\-]?vocals?|karaoke|acapellas?|vocals?|stems?|bonus\s+tracks?|omake|おまけ|特典|audio|music|tracks?|bgm|ost|soundtrack|voice|drama|scans?|booklets?|art(?:works?)?|covers?|jacket|images?|pics?|pictures?|photos?|wallpapers?|icons?|illustrations?|pdfs?|lyrics?|logs?|cues?|videos?|pvs?|mvs?|movies?|data|extras?|bonus|readme|info|ジャケット|歌詞|画像|スキャン)(?:\s*[\(\[0-9].*)?$`,
	)
	releaseSubdirSampleRe = regexp.MustCompile(
		`(?i)^(?:kicks?|snares?|hi-?hats?|hats?|claps?|cymbals?|percussions?|percs?|drums?|drum\s+loops?|loops?|one[\s\-]?shots?|bass(?:es)?|synths?|leads?|pads?|s?fx|risers?|impacts?|fills?|chords?|arps?|midi|presets?|serum|massive|sylenth|samples?|vocal\s+chops?|stabs?|breaks?|hits?|tops?|toms?|rides?|crashes?|shakers?|sub|808s?|909s?)(?:\s*[\(\[0-9].*)?$`,
	)
)

func isAudioFileName(name string) bool {
	_, ok := audioExtensions[strings.ToLower(filepath.Ext(name))]
	return ok
}

func isArchiveFileName(name string) bool {
	_, ok := archiveExtensions[strings.ToLower(filepath.Ext(name))]
	return ok
}

func isRipMetaFileName(name string) bool {
	_, ok := ripMetaExtensions[strings.ToLower(filepath.Ext(name))]
	return ok
}

// looksLikeReleaseName reports whether a folder name matches DoujinCafe release
// naming conventions (format tags, event/date brackets, catalog IDs, or year).
func looksLikeReleaseName(name string) bool {
	s := strings.TrimSpace(name)
	if s == "" {
		return false
	}
	if releaseFormatTagRe.MatchString(s) || parenFormatTagRe.MatchString(s) {
		return true
	}
	if m := leadingBracketRe.FindStringSubmatch(s); len(m) > 1 {
		if !nonReleaseLeadingBracketRe.MatchString(strings.TrimSpace(m[1])) {
			return true
		}
	}
	if catalogBraceRe.MatchString(s) || catalogBracketRe.MatchString(s) || emdashYearRe.MatchString(s) {
		return true
	}
	return false
}

// looksLikeGroupingName reports whether a folder name resembles a category or
// collection grouping folder (e.g., "early releases", "singles", "Free Releases").
// Explicit release names always take precedence.
func looksLikeGroupingName(name string) bool {
	if looksLikeReleaseName(name) {
		return false
	}
	s := strings.TrimSpace(strings.TrimLeft(strings.TrimSpace(name), " \t\n\r\f\v-–—_."))
	if s == "" {
		return false
	}
	if groupingNameRe.MatchString(s) {
		return true
	}
	if m := groupingEmdashRe.FindStringSubmatch(s); len(m) > 1 {
		if groupingNameRe.MatchString(strings.TrimSpace(m[1])) {
			return true
		}
	}
	return false
}

// looksLikeReleaseSubdirName reports whether a folder name resembles an internal
// subdirectory of a single release (disc/CD, format split, scans, or sample category).
func looksLikeReleaseSubdirName(name string) bool {
	if looksLikeReleaseName(name) {
		return false
	}
	s := strings.TrimSpace(name)
	if s == "" {
		return false
	}
	return releaseSubdirDiscRe.MatchString(s) ||
		releaseSubdirFormatRe.MatchString(s) ||
		releaseSubdirCompanionRe.MatchString(s) ||
		releaseSubdirSampleRe.MatchString(s)
}

type nodeStats struct {
	directAudio   int
	directArchive int
	directRipMeta int
	directDirs    []*mega.Node
	totalAudio    int
	totalArchive  int
}

func hasNodeContent(st nodeStats) bool {
	return st.totalAudio > 0 || st.totalArchive > 0
}

func computeNodeStats(root *mega.Node) map[*mega.Node]nodeStats {
	stats := make(map[*mega.Node]nodeStats)
	var walk func(n *mega.Node) nodeStats
	walk = func(n *mega.Node) nodeStats {
		var st nodeStats
		for _, child := range n.Children {
			name := strings.TrimSpace(child.Name)
			if child.Directory {
				st.directDirs = append(st.directDirs, child)
				cs := walk(child)
				st.totalAudio += cs.totalAudio
				st.totalArchive += cs.totalArchive
				continue
			}
			switch {
			case isAudioFileName(name):
				st.directAudio++
				st.totalAudio++
			case isArchiveFileName(name):
				st.directArchive++
				st.totalArchive++
			case isRipMetaFileName(name):
				st.directRipMeta++
			}
		}
		stats[n] = st
		return st
	}
	walk(root)
	return stats
}

func isGroupingDir(node *mega.Node, stats map[*mega.Node]nodeStats, depth int, memo map[*mega.Node]bool) (res bool) {
	if cached, ok := memo[node]; ok {
		return cached
	}
	defer func() {
		memo[node] = res
	}()

	if !node.Directory || depth >= maxGroupingDepth {
		return false
	}
	name := strings.TrimSpace(node.Name)
	if looksLikeReleaseName(name) {
		return false
	}
	st := stats[node]
	if st.directRipMeta > 0 {
		return false
	}

	if len(st.directDirs) == 0 {
		return st.directAudio == 0 && (st.directArchive >= 2 || (st.directArchive == 1 && looksLikeGroupingName(name)))
	}

	var releaseNamedDirs, nestedGroupingDirs int
	var nonSubdirContentDirs, subdirComponentContentDirs int
	var singleNonSubdirChild *mega.Node

	for _, child := range st.directDirs {
		childName := strings.TrimSpace(child.Name)
		if looksLikeReleaseName(childName) {
			releaseNamedDirs++
		} else if isGroupingDir(child, stats, depth+1, memo) {
			nestedGroupingDirs++
		}
		if hasNodeContent(stats[child]) {
			if looksLikeReleaseSubdirName(childName) {
				subdirComponentContentDirs++
			} else {
				nonSubdirContentDirs++
				singleNonSubdirChild = child
			}
		}
	}

	strongChildren := releaseNamedDirs + nestedGroupingDirs
	isGroupNamed := looksLikeGroupingName(name)

	if st.directAudio > 0 {
		return strongChildren >= 2 ||
			(strongChildren >= 1 && isGroupNamed) ||
			(isGroupNamed && (nonSubdirContentDirs >= 2 || st.directArchive >= 1))
	}

	if strongChildren >= 1 {
		return true
	}
	if nonSubdirContentDirs == 0 && st.directArchive == 0 {
		return false
	}
	if nonSubdirContentDirs >= 2 && (subdirComponentContentDirs == 0 || nonSubdirContentDirs > subdirComponentContentDirs) {
		return true
	}
	if isGroupNamed && nonSubdirContentDirs+st.directArchive >= 2 {
		return true
	}
	if isGroupNamed && nonSubdirContentDirs == 1 && singleNonSubdirChild != nil &&
		!strings.EqualFold(strings.TrimSpace(singleNonSubdirChild.Name), name) {
		return true
	}
	return false
}

func collectLeafFilesInto(node *mega.Node, out *[]model.ReleaseFile) {
	name := cmp.Or(strings.TrimSpace(node.Name), "Unknown")
	if !node.Directory && isAudioFileName(name) {
		*out = append(*out, model.ReleaseFile{
			Name:      name,
			SizeBytes: max(0, node.Size),
		})
		return
	}
	for _, child := range node.Children {
		collectLeafFilesInto(child, out)
	}
}

func buildReleaseFromFiles(node *mega.Node, rootLink string, isSingleFileRoot bool, files []model.ReleaseFile, maxCovers int) model.Release {
	name := cmp.Or(strings.TrimSpace(node.Name), "Unknown")

	var sizeBytes int64
	for _, f := range files {
		sizeBytes += f.SizeBytes
	}

	normRoot := strings.TrimRight(rootLink, "/")
	link := normRoot
	if !isSingleFileRoot {
		kind := "file"
		if node.Directory {
			kind = "folder"
		}
		link = fmt.Sprintf("%s/%s/%s", normRoot, kind, node.DownloadID[1])
	}

	var covers []model.CoverCandidate
	if node.Directory {
		covers = selectCoverCandidates(node, maxCovers)
	}

	return model.Release{
		Name:      name,
		Link:      link,
		Directory: node.Directory,
		SizeBytes: sizeBytes,
		Files:     files,
		Covers:    covers,
	}
}

func buildRelease(node *mega.Node, rootLink string, isSingleFileRoot bool, maxCovers int) model.Release {
	name := cmp.Or(strings.TrimSpace(node.Name), "Unknown")
	var files []model.ReleaseFile
	if node.Directory {
		files = make([]model.ReleaseFile, 0)
		collectLeafFilesInto(node, &files)
	} else {
		files = []model.ReleaseFile{{Name: name, SizeBytes: max(0, node.Size)}}
	}
	return buildReleaseFromFiles(node, rootLink, isSingleFileRoot, files, maxCovers)
}

func collectReleasesFromDir(
	node *mega.Node,
	rootLink string,
	stats map[*mega.Node]nodeStats,
	depth int,
	memo map[*mega.Node]bool,
	maxCovers int,
	out *[]model.Release,
) {
	if !isGroupingDir(node, stats, depth, memo) {
		*out = append(*out, buildRelease(node, rootLink, false, maxCovers))
		return
	}

	before := len(*out)
	var looseAudio []model.ReleaseFile

	for _, child := range node.Children {
		childName := cmp.Or(strings.TrimSpace(child.Name), "Unknown")
		if child.Directory {
			cs := stats[child]
			if hasNodeContent(cs) || looksLikeReleaseName(childName) {
				collectReleasesFromDir(child, rootLink, stats, depth+1, memo, maxCovers, out)
			}
			continue
		}
		switch {
		case isArchiveFileName(childName):
			*out = append(*out, buildRelease(child, rootLink, false, maxCovers))
		case isAudioFileName(childName):
			looseAudio = append(looseAudio, model.ReleaseFile{
				Name:      childName,
				SizeBytes: max(0, child.Size),
			})
		}
	}

	if len(looseAudio) > 0 {
		*out = append(*out, buildReleaseFromFiles(node, rootLink, false, looseAudio, maxCovers))
	}

	if len(*out) == before {
		*out = append(*out, buildRelease(node, rootLink, false, maxCovers))
	}
}

func extractReleasesFromNode(root *mega.Node, rootLink string) []model.Release {
	return extractReleasesFromNodeWithMaxCovers(root, rootLink, DefaultMaxCoversPerRelease)
}

func extractReleasesFromNodeWithMaxCovers(root *mega.Node, rootLink string, maxCovers int) []model.Release {
	name := cmp.Or(strings.TrimSpace(root.Name), "Root")
	if !root.Directory {
		return []model.Release{buildRelease(root, rootLink, true, maxCovers)}
	}
	if len(root.Children) == 0 {
		return []model.Release{{
			Name:      name,
			Link:      rootLink,
			Directory: true,
			SizeBytes: 0,
			Files:     []model.ReleaseFile{},
		}}
	}

	stats := computeNodeStats(root)
	memo := make(map[*mega.Node]bool)
	releases := make([]model.Release, 0, len(root.Children))

	for _, child := range root.Children {
		if !child.Directory {
			releases = append(releases, buildRelease(child, rootLink, false, maxCovers))
			continue
		}
		collectReleasesFromDir(child, rootLink, stats, 0, memo, maxCovers, &releases)
	}
	return releases
}
