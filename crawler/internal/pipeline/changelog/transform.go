package changelog

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"regexp"
	"runtime"
	"slices"
	"strings"

	"github.com/Curstantine/dcidxr/crawler/internal/config"
	"github.com/Curstantine/dcidxr/crawler/internal/discord"
	"github.com/Curstantine/dcidxr/crawler/internal/jsonfile"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
	"github.com/Curstantine/dcidxr/crawler/internal/work"
)

var (
	collectionsChannelLinkRe = regexp.MustCompile(`(?i)https?://discord\.com/channels/\d+/701432222187782174/(\d+)`)
	discordChannelLinkOnlyRe = regexp.MustCompile(`(?i)^<?https?://discord\.com/channels/\d+/\d+/\d+>?$`)
	bareAddedRe              = regexp.MustCompile(`(?i)^added\s*:?$`)
	prevLineRe               = regexp.MustCompile(`(?i)^prev\s*=`)
	prevEqCaptureRe          = regexp.MustCompile(`(?i)^prev\s*=\s*(.+)$`)
	paragraphSplitRe         = regexp.MustCompile(`\r?\n\s*\r?\n+`)

	actionAddedRe    = regexp.MustCompile(`(?i)^(?:\+\s*)?(?:>\s*)?added\b`)
	actionRetaggedRe = regexp.MustCompile(`(?i)^re-?tagged\b`)
	actionRemovedRe  = regexp.MustCompile(`(?i)^removed\b`)
	actionRemovedBlk = regexp.MustCompile(`(?i)\b(?:thus\s+removed|removed\s+from\s+the\s+chan)\b`)
	actionChangedRe  = regexp.MustCompile(`(?i)^(?:changed|renamed|moved|moving)\b`)
	actionUpdatedRe  = regexp.MustCompile(`(?i)^(?:replaced|fixed|re-?uploaded|updated|\+|also,\s*i\s+added\s+scans)`)

	releaseCircleRe  = regexp.MustCompile(`^(?:\[[^\]]+\]\s*)+(.+?)\s+[—–-]\s+`)
	boldHeaderDashRe = regexp.MustCompile(`^\*\*(.+?)\*\*(?:\s*-.*)?$`)
	boldExactRe      = regexp.MustCompile(`^\*\*(.+?)\*\*$`)
	retaggedCircleRe = regexp.MustCompile(`(?i)^re-?tagged\s+existing\s+(.+?)(?:\s+rips?(?:/folders)?.*|\s*$)`)
	quotedCircleRe   = regexp.MustCompile(`(?i)^(?:changed|moving\s+the)\s+['"` + "`" + `](.+?)['"` + "`" + `]`)
	quotePrefixRe    = regexp.MustCompile(`^>\s*`)
)

func mergeOrphanParagraphs(paragraphs []string) []string {
	var merged []string
	for _, raw := range paragraphs {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" || discord.IsClearedSlot(trimmed) {
			continue
		}
		if len(merged) > 0 {
			prev := merged[len(merged)-1]
			isPrevBareAdded := bareAddedRe.MatchString(strings.TrimSpace(prev))
			isCurrQuote := strings.HasPrefix(trimmed, ">")
			isCurrLinkOnly := discordChannelLinkOnlyRe.MatchString(trimmed)
			isCurrPrevLine := !strings.Contains(trimmed, "\n") && prevLineRe.MatchString(trimmed)
			if (isPrevBareAdded && isCurrQuote) || isCurrLinkOnly || isCurrPrevLine {
				merged[len(merged)-1] = prev + "\n" + trimmed
				continue
			}
		}
		merged = append(merged, trimmed)
	}
	return merged
}

func classifyAction(firstLine, block string, sawAddedHeading bool) model.ChangeLogAction {
	if sawAddedHeading || actionAddedRe.MatchString(firstLine) {
		return model.ActionAdded
	}
	if actionRetaggedRe.MatchString(firstLine) {
		return model.ActionRetagged
	}
	if actionRemovedRe.MatchString(firstLine) || actionRemovedBlk.MatchString(block) {
		return model.ActionRemoved
	}
	if actionChangedRe.MatchString(firstLine) {
		return model.ActionChanged
	}
	if actionUpdatedRe.MatchString(firstLine) {
		return model.ActionUpdated
	}
	return model.ActionOther
}

func extractCircleName(releases []string, boldCircleName, firstLine string) *string {
	for _, rel := range releases {
		if m := releaseCircleRe.FindStringSubmatch(rel); len(m) > 1 {
			if name := strings.TrimSpace(m[1]); name != "" {
				return new(name)
			}
		}
	}
	if boldCircleName != "" {
		return new(boldCircleName)
	}
	if m := boldHeaderDashRe.FindStringSubmatch(firstLine); len(m) > 1 {
		if name := strings.TrimSpace(m[1]); name != "" && !discord.IsClearedSlot(name) {
			return new(name)
		}
	}
	if m := retaggedCircleRe.FindStringSubmatch(firstLine); len(m) > 1 {
		if name := strings.TrimSpace(m[1]); name != "" {
			return new(name)
		}
	}
	if m := quotedCircleRe.FindStringSubmatch(firstLine); len(m) > 1 {
		if name := strings.TrimSpace(m[1]); name != "" {
			return new(name)
		}
	}
	return nil
}

func parseChangeLogBlock(block, messageID string, messageIndex int, createdAt string, modifiedAt *string) *model.ChangeLogEntryItem {
	var collectionLink string
	var collectionMessageID *string
	if m := collectionsChannelLinkRe.FindStringSubmatch(block); len(m) > 1 {
		collectionLink = m[0]
		collectionMessageID = new(m[1])
	}

	var lines []string
	firstLine := ""
	for l := range work.Lines(block) {
		cleaned := strings.TrimSpace(discord.StripInvisible(l))
		lines = append(lines, cleaned)
		if firstLine == "" && cleaned != "" {
			firstLine = cleaned
		}
	}

	sawAddedHeading := false
	var boldCircleName string
	var previousFormat *string
	releases := []string{}
	var noteLines []string

	for _, line := range lines {
		if line == "" || discord.IsClearedSlot(line) {
			continue
		}
		if bareAddedRe.MatchString(line) {
			sawAddedHeading = true
			continue
		}
		if collectionLink != "" && (line == collectionLink || line == "<"+collectionLink+">") {
			continue
		}

		if pm := prevEqCaptureRe.FindStringSubmatch(line); len(pm) > 1 {
			rawPrev := strings.TrimSpace(pm[1])
			if left, right, hasPipe := strings.Cut(rawPrev, "|"); hasPipe {
				left = strings.TrimSpace(left)
				right = strings.TrimSpace(right)
				if left != "" {
					previousFormat = new(left)
				}
				if right != "" && (collectionLink == "" || (right != collectionLink && right != "<"+collectionLink+">")) {
					noteLines = append(noteLines, right)
				}
			} else if rawPrev != "" {
				previousFormat = new(rawPrev)
			}
			continue
		}

		if strings.HasPrefix(line, ">") {
			quoted := strings.TrimSpace(quotePrefixRe.ReplaceAllString(line, ""))
			if quoted == "" {
				continue
			}
			if bm := boldExactRe.FindStringSubmatch(quoted); len(bm) > 1 {
				candidate := strings.TrimSpace(bm[1])
				if candidate != "" && !discord.IsClearedSlot(candidate) && boldCircleName == "" {
					boldCircleName = candidate
				}
				continue
			}
			if sawAddedHeading || strings.HasPrefix(quoted, "[") || strings.Contains(quoted, " — ") {
				releases = append(releases, quoted)
			} else {
				noteLines = append(noteLines, quoted)
			}
			continue
		}

		cleanedLine := line
		if collectionLink != "" {
			cleanedLine = strings.ReplaceAll(cleanedLine, "<"+collectionLink+">", "")
			cleanedLine = strings.ReplaceAll(cleanedLine, collectionLink, "")
			cleanedLine = strings.TrimSpace(cleanedLine)
		}
		if cleanedLine != "" {
			noteLines = append(noteLines, cleanedLine)
		}
	}

	var notes *string
	if len(noteLines) > 0 {
		if joined := strings.TrimSpace(strings.Join(noteLines, "\n")); joined != "" {
			notes = new(joined)
		}
	}

	action := classifyAction(firstLine, block, sawAddedHeading)
	circleName := extractCircleName(releases, boldCircleName, firstLine)

	if len(releases) == 0 && notes == nil && circleName == nil && collectionMessageID == nil {
		return nil
	}

	return &model.ChangeLogEntryItem{
		MessageID:           messageID,
		MessageIndex:        messageIndex,
		CollectionMessageID: collectionMessageID,
		CreatedAt:           createdAt,
		Action:              action,
		CircleName:          circleName,
		Releases:            releases,
		PreviousFormat:      previousFormat,
		Notes:               notes,
		ModifiedAt:          modifiedAt,
	}
}

func CollectEntries(ctx context.Context, messages []model.DiscordMessage) ([]model.ChangeLogEntryItem, error) {
	perMsg, err := work.Map(ctx, messages, max(1, runtime.GOMAXPROCS(0)), func(_ context.Context, msg model.DiscordMessage) ([]model.ChangeLogEntryItem, error) {
		if msg.IsPinned {
			return nil, nil
		}
		if cmp.Or(msg.Type, "Default") == "ChannelPinnedMessage" {
			return nil, nil
		}

		messageID := strings.TrimSpace(msg.ID)
		createdAt := strings.TrimSpace(msg.Timestamp)
		if messageID == "" {
			return nil, nil
		}
		if _, ok := discord.ParseTimestamp(createdAt); !ok {
			return nil, nil
		}

		cleaned := discord.StripMentionsFromContent(msg.Content, msg.Mentions)
		if cleaned == "" || discord.IsClearedSlot(cleaned) {
			return nil, nil
		}

		modAt := discord.EffectiveTimestamp(msg)
		rawParagraphs := paragraphSplitRe.Split(cleaned, -1)
		blocks := mergeOrphanParagraphs(rawParagraphs)

		var out []model.ChangeLogEntryItem
		msgIdx := 0
		for _, blk := range blocks {
			if entry := parseChangeLogBlock(blk, messageID, msgIdx, createdAt, modAt); entry != nil {
				out = append(out, *entry)
				msgIdx++
			}
		}
		return out, nil
	})
	if err != nil {
		return nil, err
	}

	entries := make([]model.ChangeLogEntryItem, 0)
	for _, list := range perMsg {
		entries = append(entries, list...)
	}
	return entries, nil
}

func Transform(ctx context.Context, cfg config.Config, inputArg, outputArg string) error {
	inputPath := cfg.ResolvePath(inputArg, "dist/change-log/input.json")
	outputPath := cfg.ResolvePath(outputArg, "dist/change-log/transformed.json")

	input, err := jsonfile.Read[model.DiscordExportPayload](inputPath)
	if err != nil {
		return err
	}
	if input.Messages == nil {
		return errors.New("changelog: invalid input JSON: expected top-level 'messages' array")
	}

	guildID, channelID := discord.ResolveDiscordIDs(input, discord.DefaultChannelID(model.GroupChangeLog))
	entries, err := CollectEntries(ctx, input.Messages)
	if err != nil {
		return err
	}

	payload := model.ChangeLogTransformOutputPayload{
		GuildID:   guildID,
		ChannelID: channelID,
		Entries:   entries,
	}
	if err := jsonfile.Write(outputPath, payload); err != nil {
		return err
	}

	actionCounts := make(map[model.ChangeLogAction]int)
	totalReleases := 0
	withCircle := 0
	withCollectionID := 0
	for _, e := range entries {
		actionCounts[e.Action]++
		totalReleases += len(e.Releases)
		if e.CircleName != nil {
			withCircle++
		}
		if e.CollectionMessageID != nil {
			withCollectionID++
		}
	}

	actions := slices.Sorted(maps.Keys(actionCounts))
	parts := make([]string, 0, len(actions))
	for _, act := range actions {
		parts = append(parts, fmt.Sprintf("%s=%d", act, actionCounts[act]))
	}
	slog.Info("wrote change-log entries",
		"entries", len(entries),
		"releases", totalReleases,
		"withCircleName", withCircle,
		"withCollectionMessageId", withCollectionID,
		"actions", strings.Join(parts, ", "),
		"path", outputPath,
	)
	return nil
}
