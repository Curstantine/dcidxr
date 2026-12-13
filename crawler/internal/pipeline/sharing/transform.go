package sharing

import (
	"cmp"
	"context"
	"errors"
	"log/slog"
	"net/url"
	"path"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/Curstantine/dcidxr/crawler/internal/config"
	"github.com/Curstantine/dcidxr/crawler/internal/discord"
	"github.com/Curstantine/dcidxr/crawler/internal/jsonfile"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
	"github.com/Curstantine/dcidxr/crawler/internal/work"
	"github.com/dlclark/regexp2"
)

var imageExtensions = map[string]struct{}{
	".jpg":  {},
	".jpeg": {},
	".jif":  {},
	".jfif": {},
	".png":  {},
	".webp": {},
	".gif":  {},
	".avif": {},
	".bmp":  {},
	".tif":  {},
	".tiff": {},
}

var (
	colonLabelRe2 = regexp2.MustCompile(`^\s*([A-Za-z0-9\s/()[\].+&'†-]{1,50}?)\s*[:：](?!//)(?![A-Za-z0-9_]+[:：](?:\s|$))\s*(.*)$`, regexp2.None)
	spaceLabelRe2 = regexp2.MustCompile(`(?i)^\s*([A-Za-z0-9/.+\-[\]() ]{1,30}?)(?<!-)\s+(?:[-–—|]\s+)?((?:<)?https?://.+|\[(?:[^\[\]\n]|\[[^\[\]\n]*\])+\]\(<?https?://.+)$`, regexp2.None)

	notesPurePingLineRe2 = regexp2.MustCompile(`(?i)^\s*(?:pings?\s*[:：]\s*|tagging\.*\s+)?`+"`"+`?@(?!DS\b)(?:[^\s@'’]+(?:#\d{4})?|[^@\n]+#\d{4})`+"`"+`?\s*$`, regexp2.None)
	notesInlinePingRe2   = regexp2.MustCompile(`(?i)(?<![A-Za-z0-9_])@(?!DS\b)(?:\d{15,22}|[A-Za-z0-9_.-]+#\d{4}|[A-Za-z0-9_.-]{2,})(?=$|\s|@|[,.;:!?\)\]*`+"`"+`~"|])`, regexp2.None)

	downloadLabelRe = regexp.MustCompile(`(?i)^(?:(?:[A-Za-z0-9/.+\-[\]\s()]{1,30}\s+)?(?:dl\d*|download(?:\s+links?)?)|(?:dl\d*|download(?:\s+links?)?)\s+(?:flac|mp3|wav|ogg|aac|alac|\d+k?|\[[^\]]+\]|\([^)]+\))|mirror\d*|back-?up(?:\s+links?)?|re-?upload|mega|gdrive|google\s*drive|pixeldrain|mediafire|gofile|links?)(?:\s*[[(][^\])]*[\])])?$`)
	infoLabelRe     = regexp.MustCompile(`(?i)^(?:(?:\(not\)\s*)?xfd|xdf|listen\s+xfd|crossfade|preview(?:\s*\([^)]*\))?|listen|stream|sample(?:\s*\([^)]*\))?|mv|pv|trailer|sites?(?:\s*\([^)]*\))?|official\s*sites?|websites?|infos?|nfo|buy(?:\s*/\s*(?:listen|xfd|info))?|buy\s*\([^)]*\)|purchase(?:\s+it\s+here)?(?:\s*\([^)]*\))?|store|shop|bandcamp|bc|booth|vgmdb|vocadb|discogs|itunes|apple\s*music|amazon|mora|igdb|soundcloud|sc|youtube|yt|spotify|steam|melonbooks|dlsite|thwiki|ototoy|twitter|blog|wiki|playlist|cover\s*art|art|game\s*link|listen\s*/\s*(?:buy|free\s*dl)|xfd\s*/\s*(?:listen|buy)|site\s*/\s*buy|info\s*/\s*buy)$`)

	genreLabelRe  = regexp.MustCompile(`(?i)^\s*genres?\s*[:：]\s*(.+)$`)
	legacyFieldRe = regexp.MustCompile(`(?i)^\s*(name|artist|format)\s*[:：]\s*(.+)$`)

	losslessTokens = `flac|wav|alac|ape|aiff|dsd|sacd|tta|wv|wavpack|pcm|lossless|hi-?res|24\s*-?\s*bit|16\s*-?\s*bit`
	lossyTokens    = `mp3|aac|m4a|ogg|vorbis|opus|wma|320|v0|v2|256|192|160|128|cbr|vbr|lossy`

	audioFormatKeywordRe = regexp.MustCompile(`(?i)\b(?:` + losslessTokens + `|` + lossyTokens + `|cd|cdr|web|vinyl|dvd|bd)\b`)
	losslessRe           = regexp.MustCompile(`(?i)\b(?:` + losslessTokens + `)\b`)
	lossyRe              = regexp.MustCompile(`(?i)\b(?:` + lossyTokens + `)\b`)

	linkLabelKeywordPrefixRe = regexp.MustCompile(`(?i)^(?:dl\d*|download|xfd|xdf|preview|listen|buy|purchase|site|info|nfo|mirror|back-?up|re-?upload|shop|store|sample|sc|youtube|yt|bandcamp|bc|booth|vgmdb|vocadb|discogs|spotify|soundcloud|twitter|blog|wiki|playlist|art|cover\s*art|game\s*link|mega|gdrive|google\s*drive|pixeldrain|mediafire|gofile|stream|crossfade)\b`)
	trailingInlineLabelsRe   = regexp.MustCompile(`(?i)(?:^|\s)(?:(?:info|nfo|site|xfd|xdf|preview|listen|buy|dl\d*|download|mirror\d*|mega|gdrive|link)\s*[:：]\s*)+$`)
	notesPasswordLineRe      = regexp.MustCompile(`(?i)^\s*(?:archive\s+)?pass(?:word)?\s*[:：]`)
	notesOnlyPunctRe         = regexp.MustCompile(`^[\s,;:-]+$`)
	notesPingsOnlyRe         = regexp.MustCompile(`(?i)^(?:pings?|tagging)\s*[:：.]*$`)

	stripLeadBulletRe    = regexp.MustCompile(`^(?:[>\-•]+\s*)+`)
	stripBoldLabelRe     = regexp.MustCompile(`^[*_` + "`" + `]+\s*([^:*_` + "`" + `]+?)\s*([:：]?)\s*[*_` + "`" + `]+\s*([:：]?)`)
	stripOuterMarkupRe   = regexp.MustCompile(`^[*_` + "`" + `~]+|[*_` + "`" + `~]+$`)
	emojiShortcodeRe     = regexp.MustCompile(`:[A-Za-z0-9_]+:$`)
	extraNotesPrefixRe   = regexp.MustCompile(`(?i)^(?:extra\s+|additional\s+)?notes?\s*[:：]`)
	sentencePunctSpaceRe = regexp.MustCompile(`[.!?]\s`)
	multiSpaceRe         = regexp.MustCompile(`[\s\p{Zs}]+`)
	multiSpace2Re        = regexp.MustCompile(`[\s\p{Zs}]{2,}`)
	httpProtocolRe       = regexp.MustCompile(`(?i)https?://`)
	httpOnlyLabelRe      = regexp.MustCompile(`(?i)^https?$`)
	linkKeywordRe        = regexp.MustCompile(`(?i)^links?$`)
	linkOnlySeparatorRe  = regexp.MustCompile(`^[\s\p{Zs}|/•·,;#>*_` + "`" + `~—–()-]+$`)
	parenOnlyRe          = regexp.MustCompile(`^\(([^)]+)\)$`)
	parenAnyRe           = regexp.MustCompile(`\(([^)]+)\)`)
	buyParenRe           = regexp.MustCompile(`(?i)^buy\s*\(([^)]+)\)$`)

	catalogRe       = regexp.MustCompile(`\{([^{}]+)\}`)
	bracketAllRe    = regexp.MustCompile(`\[([^[\]]+)\]`)
	parenAllRe      = regexp.MustCompile(`\(([^()]+)\)`)
	doubleBracketRe = regexp.MustCompile(`^\[([^\]]+)\]\s*\[([^\]]+)\]\s*(.*)$`)
	singleBracketRe = regexp.MustCompile(`^\[([^\]]+)\]\s*(.*)$`)
	dashSplitRe     = regexp.MustCompile(`^(.+?)\s+[—–-]\s+(.+)$`)
	dlMirrorRe      = regexp.MustCompile(`(?i)^mirror\d*$`)
	dlBackupRe      = regexp.MustCompile(`(?i)^back-?up(?:\s+link)?$`)
	dlReuploadRe    = regexp.MustCompile(`(?i)^re-?upload$`)
	dlMegaRe        = regexp.MustCompile(`(?i)^mega$`)
	dlGdriveRe      = regexp.MustCompile(`(?i)^(?:gdrive|google\s*drive)$`)
	dlPixeldrainRe  = regexp.MustCompile(`(?i)^pixeldrain$`)
	dlMediafireRe   = regexp.MustCompile(`(?i)^mediafire$`)
	dlGofileRe      = regexp.MustCompile(`(?i)^gofile$`)
)

var infoLabelMap = map[string]string{
	"xfd":              "XFD",
	"xdf":              "XFD",
	"(not)xfd":         "XFD",
	"(not) xfd":        "XFD",
	"listen xfd":       "XFD",
	"crossfade":        "XFD",
	"preview":          "Preview",
	"sample":           "Preview",
	"listen":           "Listen",
	"stream":           "Listen",
	"mv":               "MV",
	"pv":               "PV",
	"trailer":          "Trailer",
	"site":             "Site",
	"sites":            "Site",
	"official site":    "Site",
	"official sites":   "Site",
	"website":          "Site",
	"websites":         "Site",
	"info":             "Info",
	"infos":            "Info",
	"nfo":              "Info",
	"buy":              "Buy",
	"purchase it here": "Buy",
	"purchase":         "Buy",
	"store":            "Buy",
	"shop":             "Buy",
	"bandcamp":         "Bandcamp",
	"bc":               "Bandcamp",
	"booth":            "Booth",
	"vgmdb":            "VGMdb",
	"vocadb":           "VocaDB",
	"discogs":          "Discogs",
	"itunes":           "iTunes",
	"apple music":      "Apple Music",
	"amazon":           "Amazon",
	"mora":             "Mora",
	"igdb":             "IGDB",
	"soundcloud":       "SoundCloud",
	"sc":               "SoundCloud",
	"youtube":          "YouTube",
	"yt":               "YouTube",
	"spotify":          "Spotify",
	"steam":            "Steam",
	"melonbooks":       "Melonbooks",
	"dlsite":           "DLsite",
	"thwiki":           "THWiki",
	"ototoy":           "OTOTOY",
	"twitter":          "Twitter",
	"blog":             "Blog",
	"wiki":             "Wiki",
	"playlist":         "Playlist",
	"cover art":        "Cover Art",
	"art":              "Art",
	"game link":        "Game Link",
	"buy/listen":       "Buy / Listen",
	"listen/buy":       "Buy / Listen",
	"buy/xfd":          "Buy / XFD",
	"xfd/buy":          "XFD / Buy",
	"xfd/listen":       "XFD / Listen",
	"site/buy":         "Site / Buy",
	"buy/info":         "Buy / Info",
	"info/buy":         "Info / Buy",
}

type sectionKind uint8

const (
	sectionDownload sectionKind = iota + 1
	sectionInfo
)

type pendingSection struct {
	kind  sectionKind
	label *string
}

func cleanSharingNotesLines(notesLines []string) []string {
	cleanedLines := make([]string, 0, len(notesLines))
	for _, line := range notesLines {
		if notesPasswordLineRe.MatchString(line) {
			cleanedLines = append(cleanedLines, line)
			continue
		}
		if matched, _ := notesPurePingLineRe2.MatchString(line); matched {
			continue
		}
		cleaned := line
		for {
			next, err := notesInlinePingRe2.Replace(cleaned, "", -1, -1)
			if err != nil || next == cleaned {
				break
			}
			cleaned = next
		}
		cleaned = strings.TrimSpace(multiSpace2Re.ReplaceAllString(cleaned, " "))
		if cleaned == "" || notesOnlyPunctRe.MatchString(cleaned) || notesPingsOnlyRe.MatchString(cleaned) {
			continue
		}
		cleanedLines = append(cleanedLines, cleaned)
	}
	return cleanedLines
}

func stripLabelFormatting(line string) string {
	s := stripLeadBulletRe.ReplaceAllString(line, "")
	s = stripBoldLabelRe.ReplaceAllString(s, "$1$2$3")
	return strings.TrimSpace(s)
}

func isLinkLabelRemainder(text string) bool {
	cleaned := stripLeadBulletRe.ReplaceAllString(text, "")
	cleaned = stripOuterMarkupRe.ReplaceAllString(cleaned, "")
	cleaned = strings.TrimSpace(cleaned)
	if cleaned == "" {
		return true
	}
	if downloadLabelRe.MatchString(cleaned) || infoLabelRe.MatchString(cleaned) {
		return true
	}
	if !strings.HasSuffix(cleaned, ":") && !strings.HasSuffix(cleaned, "：") {
		return false
	}
	if emojiShortcodeRe.MatchString(cleaned) || extraNotesPrefixRe.MatchString(cleaned) {
		return false
	}
	// Strip trailing colon rune (':' or '：')
	runes := []rune(cleaned)
	beforeColon := strings.TrimSpace(string(runes[:len(runes)-1]))
	if beforeColon == "" {
		return true
	}
	if linkLabelKeywordPrefixRe.MatchString(beforeColon) {
		return true
	}
	return utf8.RuneCountInString(beforeColon) <= 50 && !sentencePunctSpaceRe.MatchString(beforeColon)
}

func stripTrailingLinkLabels(text string) string {
	return strings.TrimSpace(trailingInlineLabelsRe.ReplaceAllString(text, ""))
}

func normalizeDownloadLabel(rawLabel string) *string {
	cleaned := strings.TrimSpace(multiSpaceRe.ReplaceAllString(rawLabel, " "))
	if pm := parenAnyRe.FindStringSubmatch(cleaned); len(pm) > 1 {
		inner := strings.TrimSpace(pm[1])
		switch strings.ToLower(inner) {
		case "backup", "backup link":
			return new("Backup")
		case "flac":
			return new("FLAC")
		case "mp3":
			return new("MP3")
		default:
			return new(inner)
		}
	}
	switch {
	case dlMirrorRe.MatchString(cleaned):
		return new("Mirror")
	case dlBackupRe.MatchString(cleaned):
		return new("Backup")
	case dlReuploadRe.MatchString(cleaned):
		return new("Re-upload")
	case dlMegaRe.MatchString(cleaned):
		return new("MEGA")
	case dlGdriveRe.MatchString(cleaned):
		return new("Google Drive")
	case dlPixeldrainRe.MatchString(cleaned):
		return new("Pixeldrain")
	case dlMediafireRe.MatchString(cleaned):
		return new("MediaFire")
	case dlGofileRe.MatchString(cleaned):
		return new("GoFile")
	default:
		return nil
	}
}

func normalizeInfoLabel(rawLabel string) string {
	cleaned := strings.TrimSpace(multiSpaceRe.ReplaceAllString(rawLabel, " "))
	if mapped, ok := infoLabelMap[strings.ToLower(cleaned)]; ok {
		return mapped
	}
	if pm := buyParenRe.FindStringSubmatch(cleaned); len(pm) > 1 {
		return "Buy (" + strings.TrimSpace(pm[1]) + ")"
	}
	return cleaned
}

func isDownloadMarkdownLabel(label string) bool {
	cleaned := strings.TrimSpace(stripOuterMarkupRe.ReplaceAllString(label, ""))
	if cleaned == "" || linkKeywordRe.MatchString(cleaned) {
		return false
	}
	return downloadLabelRe.MatchString(cleaned)
}

func replaceURLSpans(line string, urls []discord.ExtractedURL, keepLabels bool) string {
	if len(urls) == 0 {
		return strings.TrimSpace(multiSpaceRe.ReplaceAllString(line, " "))
	}

	var b strings.Builder
	b.Grow(len(line))
	cursor := 0
	fallback := false
	for _, u := range urls {
		if u.Start < cursor || u.End > len(line) || u.Start >= u.End {
			fallback = true
			break
		}
		b.WriteString(line[cursor:u.Start])
		if keepLabels && u.Label != nil && *u.Label != "" {
			b.WriteString(*u.Label)
		} else {
			b.WriteByte(' ')
		}
		cursor = u.End
	}
	if !fallback {
		b.WriteString(line[cursor:])
		return strings.TrimSpace(multiSpaceRe.ReplaceAllString(b.String(), " "))
	}

	res := line
	for _, u := range urls {
		repl := " "
		if keepLabels && u.Label != nil && *u.Label != "" {
			repl = *u.Label
		}
		res = strings.Replace(res, u.RawMatch, repl, 1)
	}
	return strings.TrimSpace(multiSpaceRe.ReplaceAllString(res, " "))
}

func stripURLsFromLine(line string, urls []discord.ExtractedURL) string {
	return replaceURLSpans(line, urls, false)
}

func replaceURLsWithLabels(line string, urls []discord.ExtractedURL) string {
	return replaceURLSpans(line, urls, true)
}

func resolveAuthorName(author *model.DiscordAuthor) *string {
	if author == nil {
		return nil
	}
	name := strings.TrimSpace(author.Name)
	nick := strings.TrimSpace(author.Nickname)
	if author.IsBot || name == "Anonahira" {
		return new("Anonymous")
	}
	if nick != "" {
		return new(nick)
	}
	if name != "" {
		return new(name)
	}
	return nil
}

func classifyFormatKind(format *string, title string, downloadLinks []model.SharedDownloadLinkEntry) model.ShareFormatKind {
	primary := title
	if format != nil {
		primary = *format
	}
	if losslessRe.MatchString(primary) {
		return model.FormatLossless
	}
	if lossyRe.MatchString(primary) {
		return model.FormatLossy
	}
	var labels []string
	for _, d := range downloadLinks {
		if d.Label != nil {
			labels = append(labels, *d.Label)
		}
	}
	joined := strings.Join(labels, " ")
	if losslessRe.MatchString(joined) {
		return model.FormatLossless
	}
	if lossyRe.MatchString(joined) {
		return model.FormatLossy
	}
	return model.FormatOther
}

func sliceOutLoc(value string, loc []int) string {
	combined := value[:loc[0]] + " " + value[loc[1]:]
	return strings.TrimSpace(multiSpaceRe.ReplaceAllString(combined, " "))
}

func parseHeadlineMetadata(
	title string,
	legacyArtist, legacyName, legacyFormat *string,
	downloadLinks []model.SharedDownloadLinkEntry,
) (event, artist, album, catalog, format *string, formatKind model.ShareFormatKind) {
	working := strings.TrimSpace(title)

	if loc := catalogRe.FindStringSubmatchIndex(working); loc != nil {
		if c := strings.TrimSpace(working[loc[2]:loc[3]]); c != "" {
			catalog = new(c)
		}
		working = sliceOutLoc(working, loc)
	}

	bLocs := bracketAllRe.FindAllStringSubmatchIndex(working, -1)
	for _, loc := range slices.Backward(bLocs) {
		candidate := strings.TrimSpace(working[loc[2]:loc[3]])
		if audioFormatKeywordRe.MatchString(candidate) {
			format = new(candidate)
			working = sliceOutLoc(working, loc)
			break
		}
	}

	if format == nil {
		pLocs := parenAllRe.FindAllStringSubmatchIndex(working, -1)
		for _, loc := range slices.Backward(pLocs) {
			candidate := strings.TrimSpace(working[loc[2]:loc[3]])
			if audioFormatKeywordRe.MatchString(candidate) {
				format = new(candidate)
				working = sliceOutLoc(working, loc)
				break
			}
		}
	}

	if format == nil && legacyFormat != nil {
		format = legacyFormat
	}

	if dm := doubleBracketRe.FindStringSubmatch(working); len(dm) > 3 {
		if s := strings.TrimSpace(dm[1]); s != "" {
			event = new(s)
		}
		if s := strings.TrimSpace(dm[2]); s != "" {
			artist = new(s)
		}
		if s := strings.TrimSpace(dm[3]); s != "" {
			album = new(s)
		}
	} else if sm := singleBracketRe.FindStringSubmatch(working); len(sm) > 2 {
		if s := strings.TrimSpace(sm[1]); s != "" {
			event = new(s)
		}
		working = strings.TrimSpace(sm[2])
	}

	if artist == nil {
		if dm := dashSplitRe.FindStringSubmatch(working); len(dm) > 2 {
			if s := strings.TrimSpace(dm[1]); s != "" {
				artist = new(s)
			}
			if s := strings.TrimSpace(dm[2]); s != "" {
				album = new(s)
			}
		} else if working != "" {
			album = new(working)
		}
	}

	if artist == nil && legacyArtist != nil {
		artist = legacyArtist
	}
	if album == nil && legacyName != nil {
		album = legacyName
	}

	formatKind = classifyFormatKind(format, title, downloadLinks)
	return
}

func isImageAttachment(fileName, rawURL string) bool {
	if ext := strings.ToLower(path.Ext(fileName)); ext != "" {
		_, ok := imageExtensions[ext]
		return ok
	}
	if u, err := url.Parse(rawURL); err == nil {
		_, ok := imageExtensions[strings.ToLower(path.Ext(u.Path))]
		return ok
	}
	return false
}

func extractImageAttachments(attachments []model.DiscordAttachment) []model.SharedAttachmentSource {
	if len(attachments) == 0 {
		return []model.SharedAttachmentSource{}
	}
	res := make([]model.SharedAttachmentSource, 0, len(attachments))
	seen := make(map[string]struct{}, len(attachments))
	for _, a := range attachments {
		id := strings.TrimSpace(a.ID)
		rawURL := strings.TrimSpace(a.URL)
		if id == "" || !httpProtocolRe.MatchString(rawURL) {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		fileName := strings.TrimSpace(a.FileName)
		if !isImageAttachment(fileName, rawURL) {
			continue
		}
		seen[id] = struct{}{}
		res = append(res, model.SharedAttachmentSource{
			ID:            id,
			URL:           rawURL,
			FileName:      fileName,
			FileSizeBytes: max(0, a.FileSizeBytes),
		})
	}
	return res
}

type parsedMessageCandidate struct {
	messageID     string
	createdAt     string
	modifiedAt    *string
	authorName    *string
	title         string
	needsReplyRef bool
	refID         string
	legacyArtist  *string
	legacyName    *string
	legacyFormat  *string
	genre         *string
	downloadLinks []model.SharedDownloadLinkEntry
	infoLinks     []model.SharedInfoLinkEntry
	attachments   []model.SharedAttachmentSource
	notes         *string
}

type sharingMessageParser struct {
	downloadLinks []model.SharedDownloadLinkEntry
	infoLinks     []model.SharedInfoLinkEntry
	seenDL        map[string]struct{}
	seenInfo      map[string]struct{}
	textLines     []string
	genre         *string
	legacyName    *string
	legacyArtist  *string
	legacyFormat  *string
	pending       *pendingSection
}

func newSharingMessageParser() *sharingMessageParser {
	return &sharingMessageParser{
		downloadLinks: []model.SharedDownloadLinkEntry{},
		infoLinks:     []model.SharedInfoLinkEntry{},
		seenDL:        make(map[string]struct{}),
		seenInfo:      make(map[string]struct{}),
	}
}

func (p *sharingMessageParser) addDownloadLink(rawURL string, label *string) {
	if _, ok := p.seenDL[rawURL]; ok {
		return
	}
	p.seenDL[rawURL] = struct{}{}
	var normLabel *string
	if label != nil && *label != "" {
		normLabel = new(*label)
	}
	p.downloadLinks = append(p.downloadLinks, model.SharedDownloadLinkEntry{
		Label: normLabel,
		URL:   rawURL,
		Host:  discord.Hostname(rawURL),
	})
}

func (p *sharingMessageParser) addInfoLink(rawURL, label string) {
	if _, ok := p.seenInfo[rawURL]; ok {
		return
	}
	p.seenInfo[rawURL] = struct{}{}
	lbl := cmp.Or(label, discord.Hostname(rawURL), "Link")
	p.infoLinks = append(p.infoLinks, model.SharedInfoLinkEntry{
		Label: lbl,
		URL:   rawURL,
	})
}

func (p *sharingMessageParser) parseLabeledLine(line string) bool {
	labelLine := stripLabelFormatting(line)
	var labelCandidate, valueCandidate string
	hasColonOrSpace := false

	if m, err := colonLabelRe2.FindStringMatch(labelLine); err == nil && m != nil {
		labelCandidate = strings.TrimSpace(m.GroupByNumber(1).String())
		valueCandidate = strings.TrimSpace(m.GroupByNumber(2).String())
		hasColonOrSpace = true
	} else if m, err := spaceLabelRe2.FindStringMatch(labelLine); err == nil && m != nil {
		labelCandidate = strings.TrimSpace(m.GroupByNumber(1).String())
		valueCandidate = strings.TrimSpace(m.GroupByNumber(2).String())
		hasColonOrSpace = true
	} else if !httpProtocolRe.MatchString(labelLine) {
		labelCandidate = labelLine
		hasColonOrSpace = true
	}

	if !hasColonOrSpace || labelCandidate == "" || httpOnlyLabelRe.MatchString(labelCandidate) {
		return false
	}

	isDL := downloadLabelRe.MatchString(labelCandidate)
	isInfo := !isDL && infoLabelRe.MatchString(labelCandidate)
	if !isDL && !isInfo {
		return false
	}

	urls := discord.ExtractURLsWithContext(valueCandidate)
	var dlLabel *string
	if isDL {
		dlLabel = normalizeDownloadLabel(labelCandidate)
	}
	infoLabel := "Info"
	if isInfo {
		infoLabel = normalizeInfoLabel(labelCandidate)
	}

	if len(urls) == 0 {
		if isDL {
			p.pending = &pendingSection{kind: sectionDownload, label: dlLabel}
		} else {
			p.pending = &pendingSection{kind: sectionInfo, label: new(infoLabel)}
		}
		return true
	}

	p.pending = nil
	remainder := stripURLsFromLine(valueCandidate, urls)
	var trailingLabel *string
	if pm := parenOnlyRe.FindStringSubmatch(remainder); len(pm) > 1 {
		if trimmed := strings.TrimSpace(pm[1]); trimmed != "" {
			trailingLabel = new(trimmed)
		}
	}

	for _, ext := range urls {
		if isDL {
			if linkKeywordRe.MatchString(labelCandidate) && discord.IsInfoOnlyHost(ext.URL) {
				lbl := cmp.Or(discord.Hostname(ext.URL), "Link")
				if ext.Label != nil {
					lbl = *ext.Label
				}
				p.addInfoLink(ext.URL, lbl)
			} else {
				p.addDownloadLink(ext.URL, cmp.Or(ext.Label, trailingLabel, dlLabel))
			}
		} else {
			lbl := infoLabel
			if ext.Label != nil {
				lbl = *ext.Label
			} else if trailingLabel != nil {
				lbl = *trailingLabel
			}
			p.addInfoLink(ext.URL, lbl)
		}
	}
	return true
}

func (p *sharingMessageParser) parseURLLine(line string) bool {
	urls := discord.ExtractURLsWithContext(line)
	if len(urls) == 0 {
		return false
	}

	remainder := stripURLsFromLine(line, urls)
	var shortLabel *string
	if pm := parenOnlyRe.FindStringSubmatch(remainder); len(pm) > 1 {
		if trimmed := strings.TrimSpace(pm[1]); trimmed != "" {
			shortLabel = new(trimmed)
		}
	}
	isEmptyOrSep := remainder == "" || linkOnlySeparatorRe.MatchString(remainder)

	if p.pending != nil && (isEmptyOrSep || shortLabel != nil) {
		for _, ext := range urls {
			if p.pending.kind == sectionDownload {
				p.addDownloadLink(ext.URL, cmp.Or(ext.Label, shortLabel, p.pending.label))
			} else {
				lbl := "Link"
				if ext.Label != nil {
					lbl = *ext.Label
				} else if shortLabel != nil {
					lbl = *shortLabel
				} else if p.pending.label != nil {
					lbl = *p.pending.label
				}
				p.addInfoLink(ext.URL, lbl)
			}
		}
		return true
	}

	p.pending = nil
	isLinkOnlyLine := isEmptyOrSep || shortLabel != nil
	for _, ext := range urls {
		parts := discord.ParseURLParts(ext.URL)
		if parts.IsDownloadHost() || (isLinkOnlyLine && !parts.IsInfoOnlyHost() && ext.Label != nil && isDownloadMarkdownLabel(*ext.Label)) {
			p.addDownloadLink(ext.URL, cmp.Or(ext.Label, shortLabel))
		} else {
			lbl := cmp.Or(parts.Hostname, "Link")
			if ext.Label != nil {
				lbl = *ext.Label
			}
			p.addInfoLink(ext.URL, lbl)
		}
	}

	if !isEmptyOrSep && shortLabel == nil && !isLinkLabelRemainder(remainder) {
		textLine := replaceURLsWithLabels(line, urls)
		if cr := stripTrailingLinkLabels(textLine); cr != "" {
			p.textLines = append(p.textLines, cr)
		}
	}
	return true
}

func (p *sharingMessageParser) parseLine(rawLine string) {
	line := strings.TrimSpace(discord.StripInvisible(rawLine))
	if line == "" {
		p.pending = nil
		return
	}
	if discord.IsClearedSlot(line) {
		return
	}

	if gm := genreLabelRe.FindStringSubmatch(line); len(gm) > 1 {
		p.pending = nil
		urls := discord.ExtractURLsWithContext(gm[1])
		if cg := replaceURLsWithLabels(gm[1], urls); cg != "" {
			p.genre = new(cg)
		}
		return
	}

	if lm := legacyFieldRe.FindStringSubmatch(line); len(lm) > 2 && !httpProtocolRe.MatchString(lm[2]) {
		p.pending = nil
		if val := strings.TrimSpace(lm[2]); val != "" {
			switch strings.ToLower(lm[1]) {
			case "name":
				p.legacyName = new(val)
			case "artist":
				p.legacyArtist = new(val)
			case "format":
				p.legacyFormat = new(val)
			}
		}
		return
	}

	if p.parseLabeledLine(line) || p.parseURLLine(line) {
		return
	}

	p.pending = nil
	p.textLines = append(p.textLines, line)
}

func parseSingleSharingMessage(msg model.DiscordMessage) *parsedMessageCandidate {
	if msg.IsPinned {
		return nil
	}
	msgType := cmp.Or(msg.Type, "Default")
	if msgType != "Default" && msgType != "Reply" {
		return nil
	}
	messageID := strings.TrimSpace(msg.ID)
	createdAt := strings.TrimSpace(msg.Timestamp)
	if messageID == "" {
		return nil
	}
	if _, ok := discord.ParseTimestamp(createdAt); !ok {
		return nil
	}

	cleanedContent := discord.StripMentionsFromContent(msg.Content, msg.Mentions)
	if cleanedContent == "" || discord.IsClearedSlot(cleanedContent) {
		return nil
	}

	p := newSharingMessageParser()
	for rawLine := range work.Lines(cleanedContent) {
		p.parseLine(rawLine)
	}

	if len(p.downloadLinks) == 0 {
		return nil
	}

	var title string
	var notesLines []string
	needsReplyRef := false
	var refID string

	if len(p.textLines) > 0 {
		title = p.textLines[0]
		notesLines = p.textLines[1:]
	} else if p.legacyName != nil || p.legacyArtist != nil {
		var parts []string
		if p.legacyArtist != nil {
			parts = append(parts, *p.legacyArtist)
		}
		if p.legacyName != nil {
			parts = append(parts, *p.legacyName)
		}
		base := strings.Join(parts, " - ")
		if p.legacyFormat != nil {
			title = base + " [" + *p.legacyFormat + "]"
		} else {
			title = base
		}
	} else {
		if msg.Reference != nil {
			refID = strings.TrimSpace(msg.Reference.MessageID)
		}
		if refID == "" {
			return nil
		}
		needsReplyRef = true
	}

	cleanedNotes := cleanSharingNotesLines(notesLines)
	var notes *string
	if len(cleanedNotes) > 0 {
		notes = new(strings.Join(cleanedNotes, "\n"))
	}

	return &parsedMessageCandidate{
		messageID:     messageID,
		createdAt:     createdAt,
		modifiedAt:    discord.EffectiveTimestamp(msg),
		authorName:    resolveAuthorName(msg.Author),
		title:         title,
		needsReplyRef: needsReplyRef,
		refID:         refID,
		legacyArtist:  p.legacyArtist,
		legacyName:    p.legacyName,
		legacyFormat:  p.legacyFormat,
		genre:         p.genre,
		downloadLinks: p.downloadLinks,
		infoLinks:     p.infoLinks,
		attachments:   extractImageAttachments(msg.Attachments),
		notes:         notes,
	}
}

func ParseSharingMessages(ctx context.Context, messages []model.DiscordMessage) ([]model.SharedReleaseEntry, error) {
	// Pass 1: parse all messages concurrently across CPU cores.
	candidates, err := work.Map(ctx, messages, max(1, runtime.GOMAXPROCS(0)), func(_ context.Context, msg model.DiscordMessage) (*parsedMessageCandidate, error) {
		return parseSingleSharingMessage(msg), nil
	})
	if err != nil {
		return nil, err
	}

	// Pass 2: sequentially resolve Re: <parentTitle> reply fallbacks in chronological order.
	titleByMsgID := make(map[string]string, len(candidates))
	modAtByMsgID := make(map[string]*string, len(candidates))
	releases := make([]model.SharedReleaseEntry, 0, len(candidates))

	for _, c := range candidates {
		if c == nil {
			continue
		}
		title := c.title
		modAt := c.modifiedAt
		if c.needsReplyRef {
			parentTitle, ok := titleByMsgID[c.refID]
			if !ok {
				continue
			}
			title = "Re: " + parentTitle
			modAt = discord.MaxTimestampPtr(c.modifiedAt, modAtByMsgID[c.refID])
		}
		titleByMsgID[c.messageID] = title
		modAtByMsgID[c.messageID] = modAt

		event, artist, album, catalog, format, formatKind := parseHeadlineMetadata(
			title, c.legacyArtist, c.legacyName, c.legacyFormat, c.downloadLinks,
		)

		releases = append(releases, model.SharedReleaseEntry{
			MessageID:     c.messageID,
			CreatedAt:     c.createdAt,
			AuthorName:    c.authorName,
			Title:         title,
			Event:         event,
			Artist:        artist,
			Album:         album,
			Catalog:       catalog,
			Format:        format,
			FormatKind:    formatKind,
			Genre:         c.genre,
			DownloadLinks: c.downloadLinks,
			InfoLinks:     c.infoLinks,
			Attachments:   c.attachments,
			Notes:         c.notes,
			ModifiedAt:    modAt,
		})
	}
	return releases, nil
}

func Transform(ctx context.Context, cfg config.Config, channel model.ShareChannel, inputArg, outputArg string) error {
	inputPath := cfg.ResolvePath(inputArg, "dist/"+string(channel)+"/input.json")
	outputPath := cfg.ResolvePath(outputArg, "dist/"+string(channel)+"/transformed.json")

	input, err := jsonfile.Read[model.DiscordExportPayload](inputPath)
	if err != nil {
		return err
	}
	if input.Messages == nil {
		return errors.New("sharing: invalid input JSON: expected top-level 'messages' array")
	}

	guildID, channelID := discord.ResolveDiscordIDs(input, discord.DefaultChannelID(model.ChannelGroup(channel)))
	releases, err := ParseSharingMessages(ctx, input.Messages)
	if err != nil {
		return err
	}

	payload := model.SharingTransformOutputPayload{
		Channel:   channel,
		GuildID:   guildID,
		ChannelID: channelID,
		Releases:  releases,
	}
	if err := jsonfile.Write(outputPath, payload); err != nil {
		return err
	}

	var losslessCount, lossyCount, otherCount, totalDL, totalAtt int
	for _, r := range releases {
		totalDL += len(r.DownloadLinks)
		totalAtt += len(r.Attachments)
		switch r.FormatKind {
		case model.FormatLossless:
			losslessCount++
		case model.FormatLossy:
			lossyCount++
		default:
			otherCount++
		}
	}
	slog.Info("wrote sharing releases",
		"channel", channel,
		"releases", len(releases),
		"lossless", losslessCount,
		"lossy", lossyCount,
		"other", otherCount,
		"downloadLinks", totalDL,
		"attachments", totalAtt,
		"path", outputPath,
	)
	return nil
}
