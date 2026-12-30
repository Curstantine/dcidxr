package main

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/model"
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
	if err != nil || opts.forceFull || opts.includeCollections || !slices.Equal(opts.positional, []string{"all"}) {
		t.Fatalf("parseCLIArgs(--force-full=false) = (%+v, %v)", opts, err)
	}

	opts, err = parseCLIArgs([]string{"all", "--include-collections"})
	if err != nil || !opts.includeCollections || !slices.Equal(opts.positional, []string{"all"}) {
		t.Fatalf("parseCLIArgs(all --include-collections) = (%+v, %v)", opts, err)
	}

	opts, err = parseCLIArgs([]string{"--include-collections=false", "all"})
	if err != nil || opts.includeCollections || !slices.Equal(opts.positional, []string{"all"}) {
		t.Fatalf("parseCLIArgs(--include-collections=false) = (%+v, %v)", opts, err)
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

	opts, err = parseCLIArgs([]string{"sync-pending", "--entity", "collections", "--id", "42", "--limit", "10", "--force-full", "--skip-link-check"})
	if err != nil || opts.entity != "collections" || opts.id != 42 || opts.limit != 10 || !opts.forceFull || !opts.skipLinkCheck || !slices.Equal(opts.positional, []string{"sync-pending"}) {
		t.Fatalf("parseCLIArgs(sync-pending) = (%+v, %v)", opts, err)
	}

	opts, err = parseCLIArgs([]string{"sync-pending"})
	if err != nil || opts.entity != "all" || opts.id != 0 || !slices.Equal(opts.positional, []string{"sync-pending"}) {
		t.Fatalf("parseCLIArgs(sync-pending defaults) = (%+v, %v)", opts, err)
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
	if err := run(t.Context(), []string{"--dir", dir, "sync-pending", "--id", "-1", "--entity", "collections"}); err == nil {
		t.Error("expected invalid --id error")
	}
	if err := run(t.Context(), []string{"--dir", dir, "sync-pending", "--id", "5"}); err == nil {
		t.Error("expected --id with --entity all error")
	}
	if err := run(t.Context(), []string{"--dir", dir, "sync-pending", "--entity", "bogus"}); err == nil {
		t.Error("expected unknown --entity error")
	}
	if err := run(t.Context(), []string{"--dir", dir, "collections", "sync-pending"}); err == nil {
		t.Error("expected removed 'collections sync-pending' to fail")
	}
	if err := run(t.Context(), []string{"--dir", dir, "check-pending-links"}); err == nil {
		t.Error("expected removed 'check-pending-links' to fail")
	}
	if err := run(t.Context(), []string{"--dir", dir, "misc", "check-pending-links"}); err == nil {
		t.Error("expected removed 'misc check-pending-links' to fail")
	}
}

func TestAllGroupsForRun(t *testing.T) {
	defaultGroups := allGroupsForRun(false)
	wantDefault := []model.ChannelGroup{model.GroupMisc, model.GroupOST, model.GroupUpload}
	if !slices.Equal(defaultGroups, wantDefault) {
		t.Fatalf("allGroupsForRun(false) = %v, want %v", defaultGroups, wantDefault)
	}

	fullGroups := allGroupsForRun(true)
	wantFull := model.AllGroups()
	if !slices.Equal(fullGroups, wantFull) {
		t.Fatalf("allGroupsForRun(true) = %v, want %v", fullGroups, wantFull)
	}
}

func TestWaitForCollectionsPush(t *testing.T) {
	closed := make(chan struct{})
	close(closed)
	if err := waitForCollectionsPush(t.Context(), closed, model.GroupMissing); err != nil {
		t.Fatalf("closed channel returned error = %v", err)
	}

	delayed := make(chan struct{})
	go func() {
		time.Sleep(10 * time.Millisecond)
		close(delayed)
	}()
	if err := waitForCollectionsPush(t.Context(), delayed, model.GroupChangeLog); err != nil {
		t.Fatalf("delayed channel returned error = %v", err)
	}

	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := waitForCollectionsPush(ctx, make(chan struct{}), model.GroupMissing); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled context error = %v, want %v", err, context.Canceled)
	}
}
