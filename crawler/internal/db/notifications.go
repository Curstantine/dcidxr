package db

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/config"
	"github.com/Curstantine/dcidxr/crawler/internal/work"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// CircleReleaseEvent represents genuinely new releases added to an existing collection circle.
type CircleReleaseEvent struct {
	CircleID      int32
	CircleName    string
	AddedReleases []string
	DedupeKey     string
}

type circleReleaseNotificationPayload struct {
	CircleName   string   `json:"circleName"`
	ReleaseNames []string `json:"releaseNames"`
	TotalAdded   int      `json:"totalAdded"`
}

// FilterTrulyNewReleases removes inserted release names that also appeared in the
// deleted release set of the same diff (e.g. MEGA folder URL migrations) and
// deduplicates case-insensitively while preserving order.
func FilterTrulyNewReleases(insertedNames, deletedNames []string) []string {
	deleted := make(map[string]struct{}, len(deletedNames))
	for _, raw := range deletedNames {
		if norm := strings.ToLower(strings.TrimSpace(raw)); norm != "" {
			deleted[norm] = struct{}{}
		}
	}

	seen := make(map[string]struct{}, len(insertedNames))
	out := make([]string, 0, len(insertedNames))
	for _, raw := range insertedNames {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			continue
		}
		key := strings.ToLower(trimmed)
		if _, wasDeleted := deleted[key]; wasDeleted {
			continue
		}
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, trimmed)
	}
	return out
}

// FormatCollectionReleaseBody formats a concise human-readable notification summary.
func FormatCollectionReleaseBody(releaseNames []string) string {
	switch len(releaseNames) {
	case 0:
		return "New releases added"
	case 1:
		return fmt.Sprintf("New release: %s", releaseNames[0])
	case 2:
		return fmt.Sprintf("2 new releases: %s, %s", releaseNames[0], releaseNames[1])
	default:
		return fmt.Sprintf(
			"%d new releases: %s, %s +%d more",
			len(releaseNames),
			releaseNames[0],
			releaseNames[1],
			len(releaseNames)-2,
		)
	}
}

// BuildCollectionReleaseDedupeKey produces a deterministic daily deduplication key
// for a circle's newly added releases so retries do not create duplicate notifications.
func BuildCollectionReleaseDedupeKey(circleID int32, addedReleases []string, now time.Time) string {
	sorted := make([]string, len(addedReleases))
	for i, name := range addedReleases {
		sorted[i] = strings.ToLower(strings.TrimSpace(name))
	}
	slices.Sort(sorted)

	sum := sha256.Sum256([]byte(strings.Join(sorted, "\x00")))
	return fmt.Sprintf(
		"collection_release:%d:%s:%s",
		circleID,
		now.UTC().Format("2006-01-02"),
		hex.EncodeToString(sum[:8]),
	)
}

// InsertCircleReleaseNotifications inserts user_notification rows for all users who
// favorited any of the affected circles and have collection release alerts enabled.
func InsertCircleReleaseNotifications(ctx context.Context, pool *pgxpool.Pool, events []CircleReleaseEvent) (int64, error) {
	if len(events) == 0 {
		return 0, nil
	}

	now := time.Now().UTC()
	var totalInserted int64

	for chunk := range slices.Chunk(events, DefaultChunkSize) {
		n := len(chunk)
		circleIDs := make([]int32, 0, n)
		titles := make([]string, 0, n)
		bodies := make([]string, 0, n)
		urls := make([]string, 0, n)
		payloads := make([]string, 0, n)
		dedupeKeys := make([]string, 0, n)

		for _, ev := range chunk {
			if len(ev.AddedReleases) == 0 {
				continue
			}
			preview := ev.AddedReleases
			if len(preview) > 5 {
				preview = preview[:5]
			}
			payloadBytes, err := json.Marshal(circleReleaseNotificationPayload{
				CircleName:   ev.CircleName,
				ReleaseNames: preview,
				TotalAdded:   len(ev.AddedReleases),
			})
			if err != nil {
				return totalInserted, err
			}
			dedupeKey := ev.DedupeKey
			if dedupeKey == "" {
				dedupeKey = BuildCollectionReleaseDedupeKey(ev.CircleID, ev.AddedReleases, now)
			}

			circleIDs = append(circleIDs, ev.CircleID)
			titles = append(titles, ev.CircleName)
			bodies = append(bodies, FormatCollectionReleaseBody(ev.AddedReleases))
			urls = append(urls, fmt.Sprintf("/?circleId=%d", ev.CircleID))
			payloads = append(payloads, string(payloadBytes))
			dedupeKeys = append(dedupeKeys, dedupeKey)
		}

		if len(circleIDs) == 0 {
			continue
		}

		var chunkInserted int64
		err := work.Do(ctx, BatchRetryOptions, func(ctx context.Context) error {
			return WithFastTx(ctx, pool, func(tx pgx.Tx) error {
				tag, err := tx.Exec(ctx, `
					INSERT INTO user_notification (
						user_id, kind, circle_id, title, body, url, payload, dedupe_key
					)
					SELECT
						fav.user_id,
						'collection_release'::notification_kind,
						v.circle_id,
						v.title,
						v.body,
						v.url,
						v.payload::jsonb,
						v.dedupe_key
					FROM unnest(
						$1::int4[],
						$2::text[],
						$3::text[],
						$4::text[],
						$5::text[],
						$6::text[]
					) AS v(circle_id, title, body, url, payload, dedupe_key)
					JOIN user_favorite_circle AS fav
					  ON fav.circle_id = v.circle_id
					LEFT JOIN user_notification_preference AS pref
					  ON pref.user_id = fav.user_id
					WHERE COALESCE(pref.collection_releases, true) = true
					ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
				`, circleIDs, titles, bodies, urls, payloads, dedupeKeys)
				if err != nil {
					return err
				}
				chunkInserted = tag.RowsAffected()
				return nil
			})
		})
		if err != nil {
			return totalInserted, err
		}
		totalInserted += chunkInserted
	}

	return totalInserted, nil
}

type retryableDispatchError struct {
	status int
	body   string
}

func (e retryableDispatchError) Error() string {
	return fmt.Sprintf("notification dispatch returned HTTP %d: %s", e.status, e.body)
}

func isRetryableDispatchError(err error) bool {
	if err == nil || errors.Is(err, errNonRetryableDispatch) {
		return false
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return false
	}
	var retryable retryableDispatchError
	if errors.As(err, &retryable) {
		return true
	}
	var urlErr *url.Error
	if errors.As(err, &urlErr) {
		if urlErr.Timeout() {
			return true
		}
		var netErr net.Error
		if errors.As(urlErr.Err, &netErr) {
			return true
		}
		return errors.Is(urlErr.Err, io.EOF) || errors.Is(urlErr.Err, io.ErrUnexpectedEOF)
	}
	var netErr net.Error
	if errors.As(err, &netErr) {
		return true
	}
	return errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF)
}

// DispatchNotifications calls the web Worker's authenticated internal dispatch
// endpoint to enqueue pending user_notification rows onto Cloudflare Queues.
func DispatchNotifications(ctx context.Context, cfg config.Config, client *http.Client) error {
	if !cfg.HasNotificationDispatch() {
		slog.Info("skipping push notification dispatch (WEB_BASE_URL or NOTIFICATION_DISPATCH_SECRET not configured)")
		return nil
	}

	if client == nil {
		client = &http.Client{Timeout: 15 * time.Second}
	}

	endpoint := strings.TrimRight(cfg.WebBaseURL, "/") + "/api/internal/notifications/dispatch"
	opts := work.RetryOptions{
		MaxAttempts: 4,
		BaseDelay:   500 * time.Millisecond,
		MaxDelay:    4 * time.Second,
		IsRetryable: isRetryableDispatchError,
	}

	return work.Do(ctx, opts, func(ctx context.Context) error {
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, nil)
		if err != nil {
			return fmt.Errorf("%w: %v", errNonRetryableDispatch, err)
		}
		req.Header.Set("Authorization", "Bearer "+cfg.NotificationDispatchSecret)
		req.Header.Set("User-Agent", "dcidxr-crawler")

		resp, err := client.Do(req)
		if err != nil {
			return err
		}
		defer resp.Body.Close()

		rawBody, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		bodyText := strings.TrimSpace(string(rawBody))

		if resp.StatusCode >= 200 && resp.StatusCode < 300 {
			slog.Info("dispatched push notifications", "status", resp.StatusCode, "response", bodyText)
			return nil
		}
		if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= 500 {
			return retryableDispatchError{status: resp.StatusCode, body: bodyText}
		}
		return fmt.Errorf("%w: HTTP %d: %s", errNonRetryableDispatch, resp.StatusCode, bodyText)
	})
}

var errNonRetryableDispatch = errors.New("non-retryable notification dispatch failure")
