package collections

import (
	"cmp"
	"context"
	"errors"
	"log/slog"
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

const missingChannelID = "790914061066829824"

var (
	megaLinkRe      = regexp.MustCompile(`(?i)https?://(?:www\.)?mega\.(?:nz|co\.nz)/[^\s)>]+`)
	discordLinkRe   = regexp.MustCompile(`/channels/\d+/(\d+)/(\d+)`)
	boldHeaderRe    = regexp.MustCompile(`^\*{2,3}\s*(.+?)\s*\*{2,3}(.*)$`)
	statusLineRe    = regexp.MustCompile(`(?i)^Stat(?:us|s)(?:\s*\([^)]*\))?\s*:\s*(.+)$`)
	linkLineRe      = regexp.MustCompile(`(?i)^Links?(?:\s*\([^)]*\))?\s*:`)
	missingLineRe   = regexp.MustCompile(`(?i)^Missing(?:\s*\([^)]*\))?\s*:`)
	statusUpdateRe  = regexp.MustCompile(`(?i)-\s*(?:Last\s+)?Updat\w*\s*:?\s*(.+)$`)
	trailingDateRe  = regexp.MustCompile(`-\s*(\d{1,2}/\d{1,2}/\d{2,4})\s*$`)
	nonCircleBoldRe = regexp.MustCompile(`(?i)^(?:faq|note|notes|update|updates|warning|info|rules?|status|link|links|missing|(?:part|vol\.?|disc|cd)\s*\d+)\b\s*:?$`)
	urlStartRe      = regexp.MustCompile(`(?i)^<?https?://`)
	bracketMetaRe   = regexp.MustCompile(`\[([^\]]+)\]`)
	allBracketsRe   = regexp.MustCompile(`\[[^\]]+\]`)
	nonAlphaRe      = regexp.MustCompile(`[^a-z]`)
	multiSpaceRe    = regexp.MustCompile(`[\s\p{Zs}]+`)
	templateFieldRe = regexp.MustCompile("(?i)^(?:Links?|Missing)(?:\\s*\\([^)]*\\))?\\s*:\\s*`[^`]+`\\s*$")
)

type mutableGroup struct {
	links            []string
	linkSet          map[string]struct{}
	messageID        *string
	missingMessageID *string
	status           *string
	statusMeta       *string
	createdAt        *string
	modifiedAt       *string
}

type blockUpdate struct {
	circle           string
	messageID        *string
	missingMessageID *string
	status           *string
	statusMeta       *string
	createdAt        *string
	modifiedAt       *string
	links            []string
}

func normalizeCircleStatus(raw string) *string {
	cleaned := strings.TrimLeft(raw, ":- \t\r\n")
	cleaned = strings.TrimSpace(multiSpaceRe.ReplaceAllString(cleaned, " "))
	if cleaned == "" {
		return nil
	}
	compact := nonAlphaRe.ReplaceAllString(strings.ToLower(cleaned), "")
	switch {
	case strings.HasPrefix(compact, "incomplete") || strings.HasPrefix(compact, "incompleted"):
		return new("incomplete")
	case strings.HasPrefix(compact, "missing") || strings.HasPrefix(compact, "misisng"):
		return new("missing")
	case strings.HasPrefix(compact, "completed") ||
		strings.HasPrefix(compact, "complete") ||
		strings.HasSuffix(compact, "completed") ||
		strings.HasPrefix(compact, "compelted"):
		return new("completed")
	default:
		return new(cleaned)
	}
}

func parseStatusLine(line string) (status *string, statusMeta *string, ok bool) {
	m := statusLineRe.FindStringSubmatch(line)
	if len(m) < 2 {
		return nil, nil, false
	}
	value := strings.TrimSpace(m[1])

	cutIdx := -1
	if loc := statusUpdateRe.FindStringIndex(value); loc != nil {
		cutIdx = loc[0]
	} else if loc := trailingDateRe.FindStringIndex(value); loc != nil {
		cutIdx = loc[0]
	}

	withoutUpdate := value
	if cutIdx >= 0 {
		withoutUpdate = strings.TrimSpace(value[:cutIdx])
	}

	if mm := bracketMetaRe.FindStringSubmatch(withoutUpdate); len(mm) > 1 {
		statusMeta = new(strings.TrimSpace(mm[1]))
	}

	withoutMeta := allBracketsRe.ReplaceAllString(withoutUpdate, " ")
	withoutMeta = strings.ReplaceAll(withoutMeta, "_", " ")
	status = normalizeCircleStatus(withoutMeta)
	return status, statusMeta, true
}

func isTemplateFieldLine(line string) bool {
	return templateFieldRe.MatchString(line)
}

func isFieldLine(line string) bool {
	return statusLineRe.MatchString(line) || linkLineRe.MatchString(line) || missingLineRe.MatchString(line)
}

func hasCollectionSignal(line string) bool {
	return isFieldLine(line) || megaLinkRe.MatchString(line)
}

func parseBoldHeader(line string) (string, bool) {
	m := boldHeaderRe.FindStringSubmatch(line)
	if len(m) < 3 {
		return "", false
	}
	inner := strings.TrimSpace(m[1])
	if inner == "" || discord.IsClearedSlot(inner) || nonCircleBoldRe.MatchString(inner) || strings.HasSuffix(inner, ":") {
		return "", false
	}
	trailing := strings.TrimSpace(m[2])
	if strings.HasPrefix(trailing, ":") {
		return "", false
	}
	if trailing != "" && !isFieldLine(trailing) && !megaLinkRe.MatchString(trailing) && !urlStartRe.MatchString(trailing) {
		return inner + " " + trailing, true
	}
	return inner, true
}

func splitMessageIntoBlocks(content string) [][]string {
	var blocks [][]string
	var current []string
	currentHasSignal := false

	flush := func() {
		if len(current) > 0 {
			blocks = append(blocks, current)
			current = nil
			currentHasSignal = false
		}
	}

	for rawLine := range work.Lines(content) {
		line := strings.TrimSpace(discord.StripInvisible(rawLine))
		if line == "" || discord.IsClearedSlot(line) {
			flush()
			continue
		}
		if _, ok := parseBoldHeader(line); ok && currentHasSignal {
			flush()
		}
		current = append(current, line)
		if hasCollectionSignal(line) {
			currentHasSignal = true
		}
	}
	flush()
	return blocks
}

func extractBlockCircle(lines []string) string {
	for _, line := range lines {
		if c, ok := parseBoldHeader(line); ok {
			return c
		}
	}
	if len(lines) > 0 {
		first := lines[0]
		if !isFieldLine(first) && !urlStartRe.MatchString(first) && !strings.HasPrefix(first, "#") && !strings.HasPrefix(first, "-") && !strings.HasSuffix(first, ":") {
			return strings.TrimSpace(first)
		}
	}
	return ""
}

func extractMissingMessageID(line string) *string {
	matches := discordLinkRe.FindAllStringSubmatch(line, -1)
	if len(matches) == 0 {
		return nil
	}
	for _, m := range matches {
		if m[1] == missingChannelID {
			return new(m[2])
		}
	}
	return new(matches[0][2])
}

func extractBlockLinks(lines []string) []string {
	var explicitLinks []string
	var fallbackLinks []string
	inLinkSection := false

	for _, line := range lines {
		if linkLineRe.MatchString(line) {
			inLinkSection = true
		} else if statusLineRe.MatchString(line) || missingLineRe.MatchString(line) {
			inLinkSection = false
		} else if inLinkSection && !urlStartRe.MatchString(line) && !megaLinkRe.MatchString(line) {
			inLinkSection = false
		}

		for _, raw := range megaLinkRe.FindAllString(line, -1) {
			clean := strings.TrimRight(raw, `.,;:!?'"`+"`")
			if inLinkSection {
				explicitLinks = append(explicitLinks, clean)
			} else {
				fallbackLinks = append(fallbackLinks, clean)
			}
		}
	}

	if len(explicitLinks) > 0 {
		return explicitLinks
	}
	return fallbackLinks
}

func CollectGroups(ctx context.Context, messages []model.DiscordMessage) ([]model.GroupBase, error) {
	// Parse each message's blocks in parallel, then merge in chronological order.
	perMsg, err := work.Map(ctx, messages, max(1, runtime.GOMAXPROCS(0)), func(_ context.Context, msg model.DiscordMessage) ([]blockUpdate, error) {
		if msg.IsPinned || cmp.Or(msg.Type, "Default") == "ChannelPinnedMessage" {
			return nil, nil
		}
		if msg.Content == "" {
			return nil, nil
		}
		var msgID *string
		if s := strings.TrimSpace(msg.ID); s != "" {
			msgID = new(s)
		}
		msgCreatedAt := discord.CreatedTimestamp(msg)
		msgModAt := discord.EffectiveTimestamp(msg)

		blocks := splitMessageIntoBlocks(msg.Content)
		var updates []blockUpdate
		for _, blockLines := range blocks {
			if !slices.ContainsFunc(blockLines, hasCollectionSignal) {
				continue
			}
			if slices.ContainsFunc(blockLines, isTemplateFieldLine) {
				continue
			}

			circle := extractBlockCircle(blockLines)
			if circle == "" {
				continue
			}

			upd := blockUpdate{
				circle:     circle,
				messageID:  msgID,
				createdAt:  msgCreatedAt,
				modifiedAt: msgModAt,
				links:      extractBlockLinks(blockLines),
			}
			for _, line := range blockLines {
				if st, meta, ok := parseStatusLine(line); ok {
					if st != nil {
						upd.status = st
					}
					if meta != nil {
						upd.statusMeta = meta
					}
				}
				if missingLineRe.MatchString(line) && upd.missingMessageID == nil {
					upd.missingMessageID = extractMissingMessageID(line)
				}
			}
			updates = append(updates, upd)
		}
		return updates, nil
	})
	if err != nil {
		return nil, err
	}

	order := make([]string, 0)
	groups := make(map[string]*mutableGroup)

	for _, updates := range perMsg {
		for _, upd := range updates {
			g, exists := groups[upd.circle]
			if !exists {
				g = &mutableGroup{linkSet: make(map[string]struct{})}
				groups[upd.circle] = g
				order = append(order, upd.circle)
			}
			if g.messageID == nil && upd.messageID != nil {
				g.messageID = upd.messageID
			}
			if upd.status != nil {
				g.status = upd.status
			}
			if upd.statusMeta != nil {
				g.statusMeta = upd.statusMeta
			}
			if g.missingMessageID == nil && upd.missingMessageID != nil {
				g.missingMessageID = upd.missingMessageID
			}
			g.createdAt = discord.MinTimestampPtr(g.createdAt, upd.createdAt)
			g.modifiedAt = discord.MaxTimestampPtr(g.modifiedAt, upd.modifiedAt)
			for _, l := range upd.links {
				if _, seen := g.linkSet[l]; !seen {
					g.linkSet[l] = struct{}{}
					g.links = append(g.links, l)
				}
			}
		}
	}

	out := make([]model.GroupBase, 0, len(order))
	for _, circle := range order {
		g := groups[circle]
		links := g.links
		if links == nil {
			links = []string{}
		}
		out = append(out, model.GroupBase{
			Circle:           circle,
			Links:            links,
			MessageID:        g.messageID,
			MissingMessageID: g.missingMessageID,
			Status:           g.status,
			StatusMeta:       g.statusMeta,
			CreatedAt:        g.createdAt,
			ModifiedAt:       g.modifiedAt,
		})
	}
	return out, nil
}

func Transform(ctx context.Context, cfg config.Config, inputArg, outputArg string) error {
	inputPath := cfg.ResolvePath(inputArg, "dist/collections/input.json")
	outputPath := cfg.ResolvePath(outputArg, "dist/collections/transformed.json")

	input, err := jsonfile.Read[model.DiscordExportPayload](inputPath)
	if err != nil {
		return err
	}
	if input.Messages == nil {
		return errors.New("collections: invalid input JSON: expected top-level 'messages' array")
	}

	groups, err := CollectGroups(ctx, input.Messages)
	if err != nil {
		return err
	}

	if err := jsonfile.Write(outputPath, model.TransformOutputPayload{Groups: groups}); err != nil {
		return err
	}

	totalLinks := 0
	for _, g := range groups {
		totalLinks += len(g.Links)
	}
	slog.Info("wrote collections transform", "circles", len(groups), "megaLinks", totalLinks, "path", outputPath)
	return nil
}
