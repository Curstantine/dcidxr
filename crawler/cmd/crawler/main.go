package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"math"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/Curstantine/dcidxr/crawler/internal/config"
	"github.com/Curstantine/dcidxr/crawler/internal/db"
	"github.com/Curstantine/dcidxr/crawler/internal/discord"
	"github.com/Curstantine/dcidxr/crawler/internal/model"
	"github.com/Curstantine/dcidxr/crawler/internal/pipeline/changelog"
	"github.com/Curstantine/dcidxr/crawler/internal/pipeline/collections"
	"github.com/Curstantine/dcidxr/crawler/internal/pipeline/missing"
	"github.com/Curstantine/dcidxr/crawler/internal/pipeline/sharing"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/sync/errgroup"
)

func isHelpToken(s string) bool {
	return s == "help" || s == "--help" || s == "-h"
}

func formatDuration(d time.Duration) string {
	ms := float64(d.Nanoseconds()) / 1e6
	units := []struct {
		name string
		ms   float64
	}{
		{"hr", 3_600_000},
		{"min", 60_000},
		{"s", 1_000},
		{"ms", 1},
	}
	for _, u := range units {
		if ms >= u.ms {
			val := ms / u.ms
			if val == math.Trunc(val) {
				return fmt.Sprintf("%d %s", int64(val), u.name)
			}
			return fmt.Sprintf("%.1f %s", val, u.name)
		}
	}
	return fmt.Sprintf("%.2f ms", ms)
}

func printUsage(w io.Writer) {
	fmt.Fprintln(w, `Usage:
  crawler [--dir <path>] [--force-full] all
  crawler [--dir <path>] [--force-full] collections all
  crawler [--dir <path>] collections fetch [outputPath] [channelId]
  crawler [--dir <path>] collections transform [inputPath] [outputPath]
  crawler [--dir <path>] [--force-full] collections crawl [inputPath] [outputPath]
  crawler [--dir <path>] [--force-full] collections push [inputPath]
  crawler [--dir <path>] [--force-full] missing all
  crawler [--dir <path>] missing fetch [outputPath] [channelId]
  crawler [--dir <path>] missing transform [inputPath] [outputPath]
  crawler [--dir <path>] [--force-full] missing push [inputPath]
  crawler [--dir <path>] [--force-full] <misc|ost|upload> all
  crawler [--dir <path>] <misc|ost|upload> fetch [outputPath] [channelId]
  crawler [--dir <path>] <misc|ost|upload> transform [inputPath] [outputPath]
  crawler [--dir <path>] <misc|ost|upload> download-images [inputPath] [manifestPath]
  crawler [--dir <path>] <misc|ost|upload> upload-images [inputPath] [outputPath]
  crawler [--dir <path>] <misc|ost|upload> images [inputPath] [outputPath]
  crawler [--dir <path>] [--force-full] <misc|ost|upload> push [inputPath]
  crawler [--dir <path>] [--force-full] change-log all
  crawler [--dir <path>] change-log fetch [outputPath] [channelId]
  crawler [--dir <path>] change-log transform [inputPath] [outputPath]
  crawler [--dir <path>] [--force-full] change-log push [inputPath]`)
}

type cliOptions struct {
	baseDir    string
	forceFull  bool
	positional []string
	showHelp   bool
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
	forceFullFlag := fs.Bool("force-full", false, "ignore modified_at timestamps and perform a full sync")

	var positional []string
	rem := cleaned
	for len(rem) > 0 {
		if err := fs.Parse(rem); err != nil {
			if errors.Is(err, flag.ErrHelp) {
				return cliOptions{
					baseDir:   *dirFlag,
					forceFull: *forceFullFlag,
					showHelp:  true,
				}, nil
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
		baseDir:    *dirFlag,
		forceFull:  *forceFullFlag,
		positional: positional,
	}, nil
}

func runGroupAll(ctx context.Context, cfg config.Config, group model.ChannelGroup) error {
	dc := discord.NewClient(cfg.DiscordBotToken)

	return db.WithPool(ctx, nil, cfg.DatabaseURL, func(pool *pgxpool.Pool) error {
		if cfg.HasDiscord() {
			slog.Info("running fetch", "group", group)
			if err := dc.FetchChannelMessages(ctx, cfg.BaseDir, group, "", ""); err != nil {
				return err
			}
		} else {
			slog.Info("skipping Discord fetch (DISCORD_BOT_TOKEN not configured)", "group", group)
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
				slog.Info("running sharing download-images", "channel", ch)
				manifestPath, err := sharing.DownloadImages(ctx, cfg, ch, "", "")
				if err != nil {
					return err
				}
				slog.Info("running sharing upload-images", "channel", ch)
				if err := sharing.UploadImages(ctx, cfg, ch, "", "", manifestPath); err != nil {
					return err
				}
			} else {
				slog.Info("skipping image download/upload (R2 env vars not configured)", "channel", ch)
			}
			slog.Info("running sharing push", "channel", ch)
			return sharing.Push(ctx, cfg, ch, "", pool)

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

func runAllDAG(ctx context.Context, cfg config.Config) error {
	dc := discord.NewClient(cfg.DiscordBotToken)

	return db.WithPool(ctx, nil, cfg.DatabaseURL, func(pool *pgxpool.Pool) error {
		// Phase 1: Concurrent Fetch + Transform across all 6 channels.
		slog.Info("phase 1: fetch and transform (6 channels concurrently)")
		g1, ctx1 := errgroup.WithContext(ctx)
		for _, group := range model.AllGroups() {
			g1.Go(func() error {
				if cfg.HasDiscord() {
					if err := dc.FetchChannelMessages(ctx1, cfg.BaseDir, group, "", ""); err != nil {
						return fmt.Errorf("%s fetch: %w", group, err)
					}
				} else {
					slog.Info("skipping Discord fetch (DISCORD_BOT_TOKEN not configured)", "group", group)
				}

				switch group {
				case model.GroupCollections:
					return collections.Transform(ctx1, cfg, "", "")
				case model.GroupMissing:
					return missing.Transform(ctx1, cfg, "", "")
				case model.GroupMisc, model.GroupOST, model.GroupUpload:
					return sharing.Transform(ctx1, cfg, model.ShareChannel(group), "", "")
				case model.GroupChangeLog:
					return changelog.Transform(ctx1, cfg, "", "")
				}
				return nil
			})
		}
		if err := g1.Wait(); err != nil {
			return err
		}

		// Phase 2: Concurrent MEGA crawl + sharing image download/upload pipelines.
		slog.Info("phase 2: MEGA crawl and sharing image pipelines")
		g2, ctx2 := errgroup.WithContext(ctx)
		g2.Go(func() error {
			return collections.Crawl(ctx2, cfg, "", "", pool)
		})
		for _, channel := range model.ShareChannels() {
			g2.Go(func() error {
				if !cfg.R2.Configured() {
					slog.Info("skipping image download/upload (R2 env vars not configured)", "channel", channel)
					return nil
				}
				manifestPath, err := sharing.DownloadImages(ctx2, cfg, channel, "", "")
				if err != nil {
					return err
				}
				return sharing.UploadImages(ctx2, cfg, channel, "", "", manifestPath)
			})
		}
		if err := g2.Wait(); err != nil {
			return err
		}

		// Phase 3: Push collections first (so circle_id lookup is fresh), then all downstream tables concurrently.
		slog.Info("phase 3: database sync")
		if err := collections.Push(ctx, cfg, "", pool); err != nil {
			return err
		}

		g3, ctx3 := errgroup.WithContext(ctx)
		g3.Go(func() error { return missing.Push(ctx3, cfg, "", "", pool) })
		for _, ch := range model.ShareChannels() {
			g3.Go(func() error { return sharing.Push(ctx3, cfg, ch, "", pool) })
		}
		g3.Go(func() error { return changelog.Push(ctx3, cfg, "", pool) })
		return g3.Wait()
	})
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

	if subcommand == "all" {
		if isHelpToken(action) {
			printUsage(os.Stderr)
			return nil
		}
		return runAllDAG(ctx, cfg)
	}

	if isHelpToken(action) {
		printUsage(os.Stderr)
		return nil
	}

	group := model.ChannelGroup(subcommand)
	switch group {
	case model.GroupCollections:
		switch action {
		case "all":
			return runGroupAll(ctx, cfg, group)
		case "fetch":
			return discord.NewClient(cfg.DiscordBotToken).FetchChannelMessages(ctx, cfg.BaseDir, group, inputArg, outputArg)
		case "transform":
			return collections.Transform(ctx, cfg, inputArg, outputArg)
		case "crawl":
			return collections.Crawl(ctx, cfg, inputArg, outputArg, nil)
		case "push":
			return collections.Push(ctx, cfg, inputArg, nil)
		}
	case model.GroupMissing:
		switch action {
		case "all":
			return runGroupAll(ctx, cfg, group)
		case "fetch":
			return discord.NewClient(cfg.DiscordBotToken).FetchChannelMessages(ctx, cfg.BaseDir, group, inputArg, outputArg)
		case "transform":
			return missing.Transform(ctx, cfg, inputArg, outputArg)
		case "push":
			return missing.Push(ctx, cfg, inputArg, outputArg, nil)
		}
	case model.GroupMisc, model.GroupOST, model.GroupUpload:
		ch := model.ShareChannel(group)
		switch action {
		case "all":
			return runGroupAll(ctx, cfg, group)
		case "fetch":
			return discord.NewClient(cfg.DiscordBotToken).FetchChannelMessages(ctx, cfg.BaseDir, group, inputArg, outputArg)
		case "transform":
			return sharing.Transform(ctx, cfg, ch, inputArg, outputArg)
		case "download-images":
			_, err := sharing.DownloadImages(ctx, cfg, ch, inputArg, outputArg)
			return err
		case "upload-images":
			return sharing.UploadImages(ctx, cfg, ch, inputArg, outputArg, "")
		case "images":
			manifestPath, err := sharing.DownloadImages(ctx, cfg, ch, inputArg, "")
			if err != nil {
				return err
			}
			return sharing.UploadImages(ctx, cfg, ch, inputArg, outputArg, manifestPath)
		case "push":
			return sharing.Push(ctx, cfg, ch, inputArg, nil)
		}
	case model.GroupChangeLog:
		switch action {
		case "all":
			return runGroupAll(ctx, cfg, group)
		case "fetch":
			return discord.NewClient(cfg.DiscordBotToken).FetchChannelMessages(ctx, cfg.BaseDir, group, inputArg, outputArg)
		case "transform":
			return changelog.Transform(ctx, cfg, inputArg, outputArg)
		case "push":
			return changelog.Push(ctx, cfg, inputArg, nil)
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

	slog.Info("command completed", "duration", formatDuration(time.Since(start)))
}
