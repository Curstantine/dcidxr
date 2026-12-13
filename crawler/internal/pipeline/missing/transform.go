package missing

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"slices"
	"strings"

	"github.com/Curstantine/dcidxr/crawler/internal/config"
	"github.com/Curstantine/dcidxr/crawler/internal/discord"
	"github.com/Curstantine/dcidxr/crawler/internal/jsonfile"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
	"github.com/Curstantine/dcidxr/crawler/internal/work"
)

var (
	reservationSlotRe  = regexp.MustCompile(`^(?:\.+|/+|\(\.+\))$`)
	boldLineRe         = regexp.MustCompile(`^\*{2,3}\s*(.+?)\s*\*{2,3}(.*)$`)
	sectionHeaderRe    = regexp.MustCompile(`__([^_\n]+)__`)
	codeBlockRe        = regexp.MustCompile("```([\\s\\S]*?)```")
	backtickCodeRe     = regexp.MustCompile("`([^`]+)`")
	multiSpaceRe       = regexp.MustCompile(`[\s\p{Zs}]+`)
	parenHeaderTrailRe = regexp.MustCompile(`^(\([^)]+\))(.*)$`)
	notesCommercialRe  = regexp.MustCompile(`(?i)^(?:notes?|missing\s+commercial\s+releases)\b`)
	missingPrefixRe    = regexp.MustCompile(`(?i)^missin\w*\b`)
	losslessRe         = regexp.MustCompile(`(?i)lossless`)
	discogRe           = regexp.MustCompile(`(?i)discog`)
	anyFormatRe        = regexp.MustCompile(`(?i)any\s*(?:format|quality)`)
	anyFormatPrefixRe  = regexp.MustCompile(`(?i)^.*any\s*(?:format|quality)\s*[:-]?\s*`)
	log100Re           = regexp.MustCompile(`(?i)100%|\blog\b`)
	parenContentRe     = regexp.MustCompile(`\(([^)]+)\)`)
	losslessTypoRe     = regexp.MustCompile(`(?i)los+l?es+s?`)
	losslessPrefixRe   = regexp.MustCompile(`(?i)^(?:in\s+)?los+l?es+s?(?:\s+format)?\s*[:-]?\s*`)
	outerParenRe       = regexp.MustCompile(`^\((.+)\)$`)
	placeholderRe      = regexp.MustCompile(`(?i)placeholder`)
)

var boldCirclePatterns = []*regexp.Regexp{
	regexp.MustCompile(`(?i)discog\w*\s+of\s+(.+)$`),
	regexp.MustCompile(`(?i)^missin\w*\s+(?:[a-z]+\s+){0,2}(?:for|from)\s+(?:a\s+|the\s+)?discog\w*\s+(.+)$`),
	regexp.MustCompile(`(?i)^missin\w*\s+(?:[a-z]+\s+){0,2}for\s+(.+?)'s\s+discog\w*$`),
	regexp.MustCompile(`(?i)^missin\w*\s+(?:[a-z]+\s+){0,2}(?:from|of|for)\s+(.+?)\s+(?:to\s+complete|for\s+a)\b`),
	regexp.MustCompile(`(?i)^missin\w*\s+(.+?)\s+(?:releases?|albums?)\s+for\s+a\b`),
	regexp.MustCompile(`(?i)^missin\w*\s+(?:[a-z]+\s+)?for\s+(?:a\s+)?(.+)$`),
}

type formatState struct {
	format      model.MissingFormat
	formatLabel string
}

type mutableEntry struct {
	circleName    string
	messageID     string
	messageIndex  int
	messageIDs    []string
	releases      []model.MissingReleaseEntry
	notesParts    []string
	currentFormat formatState
	createdAt     *string
	modifiedAt    *string
}

type parsedHeader struct {
	circleName    string
	defaultFormat formatState
	remainderBody string
}

type messageSegment struct {
	header *parsedHeader
	body   string
}

func cleanCircleName(raw string) string {
	s := discord.StripInvisible(raw)
	s = backtickCodeRe.ReplaceAllString(s, "$1")
	s = multiSpaceRe.ReplaceAllString(s, " ")
	return strings.TrimSpace(s)
}

func inferHeaderFormat(headerInner string) formatState {
	if strings.Contains(headerInner, "100%") {
		return formatState{format: model.MissingLog100, formatLabel: "100% Log"}
	}
	if losslessRe.MatchString(headerInner) && !discogRe.MatchString(losslessRe.ReplaceAllString(headerInner, "")) {
		return formatState{format: model.MissingLossless, formatLabel: "Lossless"}
	}
	return formatState{format: model.MissingAny, formatLabel: "Any Format"}
}

func extractCircleFromBoldInner(inner string, allowPlainBold bool) string {
	trimmed := strings.TrimSpace(discord.StripInvisible(inner))
	if trimmed == "" || notesCommercialRe.MatchString(trimmed) {
		return ""
	}
	for _, pat := range boldCirclePatterns {
		if m := pat.FindStringSubmatch(trimmed); len(m) > 1 && m[1] != "" {
			if name := cleanCircleName(m[1]); name != "" {
				return name
			}
		}
	}
	if allowPlainBold && !missingPrefixRe.MatchString(trimmed) {
		if name := cleanCircleName(trimmed); name != "" {
			return name
		}
	}
	return ""
}

func parseCircleHeader(line string, allowPlainBold bool) *parsedHeader {
	cleaned := strings.TrimSpace(discord.StripInvisible(line))
	if cleaned == "" || discord.IsClearedSlot(cleaned) {
		return nil
	}
	m := boldLineRe.FindStringSubmatch(cleaned)
	if len(m) < 3 {
		return nil
	}
	inner := m[1]
	trailing := strings.TrimSpace(discord.StripInvisible(m[2]))

	baseCircleName := extractCircleFromBoldInner(inner, allowPlainBold)
	if baseCircleName == "" {
		return nil
	}

	circleName := baseCircleName
	var remainderBody string

	if trailing != "" {
		if strings.HasPrefix(trailing, "```") || strings.HasPrefix(trailing, "__") {
			remainderBody = trailing
		} else if pm := parenHeaderTrailRe.FindStringSubmatch(trailing); len(pm) > 2 {
			circleName = circleName + " " + strings.TrimSpace(pm[1])
			remainderBody = strings.TrimSpace(pm[2])
		} else if !allowPlainBold || strings.Contains(trailing, "```") || strings.Contains(trailing, "__") {
			remainderBody = trailing
		}
	}

	return &parsedHeader{
		circleName:    cleanCircleName(circleName),
		defaultFormat: inferHeaderFormat(inner),
		remainderBody: remainderBody,
	}
}

func classifyFormat(rawLabel string) formatState {
	cleaned := strings.ReplaceAll(discord.StripInvisible(rawLabel), "*", "")
	cleaned = strings.TrimSpace(multiSpaceRe.ReplaceAllString(cleaned, " "))

	if anyFormatRe.MatchString(cleaned) {
		suffix := strings.TrimSpace(anyFormatPrefixRe.ReplaceAllString(cleaned, ""))
		label := "Any Format"
		if suffix != "" {
			label = fmt.Sprintf("Any Format (%s)", outerParenRe.ReplaceAllString(suffix, "$1"))
		}
		return formatState{format: model.MissingAny, formatLabel: label}
	}

	if log100Re.MatchString(cleaned) {
		label := "100% Log"
		if pm := parenContentRe.FindStringSubmatch(cleaned); len(pm) > 1 && !strings.Contains(pm[1], "100%") {
			label = fmt.Sprintf("100%% Log (%s)", strings.TrimSpace(pm[1]))
		}
		return formatState{format: model.MissingLog100, formatLabel: label}
	}

	if losslessTypoRe.MatchString(cleaned) {
		suffix := strings.TrimSpace(losslessPrefixRe.ReplaceAllString(cleaned, ""))
		label := "Lossless"
		if suffix != "" {
			label = fmt.Sprintf("Lossless (%s)", outerParenRe.ReplaceAllString(suffix, "$1"))
		}
		return formatState{format: model.MissingLossless, formatLabel: label}
	}

	return formatState{format: model.MissingOther, formatLabel: cmp.Or(cleaned, "Other")}
}

func cleanNoteSegment(rawText string) string {
	withoutHeaders := sectionHeaderRe.ReplaceAllString(discord.StripInvisible(rawText), "")
	var lines []string
	for l := range work.Lines(withoutHeaders) {
		t := strings.TrimSpace(l)
		if t != "" && !discord.IsClearedSlot(t) {
			lines = append(lines, t)
		}
	}
	return strings.Join(lines, "\n")
}

func parseBodyIntoEntry(body string, entry *mutableEntry) {
	lastIndex := 0
	matches := codeBlockRe.FindAllStringSubmatchIndex(body, -1)

	for _, loc := range matches {
		before := body[lastIndex:loc[0]]
		for _, sm := range sectionHeaderRe.FindAllStringSubmatch(before, -1) {
			entry.currentFormat = classifyFormat(sm[1])
		}
		if noteBefore := cleanNoteSegment(before); noteBefore != "" {
			entry.notesParts = append(entry.notesParts, noteBefore)
		}

		blockContent := discord.StripInvisible(body[loc[2]:loc[3]])
		for rawLine := range work.Lines(blockContent) {
			line := strings.TrimSpace(rawLine)
			if line == "" {
				continue
			}
			entry.releases = append(entry.releases, model.MissingReleaseEntry{
				Format:      entry.currentFormat.format,
				FormatLabel: entry.currentFormat.formatLabel,
				Content:     line,
				Position:    len(entry.releases),
			})
		}

		lastIndex = loc[1]
	}

	trailing := body[lastIndex:]
	for _, sm := range sectionHeaderRe.FindAllStringSubmatch(trailing, -1) {
		entry.currentFormat = classifyFormat(sm[1])
	}
	if noteAfter := cleanNoteSegment(trailing); noteAfter != "" {
		entry.notesParts = append(entry.notesParts, noteAfter)
	}
}

func splitMessageSegments(content string, hasCodeBlock bool) []messageSegment {
	type rawSeg struct {
		header    *parsedHeader
		bodyLines []string
	}
	var segments []rawSeg

	inCodeBlock := false
	sawMeaningfulLine := false
	var currentHeader *parsedHeader
	var currentBodyLines []string

	hasNonEmpty := func(ls []string) bool {
		return slices.ContainsFunc(ls, func(l string) bool {
			return strings.TrimSpace(l) != ""
		})
	}

	for rawLine := range work.Lines(content) {
		line := discord.StripInvisible(rawLine)
		trimmed := strings.TrimSpace(line)

		wasInCodeBlock := inCodeBlock
		if strings.Count(line, "```")%2 == 1 {
			inCodeBlock = !inCodeBlock
		}

		if !wasInCodeBlock {
			isFirstMeaningful := !sawMeaningfulLine && trimmed != "" && !discord.IsClearedSlot(trimmed)
			if ph := parseCircleHeader(line, isFirstMeaningful && hasCodeBlock); ph != nil {
				if currentHeader != nil || hasNonEmpty(currentBodyLines) {
					segments = append(segments, rawSeg{header: currentHeader, bodyLines: currentBodyLines})
				}
				currentHeader = ph
				if ph.remainderBody != "" {
					currentBodyLines = []string{ph.remainderBody}
				} else {
					currentBodyLines = nil
				}
				sawMeaningfulLine = true
				continue
			}
		}

		if trimmed != "" && !discord.IsClearedSlot(trimmed) {
			sawMeaningfulLine = true
		}
		currentBodyLines = append(currentBodyLines, rawLine)
	}

	if currentHeader != nil || hasNonEmpty(currentBodyLines) {
		segments = append(segments, rawSeg{header: currentHeader, bodyLines: currentBodyLines})
	}

	out := make([]messageSegment, len(segments))
	for i, s := range segments {
		out[i] = messageSegment{
			header: s.header,
			body:   strings.Join(s.bodyLines, "\n"),
		}
	}
	return out
}

func CollectMissingDiscographies(messages []model.DiscordMessage) []model.MissingDiscographyEntry {
	var entries []*mutableEntry
	var lastEntry *mutableEntry

	for _, msg := range messages {
		if msg.IsPinned {
			continue
		}
		messageID := strings.TrimSpace(msg.ID)
		rawContent := msg.Content
		trimmed := strings.TrimSpace(discord.StripInvisible(rawContent))

		if messageID == "" || trimmed == "" || discord.IsClearedSlot(trimmed) {
			lastEntry = nil
			continue
		}

		hasCodeBlock := strings.Contains(trimmed, "```")
		if reservationSlotRe.MatchString(trimmed) || (!hasCodeBlock && placeholderRe.MatchString(trimmed)) {
			continue
		}

		msgCreatedAt := discord.CreatedTimestamp(msg)
		msgModAt := discord.EffectiveTimestamp(msg)
		segments := splitMessageSegments(rawContent, hasCodeBlock)
		hasAnyHeader := slices.ContainsFunc(segments, func(s messageSegment) bool {
			return s.header != nil
		})

		if hasAnyHeader {
			messageIndex := 0
			for _, seg := range segments {
				if seg.header == nil {
					if lastEntry != nil {
						parseBodyIntoEntry(seg.body, lastEntry)
						lastEntry.createdAt = discord.MinTimestampPtr(lastEntry.createdAt, msgCreatedAt)
						lastEntry.modifiedAt = discord.MaxTimestampPtr(lastEntry.modifiedAt, msgModAt)
					}
					continue
				}
				entry := &mutableEntry{
					circleName:    seg.header.circleName,
					messageID:     messageID,
					messageIndex:  messageIndex,
					messageIDs:    []string{messageID},
					releases:      []model.MissingReleaseEntry{},
					currentFormat: seg.header.defaultFormat,
					createdAt:     msgCreatedAt,
					modifiedAt:    msgModAt,
				}
				parseBodyIntoEntry(seg.body, entry)
				entries = append(entries, entry)
				lastEntry = entry
				messageIndex++
			}
		} else if lastEntry != nil {
			if !slices.Contains(lastEntry.messageIDs, messageID) {
				lastEntry.messageIDs = append(lastEntry.messageIDs, messageID)
			}
			lastEntry.createdAt = discord.MinTimestampPtr(lastEntry.createdAt, msgCreatedAt)
			lastEntry.modifiedAt = discord.MaxTimestampPtr(lastEntry.modifiedAt, msgModAt)
			parseBodyIntoEntry(rawContent, lastEntry)
		}
	}

	out := make([]model.MissingDiscographyEntry, 0, len(entries))
	for _, e := range entries {
		var notes *string
		if len(e.notesParts) > 0 {
			notes = new(strings.Join(e.notesParts, "\n\n"))
		}
		if len(e.releases) == 0 && notes == nil {
			continue
		}
		out = append(out, model.MissingDiscographyEntry{
			CircleName:   e.circleName,
			MessageID:    e.messageID,
			MessageIndex: e.messageIndex,
			MessageIDs:   e.messageIDs,
			Releases:     e.releases,
			Notes:        notes,
			CreatedAt:    e.createdAt,
			ModifiedAt:   e.modifiedAt,
		})
	}
	return out
}

func Transform(_ context.Context, cfg config.Config, inputArg, outputArg string) error {
	inputPath := cfg.ResolvePath(inputArg, "dist/missing/input.json")
	outputPath := cfg.ResolvePath(outputArg, "dist/missing/transformed.json")

	input, err := jsonfile.Read[model.DiscordExportPayload](inputPath)
	if err != nil {
		return err
	}
	if input.Messages == nil {
		return errors.New("missing: invalid input JSON: expected top-level 'messages' array")
	}

	guildID, channelID := discord.ResolveDiscordIDs(input, discord.DefaultChannelID(model.GroupMissing))
	discographies := CollectMissingDiscographies(input.Messages)

	payload := model.MissingTransformOutputPayload{
		GuildID:       guildID,
		ChannelID:     channelID,
		Discographies: discographies,
	}
	if err := jsonfile.Write(outputPath, payload); err != nil {
		return err
	}

	totalReleases := 0
	withNotes := 0
	for _, d := range discographies {
		totalReleases += len(d.Releases)
		if d.Notes != nil {
			withNotes++
		}
	}
	slog.Info("wrote missing discographies", "discographies", len(discographies), "releases", totalReleases, "withNotes", withNotes, "path", outputPath)
	return nil
}
