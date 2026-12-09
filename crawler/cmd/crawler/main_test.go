package main

import (
	"slices"
	"testing"
	"time"
)

func TestParseCLIArgs(t *testing.T) {
	dir, pos, help, err := parseCLIArgs([]string{"--", "--dir", "custom", "collections", "transform"})
	if err != nil || help || dir != "custom" || !slices.Equal(pos, []string{"collections", "transform"}) {
		t.Fatalf("parseCLIArgs = (%q, %v, %v, %v)", dir, pos, help, err)
	}

	dir, pos, help, err = parseCLIArgs([]string{"--dir=foo", "all"})
	if err != nil || help || dir != "foo" || !slices.Equal(pos, []string{"all"}) {
		t.Fatalf("parseCLIArgs(--dir=foo) = (%q, %v, %v, %v)", dir, pos, help, err)
	}

	_, _, help, err = parseCLIArgs([]string{"--help"})
	if err != nil || !help {
		t.Fatalf("parseCLIArgs(--help) = (help=%v, err=%v)", help, err)
	}

	if _, _, _, err := parseCLIArgs([]string{"--unknown-flag"}); err == nil {
		t.Error("expected unknown flag error")
	}
}

func TestRunHelpAndErrors(t *testing.T) {
	if err := run(t.Context(), []string{"--help"}); err != nil {
		t.Errorf("run(--help) error = %v", err)
	}
	if err := run(t.Context(), []string{"collections", "help"}); err != nil {
		t.Errorf("run(collections help) error = %v", err)
	}
	if err := run(t.Context(), nil); err == nil {
		t.Error("expected missing subcommand error")
	}
	if err := run(t.Context(), []string{"nope", "transform"}); err == nil {
		t.Error("expected unknown command error")
	}
}

func TestFormatDuration(t *testing.T) {
	cases := []struct {
		d    time.Duration
		want string
	}{
		{500 * time.Millisecond, "500 ms"},
		{1500 * time.Millisecond, "1.5 s"},
		{90 * time.Second, "1.5 min"},
		{2 * time.Hour, "2 hr"},
	}
	for _, tc := range cases {
		if got := formatDuration(tc.d); got != tc.want {
			t.Errorf("formatDuration(%v) = %q, want %q", tc.d, got, tc.want)
		}
	}
}
