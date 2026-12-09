package discord

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/Curstantine/dcidxr/crawler-go/internal/config"
	"github.com/Curstantine/dcidxr/crawler-go/internal/model"
	"github.com/Curstantine/dcidxr/crawler-go/internal/util"
	"golang.org/x/time/rate"
)

const (
	discordAPIBase   = "https://discord.com/api/v10"
	discordUserAgent = "dcidxr-crawler (https://github.com/Curstantine/dcidxr, 1.0)"
	pageLimit        = 100
	maxFetchAttempts = 5
)

var messageTypeNames = map[int]string{
	0:  "Default",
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
	Name    string `json:"name"`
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
	var he *httpError
	if errors.As(err, &he) {
		return he.Status == 429 || he.Status >= 500
	}
	return true
}

// Client fetches Discord channel messages with a shared global rate limiter.
type Client struct {
	http    *http.Client
	limiter *rate.Limiter
}

func NewClient() *Client {
	return &Client{
		http: &http.Client{
			Timeout: 30 * time.Second,
			Transport: &http.Transport{
				MaxIdleConns:        64,
				MaxIdleConnsPerHost: 16,
				IdleConnTimeout:     90 * time.Second,
				ForceAttemptHTTP2:   true,
			},
		},
		// Stay safely under Discord's 50 req/s global rate limit across concurrent channels.
		limiter: rate.NewLimiter(rate.Limit(45), 5),
	}
}

func HasBotToken() bool {
	return config.GetEnvTrimmed("DISCORD_BOT_TOKEN") != ""
}

func requireBotToken() (string, error) {
	tok := config.GetEnvTrimmed("DISCORD_BOT_TOKEN")
	if tok == "" {
		return "", errors.New("DISCORD_BOT_TOKEN is not set. Add it to crawler/.env.local or your environment")
	}
	return tok, nil
}

func parseRetryAfter(resp *http.Response, body []byte) time.Duration {
	if raw := strings.TrimSpace(resp.Header.Get("retry-after")); raw != "" {
		if sec, err := strconv.ParseFloat(raw, 64); err == nil && sec > 0 {
			return time.Duration(math.Ceil(sec*1000))*time.Millisecond + 100*time.Millisecond
		}
	}
	var parsed struct {
		RetryAfter *float64 `json:"retry_after"`
	}
	if err := json.Unmarshal(body, &parsed); err == nil && parsed.RetryAfter != nil && *parsed.RetryAfter > 0 {
		return time.Duration(math.Ceil(*parsed.RetryAfter*1000))*time.Millisecond + 100*time.Millisecond
	}
	return 1500 * time.Millisecond
}

func requestJSON[T any](ctx context.Context, c *Client, endpoint, token string) (T, error) {
	return util.WithRetry(ctx, util.RetryOptions{
		MaxAttempts: maxFetchAttempts,
		BaseDelay:   1 * time.Second,
		IsRetryable: isRetryableDiscordError,
		OnRetry: func(err error, nextAttempt int, delay time.Duration) {
			var he *httpError
			if errors.As(err, &he) && he.Status == 429 {
				log.Printf("[discord] Rate limited; retrying (attempt %d/%d)...", nextAttempt, maxFetchAttempts)
				return
			}
			log.Printf("[discord] Request failed (%v); retrying in %s (attempt %d/%d)...", err, delay.Round(time.Millisecond), nextAttempt, maxFetchAttempts)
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
		req.Header.Set("Authorization", "Bot "+token)
		req.Header.Set("User-Agent", discordUserAgent)

		resp, err := c.http.Do(req)
		if err != nil {
			return zero, err
		}
		defer resp.Body.Close()

		body, readErr := io.ReadAll(resp.Body)
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			if resp.StatusCode == 429 {
				retryAfter := parseRetryAfter(resp, body)
				timer := time.NewTimer(retryAfter)
				select {
				case <-ctx.Done():
					timer.Stop()
					return zero, ctx.Err()
				case <-timer.C:
				}
				return zero, &httpError{
					Status:     429,
					Message:    fmt.Sprintf("Discord rate limit hit on %s", endpoint),
					RetryAfter: retryAfter,
				}
			}
			msg := strings.TrimSpace(string(body))
			if msg == "" {
				msg = resp.Status
			}
			return zero, &httpError{
				Status:  resp.StatusCode,
				Message: fmt.Sprintf("Discord API error %d for %s: %s", resp.StatusCode, endpoint, msg),
			}
		}
		if readErr != nil {
			return zero, readErr
		}

		if resp.Header.Get("x-ratelimit-remaining") == "0" {
			if resetSec, err := strconv.ParseFloat(resp.Header.Get("x-ratelimit-reset-after"), 64); err == nil && resetSec > 0 {
				waitDur := time.Duration(math.Ceil(resetSec*1000))*time.Millisecond + 50*time.Millisecond
				timer := time.NewTimer(waitDur)
				select {
				case <-ctx.Done():
					timer.Stop()
					return zero, ctx.Err()
				case <-timer.C:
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

func resolveInlineMentions(content string, mentions []model.DiscordMention) string {
	if content == "" || len(mentions) == 0 {
		return content
	}
	mentionMap := make(map[string]string, len(mentions))
	for _, m := range mentions {
		display := strings.TrimSpace(m.Nickname)
		if display == "" {
			display = strings.TrimSpace(m.Name)
		}
		if m.ID != "" && display != "" {
			mentionMap[m.ID] = "@" + display
		}
	}
	if len(mentionMap) == 0 {
		return content
	}
	return inlineMentionRe.ReplaceAllStringFunc(content, func(full string) string {
		sub := inlineMentionRe.FindStringSubmatch(full)
		if len(sub) > 1 {
			if rep, ok := mentionMap[sub[1]]; ok {
				return rep
			}
		}
		return full
	})
}

func mapMessage(m apiMessage) model.DiscordMessage {
	mentions := make([]model.DiscordMention, 0, len(m.Mentions))
	for _, u := range m.Mentions {
		name := strings.TrimSpace(u.Username)
		nick := name
		if u.GlobalName != nil && strings.TrimSpace(*u.GlobalName) != "" {
			nick = strings.TrimSpace(*u.GlobalName)
		}
		mentions = append(mentions, model.DiscordMention{
			ID:       u.ID,
			Name:     name,
			Nickname: nick,
		})
	}

	attachments := make([]model.DiscordAttachment, 0, len(m.Attachments))
	for _, a := range m.Attachments {
		attachments = append(attachments, model.DiscordAttachment{
			ID:            a.ID,
			URL:           a.URL,
			FileName:      a.Filename,
			FileSizeBytes: a.Size,
		})
	}

	typeName, ok := messageTypeNames[m.Type]
	if !ok {
		typeName = strconv.Itoa(m.Type)
	}

	var author *model.DiscordAuthor
	if m.Author != nil {
		nick := m.Author.Username
		if m.Author.GlobalName != nil && *m.Author.GlobalName != "" {
			nick = *m.Author.GlobalName
		}
		author = &model.DiscordAuthor{
			ID:       m.Author.ID,
			Name:     m.Author.Username,
			Nickname: nick,
			IsBot:    m.Author.Bot,
		}
	}

	var ref *model.DiscordReference
	if m.MessageReference != nil && m.MessageReference.MessageID != "" {
		ref = &model.DiscordReference{MessageID: m.MessageReference.MessageID}
	}

	return model.DiscordMessage{
		ID:          m.ID,
		Type:        typeName,
		Timestamp:   m.Timestamp,
		IsPinned:    m.Pinned,
		Content:     resolveInlineMentions(m.Content, mentions),
		Author:      author,
		Mentions:    mentions,
		Attachments: attachments,
		Reference:   ref,
	}
}

func (c *Client) FetchChannelMessages(ctx context.Context, baseDir string, group model.ChannelGroup, outputArg, channelIDArg string) error {
	token, err := requireBotToken()
	if err != nil {
		return err
	}

	channelID := ResolveChannelID(group, channelIDArg)
	outputPath := config.ResolvePath(baseDir, outputArg, fmt.Sprintf("dist/%s/input.json", group))

	log.Printf("Fetching Discord channel %s (%s)...", channelID, group)
	channelInfo, err := requestJSON[apiChannel](ctx, c, "/channels/"+channelID, token)
	if err != nil {
		return err
	}

	guildID := strings.TrimSpace(channelInfo.GuildID)
	if guildID == "" {
		guildID = ResolveConfiguredGuildID()
	}

	var pages [][]apiMessage
	var before string
	totalFetched := 0

	for {
		endpoint := fmt.Sprintf("/channels/%s/messages?limit=%d", channelID, pageLimit)
		if before != "" {
			endpoint += "&before=" + before
		}

		batch, err := requestJSON[[]apiMessage](ctx, c, endpoint, token)
		if err != nil {
			return err
		}
		if len(batch) == 0 {
			break
		}

		pages = append(pages, batch)
		totalFetched += len(batch)

		if totalFetched%1000 == 0 || len(batch) < pageLimit {
			log.Printf("[%s] Fetched %d messages...", group, totalFetched)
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
		page := pages[i]
		for j := len(page) - 1; j >= 0; j-- {
			messages = append(messages, mapMessage(page[j]))
		}
	}

	chID := channelInfo.ID
	if chID == "" {
		chID = channelID
	}
	chName := channelInfo.Name
	if chName == "" {
		chName = string(group)
	}

	payload := model.DiscordExportPayload{
		Guild:      &model.DiscordGuild{ID: guildID},
		Channel:    &model.DiscordChannel{ID: chID, Name: chName},
		ExportedAt: time.Now().UTC().Format(time.RFC3339Nano),
		Messages:   messages,
	}

	if err := util.WriteJSONFile(outputPath, payload); err != nil {
		return err
	}
	log.Printf("Wrote %d %s messages to %s", len(messages), group, outputPath)
	return nil
}
