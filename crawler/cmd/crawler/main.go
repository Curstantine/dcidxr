package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/config"
	"github.com/Curstantine/dcidxr/crawler/internal/db"
	"github.com/Curstantine/dcidxr/crawler/internal/discord"
	"github.com/Curstantine/dcidxr/crawler/internal/linkcheck"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
	"github.com/Curstantine/dcidxr/crawler/internal/pipeline/changelog"
	"github.com/Curstantine/dcidxr/crawler/internal/pipeline/collections"
	"github.com/Curstantine/dcidxr/crawler/internal/pipeline/dedupe"
	"github.com/Curstantine/dcidxr/crawler/internal/pipeline/missing"
	"github.com/Curstantine/dcidxr/crawler/internal/pipeline/sharing"
	"github.com/Curstantine/dcidxr/crawler/internal/pipeline/syncpending"
	"github.com/Curstantine/dcidxr/crawler/internal/tui"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/sync/errgroup"
)

func isHelpToken(s string) bool {
	return s == "help" || s == "--help" || s == "-h"
}

func printUsage(w io.Writer) {
	fmt.Fprintln(w, `Usage:
  crawler [--dir <path>] [--include-collections] [--force-full] [--skip-link-check] [--skip-covers] [--max-covers <n>] [--skip-notifications] [--recheck-dead] [--alive-ttl <dur>] [--unknown-ttl <dur>] [--limit <n>] all
  crawler [--dir <path>] [--entity <all|collections|missing|change-log|sharing|misc|ost|upload|requests>] [--id <id>] [--force-full] [--skip-link-check] [--skip-notifications] [--recheck-dead] [--alive-ttl <dur>] [--unknown-ttl <dur>] [--limit <n>] sync-pending
  crawler [--dir <path>] [--force-full] [--recheck-dead] [--alive-ttl <dur>] [--unknown-ttl <dur>] [--limit <n>] check-links
  crawler [--dir <path>] [--dry-run] [--delete-orphans] dedupe-images
  crawler [--dir <path>] [--force-full] [--skip-covers] [--max-covers <n>] [--skip-notifications] collections all
  crawler [--dir <path>] collections fetch [outputPath] [channelId]
  crawler [--dir <path>] collections transform [inputPath] [outputPath]
  crawler [--dir <path>] [--force-full] [--max-covers <n>] collections crawl [inputPath] [outputPath]
  crawler [--dir <path>] collections download-covers [inputPath] [manifestPath]
  crawler [--dir <path>] collections upload-covers [inputPath] [outputPath]
  crawler [--dir <path>] collections covers [inputPath] [outputPath]
  crawler [--dir <path>] [--force-full] [--skip-notifications] collections push [inputPath]
  crawler [--dir <path>] [--force-full] missing all
  crawler [--dir <path>] missing fetch [outputPath] [channelId]
  crawler [--dir <path>] missing transform [inputPath] [outputPath]
  crawler [--dir <path>] [--force-full] missing push [inputPath]
  crawler [--dir <path>] [--force-full] [--skip-link-check] [--recheck-dead] [--alive-ttl <dur>] [--unknown-ttl <dur>] [--limit <n>] <misc|ost|upload> all
  crawler [--dir <path>] <misc|ost|upload> fetch [outputPath] [channelId]
  crawler [--dir <path>] <misc|ost|upload> transform [inputPath] [outputPath]
  crawler [--dir <path>] <misc|ost|upload> download-images [inputPath] [manifestPath]
  crawler [--dir <path>] <misc|ost|upload> upload-images [inputPath] [outputPath]
  crawler [--dir <path>] <misc|ost|upload> images [inputPath] [outputPath]
  crawler [--dir <path>] [--force-full] <misc|ost|upload> push [inputPath]
  crawler [--dir <path>] [--force-full] [--recheck-dead] [--alive-ttl <dur>] [--unknown-ttl <dur>] [--limit <n>] <misc|ost|upload> check-links
  crawler [--dir <path>] [--force-full] change-log all
  crawler [--dir <path>] change-log fetch [outputPath] [channelId]
  crawler [--dir <path>] change-log transform [inputPath] [outputPath]
  crawler [--dir <path>] [--force-full] change-log push [inputPath]`)
}

type cliOptions struct {
	baseDir            string
	includeCollections bool
	forceFull          bool
	skipLinkCheck      bool
	skipNotifications  bool
	skipCovers         bool
	maxCovers          int
	dryRun             bool
	deleteOrphans      bool
	recheckDead        bool
	aliveTTL          time.Duration
	unknownTTL        time.Duration
	limit             int
	entity            string
	id                int
	positional        []string
	showHelp          bool
}

func parseCLIArgs(args []string) (cliOptions, error) {
	cleaned := make([]string, 0, len(args))
	for _, a := range args {
		if a == "--" {
			continue
		}
		cleaned = append(cleaned, a)
	}

	fs := flag.NewFlagSet("crawler", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	dirFlag := fs.String("dir", ".", "working directory for .env.local and dist/")
	includeCollectionsFlag := fs.Bool("include-collections", false, "include collections, missing, and change-log channels in 'all' runs")
	forceFullFlag := fs.Bool("force-full", false, "ignore modified_at timestamps and perform a full sync")
	skipLinkCheckFlag := fs.Bool("skip-link-check", false, "skip incremental link checking in 'all' or 'sync-pending' runs")
	skipNotificationsFlag := fs.Bool("skip-notifications", false, "skip inserting and dispatching release notifications")
	skipCoversFlag := fs.Bool("skip-covers", false, "skip collection cover download/upload in 'all' or 'collections all' runs")
	maxCoversFlag := fs.Int("max-covers", collections.DefaultMaxCoversPerRelease, "maximum number of cover images extracted per collection release")
	dryRunFlag := fs.Bool("dry-run", false, "preview changes without modifying R2 or DB in 'dedupe-images'")
	deleteOrphansFlag := fs.Bool("delete-orphans", false, "delete unreferenced legacy R2 objects after DB migration in 'dedupe-images'")
	recheckDeadFlag := fs.Bool("recheck-dead", false, "re-check links previously marked dead")
	aliveTTLFlag := fs.Duration("alive-ttl", linkcheck.DefaultAliveTTL, "TTL before re-checking alive links")
	unknownTTLFlag := fs.Duration("unknown-ttl", linkcheck.DefaultUnknownTTL, "TTL before re-checking unknown links")
	limitFlag := fs.Int("limit", 0, "maximum number of unique URLs or pending rows to process per run (0 = unlimited)")
	entityFlag := fs.String("entity", syncpending.EntityAll, "entity scope for 'sync-pending' (all, collections, missing, change-log, sharing, misc, ost, upload, requests)")
	idFlag := fs.Int("id", 0, "target a specific entity ID in 'sync-pending' (requires --entity != all)")

	var positional []string
	showHelp := false
	rem := cleaned
	for len(rem) > 0 {
		if err := fs.Parse(rem); err != nil {
			if errors.Is(err, flag.ErrHelp) {
				showHelp = true
				break
			}
			return cliOptions{}, err
		}
		rest := fs.Args()
		if len(rest) == 0 {
			break
		}
		positional = append(positional, rest[0])
		rem = rest[1:]
	}

	return cliOptions{
		baseDir:            *dirFlag,
		includeCollections: *includeCollectionsFlag,
		forceFull:          *forceFullFlag,
		skipLinkCheck:      *skipLinkCheckFlag,
		skipNotifications:  *skipNotificationsFlag,
		skipCovers:         *skipCoversFlag,
		maxCovers:          *maxCoversFlag,
		dryRun:             *dryRunFlag,
		deleteOrphans:      *deleteOrphansFlag,
		recheckDead:        *recheckDeadFlag,
		aliveTTL:           *aliveTTLFlag,
		unknownTTL:         *unknownTTLFlag,
		limit:              *limitFlag,
		entity:             *entityFlag,
		id:                 *idFlag,
		positional:         positional,
		showHelp:           showHelp,
	}, nil
}

func fetchIfConfigured(ctx context.Context, cfg config.Config, dc *discord.Client, group model.ChannelGroup) error {
	if !cfg.HasDiscord() {
		slog.Info("skipping Discord fetch (DISCORD_BOT_TOKEN not configured)", "group", group)
		return nil
	}
	return dc.FetchChannelMessages(ctx, cfg.BaseDir, group, "", "")
}

func runSharingImages(ctx context.Context, cfg config.Config, ch model.ShareChannel, inputArg, outputArg string) error {
	manifestPath, err := sharing.DownloadImages(ctx, cfg, ch, inputArg, "")
	if err != nil {
		return err
	}
	return sharing.UploadImages(ctx, cfg, ch, inputArg, outputArg, manifestPath)
}

func runCollectionCovers(ctx context.Context, cfg config.Config, inputArg, outputArg string) error {
	manifestPath, err := collections.DownloadCovers(ctx, cfg, inputArg, "")
	if err != nil {
		return err
	}
	return collections.UploadCovers(ctx, cfg, inputArg, outputArg, manifestPath)
}

func runGroupAll(ctx context.Context, cfg config.Config, group model.ChannelGroup) error {
	dc := discord.NewClient(cfg.DiscordBotToken)

	return db.WithPool(ctx, nil, cfg.DatabaseURL, func(pool *pgxpool.Pool) error {
		if err := fetchIfConfigured(ctx, cfg, dc, group); err != nil {
			return err
		}

		switch group {
		case model.GroupCollections:
			slog.Info("running collections transform")
			if err := collections.Transform(ctx, cfg, "", ""); err != nil {
				return err
			}
			slog.Info("running collections crawl")
			if err := collections.Crawl(ctx, cfg, "", "", pool); err != nil {
				return err
			}
			if cfg.R2.Configured() && !cfg.SkipCovers {
				slog.Info("running collections covers")
				if err := runCollectionCovers(ctx, cfg, "", ""); err != nil {
					return err
				}
			} else if cfg.SkipCovers {
				slog.Info("skipping collection cover download/upload (--skip-covers)")
			} else {
				slog.Info("skipping collection cover download/upload (R2 env vars not configured)")
			}
			slog.Info("running collections push")
			return collections.Push(ctx, cfg, "", pool)

		case model.GroupMissing:
			slog.Info("running missing transform")
			if err := missing.Transform(ctx, cfg, "", ""); err != nil {
				return err
			}
			slog.Info("running missing push")
			return missing.Push(ctx, cfg, "", "", pool)

		case model.GroupMisc, model.GroupOST, model.GroupUpload:
			ch := model.ShareChannel(group)
			slog.Info("running sharing transform", "channel", ch)
			if err := sharing.Transform(ctx, cfg, ch, "", ""); err != nil {
				return err
			}
			if cfg.R2.Configured() {
				slog.Info("running sharing images", "channel", ch)
				if err := runSharingImages(ctx, cfg, ch, "", ""); err != nil {
					return err
				}
			} else {
				slog.Info("skipping image download/upload (R2 env vars not configured)", "channel", ch)
			}
			slog.Info("running sharing push", "channel", ch)
			if err := sharing.Push(ctx, cfg, ch, "", pool); err != nil {
				return err
			}
			if cfg.SkipLinkCheck {
				slog.Info("skipping sharing link check (--skip-link-check)", "channel", ch)
				return nil
			}
			linkOpts := cfg.LinkCheck
			linkOpts.Force = false
			return sharing.CheckLinks(ctx, cfg, []model.ShareChannel{ch}, pool, linkOpts)

		case model.GroupChangeLog:
			slog.Info("running change-log transform")
			if err := changelog.Transform(ctx, cfg, "", ""); err != nil {
				return err
			}
			slog.Info("running change-log push")
			return changelog.Push(ctx, cfg, "", pool)
		}
		return fmt.Errorf("unknown group %q", group)
	})
}

func allGroupsForRun(includeCollections bool) []model.ChannelGroup {
	if includeCollections {
		return model.AllGroups()
	}
	shareChannels := model.ShareChannels()
	groups := make([]model.ChannelGroup, 0, len(shareChannels))
	for _, ch := range shareChannels {
		groups = append(groups, model.ChannelGroup(ch))
	}
	return groups
}

func waitForCollectionsPush(ctx context.Context, ready <-chan struct{}, group model.ChannelGroup) error {
	select {
	case <-ready:
		return nil
	default:
	}
	slog.Info("waiting for collections push", "group", group)
	select {
	case <-ready:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func runAllDAG(ctx context.Context, cfg config.Config, includeCollections bool) error {
	dc := discord.NewClient(cfg.DiscordBotToken)

	return db.WithPool(ctx, nil, cfg.DatabaseURL, func(pool *pgxpool.Pool) error {
		groups := allGroupsForRun(includeCollections)
		slog.Info("running channel pipelines concurrently", "channels", len(groups), "includeCollections", includeCollections)

		g, gctx := errgroup.WithContext(ctx)
		collectionsPushed := make(chan struct{})

		if includeCollections {
			g.Go(func() error {
				if err := fetchIfConfigured(gctx, cfg, dc, model.GroupCollections); err != nil {
					return fmt.Errorf("%s fetch: %w", model.GroupCollections, err)
				}
				if err := collections.Transform(gctx, cfg, "", ""); err != nil {
					return err
				}
				if err := collections.Crawl(gctx, cfg, "", "", pool); err != nil {
					return err
				}
				if cfg.R2.Configured() && !cfg.SkipCovers {
					if err := runCollectionCovers(gctx, cfg, "", ""); err != nil {
						return err
					}
				} else if cfg.SkipCovers {
					slog.Info("skipping collection cover download/upload (--skip-covers)")
				} else {
					slog.Info("skipping collection cover download/upload (R2 env vars not configured)")
				}
				if err := collections.Push(gctx, cfg, "", pool); err != nil {
					return err
				}
				close(collectionsPushed)
				return nil
			})

			g.Go(func() error {
				if err := fetchIfConfigured(gctx, cfg, dc, model.GroupMissing); err != nil {
					return fmt.Errorf("%s fetch: %w", model.GroupMissing, err)
				}
				if err := missing.Transform(gctx, cfg, "", ""); err != nil {
					return err
				}
				if err := waitForCollectionsPush(gctx, collectionsPushed, model.GroupMissing); err != nil {
					return err
				}
				return missing.Push(gctx, cfg, "", "", pool)
			})

			g.Go(func() error {
				if err := fetchIfConfigured(gctx, cfg, dc, model.GroupChangeLog); err != nil {
					return fmt.Errorf("%s fetch: %w", model.GroupChangeLog, err)
				}
				if err := changelog.Transform(gctx, cfg, "", ""); err != nil {
					return err
				}
				if err := waitForCollectionsPush(gctx, collectionsPushed, model.GroupChangeLog); err != nil {
					return err
				}
				return changelog.Push(gctx, cfg, "", pool)
			})
		}

		for _, ch := range model.ShareChannels() {
			g.Go(func() error {
				group := model.ChannelGroup(ch)
				if err := fetchIfConfigured(gctx, cfg, dc, group); err != nil {
					return fmt.Errorf("%s fetch: %w", group, err)
				}
				if err := sharing.Transform(gctx, cfg, ch, "", ""); err != nil {
					return err
				}
				if cfg.R2.Configured() {
					if err := runSharingImages(gctx, cfg, ch, "", ""); err != nil {
						return err
					}
				} else {
					slog.Info("skipping image download/upload (R2 env vars not configured)", "channel", ch)
				}
				return sharing.Push(gctx, cfg, ch, "", pool)
			})
		}

		if err := g.Wait(); err != nil {
			return err
		}

		if cfg.SkipLinkCheck {
			slog.Info("skipping sharing link check (--skip-link-check)")
			return nil
		}
		slog.Info("running sharing download link verification")
		linkOpts := cfg.LinkCheck
		linkOpts.Force = false
		return sharing.CheckLinks(ctx, cfg, model.ShareChannels(), pool, linkOpts)
	})
}

func commandLabel(subcommand, action string, opts cliOptions) string {
	switch subcommand {
	case "all":
		if opts.includeCollections {
			return "all --include-collections"
		}
		return "all"
	case "sync-pending":
		if opts.entity != "" && opts.entity != syncpending.EntityAll {
			return "sync-pending (" + opts.entity + ")"
		}
		return "sync-pending"
	case "check-links":
		return "check-links"
	default:
		if action != "" {
			return subcommand + " " + action
		}
		return subcommand
	}
}

func seedRowsForCommand(subcommand, action string, opts cliOptions, cfg config.Config) []string {
	switch subcommand {
	case "all":
		rows := []string{"db"}
		for _, g := range allGroupsForRun(opts.includeCollections) {
			rows = append(rows, string(g))
		}
		if !cfg.SkipLinkCheck {
			rows = append(rows, "links")
		}
		return rows
	case "check-links":
		return []string{"db", "links"}
	default:
		if action == "all" {
			rows := []string{"db", subcommand}
			switch model.ChannelGroup(subcommand) {
			case model.GroupMisc, model.GroupOST, model.GroupUpload:
				if !cfg.SkipLinkCheck {
					rows = append(rows, "links")
				}
			}
			return rows
		}
		return nil
	}
}

func withDashboard(baseDir, label string, rows []string, fn func() error) (runErr error) {
	dash, finish := tui.Start(baseDir, label, os.Stderr)
	dash.Seed(rows)
	defer func() { finish(runErr) }()
	return fn()
}

func run(ctx context.Context, args []string) error {
	opts, err := parseCLIArgs(args)
	if err != nil {
		printUsage(os.Stderr)
		return err
	}
	if opts.showHelp {
		printUsage(os.Stderr)
		return nil
	}

	cfg := config.Load(opts.baseDir)
	cfg.ForceFull = opts.forceFull
	cfg.SkipLinkCheck = opts.skipLinkCheck
	cfg.SkipNotifications = opts.skipNotifications
	cfg.SkipCovers = opts.skipCovers
	cfg.MaxCovers = opts.maxCovers
	cfg.LinkCheck.RecheckDead = opts.recheckDead
	cfg.LinkCheck.AliveTTL = opts.aliveTTL
	cfg.LinkCheck.UnknownTTL = opts.unknownTTL
	cfg.LinkCheck.Limit = opts.limit
	positional := opts.positional

	var subcommand, action, inputArg, outputArg string
	if len(positional) > 0 {
		subcommand = positional[0]
	}
	if len(positional) > 1 {
		action = positional[1]
	}
	if len(positional) > 2 {
		inputArg = positional[2]
	}
	if len(positional) > 3 {
		outputArg = positional[3]
	}

	if subcommand == "" || isHelpToken(subcommand) {
		printUsage(os.Stderr)
		if subcommand == "" {
			return errors.New("missing subcommand")
		}
		return nil
	}

	if isHelpToken(action) {
		printUsage(os.Stderr)
		return nil
	}

	label := commandLabel(subcommand, action, opts)
	seedRows := seedRowsForCommand(subcommand, action, opts, cfg)

	switch subcommand {
	case "all":
		return withDashboard(opts.baseDir, label, seedRows, func() error {
			return runAllDAG(ctx, cfg, opts.includeCollections)
		})

	case "sync-pending":
		syncOpts := syncpending.Options{
			Entity: opts.entity,
			ID:     int32(opts.id),
			Limit:  opts.limit,
		}
		if opts.id < 0 || (opts.id > 0 && opts.entity == syncpending.EntityAll) {
			return syncpending.Run(ctx, cfg, syncOpts, nil)
		}
		return withDashboard(opts.baseDir, label, seedRows, func() error {
			return syncpending.Run(ctx, cfg, syncOpts, nil)
		})

	case "check-links":
		return withDashboard(opts.baseDir, label, seedRows, func() error {
			linkOpts := cfg.LinkCheck
			linkOpts.Force = cfg.ForceFull
			return sharing.CheckLinks(ctx, cfg, model.ShareChannels(), nil, linkOpts)
		})

	case "dedupe-images":
		return withDashboard(opts.baseDir, label, []string{"db", "dedupe"}, func() error {
			_, err := dedupe.RunImages(ctx, cfg, dedupe.Options{
				DryRun:        opts.dryRun,
				DeleteOrphans: opts.deleteOrphans,
			}, nil)
			return err
		})
	}

	group := model.ChannelGroup(subcommand)
	switch group {
	case model.GroupCollections, model.GroupMissing, model.GroupMisc, model.GroupOST, model.GroupUpload, model.GroupChangeLog:
		switch action {
		case "all":
			return withDashboard(opts.baseDir, label, seedRows, func() error {
				return runGroupAll(ctx, cfg, group)
			})
		case "fetch":
			return withDashboard(opts.baseDir, label, []string{subcommand}, func() error {
				return discord.NewClient(cfg.DiscordBotToken).FetchChannelMessages(ctx, cfg.BaseDir, group, inputArg, outputArg)
			})
		}
	}

	switch group {
	case model.GroupCollections:
		switch action {
		case "transform":
			return collections.Transform(ctx, cfg, inputArg, outputArg)
		case "crawl":
			return withDashboard(opts.baseDir, label, []string{"db", subcommand}, func() error {
				return collections.Crawl(ctx, cfg, inputArg, outputArg, nil)
			})
		case "download-covers":
			return withDashboard(opts.baseDir, label, []string{subcommand}, func() error {
				_, err := collections.DownloadCovers(ctx, cfg, inputArg, outputArg)
				return err
			})
		case "upload-covers":
			return withDashboard(opts.baseDir, label, []string{subcommand}, func() error {
				return collections.UploadCovers(ctx, cfg, inputArg, outputArg, "")
			})
		case "covers":
			return withDashboard(opts.baseDir, label, []string{subcommand}, func() error {
				return runCollectionCovers(ctx, cfg, inputArg, outputArg)
			})
		case "push":
			return withDashboard(opts.baseDir, label, []string{"db", subcommand}, func() error {
				return collections.Push(ctx, cfg, inputArg, nil)
			})
		}
	case model.GroupMissing:
		switch action {
		case "transform":
			return missing.Transform(ctx, cfg, inputArg, outputArg)
		case "push":
			return withDashboard(opts.baseDir, label, []string{"db", subcommand}, func() error {
				return missing.Push(ctx, cfg, inputArg, outputArg, nil)
			})
		}
	case model.GroupMisc, model.GroupOST, model.GroupUpload:
		ch := model.ShareChannel(group)
		switch action {
		case "transform":
			return sharing.Transform(ctx, cfg, ch, inputArg, outputArg)
		case "download-images":
			return withDashboard(opts.baseDir, label, []string{subcommand}, func() error {
				_, err := sharing.DownloadImages(ctx, cfg, ch, inputArg, outputArg)
				return err
			})
		case "upload-images":
			return withDashboard(opts.baseDir, label, []string{subcommand}, func() error {
				return sharing.UploadImages(ctx, cfg, ch, inputArg, outputArg, "")
			})
		case "images":
			return withDashboard(opts.baseDir, label, []string{subcommand}, func() error {
				return runSharingImages(ctx, cfg, ch, inputArg, outputArg)
			})
		case "push":
			return withDashboard(opts.baseDir, label, []string{"db", subcommand}, func() error {
				return sharing.Push(ctx, cfg, ch, inputArg, nil)
			})
		case "check-links":
			return withDashboard(opts.baseDir, label, []string{"db", "links"}, func() error {
				linkOpts := cfg.LinkCheck
				linkOpts.Force = cfg.ForceFull
				return sharing.CheckLinks(ctx, cfg, []model.ShareChannel{ch}, nil, linkOpts)
			})
		}
	case model.GroupChangeLog:
		switch action {
		case "transform":
			return changelog.Transform(ctx, cfg, inputArg, outputArg)
		case "push":
			return withDashboard(opts.baseDir, label, []string{"db", subcommand}, func() error {
				return changelog.Push(ctx, cfg, inputArg, nil)
			})
		}
	}

	printUsage(os.Stderr)
	return fmt.Errorf("unknown command: %s %s", subcommand, action)
}

func main() {
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stderr, nil)))
	start := time.Now()

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	if err := run(ctx, os.Args[1:]); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}

	slog.Info("command completed", "duration", time.Since(start).Round(time.Millisecond))
}
