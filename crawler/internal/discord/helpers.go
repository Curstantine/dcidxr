package discord

import (
	"cmp"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/Curstantine/dcidxr/crawler/internal/jsonfile"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
	"github.com/Curstantine/dcidxr/crawler/internal/work"
	"github.com/dlclark/regexp2"
)

const DefaultGuildID = "505438028441845795"

var defaultChannelIDs = map[model.ChannelGroup]string{
	model.GroupCollections: "701432222187782174",
	model.GroupMissing:     "790914061066829824",
	model.GroupMisc:        "541811241824288779",
	model.GroupOST:         "542287396943822851",
	model.GroupUpload:      "509386004944388097",
	model.GroupChangeLog:   "778269331363856424",
}

// DefaultChannelID returns the configured Discord channel ID for group.
func DefaultChannelID(group model.ChannelGroup) string {
	return defaultChannelIDs[group]
}

// ResolveChannelID returns explicitChannelID if non-empty, otherwise the group's default channel ID.
func ResolveChannelID(group model.ChannelGroup, explicitChannelID string) string {
	return cmp.Or(strings.TrimSpace(explicitChannelID), defaultChannelIDs[group])
}

// ReadExportPayload loads a Discord JSON export file and validates its messages slice.
func ReadExportPayload(path, pkgLabel string) (model.DiscordExportPayload, error) {
	input, err := jsonfile.Read[model.DiscordExportPayload](path)
	if err != nil {
		return model.DiscordExportPayload{}, err
	}
	if input.Messages == nil {
		return model.DiscordExportPayload{}, fmt.Errorf("%s: invalid input JSON: expected top-level 'messages' array", pkgLabel)
	}
	return input, nil
}

// CollapseSpaces normalizes all Unicode whitespace runs to single ASCII spaces and trims.
func CollapseSpaces(s string) string {
	return strings.TrimSpace(singleSpaceRegex.ReplaceAllString(s, " "))
}

// ResolveDiscordIDs resolves guild and channel IDs from an export payload with fallbacks.
func ResolveDiscordIDs(payload model.DiscordExportPayload, defaultChannelID string) (guildID, channelID string) {
	guildID = DefaultGuildID
	if payload.Guild != nil {
		guildID = cmp.Or(strings.TrimSpace(payload.Guild.ID), DefaultGuildID)
	}
	channelID = defaultChannelID
	if payload.Channel != nil {
		channelID = cmp.Or(strings.TrimSpace(payload.Channel.ID), defaultChannelID)
	}
	return guildID, channelID
}

// ParseTimestamp parses a Discord RFC3339/RFC3339Nano timestamp string.
func ParseTimestamp(s string) (time.Time, bool) {
	if s == "" {
		return time.Time{}, false
	}
	t, err := time.Parse(time.RFC3339Nano, s)
	if err != nil {
		return time.Time{}, false
	}
	return t, true
}

// CreatedTimestamp returns msg.Timestamp if present and valid RFC3339, else nil.
func CreatedTimestamp(msg model.DiscordMessage) *string {
	if ts := strings.TrimSpace(msg.Timestamp); ts != "" {
		if _, ok := ParseTimestamp(ts); ok {
			return new(ts)
		}
	}
	return nil
}

// EffectiveTimestamp returns TimestampEdited if present and valid RFC3339, else Timestamp if valid, else nil.
func EffectiveTimestamp(msg model.DiscordMessage) *string {
	if msg.TimestampEdited != nil {
		if ts := strings.TrimSpace(*msg.TimestampEdited); ts != "" {
			if _, ok := ParseTimestamp(ts); ok {
				return new(ts)
			}
		}
	}
	return CreatedTimestamp(msg)
}

func compareTimestampPtr(a, b *string, pickLater bool) *string {
	var ta, tb time.Time
	var okA, okB bool
	if a != nil {
		ta, okA = ParseTimestamp(strings.TrimSpace(*a))
	}
	if b != nil {
		tb, okB = ParseTimestamp(strings.TrimSpace(*b))
	}
	switch {
	case okA && okB:
		if (pickLater && tb.After(ta)) || (!pickLater && tb.Before(ta)) {
			return new(strings.TrimSpace(*b))
		}
		return new(strings.TrimSpace(*a))
	case okA:
		return new(strings.TrimSpace(*a))
	case okB:
		return new(strings.TrimSpace(*b))
	default:
		return nil
	}
}

// MinTimestampPtr returns the earlier timestamp string pointer, handling nil or invalid strings gracefully.
func MinTimestampPtr(a, b *string) *string {
	return compareTimestampPtr(a, b, false)
}

// MaxTimestampPtr returns the later timestamp string pointer, handling nil or invalid strings gracefully.
func MaxTimestampPtr(a, b *string) *string {
	return compareTimestampPtr(a, b, true)
}

var (
	invisibleReplacer     = strings.NewReplacer("\uFEFF", "", "\u2068", "", "\u2069", "", "\u200B", "")
	clearedSlotRegex      = regexp.MustCompile(`^(?:\*\*\s*\*\*|\*{1,3}|▬+|-+|_+)$`)
	rawDiscordMentionRe   = regexp.MustCompile(`<@(?:!|&)?\d+>`)
	MultiSpaceRe          = regexp.MustCompile(`[\s\p{Zs}]{2,}`)
	singleSpaceRegex      = regexp.MustCompile(`[\s\p{Zs}]+`)
	whitespaceOrCommaRe   = regexp.MustCompile(`^[\s\p{Zs},]+$`)
	HTTPProtocolRe        = regexp.MustCompile(`(?i)https?://`)
	pureDeletedMentionRe  = regexp.MustCompile(`(?i)^@(?:Deleted User|unknown user)\b(?:\s*@(?:Deleted User|unknown user)\b)*$`)
	atMentionTokenRe      = regexp.MustCompile(`@[^\s@]+`)
	defaultMentionTokens  = []string{"@Deleted User", "@unknown user", "@Unknown"}
	defaultMentionLower   = []string{"@deleted user", "@unknown user", "@unknown"}
	defaultMentionPattern = compileMentionPattern(defaultMentionTokens)

	mentionCacheMu       sync.Mutex
	mentionPatternCache  = make(map[string]*regexp2.Regexp)
	maxMentionCacheSize  = 256
)

func StripInvisible(value string) string {
	return invisibleReplacer.Replace(value)
}

func IsClearedSlot(value string) bool {
	return clearedSlotRegex.MatchString(strings.TrimSpace(value))
}

func isPureMentionLine(line string) bool {
	trimmed := strings.TrimSpace(line)
	if !strings.HasPrefix(trimmed, "@") || HTTPProtocolRe.MatchString(trimmed) {
		return false
	}
	if pureDeletedMentionRe.MatchString(trimmed) {
		return true
	}
	if strings.Count(trimmed, "@") >= 2 {
		nonMentionTail := strings.TrimSpace(atMentionTokenRe.ReplaceAllString(trimmed, ""))
		if utf8.RuneCountInString(nonMentionTail) <= 20 {
			return true
		}
	}
	return false
}

func compileMentionPattern(tokens []string) *regexp2.Regexp {
	escaped := make([]string, len(tokens))
	for i, tok := range tokens {
		escaped[i] = regexp.QuoteMeta(tok)
	}
	pattern := fmt.Sprintf(`(?i)(?<![A-Za-z0-9_])(?:%s)(?=$|\s|@|[,.;:!?\)\]*`+"`"+`~"\\|])`, strings.Join(escaped, "|"))
	return regexp2.MustCompile(pattern, regexp2.None) // Note: \s in regexp2 matches Unicode whitespace like JS
}

func buildMentionPattern(strippedRaw string, mentions []model.DiscordMention) *regexp2.Regexp {
	lowerRaw := strings.ToLower(strippedRaw)
	hasDefault := false
	for _, dt := range defaultMentionLower {
		if strings.Contains(lowerRaw, dt) {
			hasDefault = true
			break
		}
	}

	if len(mentions) == 0 {
		if hasDefault {
			return defaultMentionPattern
		}
		return nil
	}

	tokenSet := make(map[string]struct{}, len(defaultMentionTokens)+len(mentions)*2)
	for _, m := range mentions {
		if nick := strings.TrimSpace(m.Nickname); nick != "" {
			tok := "@" + singleSpaceRegex.ReplaceAllString(nick, " ")
			if strings.Contains(lowerRaw, strings.ToLower(tok)) {
				tokenSet[tok] = struct{}{}
			}
		}
		if name := strings.TrimSpace(m.Name); name != "" {
			tok := "@" + singleSpaceRegex.ReplaceAllString(name, " ")
			if strings.Contains(lowerRaw, strings.ToLower(tok)) {
				tokenSet[tok] = struct{}{}
			}
		}
	}

	if len(tokenSet) == 0 {
		if hasDefault {
			return defaultMentionPattern
		}
		return nil
	}

	if hasDefault {
		for _, t := range defaultMentionTokens {
			tokenSet[t] = struct{}{}
		}
	}

	sorted := slices.Collect(maps.Keys(tokenSet))
	slices.SortFunc(sorted, func(a, b string) int {
		return cmp.Or(cmp.Compare(len(b), len(a)), cmp.Compare(a, b))
	})

	cacheKey := strings.Join(sorted, "\x00")
	mentionCacheMu.Lock()
	if re, ok := mentionPatternCache[cacheKey]; ok {
		mentionCacheMu.Unlock()
		return re
	}
	mentionCacheMu.Unlock()

	compiled := compileMentionPattern(sorted)

	mentionCacheMu.Lock()
	if len(mentionPatternCache) >= maxMentionCacheSize {
		clear(mentionPatternCache)
	}
	mentionPatternCache[cacheKey] = compiled
	mentionCacheMu.Unlock()

	return compiled
}

func StripMentionsFromContent(content string, mentions []model.DiscordMention) string {
	strippedRaw := rawDiscordMentionRe.ReplaceAllString(content, "")
	var mentionPattern *regexp2.Regexp
	if strings.Contains(strippedRaw, "@") {
		mentionPattern = buildMentionPattern(strippedRaw, mentions)
	}

	var cleanedLines []string
	for rawLine := range work.Lines(strippedRaw) {
		line := MultiSpaceRe.ReplaceAllString(StripInvisible(rawLine), " ")
		if strings.TrimSpace(line) == "" {
			cleanedLines = append(cleanedLines, "")
			continue
		}

		if mentionPattern != nil && strings.Contains(line, "@") {
			for {
				next, err := mentionPattern.Replace(line, "", -1, -1)
				if err != nil || next == line {
					break
				}
				line = next
				if !strings.Contains(line, "@") {
					break
				}
			}
			line = MultiSpaceRe.ReplaceAllString(line, " ")
		}

		line = strings.TrimSpace(line)
		if line == "" || whitespaceOrCommaRe.MatchString(line) || isPureMentionLine(line) {
			continue
		}
		cleanedLines = append(cleanedLines, line)
	}

	return strings.TrimSpace(strings.Join(cleanedLines, "\n"))
}
