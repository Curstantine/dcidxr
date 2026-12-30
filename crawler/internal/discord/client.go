package discord

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/config"
	"github.com/Curstantine/dcidxr/crawler/internal/jsonfile"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
	"github.com/Curstantine/dcidxr/crawler/internal/work"
	"golang.org/x/time/rate"
)

const (
	discordAPIBase   = "https://discord.com/api/v10"
	discordUserAgent = "dcidxr-crawler (https://github.com/Curstantine/dcidxr, 1.0)"
	pageLimit        = 100
	maxFetchAttempts = 5
)

var messageTypeNames = map[int]string{
	1:  "RecipientAdd",
	2:  "RecipientRemove",
	3:  "Call",
	4:  "ChannelNameChange",
	5:  "ChannelIconChange",
	6:  "ChannelPinnedMessage",
	7:  "UserJoin",
	19: "Reply",
	20: "ChatInputCommand",
	21: "ThreadStarterMessage",
	23: "ContextMenuCommand",
}

var inlineMentionRe = regexp.MustCompile(`<@!?(\d+)>`)

type apiUser struct {
	ID         string  `json:"id"`
	Username   string  `json:"username"`
	GlobalName *string `json:"global_name"`
	Bot        bool    `json:"bot"`
}

type apiAttachment struct {
	ID       string `json:"id"`
	URL      string `json:"url"`
	Filename string `json:"filename"`
	Size     int64  `json:"size"`
}

type apiMessage struct {
	ID               string          `json:"id"`
	Type             int             `json:"type"`
	Timestamp        string          `json:"timestamp"`
	EditedTimestamp  *string         `json:"edited_timestamp"`
	Pinned           bool            `json:"pinned"`
	Content          string          `json:"content"`
	Author           *apiUser        `json:"author"`
	Mentions         []apiUser       `json:"mentions"`
	Attachments      []apiAttachment `json:"attachments"`
	MessageReference *struct {
		MessageID string `json:"message_id"`
	} `json:"message_reference"`
}

type apiChannel struct {
	ID      string `json:"id"`
	GuildID string `json:"guild_id"`
}

type httpError struct {
	Status     int
	Message    string
	RetryAfter time.Duration
}

func (e *httpError) Error() string {
	return e.Message
}

func isRetryableDiscordError(err error) bool {
	if errors.Is(err, context.Canceled) {
		return false
	}
	if _, ok := errors.AsType[*json.SyntaxError](err); ok {
		return false
	}
	if _, ok := errors.AsType[*json.UnmarshalTypeError](err); ok {
		return false
	}
	if he, ok := errors.AsType[*httpError](err); ok {
		return he.Status == http.StatusTooManyRequests || he.Status >= http.StatusInternalServerError
	}
	return true
}

// Client fetches Discord channel messages with a shared global rate limiter.
type Client struct {
	token   string
	http    *http.Client
	limiter *rate.Limiter
}

// NewClient constructs a Discord REST client configured with the given bot token.
func NewClient(token string) *Client {
	return &Client{
		token: strings.TrimSpace(token),
		http:  work.NewHTTPClient(30*time.Second, 64, 16),
		// Stay safely under Discord's 50 req/s global rate limit across concurrent channels.
		limiter: rate.NewLimiter(rate.Limit(45), 5),
	}
}

func parseRetryAfter(resp *http.Response, body []byte) time.Duration {
	if d, ok := work.ParseRetryAfterHeader(resp.Header.Get("retry-after")); ok && d > 0 {
		return d + 100*time.Millisecond
	}
	var parsed struct {
		RetryAfter *float64 `json:"retry_after"`
	}
	if err := json.Unmarshal(body, &parsed); err == nil && parsed.RetryAfter != nil && *parsed.RetryAfter > 0 {
		return time.Duration(math.Ceil(*parsed.RetryAfter*1000))*time.Millisecond + 100*time.Millisecond
	}
	return 1500 * time.Millisecond
}

func requestJSON[T any](ctx context.Context, c *Client, endpoint string) (T, error) {
	return work.DoValue(ctx, work.RetryOptions{
		MaxAttempts: maxFetchAttempts,
		BaseDelay:   time.Second,
		IsRetryable: isRetryableDiscordError,
		RetryDelay: func(err error, defaultDelay time.Duration) time.Duration {
			if he, ok := errors.AsType[*httpError](err); ok && he.RetryAfter > 0 {
				return he.RetryAfter
			}
			return defaultDelay
		},
		OnRetry: func(err error, nextAttempt int, delay time.Duration) {
			if he, ok := errors.AsType[*httpError](err); ok && he.Status == http.StatusTooManyRequests {
				slog.Warn("discord rate limited, retrying", "delay", delay.Round(time.Millisecond), "attempt", nextAttempt, "maxAttempts", maxFetchAttempts)
				return
			}
			slog.Warn("discord request failed, retrying", "err", err, "delay", delay.Round(time.Millisecond), "attempt", nextAttempt, "maxAttempts", maxFetchAttempts)
		},
	}, func(ctx context.Context) (T, error) {
		var zero T
		if err := c.limiter.Wait(ctx); err != nil {
			return zero, err
		}

		req, err := http.NewRequestWithContext(ctx, http.MethodGet, discordAPIBase+endpoint, nil)
		if err != nil {
			return zero, err
		}
		req.Header.Set("Authorization", "Bot "+c.token)
		req.Header.Set("User-Agent", discordUserAgent)

		resp, err := c.http.Do(req)
		if err != nil {
			return zero, err
		}
		defer resp.Body.Close()

		body, readErr := io.ReadAll(resp.Body)
		if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
			if resp.StatusCode == http.StatusTooManyRequests {
				return zero, &httpError{
					Status:     http.StatusTooManyRequests,
					Message:    fmt.Sprintf("discord rate limit hit on %s", endpoint),
					RetryAfter: parseRetryAfter(resp, body),
				}
			}
			msg := cmp.Or(strings.TrimSpace(string(body)), resp.Status)
			return zero, &httpError{
				Status:  resp.StatusCode,
				Message: fmt.Sprintf("discord API error %d for %s: %s", resp.StatusCode, endpoint, msg),
			}
		}
		if readErr != nil {
			return zero, readErr
		}

		if resp.Header.Get("x-ratelimit-remaining") == "0" {
			if resetSec, err := strconv.ParseFloat(resp.Header.Get("x-ratelimit-reset-after"), 64); err == nil && resetSec > 0 {
				waitDur := time.Duration(math.Ceil(resetSec*1000))*time.Millisecond + 50*time.Millisecond
				if err := work.Sleep(ctx, waitDur); err != nil {
					return zero, err
				}
			}
		}

		var out T
		if err := json.Unmarshal(body, &out); err != nil {
			return zero, err
		}
		return out, nil
	})
}

func resolveInlineMentions(content string, mentions []apiUser) string {
	if content == "" || len(mentions) == 0 {
		return content
	}
	mentionMap := make(map[string]string, len(mentions))
	for _, u := range mentions {
		var globalName string
		if u.GlobalName != nil {
			globalName = strings.TrimSpace(*u.GlobalName)
		}
		display := cmp.Or(globalName, strings.TrimSpace(u.Username))
		if u.ID != "" && display != "" {
			mentionMap[u.ID] = "@" + display
		}
	}
	if len(mentionMap) == 0 {
		return content
	}
	return inlineMentionRe.ReplaceAllStringFunc(content, func(full string) string {
		// full matches <@digits> or <@!digits>
		start := 2
		if len(full) > 3 && full[2] == '!' {
			start = 3
		}
		if rep, ok := mentionMap[full[start:len(full)-1]]; ok {
			return rep
		}
		return full
	})
}

func extractUserNames(u apiUser) (name, nick string) {
	name = strings.TrimSpace(u.Username)
	if u.GlobalName != nil {
		if gn := strings.TrimSpace(*u.GlobalName); gn != "" && gn != name {
			nick = gn
		}
	}
	return name, nick
}

func mapMessage(m apiMessage) model.DiscordMessage {
	var mentions []model.DiscordMention
	for _, u := range m.Mentions {
		name, nick := extractUserNames(u)
		if name == "" && nick == "" {
			continue
		}
		mentions = append(mentions, model.DiscordMention{
			Name:     name,
			Nickname: nick,
		})
	}

	var attachments []model.DiscordAttachment
	for _, a := range m.Attachments {
		attachments = append(attachments, model.DiscordAttachment{
			ID:            a.ID,
			URL:           a.URL,
			FileName:      a.Filename,
			FileSizeBytes: a.Size,
		})
	}

	var typeName string
	if m.Type != 0 {
		var ok bool
		typeName, ok = messageTypeNames[m.Type]
		if !ok {
			typeName = strconv.Itoa(m.Type)
		}
	}

	var timestampEdited *string
	if m.EditedTimestamp != nil {
		if ts := strings.TrimSpace(*m.EditedTimestamp); ts != "" {
			timestampEdited = new(ts)
		}
	}

	var author *model.DiscordAuthor
	if m.Author != nil {
		name, nick := extractUserNames(*m.Author)
		if name != "" || nick != "" || m.Author.Bot {
			author = &model.DiscordAuthor{
				Name:     name,
				Nickname: nick,
				IsBot:    m.Author.Bot,
			}
		}
	}

	var ref *model.DiscordReference
	if m.MessageReference != nil && m.MessageReference.MessageID != "" {
		ref = &model.DiscordReference{MessageID: m.MessageReference.MessageID}
	}

	return model.DiscordMessage{
		ID:              m.ID,
		Type:            typeName,
		Timestamp:       m.Timestamp,
		TimestampEdited: timestampEdited,
		IsPinned:        m.Pinned,
		Content:         resolveInlineMentions(m.Content, m.Mentions),
		Author:          author,
		Mentions:        mentions,
		Attachments:     attachments,
		Reference:       ref,
	}
}

// FetchChannelMessages downloads all messages in a Discord channel and writes them chronologically.
func (c *Client) FetchChannelMessages(ctx context.Context, baseDir string, group model.ChannelGroup, outputArg, channelIDArg string) error {
	if c.token == "" {
		return errors.New("discord: DISCORD_BOT_TOKEN is not set; add it to crawler/.env.local or your environment")
	}

	channelID := ResolveChannelID(group, channelIDArg)
	outputPath := config.ResolvePath(baseDir, outputArg, fmt.Sprintf("dist/%s/input.json", group))

	slog.Info("fetching Discord channel", "channelId", channelID, "group", group)
	channelInfo, err := requestJSON[apiChannel](ctx, c, "/channels/"+channelID)
	if err != nil {
		return err
	}

	guildID := cmp.Or(strings.TrimSpace(channelInfo.GuildID), DefaultGuildID)

	var pages [][]apiMessage
	var before string
	totalFetched := 0

	for {
		endpoint := fmt.Sprintf("/channels/%s/messages?limit=%d", channelID, pageLimit)
		if before != "" {
			endpoint += "&before=" + before
		}

		batch, err := requestJSON[[]apiMessage](ctx, c, endpoint)
		if err != nil {
			return err
		}
		if len(batch) == 0 {
			break
		}

		pages = append(pages, batch)
		totalFetched += len(batch)

		if totalFetched%1000 == 0 || len(batch) < pageLimit {
			slog.Info("fetched Discord messages", "group", group, "count", totalFetched)
		} else {
			slog.Debug("fetched Discord messages", "group", group, "count", totalFetched)
		}

		if len(batch) < pageLimit {
			break
		}
		before = batch[len(batch)-1].ID
		if before == "" {
			break
		}
	}

	messages := make([]model.DiscordMessage, 0, totalFetched)
	for i := len(pages) - 1; i >= 0; i-- {
		for _, m := range slices.Backward(pages[i]) {
			messages = append(messages, mapMessage(m))
		}
		pages[i] = nil
	}

	chID := cmp.Or(channelInfo.ID, channelID)

	payload := model.DiscordExportPayload{
		Guild:    &model.DiscordGuild{ID: guildID},
		Channel:  &model.DiscordChannel{ID: chID},
		Messages: messages,
	}

	if err := jsonfile.Write(outputPath, payload); err != nil {
		return err
	}
	slog.Info("wrote Discord messages", "count", len(messages), "group", group, "path", outputPath)
	return nil
}
