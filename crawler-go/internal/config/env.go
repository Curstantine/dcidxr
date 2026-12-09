package config

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/joho/godotenv"
)

// LoadEnv loads .env.local then .env from baseDir without overriding
// variables that are already set in the process environment.
func LoadEnv(baseDir string) {
	for _, name := range []string{".env.local", ".env"} {
		p := filepath.Join(baseDir, name)
		if _, err := os.Stat(p); err == nil {
			_ = godotenv.Load(p)
		}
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

// GetEnvTrimmed returns the trimmed value of an environment variable, or "" if empty/unset.
func GetEnvTrimmed(name string) string {
	return strings.TrimSpace(os.Getenv(name))
}

// ParsePositiveIntEnv parses a positive integer from env or returns fallback.
func ParsePositiveIntEnv(name string, fallback int) int {
	raw := strings.TrimSpace(os.Getenv(name))
	if raw == "" {
		return fallback
	}
	v, err := strconv.Atoi(raw)
	if err != nil || v <= 0 {
		return fallback
	}
	return v
}
