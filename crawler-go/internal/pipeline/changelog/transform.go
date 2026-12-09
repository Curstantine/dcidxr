package changelog

import (
	"context"
	"errors"
	"fmt"
	"log"
	"regexp"
	"runtime"
	"strings"
	"time"

	"github.com/Curstantine/dcidxr/crawler-go/internal/config"
	"github.com/Curstantine/dcidxr/crawler-go/internal/discord"
	"github.com/Curstantine/dcidxr/crawler-go/internal/model"
	"github.com/Curstantine/dcidxr/crawler-go/internal/util"
)

var (
	collectionsChannelLinkRe = regexp.MustCompile(`(?i)https?://discord\.com/channels/\d+/701432222187782174/(\d+)`)
	discordChannelLinkOnlyRe = regexp.MustCompile(`(?i)^<?https?://discord\.com/channels/\d+/\d+/\d+>?$`)
	bareAddedRe              = regexp.MustCompile(`(?i)^added\s*:?$`)
	prevLineRe               = regexp.MustCompile(`(?i)^prev\s*=`)
	prevEqCaptureRe          = regexp.MustCompile(`(?i)^prev\s*=\s*(.+)$`)
	paragraphSplitRe         = regexp.MustCompile(`\r?\n\s*\r?\n+`)
	lineSplitRe              = regexp.MustCompile(`\r?\n`)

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

func extractCircleName(releases []string, boldCircleName *string, firstLine string) *string {
	for _, rel := range releases {
		if m := releaseCircleRe.FindStringSubmatch(rel); len(m) > 1 {
			if name := strings.TrimSpace(m[1]); name != "" {
				return &name
			}
		}
	}
	if boldCircleName != nil {
		return boldCircleName
	}
	if m := boldHeaderDashRe.FindStringSubmatch(firstLine); len(m) > 1 {
		if name := strings.TrimSpace(m[1]); name != "" && !discord.IsClearedSlot(name) {
			return &name
		}
	}
	if m := retaggedCircleRe.FindStringSubmatch(firstLine); len(m) > 1 {
		if name := strings.TrimSpace(m[1]); name != "" {
			return &name
		}
	}
	if m := quotedCircleRe.FindStringSubmatch(firstLine); len(m) > 1 {
		if name := strings.TrimSpace(m[1]); name != "" {
			return &name
		}
	}
	return nil
}

func parseChangeLogBlock(block, messageID string, messageIndex int, postedAt string) *model.ChangeLogEntryItem {
	var collectionLink *string
	var collectionMessageID *string
	if m := collectionsChannelLinkRe.FindStringSubmatch(block); len(m) > 1 {
		link := m[0]
		id := m[1]
		collectionLink = &link
		collectionMessageID = &id
	}

	rawLines := lineSplitRe.Split(block, -1)
	lines := make([]string, len(rawLines))
	firstLine := ""
	for i, l := range rawLines {
		cleaned := strings.TrimSpace(discord.StripInvisible(l))
		lines[i] = cleaned
		if firstLine == "" && cleaned != "" {
			firstLine = cleaned
		}
	}

	sawAddedHeading := false
	var boldCircleName *string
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
		if collectionLink != nil && (line == *collectionLink || line == "<"+*collectionLink+">") {
			continue
		}

		if pm := prevEqCaptureRe.FindStringSubmatch(line); len(pm) > 1 {
			rawPrev := strings.TrimSpace(pm[1])
			if pipeIdx := strings.IndexByte(rawPrev, '|'); pipeIdx != -1 {
				left := strings.TrimSpace(rawPrev[:pipeIdx])
				right := strings.TrimSpace(rawPrev[pipeIdx+1:])
				if left != "" {
					previousFormat = &left
				}
				if right != "" && (collectionLink == nil || (right != *collectionLink && right != "<"+*collectionLink+">")) {
					noteLines = append(noteLines, right)
				}
			} else if rawPrev != "" {
				previousFormat = &rawPrev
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
				if candidate != "" && !discord.IsClearedSlot(candidate) && boldCircleName == nil {
					boldCircleName = &candidate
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
		if collectionLink != nil {
			cleanedLine = strings.ReplaceAll(cleanedLine, "<"+*collectionLink+">", "")
			cleanedLine = strings.ReplaceAll(cleanedLine, *collectionLink, "")
			cleanedLine = strings.TrimSpace(cleanedLine)
		}
		if cleanedLine != "" {
			noteLines = append(noteLines, cleanedLine)
		}
	}

	var notes *string
	if len(noteLines) > 0 {
		joined := strings.TrimSpace(strings.Join(noteLines, "\n"))
		if joined != "" {
			notes = &joined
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
		PostedAt:            postedAt,
		Action:              action,
		CircleName:          circleName,
		Releases:            releases,
		PreviousFormat:      previousFormat,
		Notes:               notes,
	}
}

func parseTimestamp(s string) bool {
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

func CollectEntries(ctx context.Context, messages []model.DiscordMessage) ([]model.ChangeLogEntryItem, error) {
	perMsg, err := util.MapConcurrent(ctx, messages, max(1, runtime.GOMAXPROCS(0)), 0, nil, func(_ context.Context, msg model.DiscordMessage, _ int) ([]model.ChangeLogEntryItem, error) {
		if msg.IsPinned {
			return nil, nil
		}
		msgType := msg.Type
		if msgType == "" {
			msgType = "Default"
		}
		if msgType == "ChannelPinnedMessage" {
			return nil, nil
		}

		messageID := strings.TrimSpace(msg.ID)
		postedAt := strings.TrimSpace(msg.Timestamp)
		if messageID == "" || !parseTimestamp(postedAt) {
			return nil, nil
		}

		cleaned := discord.StripMentionsFromContent(msg.Content, msg.Mentions)
		if cleaned == "" || discord.IsClearedSlot(cleaned) {
			return nil, nil
		}

		rawParagraphs := paragraphSplitRe.Split(cleaned, -1)
		blocks := mergeOrphanParagraphs(rawParagraphs)

		var out []model.ChangeLogEntryItem
		msgIdx := 0
		for _, blk := range blocks {
			if entry := parseChangeLogBlock(blk, messageID, msgIdx, postedAt); entry != nil {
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

func Transform(ctx context.Context, baseDir, inputArg, outputArg string) error {
	inputPath := config.ResolvePath(baseDir, inputArg, "dist/change-log/input.json")
	outputPath := config.ResolvePath(baseDir, outputArg, "dist/change-log/transformed.json")

	input, err := util.ReadJSONFile[model.DiscordExportPayload](inputPath)
	if err != nil {
		return err
	}
	if input.Messages == nil {
		return errors.New("invalid input JSON: expected top-level 'messages' array")
	}

	guildID, channelID := discord.ResolveDiscordIDs(input, discord.DefaultChannelIDs[model.GroupChangeLog])
	entries, err := CollectEntries(ctx, input.Messages)
	if err != nil {
		return err
	}

	payload := model.ChangeLogTransformOutputPayload{
		GuildID:   guildID,
		ChannelID: channelID,
		Entries:   entries,
	}
	if err := util.WriteJSONFile(outputPath, payload); err != nil {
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

	var parts []string
	for act, cnt := range actionCounts {
		parts = append(parts, fmt.Sprintf("%s=%d", act, cnt))
	}
	log.Printf("Wrote %d change-log entries (%d releases, %d with circleName, %d with collectionMessageId; %s) to %s",
		len(entries), totalReleases, withCircle, withCollectionID, strings.Join(parts, ", "), outputPath)
	return nil
}
