package sharing

import (
	"context"
	"errors"
	"log"
	"net/url"
	"path"
	"regexp"
	"runtime"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/Curstantine/dcidxr/crawler-go/internal/config"
	"github.com/Curstantine/dcidxr/crawler-go/internal/discord"
	"github.com/Curstantine/dcidxr/crawler-go/internal/model"
	"github.com/Curstantine/dcidxr/crawler-go/internal/util"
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
	spaceLabelRe2 = regexp2.MustCompile(`(?i)^\s*([A-Za-z0-9/.+\-[\]() ]{1,30}?)(?<!-)\s+(?:[-–—|]\s+)?((?:<)?https?://.+|\[[^\]]+\]\(https?://.+)$`, regexp2.None)

	notesPurePingLineRe2 = regexp2.MustCompile(`(?i)^\s*(?:pings?\s*[:：]\s*|tagging\.*\s+)?`+"`"+`?@(?!DS\b)(?:[^\s@'’]+(?:#\d{4})?|[^@\n]+#\d{4})`+"`"+`?\s*$`, regexp2.None)
	notesInlinePingRe2   = regexp2.MustCompile(`(?i)(?<![A-Za-z0-9_])@(?!DS\b)(?:\d{15,22}|[A-Za-z0-9_.-]+#\d{4}|[A-Za-z0-9_.-]{2,})(?=$|\s|@|[,.;:!?\)\]*`+"`"+`~"|])`, regexp2.None)

	downloadLabelRe = regexp.MustCompile(`(?i)^(?:(?:[A-Za-z0-9/.+\-[\]\s()]{1,30}\s+)?(?:dl\d*|download(?:\s+link)?)|(?:dl\d*|download(?:\s+link)?)\s+(?:flac|mp3|wav|ogg|aac|alac|\d+k?|\[[^\]]+\]|\([^)]+\))|mirror\d*|back-?up(?:\s+link)?|re-?upload|mega|gdrive|google\s*drive|pixeldrain|mediafire|gofile|link)(?:\s*[[(][^\])]*[\])])?$`)
	infoLabelRe     = regexp.MustCompile(`(?i)^(?:(?:\(not\)\s*)?xfd|xdf|listen\s+xfd|crossfade|preview(?:\s*\([^)]*\))?|listen|stream|sample(?:\s*\([^)]*\))?|mv|pv|trailer|site(?:\s*\([^)]*\))?|official\s*site|website|info|nfo|buy(?:\s*/\s*(?:listen|xfd|info))?|buy\s*\([^)]*\)|purchase(?:\s+it\s+here)?(?:\s*\([^)]*\))?|store|shop|bandcamp|bc|booth|vgmdb|vocadb|discogs|itunes|apple\s*music|amazon|mora|igdb|soundcloud|sc|youtube|yt|spotify|steam|melonbooks|dlsite|thwiki|ototoy|twitter|blog|wiki|playlist|cover\s*art|art|game\s*link|listen\s*/\s*(?:buy|free\s*dl)|xfd\s*/\s*(?:listen|buy)|site\s*/\s*buy|info\s*/\s*buy)$`)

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
	lineSplitRe          = regexp.MustCompile(`\r?\n`)
	httpProtocolRe       = regexp.MustCompile(`(?i)https?://`)
	httpOnlyLabelRe      = regexp.MustCompile(`(?i)^https?$`)
	linkKeywordRe        = regexp.MustCompile(`(?i)^link$`)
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
	"official site":    "Site",
	"website":          "Site",
	"info":             "Info",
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

type pendingSection struct {
	kind  string // "dl" or "info"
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
		low := strings.ToLower(inner)
		if low == "backup" || low == "backup link" {
			s := "Backup"
			return &s
		}
		if low == "flac" {
			s := "FLAC"
			return &s
		}
		if low == "mp3" {
			s := "MP3"
			return &s
		}
		return &inner
	}
	switch {
	case dlMirrorRe.MatchString(cleaned):
		s := "Mirror"
		return &s
	case dlBackupRe.MatchString(cleaned):
		s := "Backup"
		return &s
	case dlReuploadRe.MatchString(cleaned):
		s := "Re-upload"
		return &s
	case dlMegaRe.MatchString(cleaned):
		s := "MEGA"
		return &s
	case dlGdriveRe.MatchString(cleaned):
		s := "Google Drive"
		return &s
	case dlPixeldrainRe.MatchString(cleaned):
		s := "Pixeldrain"
		return &s
	case dlMediafireRe.MatchString(cleaned):
		s := "MediaFire"
		return &s
	case dlGofileRe.MatchString(cleaned):
		s := "GoFile"
		return &s
	}
	return nil
}

func normalizeInfoLabel(rawLabel string) string {
	cleaned := strings.TrimSpace(multiSpaceRe.ReplaceAllString(rawLabel, " "))
	low := strings.ToLower(cleaned)
	if mapped, ok := infoLabelMap[low]; ok {
		return mapped
	}
	if pm := buyParenRe.FindStringSubmatch(cleaned); len(pm) > 1 {
		return "Buy (" + strings.TrimSpace(pm[1]) + ")"
	}
	return cleaned
}

func stripURLsFromLine(line string, rawMatches []string) string {
	res := line
	for _, raw := range rawMatches {
		res = strings.Replace(res, raw, " ", 1)
	}
	return strings.TrimSpace(multiSpaceRe.ReplaceAllString(res, " "))
}

func resolveAuthorName(author *model.DiscordAuthor) *string {
	if author == nil {
		return nil
	}
	name := strings.TrimSpace(author.Name)
	nick := strings.TrimSpace(author.Nickname)
	if author.IsBot || name == "Anonahira" {
		s := "Anonymous"
		return &s
	}
	if nick != "" {
		return &nick
	}
	if name != "" {
		return &name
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
			catalog = &c
		}
		working = sliceOutLoc(working, loc)
	}

	bLocs := bracketAllRe.FindAllStringSubmatchIndex(working, -1)
	for i := len(bLocs) - 1; i >= 0; i-- {
		loc := bLocs[i]
		candidate := strings.TrimSpace(working[loc[2]:loc[3]])
		if audioFormatKeywordRe.MatchString(candidate) {
			format = &candidate
			working = sliceOutLoc(working, loc)
			break
		}
	}

	if format == nil {
		pLocs := parenAllRe.FindAllStringSubmatchIndex(working, -1)
		for i := len(pLocs) - 1; i >= 0; i-- {
			loc := pLocs[i]
			candidate := strings.TrimSpace(working[loc[2]:loc[3]])
			if audioFormatKeywordRe.MatchString(candidate) {
				format = &candidate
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
			event = &s
		}
		if s := strings.TrimSpace(dm[2]); s != "" {
			artist = &s
		}
		if s := strings.TrimSpace(dm[3]); s != "" {
			album = &s
		}
	} else if sm := singleBracketRe.FindStringSubmatch(working); len(sm) > 2 {
		if s := strings.TrimSpace(sm[1]); s != "" {
			event = &s
		}
		working = strings.TrimSpace(sm[2])
	}

	if artist == nil {
		if dm := dashSplitRe.FindStringSubmatch(working); len(dm) > 2 {
			if s := strings.TrimSpace(dm[1]); s != "" {
				artist = &s
			}
			if s := strings.TrimSpace(dm[2]); s != "" {
				album = &s
			}
		} else if working != "" {
			w := working
			album = &w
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

func addDownloadLink(links *[]model.SharedDownloadLinkEntry, seen map[string]struct{}, rawURL string, label *string) {
	if _, ok := seen[rawURL]; ok {
		return
	}
	seen[rawURL] = struct{}{}
	var normLabel *string
	if label != nil && *label != "" {
		l := *label
		normLabel = &l
	}
	*links = append(*links, model.SharedDownloadLinkEntry{
		Label: normLabel,
		URL:   rawURL,
		Host:  discord.GetHostname(rawURL),
	})
}

func addInfoLink(links *[]model.SharedInfoLinkEntry, seen map[string]struct{}, rawURL string, label string) {
	if _, ok := seen[rawURL]; ok {
		return
	}
	seen[rawURL] = struct{}{}
	lbl := label
	if lbl == "" {
		lbl = discord.GetHostname(rawURL)
		if lbl == "" {
			lbl = "Link"
		}
	}
	*links = append(*links, model.SharedInfoLinkEntry{
		Label: lbl,
		URL:   rawURL,
	})
}

func isImageAttachment(fileName, rawURL string) bool {
	if ext := strings.ToLower(path.Ext(fileName)); ext != "" {
		_, ok := imageExtensions[ext]
		return ok
	}
	if u, err := url.Parse(rawURL); err == nil {
		ext := strings.ToLower(path.Ext(u.Path))
		_, ok := imageExtensions[ext]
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

func parseTimestampValid(s string) bool {
	if s == "" {
		return false
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02T15:04:05.999999999-07:00"} {
		if _, err := time.Parse(layout, s); err == nil {
			return true
		}
	}
	return false
}

func firstNonNil(ptrs ...*string) *string {
	for _, p := range ptrs {
		if p != nil {
			return p
		}
	}
	return nil
}

type parsedMessageCandidate struct {
	messageID     string
	postedAt      string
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

func parseSingleSharingMessage(msg model.DiscordMessage) *parsedMessageCandidate {
	if msg.IsPinned {
		return nil
	}
	msgType := msg.Type
	if msgType == "" {
		msgType = "Default"
	}
	if msgType != "Default" && msgType != "Reply" {
		return nil
	}
	messageID := strings.TrimSpace(msg.ID)
	postedAt := strings.TrimSpace(msg.Timestamp)
	if messageID == "" || !parseTimestampValid(postedAt) {
		return nil
	}

	cleanedContent := discord.StripMentionsFromContent(msg.Content, msg.Mentions)
	if cleanedContent == "" || discord.IsClearedSlot(cleanedContent) {
		return nil
	}

	downloadLinks := []model.SharedDownloadLinkEntry{}
	infoLinks := []model.SharedInfoLinkEntry{}
	seenDL := make(map[string]struct{})
	seenInfo := make(map[string]struct{})
	var textLines []string

	var genre *string
	var legacyName *string
	var legacyArtist *string
	var legacyFormat *string
	var pending *pendingSection

	for _, rawLine := range lineSplitRe.Split(cleanedContent, -1) {
		line := strings.TrimSpace(discord.StripInvisible(rawLine))
		if line == "" {
			pending = nil
			continue
		}
		if discord.IsClearedSlot(line) {
			continue
		}

		if gm := genreLabelRe.FindStringSubmatch(line); len(gm) > 1 {
			pending = nil
			urls := discord.ExtractURLsWithContext(gm[1])
			raws := make([]string, len(urls))
			for i, u := range urls {
				raws[i] = u.RawMatch
			}
			if cg := stripURLsFromLine(gm[1], raws); cg != "" {
				genre = &cg
			}
			continue
		}

		if lm := legacyFieldRe.FindStringSubmatch(line); len(lm) > 2 && !httpProtocolRe.MatchString(lm[2]) {
			pending = nil
			field := strings.ToLower(lm[1])
			val := strings.TrimSpace(lm[2])
			if val != "" {
				switch field {
				case "name":
					legacyName = &val
				case "artist":
					legacyArtist = &val
				case "format":
					legacyFormat = &val
				}
			}
			continue
		}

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

		if hasColonOrSpace && labelCandidate != "" && !httpOnlyLabelRe.MatchString(labelCandidate) {
			isDL := downloadLabelRe.MatchString(labelCandidate)
			isInfo := !isDL && infoLabelRe.MatchString(labelCandidate)

			if isDL || isInfo {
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
					lbl := &infoLabel
					kind := "info"
					if isDL {
						kind = "dl"
						lbl = dlLabel
					}
					pending = &pendingSection{kind: kind, label: lbl}
					continue
				}

				pending = nil
				raws := make([]string, len(urls))
				for i, u := range urls {
					raws[i] = u.RawMatch
				}
				remainder := stripURLsFromLine(valueCandidate, raws)
				var trailingLabel *string
				if pm := parenOnlyRe.FindStringSubmatch(remainder); len(pm) > 1 {
					tl := strings.TrimSpace(pm[1])
					trailingLabel = &tl
				}

				for _, ext := range urls {
					if isDL {
						if linkKeywordRe.MatchString(labelCandidate) && discord.IsInfoOnlyHost(ext.URL) {
							lbl := discord.GetHostname(ext.URL)
							if lbl == "" {
								lbl = "Link"
							}
							if ext.Label != nil {
								lbl = *ext.Label
							}
							addInfoLink(&infoLinks, seenInfo, ext.URL, lbl)
						} else {
							addDownloadLink(&downloadLinks, seenDL, ext.URL, firstNonNil(ext.Label, trailingLabel, dlLabel))
						}
					} else {
						lbl := infoLabel
						if ext.Label != nil {
							lbl = *ext.Label
						} else if trailingLabel != nil {
							lbl = *trailingLabel
						}
						addInfoLink(&infoLinks, seenInfo, ext.URL, lbl)
					}
				}
				continue
			}
		}

		urls := discord.ExtractURLsWithContext(line)
		if len(urls) > 0 {
			raws := make([]string, len(urls))
			for i, u := range urls {
				raws[i] = u.RawMatch
			}
			remainder := stripURLsFromLine(line, raws)
			var shortLabel *string
			if pm := parenOnlyRe.FindStringSubmatch(remainder); len(pm) > 1 {
				sl := strings.TrimSpace(pm[1])
				shortLabel = &sl
			}

			if pending != nil && (remainder == "" || shortLabel != nil) {
				for _, ext := range urls {
					if pending.kind == "dl" {
						addDownloadLink(&downloadLinks, seenDL, ext.URL, firstNonNil(ext.Label, shortLabel, pending.label))
					} else {
						lbl := "Link"
						if ext.Label != nil {
							lbl = *ext.Label
						} else if shortLabel != nil {
							lbl = *shortLabel
						} else if pending.label != nil {
							lbl = *pending.label
						}
						addInfoLink(&infoLinks, seenInfo, ext.URL, lbl)
					}
				}
				continue
			}

			pending = nil
			for _, ext := range urls {
				parts := discord.ParseURLParts(ext.URL)
				if discord.IsDownloadHost(ext.URL, parts) {
					addDownloadLink(&downloadLinks, seenDL, ext.URL, firstNonNil(ext.Label, shortLabel))
				} else {
					lbl := parts.Hostname
					if lbl == "" {
						lbl = "Link"
					}
					if ext.Label != nil {
						lbl = *ext.Label
					}
					addInfoLink(&infoLinks, seenInfo, ext.URL, lbl)
				}
			}

			if remainder != "" && shortLabel == nil && !isLinkLabelRemainder(remainder) {
				if cr := stripTrailingLinkLabels(remainder); cr != "" {
					textLines = append(textLines, cr)
				}
			}
			continue
		}

		pending = nil
		textLines = append(textLines, line)
	}

	if len(downloadLinks) == 0 {
		return nil
	}

	var title string
	var notesLines []string
	needsReplyRef := false
	var refID string

	if len(textLines) > 0 {
		title = textLines[0]
		notesLines = textLines[1:]
	} else if legacyName != nil || legacyArtist != nil {
		var parts []string
		if legacyArtist != nil {
			parts = append(parts, *legacyArtist)
		}
		if legacyName != nil {
			parts = append(parts, *legacyName)
		}
		base := strings.Join(parts, " - ")
		if legacyFormat != nil {
			title = base + " [" + *legacyFormat + "]"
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
		joined := strings.Join(cleanedNotes, "\n")
		notes = &joined
	}

	return &parsedMessageCandidate{
		messageID:     messageID,
		postedAt:      postedAt,
		authorName:    resolveAuthorName(msg.Author),
		title:         title,
		needsReplyRef: needsReplyRef,
		refID:         refID,
		legacyArtist:  legacyArtist,
		legacyName:    legacyName,
		legacyFormat:  legacyFormat,
		genre:         genre,
		downloadLinks: downloadLinks,
		infoLinks:     infoLinks,
		attachments:   extractImageAttachments(msg.Attachments),
		notes:         notes,
	}
}

func ParseSharingMessages(ctx context.Context, messages []model.DiscordMessage) ([]model.SharedReleaseEntry, error) {
	// Pass 1: parse all messages concurrently across CPU cores.
	candidates, err := util.MapConcurrent(ctx, messages, max(1, runtime.GOMAXPROCS(0)), 0, nil, func(_ context.Context, msg model.DiscordMessage, _ int) (*parsedMessageCandidate, error) {
		return parseSingleSharingMessage(msg), nil
	})
	if err != nil {
		return nil, err
	}

	// Pass 2: sequentially resolve Re: <parentTitle> reply fallbacks in chronological order.
	titleByMsgID := make(map[string]string, len(candidates))
	releases := make([]model.SharedReleaseEntry, 0, len(candidates))

	for _, c := range candidates {
		if c == nil {
			continue
		}
		title := c.title
		if c.needsReplyRef {
			parentTitle, ok := titleByMsgID[c.refID]
			if !ok {
				continue
			}
			title = "Re: " + parentTitle
		}
		titleByMsgID[c.messageID] = title

		event, artist, album, catalog, format, formatKind := parseHeadlineMetadata(
			title, c.legacyArtist, c.legacyName, c.legacyFormat, c.downloadLinks,
		)

		releases = append(releases, model.SharedReleaseEntry{
			MessageID:     c.messageID,
			PostedAt:      c.postedAt,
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
		})
	}
	return releases, nil
}

func Transform(ctx context.Context, baseDir string, channel model.ShareChannel, inputArg, outputArg string) error {
	inputPath := config.ResolvePath(baseDir, inputArg, "dist/"+string(channel)+"/input.json")
	outputPath := config.ResolvePath(baseDir, outputArg, "dist/"+string(channel)+"/transformed.json")

	input, err := util.ReadJSONFile[model.DiscordExportPayload](inputPath)
	if err != nil {
		return err
	}
	if input.Messages == nil {
		return errors.New("invalid input JSON: expected top-level 'messages' array")
	}

	guildID, channelID := discord.ResolveDiscordIDs(input, discord.DefaultChannelIDs[model.ChannelGroup(channel)])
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
	if err := util.WriteJSONFile(outputPath, payload); err != nil {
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
	log.Printf("Wrote %d %s releases (%d lossless, %d lossy, %d other, %d download links, %d image attachments) to %s",
		len(releases), channel, losslessCount, lossyCount, otherCount, totalDL, totalAtt, outputPath)
	return nil
}
