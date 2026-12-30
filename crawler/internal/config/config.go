package config

import (
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"

	"github.com/Curstantine/dcidxr/crawler/internal/linkcheck"
	"github.com/joho/godotenv"
)

// R2Config holds Cloudflare R2 S3-compatible object storage credentials.
type R2Config struct {
	AccountID       string
	AccessKeyID     string
	SecretAccessKey string
	Bucket          string
}

// Endpoint returns the Cloudflare R2 S3 endpoint URL, or "" if AccountID is unset.
func (c R2Config) Endpoint() string {
	if c.AccountID == "" {
		return ""
	}
	return fmt.Sprintf("https://%s.r2.cloudflarestorage.com", c.AccountID)
}

// MissingVars returns the names of any required R2 environment variables that are unset.
func (c R2Config) MissingVars() []string {
	var missing []string
	if c.AccountID == "" {
		missing = append(missing, "R2_ACCOUNT_ID")
	}
	if c.AccessKeyID == "" {
		missing = append(missing, "R2_ACCESS_KEY_ID")
	}
	if c.SecretAccessKey == "" {
		missing = append(missing, "R2_SECRET_ACCESS_KEY")
	}
	if c.Bucket == "" {
		missing = append(missing, "R2_BUCKET_NAME")
	}
	return missing
}

// Configured reports whether all required R2 credentials are present.
func (c R2Config) Configured() bool {
	return len(c.MissingVars()) == 0
}

// Config holds the resolved runtime configuration for the crawler CLI.
type Config struct {
	BaseDir                    string
	DatabaseURL                string
	DiscordBotToken            string
	R2                         R2Config
	WebBaseURL                 string
	NotificationDispatchSecret string
	ForceFull                  bool
	SkipLinkCheck              bool
	SkipNotifications          bool
	SkipCovers                 bool
	MaxCovers                  int
	LinkCheck                  linkcheck.Options
}

// HasDiscord reports whether a Discord bot token is configured.
func (c Config) HasDiscord() bool {
	return c.DiscordBotToken != ""
}

// HasNotificationDispatch reports whether the web notification dispatch webhook is configured.
func (c Config) HasNotificationDispatch() bool {
	return c.WebBaseURL != "" && c.NotificationDispatchSecret != ""
}

// ResolvePath resolves arg relative to c.BaseDir, or falls back to defaultRel.
func (c Config) ResolvePath(arg, defaultRel string) string {
	return ResolvePath(c.BaseDir, arg, defaultRel)
}

// Load loads .env.local then .env from baseDir without overriding variables
// that are already set in the process environment, and returns a typed Config snapshot.
func Load(baseDir string) Config {
	for _, name := range []string{".env.local", ".env"} {
		p := filepath.Join(baseDir, name)
		if _, err := os.Stat(p); err == nil {
			if err := godotenv.Load(p); err != nil {
				slog.Warn("failed to load env file", "path", p, "err", err)
			}
		}
	}
	return Config{
		BaseDir:         baseDir,
		DatabaseURL:     strings.TrimSpace(os.Getenv("DATABASE_URL")),
		DiscordBotToken: strings.TrimSpace(os.Getenv("DISCORD_BOT_TOKEN")),
		R2: R2Config{
			AccountID:       strings.TrimSpace(os.Getenv("R2_ACCOUNT_ID")),
			AccessKeyID:     strings.TrimSpace(os.Getenv("R2_ACCESS_KEY_ID")),
			SecretAccessKey: strings.TrimSpace(os.Getenv("R2_SECRET_ACCESS_KEY")),
			Bucket:          strings.TrimSpace(os.Getenv("R2_BUCKET_NAME")),
		},
		WebBaseURL:                 strings.TrimRight(strings.TrimSpace(os.Getenv("WEB_BASE_URL")), "/"),
		NotificationDispatchSecret: strings.TrimSpace(os.Getenv("NOTIFICATION_DISPATCH_SECRET")),
		LinkCheck:                  linkcheck.DefaultOptions(),
	}
}

// ResolvePath resolves arg relative to baseDir, or falls back to defaultRel.
func ResolvePath(baseDir, arg, defaultRel string) string {
	target := strings.TrimSpace(arg)
	if target == "" {
		target = defaultRel
	}
	if filepath.IsAbs(target) {
		return filepath.Clean(target)
	}
	absBase, err := filepath.Abs(baseDir)
	if err != nil {
		return filepath.Clean(filepath.Join(baseDir, target))
	}
	return filepath.Clean(filepath.Join(absBase, target))
}
