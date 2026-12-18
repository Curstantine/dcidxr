package main

import (
	"slices"
	"testing"
	"time"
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

	opts, err = parseCLIArgs([]string{"check-links", "--recheck-dead", "--skip-link-check", "--alive-ttl", "24h", "--unknown-ttl", "6h", "--limit", "50"})
	if err != nil || !opts.recheckDead || !opts.skipLinkCheck || opts.aliveTTL != 24*time.Hour || opts.unknownTTL != 6*time.Hour || opts.limit != 50 || !slices.Equal(opts.positional, []string{"check-links"}) {
		t.Fatalf("parseCLIArgs(check-links flags) = (%+v, %v)", opts, err)
	}

	opts, err = parseCLIArgs([]string{"ost", "check-links", "--force-full"})
	if err != nil || !opts.forceFull || !slices.Equal(opts.positional, []string{"ost", "check-links"}) {
		t.Fatalf("parseCLIArgs(ost check-links) = (%+v, %v)", opts, err)
	}

	opts, err = parseCLIArgs([]string{"collections", "sync-pending", "--circle-id", "42", "--circle-name", "IOSYS", "--limit", "10"})
	if err != nil || opts.circleID != 42 || opts.circleName != "IOSYS" || opts.limit != 10 || !slices.Equal(opts.positional, []string{"collections", "sync-pending"}) {
		t.Fatalf("parseCLIArgs(collections sync-pending) = (%+v, %v)", opts, err)
	}

	opts, err = parseCLIArgs([]string{"check-pending-links", "--release-id", "42", "--limit", "10"})
	if err != nil || opts.releaseID != 42 || opts.limit != 10 || !slices.Equal(opts.positional, []string{"check-pending-links"}) {
		t.Fatalf("parseCLIArgs(check-pending-links) = (%+v, %v)", opts, err)
	}

	opts, err = parseCLIArgs([]string{"upload", "check-pending-links", "--force-full", "--release-id", "7"})
	if err != nil || !opts.forceFull || opts.releaseID != 7 || !slices.Equal(opts.positional, []string{"upload", "check-pending-links"}) {
		t.Fatalf("parseCLIArgs(upload check-pending-links) = (%+v, %v)", opts, err)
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
	if err := run(t.Context(), []string{"--dir", dir, "collections", "sync-pending", "--circle-id", "-1"}); err == nil {
		t.Error("expected invalid --circle-id error")
	}
	if err := run(t.Context(), []string{"--dir", dir, "check-pending-links", "--release-id", "-1"}); err == nil {
		t.Error("expected invalid --release-id error for check-pending-links")
	}
	if err := run(t.Context(), []string{"--dir", dir, "misc", "check-pending-links", "--release-id", "-1"}); err == nil {
		t.Error("expected invalid --release-id error for misc check-pending-links")
	}
}
