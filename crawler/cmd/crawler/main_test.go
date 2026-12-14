package main

import (
	"slices"
	"testing"
)

func TestParseCLIArgs(t *testing.T) {
	opts, err := parseCLIArgs([]string{"--", "--dir", "custom", "collections", "transform"})
	if err != nil || opts.showHelp || opts.forceFull || opts.baseDir != "custom" || !slices.Equal(opts.positional, []string{"collections", "transform"}) {
		t.Fatalf("parseCLIArgs = (%+v, %v)", opts, err)
	}

	opts, err = parseCLIArgs([]string{"--dir=foo", "--force-full", "all"})
	if err != nil || opts.showHelp || !opts.forceFull || opts.baseDir != "foo" || !slices.Equal(opts.positional, []string{"all"}) {
		t.Fatalf("parseCLIArgs(--dir=foo --force-full) = (%+v, %v)", opts, err)
	}

	opts, err = parseCLIArgs([]string{"collections", "push", "--force-full", "--dir", "bar"})
	if err != nil || opts.showHelp || !opts.forceFull || opts.baseDir != "bar" || !slices.Equal(opts.positional, []string{"collections", "push"}) {
		t.Fatalf("parseCLIArgs(flags after positional) = (%+v, %v)", opts, err)
	}

	opts, err = parseCLIArgs([]string{"--force-full=false", "all"})
	if err != nil || opts.forceFull || !slices.Equal(opts.positional, []string{"all"}) {
		t.Fatalf("parseCLIArgs(--force-full=false) = (%+v, %v)", opts, err)
	}

	opts, err = parseCLIArgs([]string{"--help"})
	if err != nil || !opts.showHelp {
		t.Fatalf("parseCLIArgs(--help) = (showHelp=%v, err=%v)", opts.showHelp, err)
	}

	if _, err := parseCLIArgs([]string{"--unknown-flag"}); err == nil {
		t.Error("expected unknown flag error")
	}

	if _, err := parseCLIArgs([]string{"collections", "push", "--unknown-flag"}); err == nil {
		t.Error("expected unknown flag after positional error")
	}
}

func TestRunHelpAndErrors(t *testing.T) {
	dir := t.TempDir()
	if err := run(t.Context(), []string{"--dir", dir, "--help"}); err != nil {
		t.Errorf("run(--help) error = %v", err)
	}
	if err := run(t.Context(), []string{"--dir", dir, "collections", "help"}); err != nil {
		t.Errorf("run(collections help) error = %v", err)
	}
	if err := run(t.Context(), []string{"--dir", dir}); err == nil {
		t.Error("expected missing subcommand error")
	}
	if err := run(t.Context(), []string{"--dir", dir, "nope", "transform"}); err == nil {
		t.Error("expected unknown command error")
	}
}
