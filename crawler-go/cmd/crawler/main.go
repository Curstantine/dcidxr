package main

import (
	"context"
	"fmt"
	"log"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/Curstantine/dcidxr/crawler-go/internal/config"
	"github.com/Curstantine/dcidxr/crawler-go/internal/db"
	"github.com/Curstantine/dcidxr/crawler-go/internal/discord"
	"github.com/Curstantine/dcidxr/crawler-go/internal/model"
	"github.com/Curstantine/dcidxr/crawler-go/internal/pipeline/changelog"
	"github.com/Curstantine/dcidxr/crawler-go/internal/pipeline/collections"
	"github.com/Curstantine/dcidxr/crawler-go/internal/pipeline/missing"
	"github.com/Curstantine/dcidxr/crawler-go/internal/pipeline/sharing"
	"github.com/Curstantine/dcidxr/crawler-go/internal/r2"
	"github.com/Curstantine/dcidxr/crawler-go/internal/util"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/sync/errgroup"
)

func isHelpFlag(s string) bool {
	return s == "help" || s == "--help" || s == "-h"
}

func printUsage() {
	fmt.Fprintln(os.Stderr, `Usage:
  crawler [--dir <path>] all
  crawler [--dir <path>] collections all
  crawler [--dir <path>] collections fetch [outputPath] [channelId]
  crawler [--dir <path>] collections transform [inputPath] [outputPath]
  crawler [--dir <path>] collections crawl [inputPath] [outputPath]
  crawler [--dir <path>] collections push [inputPath]
  crawler [--dir <path>] missing all
  crawler [--dir <path>] missing fetch [outputPath] [channelId]
  crawler [--dir <path>] missing transform [inputPath] [outputPath]
  crawler [--dir <path>] missing push [inputPath]
  crawler [--dir <path>] <misc|ost|upload> all
  crawler [--dir <path>] <misc|ost|upload> fetch [outputPath] [channelId]
  crawler [--dir <path>] <misc|ost|upload> transform [inputPath] [outputPath]
  crawler [--dir <path>] <misc|ost|upload> download-images [inputPath] [manifestPath]
  crawler [--dir <path>] <misc|ost|upload> upload-images [inputPath] [outputPath]
  crawler [--dir <path>] <misc|ost|upload> images [inputPath] [outputPath]
  crawler [--dir <path>] <misc|ost|upload> push [inputPath]
  crawler [--dir <path>] change-log all
  crawler [--dir <path>] change-log fetch [outputPath] [channelId]
  crawler [--dir <path>] change-log transform [inputPath] [outputPath]
  crawler [--dir <path>] change-log push [inputPath]`)
}

func runGroupAll(ctx context.Context, baseDir string, group model.ChannelGroup) error {
	discordConfigured := discord.HasBotToken()
	r2Configured := r2.HasConfig()
	dc := discord.NewClient()

	return db.WithPool(ctx, nil, func(pool *pgxpool.Pool) error {
		if discordConfigured {
			log.Printf("\n=== [%s] %s fetch ===", group, group)
			if err := dc.FetchChannelMessages(ctx, baseDir, group, "", ""); err != nil {
				return err
			}
		} else {
			log.Printf("[%s] Skipping %s Discord fetch (DISCORD_BOT_TOKEN not configured).", group, group)
		}

		switch group {
		case model.GroupCollections:
			log.Printf("\n=== [collections] collections transform ===")
			if err := collections.Transform(ctx, baseDir, "", ""); err != nil {
				return err
			}
			log.Printf("\n=== [collections] collections crawl ===")
			if err := collections.Crawl(ctx, baseDir, "", ""); err != nil {
				return err
			}
			log.Printf("\n=== [collections] collections push ===")
			return collections.Push(ctx, baseDir, "", pool)

		case model.GroupMissing:
			log.Printf("\n=== [missing] missing transform ===")
			if err := missing.Transform(ctx, baseDir, "", ""); err != nil {
				return err
			}
			log.Printf("\n=== [missing] missing push ===")
			return missing.Push(ctx, baseDir, "", "", pool)

		case model.GroupMisc, model.GroupOST, model.GroupUpload:
			ch := model.ShareChannel(group)
			log.Printf("\n=== [%s] %s transform ===", group, group)
			if err := sharing.Transform(ctx, baseDir, ch, "", ""); err != nil {
				return err
			}
			if r2Configured {
				log.Printf("\n=== [%s] %s download-images ===", group, group)
				manifestPath, err := sharing.DownloadImages(ctx, baseDir, ch, "", "")
				if err != nil {
					return err
				}
				log.Printf("\n=== [%s] %s upload-images ===", group, group)
				if err := sharing.UploadImages(ctx, baseDir, ch, "", "", manifestPath); err != nil {
					return err
				}
			} else {
				log.Printf("[%s] Skipping %s image download/upload (R2 env vars not configured).", group, group)
			}
			log.Printf("\n=== [%s] %s push ===", group, group)
			return sharing.Push(ctx, baseDir, ch, "", pool)

		case model.GroupChangeLog:
			log.Printf("\n=== [change-log] change-log transform ===")
			if err := changelog.Transform(ctx, baseDir, "", ""); err != nil {
				return err
			}
			log.Printf("\n=== [change-log] change-log push ===")
			return changelog.Push(ctx, baseDir, "", pool)
		}
		return fmt.Errorf("unknown group %q", group)
	})
}

func runAllDAG(ctx context.Context, baseDir string) error {
	discordConfigured := discord.HasBotToken()
	r2Configured := r2.HasConfig()
	dc := discord.NewClient()

	return db.WithPool(ctx, nil, func(pool *pgxpool.Pool) error {
		// Phase 1: Concurrent Fetch + Transform across all 6 channels.
		log.Println("=== [all] Phase 1: Fetch & Transform (6 channels concurrently) ===")
		g1, ctx1 := errgroup.WithContext(ctx)
		for _, grp := range model.AllGroups {
			group := grp
			g1.Go(func() error {
				if discordConfigured {
					if err := dc.FetchChannelMessages(ctx1, baseDir, group, "", ""); err != nil {
						return fmt.Errorf("%s fetch: %w", group, err)
					}
				} else {
					log.Printf("[all] Skipping %s Discord fetch (DISCORD_BOT_TOKEN not configured).", group)
				}

				switch group {
				case model.GroupCollections:
					return collections.Transform(ctx1, baseDir, "", "")
				case model.GroupMissing:
					return missing.Transform(ctx1, baseDir, "", "")
				case model.GroupMisc, model.GroupOST, model.GroupUpload:
					return sharing.Transform(ctx1, baseDir, model.ShareChannel(group), "", "")
				case model.GroupChangeLog:
					return changelog.Transform(ctx1, baseDir, "", "")
				}
				return nil
			})
		}
		if err := g1.Wait(); err != nil {
			return err
		}

		// Phase 2: Concurrent MEGA crawl + sharing image download/upload pipelines.
		log.Println("\n=== [all] Phase 2: MEGA Crawl & Sharing Image Pipelines ===")
		g2, ctx2 := errgroup.WithContext(ctx)
		g2.Go(func() error {
			return collections.Crawl(ctx2, baseDir, "", "")
		})
		for _, ch := range []model.ShareChannel{model.ShareMisc, model.ShareOST, model.ShareUpload} {
			channel := ch
			g2.Go(func() error {
				if !r2Configured {
					log.Printf("[all] Skipping %s image download/upload (R2 env vars not configured).", channel)
					return nil
				}
				manifestPath, err := sharing.DownloadImages(ctx2, baseDir, channel, "", "")
				if err != nil {
					return err
				}
				return sharing.UploadImages(ctx2, baseDir, channel, "", "", manifestPath)
			})
		}
		if err := g2.Wait(); err != nil {
			return err
		}

		// Phase 3: Push collections first (so circle_id lookup is fresh), then all downstream tables concurrently.
		log.Println("\n=== [all] Phase 3: Database Sync ===")
		if err := collections.Push(ctx, baseDir, "", pool); err != nil {
			return err
		}

		g3, ctx3 := errgroup.WithContext(ctx)
		g3.Go(func() error { return missing.Push(ctx3, baseDir, "", "", pool) })
		g3.Go(func() error { return sharing.Push(ctx3, baseDir, model.ShareMisc, "", pool) })
		g3.Go(func() error { return sharing.Push(ctx3, baseDir, model.ShareOST, "", pool) })
		g3.Go(func() error { return sharing.Push(ctx3, baseDir, model.ShareUpload, "", pool) })
		g3.Go(func() error { return changelog.Push(ctx3, baseDir, "", pool) })
		return g3.Wait()
	})
}

func run(ctx context.Context, args []string) error {
	baseDir := "."
	var filtered []string
	for i := 0; i < len(args); i++ {
		if args[i] == "--" {
			continue
		}
		if args[i] == "--dir" && i+1 < len(args) {
			baseDir = args[i+1]
			i++
			continue
		}
		filtered = append(filtered, args[i])
	}

	config.LoadEnv(baseDir)

	var subcommand, action, inputArg, outputArg string
	if len(filtered) > 0 {
		subcommand = filtered[0]
	}
	if len(filtered) > 1 {
		action = filtered[1]
	}
	if len(filtered) > 2 {
		inputArg = filtered[2]
	}
	if len(filtered) > 3 {
		outputArg = filtered[3]
	}

	if subcommand == "" || isHelpFlag(subcommand) {
		printUsage()
		if subcommand == "" {
			return fmt.Errorf("missing subcommand")
		}
		return nil
	}

	if subcommand == "all" {
		if isHelpFlag(action) {
			printUsage()
			return nil
		}
		return runAllDAG(ctx, baseDir)
	}

	if isHelpFlag(action) {
		printUsage()
		return nil
	}

	group := model.ChannelGroup(subcommand)
	switch group {
	case model.GroupCollections:
		switch action {
		case "all":
			return runGroupAll(ctx, baseDir, group)
		case "fetch":
			return discord.NewClient().FetchChannelMessages(ctx, baseDir, group, inputArg, outputArg)
		case "transform":
			return collections.Transform(ctx, baseDir, inputArg, outputArg)
		case "crawl":
			return collections.Crawl(ctx, baseDir, inputArg, outputArg)
		case "push":
			return collections.Push(ctx, baseDir, inputArg, nil)
		}
	case model.GroupMissing:
		switch action {
		case "all":
			return runGroupAll(ctx, baseDir, group)
		case "fetch":
			return discord.NewClient().FetchChannelMessages(ctx, baseDir, group, inputArg, outputArg)
		case "transform":
			return missing.Transform(ctx, baseDir, inputArg, outputArg)
		case "push":
			return missing.Push(ctx, baseDir, inputArg, outputArg, nil)
		}
	case model.GroupMisc, model.GroupOST, model.GroupUpload:
		ch := model.ShareChannel(group)
		switch action {
		case "all":
			return runGroupAll(ctx, baseDir, group)
		case "fetch":
			return discord.NewClient().FetchChannelMessages(ctx, baseDir, group, inputArg, outputArg)
		case "transform":
			return sharing.Transform(ctx, baseDir, ch, inputArg, outputArg)
		case "download-images":
			_, err := sharing.DownloadImages(ctx, baseDir, ch, inputArg, outputArg)
			return err
		case "upload-images":
			return sharing.UploadImages(ctx, baseDir, ch, inputArg, outputArg, "")
		case "images":
			manifestPath, err := sharing.DownloadImages(ctx, baseDir, ch, inputArg, "")
			if err != nil {
				return err
			}
			return sharing.UploadImages(ctx, baseDir, ch, inputArg, outputArg, manifestPath)
		case "push":
			return sharing.Push(ctx, baseDir, ch, inputArg, nil)
		}
	case model.GroupChangeLog:
		switch action {
		case "all":
			return runGroupAll(ctx, baseDir, group)
		case "fetch":
			return discord.NewClient().FetchChannelMessages(ctx, baseDir, group, inputArg, outputArg)
		case "transform":
			return changelog.Transform(ctx, baseDir, inputArg, outputArg)
		case "push":
			return changelog.Push(ctx, baseDir, inputArg, nil)
		}
	}

	printUsage()
	return fmt.Errorf("unknown command: %s %s", subcommand, action)
}

func main() {
	log.SetFlags(0)
	start := time.Now()

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	if err := run(ctx, os.Args[1:]); err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}

	log.Printf("Command completed in %s", util.FormatDuration(time.Since(start)))
}
