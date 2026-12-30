package config

import (
	"bytes"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestLoadAndR2Config(t *testing.T) {
	dir := t.TempDir()
	envLocal := filepath.Join(dir, ".env.local")
	envFile := filepath.Join(dir, ".env")

	if err := os.WriteFile(envLocal, []byte("DATABASE_URL= postgres://local/db \nR2_ACCOUNT_ID=acc123\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(envFile, []byte("DATABASE_URL=postgres://fallback/db\nDISCORD_BOT_TOKEN=tok456\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	t.Setenv("DATABASE_URL", "")
	t.Setenv("DISCORD_BOT_TOKEN", "")
	t.Setenv("R2_ACCOUNT_ID", "")
	t.Setenv("R2_ACCESS_KEY_ID", "")
	t.Setenv("R2_SECRET_ACCESS_KEY", "")
	t.Setenv("R2_BUCKET_NAME", "")

	// godotenv.Load does not override existing (even empty) env vars; unset them for this test.
	for _, k := range []string{"DATABASE_URL", "DISCORD_BOT_TOKEN", "R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET_NAME"} {
		_ = os.Unsetenv(k)
	}

	cfg := Load(dir)
	if cfg.DatabaseURL != "postgres://local/db" {
		t.Errorf("DatabaseURL = %q, want %q", cfg.DatabaseURL, "postgres://local/db")
	}
	if cfg.DiscordBotToken != "tok456" || !cfg.HasDiscord() {
		t.Errorf("DiscordBotToken = %q, HasDiscord = %v", cfg.DiscordBotToken, cfg.HasDiscord())
	}
	if got := cfg.R2.Endpoint(); got != "https://acc123.r2.cloudflarestorage.com" {
		t.Errorf("R2.Endpoint() = %q", got)
	}
	if cfg.R2.Configured() {
		t.Error("expected R2.Configured() == false when keys are missing")
	}
	wantMissing := []string{"R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET_NAME"}
	if got := cfg.R2.MissingVars(); !slices.Equal(got, wantMissing) {
		t.Errorf("R2.MissingVars() = %v, want %v", got, wantMissing)
	}
}

func TestResolvePath(t *testing.T) {
	base := t.TempDir()
	gotDefault := ResolvePath(base, " ", "dist/collections/input.json")
	wantDefault := filepath.Join(base, "dist", "collections", "input.json")
	if gotDefault != wantDefault {
		t.Errorf("ResolvePath default = %q, want %q", gotDefault, wantDefault)
	}

	absTarget := filepath.Join(base, "custom.json")
	if got := ResolvePath(base, absTarget, "ignored"); got != absTarget {
		t.Errorf("ResolvePath abs = %q, want %q", got, absTarget)
	}
}

func TestLoadLogsWarningOnEnvError(t *testing.T) {
	dir := t.TempDir()
	// A directory named .env passes os.Stat but causes godotenv.Load to fail reliably on all OSes.
	badEnv := filepath.Join(dir, ".env")
	if err := os.Mkdir(badEnv, 0o755); err != nil {
		t.Fatal(err)
	}

	var buf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, &slog.HandlerOptions{Level: slog.LevelWarn})))
	t.Cleanup(func() { slog.SetDefault(prev) })

	_ = Load(dir)
	logged := buf.String()
	if !strings.Contains(logged, "failed to load env file") || !strings.Contains(logged, ".env") {
		t.Fatalf("expected warning log for failed env file load, got %q", logged)
	}
}
