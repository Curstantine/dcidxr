package discord

import (
	"fmt"
	"regexp"
	"sort"
	"strings"

	"github.com/Curstantine/dcidxr/crawler-go/internal/config"
	"github.com/Curstantine/dcidxr/crawler-go/internal/model"
	"github.com/dlclark/regexp2"
)

const DefaultGuildID = "505438028441845795"

var DefaultChannelIDs = map[model.ChannelGroup]string{
	model.GroupCollections: "701432222187782174",
	model.GroupMissing:     "790914061066829824",
	model.GroupMisc:        "541811241824288779",
	model.GroupOST:         "542287396943822851",
	model.GroupUpload:      "509386004944388097",
	model.GroupChangeLog:   "778269331363856424",
}

var channelEnvKeys = map[model.ChannelGroup]string{
	model.GroupCollections: "DISCORD_CHANNEL_COLLECTIONS",
	model.GroupMissing:     "DISCORD_CHANNEL_MISSING",
	model.GroupMisc:        "DISCORD_CHANNEL_MISC",
	model.GroupOST:         "DISCORD_CHANNEL_OST",
	model.GroupUpload:      "DISCORD_CHANNEL_UPLOAD",
	model.GroupChangeLog:   "DISCORD_CHANNEL_CHANGE_LOG",
}

func ResolveChannelID(group model.ChannelGroup, explicitChannelID string) string {
	if s := strings.TrimSpace(explicitChannelID); s != "" {
		return s
	}
	if envKey, ok := channelEnvKeys[group]; ok {
		if s := config.GetEnvTrimmed(envKey); s != "" {
			return s
		}
	}
	return DefaultChannelIDs[group]
}

func ResolveConfiguredGuildID() string {
	if s := config.GetEnvTrimmed("DISCORD_GUILD_ID"); s != "" {
		return s
	}
	return DefaultGuildID
}

func ResolveDiscordIDs(payload model.DiscordExportPayload, defaultChannelID string) (guildID, channelID string) {
	guildID = DefaultGuildID
	if payload.Guild != nil && strings.TrimSpace(payload.Guild.ID) != "" {
		guildID = strings.TrimSpace(payload.Guild.ID)
	}
	channelID = defaultChannelID
	if payload.Channel != nil && strings.TrimSpace(payload.Channel.ID) != "" {
		channelID = strings.TrimSpace(payload.Channel.ID)
	}
	return guildID, channelID
}

var (
	invisibleReplacer     = strings.NewReplacer("\uFEFF", "", "\u2068", "", "\u2069", "", "\u200B", "")
	clearedSlotRegex      = regexp.MustCompile(`^(?:\*\*\s*\*\*|\*{1,3}|▬+|-+|_+)$`)
	rawDiscordMentionRe   = regexp.MustCompile(`<@(?:!|&)?\d+>`)
	multiSpaceRegex       = regexp.MustCompile(`[\s\p{Zs}]{2,}`)
	singleSpaceRegex      = regexp.MustCompile(`[\s\p{Zs}]+`)
	whitespaceOrCommaRe   = regexp.MustCompile(`^[\s\p{Zs},]+$`)
	httpProtocolRe        = regexp.MustCompile(`(?i)https?://`)
	pureDeletedMentionRe  = regexp.MustCompile(`(?i)^@(?:Deleted User|unknown user)\b(?:\s*@(?:Deleted User|unknown user)\b)*$`)
	atMentionTokenRe      = regexp.MustCompile(`@[^\s@]+`)
	lineSplitRe           = regexp.MustCompile(`\r?\n`)
	defaultMentionTokens  = []string{"@Deleted User", "@unknown user", "@Unknown"}
	defaultMentionPattern *regexp2.Regexp
)

func init() {
	defaultMentionPattern = compileMentionPattern(defaultMentionTokens)
}

func StripInvisible(value string) string {
	return invisibleReplacer.Replace(value)
}

func IsClearedSlot(value string) bool {
	return clearedSlotRegex.MatchString(strings.TrimSpace(value))
}

func isPureMentionLine(line string) bool {
	trimmed := strings.TrimSpace(line)
	if !strings.HasPrefix(trimmed, "@") || httpProtocolRe.MatchString(trimmed) {
		return false
	}
	if pureDeletedMentionRe.MatchString(trimmed) {
		return true
	}
	atCount := strings.Count(trimmed, "@")
	if atCount >= 2 {
		nonMentionTail := strings.TrimSpace(atMentionTokenRe.ReplaceAllString(trimmed, ""))
		if len(nonMentionTail) <= 20 {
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

func buildMentionPattern(mentions []model.DiscordMention) *regexp2.Regexp {
	if len(mentions) == 0 {
		return defaultMentionPattern
	}

	tokenSet := make(map[string]struct{}, len(defaultMentionTokens)+len(mentions)*2)
	for _, t := range defaultMentionTokens {
		tokenSet[t] = struct{}{}
	}
	for _, m := range mentions {
		if nick := strings.TrimSpace(m.Nickname); nick != "" {
			tokenSet["@"+singleSpaceRegex.ReplaceAllString(nick, " ")] = struct{}{}
		}
		if name := strings.TrimSpace(m.Name); name != "" {
			tokenSet["@"+singleSpaceRegex.ReplaceAllString(name, " ")] = struct{}{}
		}
	}

	if len(tokenSet) == len(defaultMentionTokens) {
		return defaultMentionPattern
	}

	sorted := make([]string, 0, len(tokenSet))
	for k := range tokenSet {
		sorted = append(sorted, k)
	}
	sort.Slice(sorted, func(i, j int) bool {
		if len(sorted[i]) != len(sorted[j]) {
			return len(sorted[i]) > len(sorted[j])
		}
		return sorted[i] < sorted[j]
	})
	return compileMentionPattern(sorted)
}

func StripMentionsFromContent(content string, mentions []model.DiscordMention) string {
	strippedRaw := rawDiscordMentionRe.ReplaceAllString(content, "")
	var mentionPattern *regexp2.Regexp
	if strings.Contains(strippedRaw, "@") {
		mentionPattern = buildMentionPattern(mentions)
	}

	lines := lineSplitRe.Split(strippedRaw, -1)
	cleanedLines := make([]string, 0, len(lines))

	for _, rawLine := range lines {
		line := multiSpaceRegex.ReplaceAllString(StripInvisible(rawLine), " ")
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
			}
			line = multiSpaceRegex.ReplaceAllString(line, " ")
		}

		line = strings.TrimSpace(line)
		if line == "" || whitespaceOrCommaRe.MatchString(line) || isPureMentionLine(line) {
			continue
		}
		cleanedLines = append(cleanedLines, line)
	}

	return strings.TrimSpace(strings.Join(cleanedLines, "\n"))
}
