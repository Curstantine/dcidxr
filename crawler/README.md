# Crawler

High-concurrency, zero-CGO Go CLI pipeline for fetching Discord channel messages, transforming exports, crawling MEGA metadata, optimizing/uploading sharing images to Cloudflare R2, and pushing Doujin Cafe data into PostgreSQL.

## What It Does

- **collections** - Main circle discographies (`fetch` Discord → `transform` → `crawl` MEGA release metadata → `push`)
- **missing** - Missing discographies and releases (`fetch` Discord → `transform` → `push`)
- **misc**, **ost**, **upload** - Shared release channels (`fetch` Discord → `transform` → `download-images` → `upload-images` → `push` → `check-links`)
- **change-log** - Changelog entries (`fetch` Discord → `transform` → `push`)

## Prerequisites

- Go `1.26+` (or `nix develop` via [`../flake.nix`](../flake.nix))
- PostgreSQL database (for `push` commands)
- Cloudflare R2 bucket (optional, for sharing channel cover images)

## Building & Testing

```bash
go build -o bin/crawler ./cmd/crawler
go vet ./...
go test ./...
```

## Usage

```bash
# Run the concurrent DAG across sharing channels (misc, ost, upload)
./bin/crawler all

# Include collections and its related channels (collections, missing, change-log)
./bin/crawler all --include-collections

# Process all pending_sync entries (collections MEGA crawl, IPADIC search vectors, circle linking, sharing link checks)
./bin/crawler sync-pending [--entity <all|collections|missing|change-log|sharing|misc|ost|upload|requests>] [--id <id>] [--limit <n>]

# Run a single channel group end-to-end
./bin/crawler collections all

# Run individual stages
./bin/crawler collections fetch [outputPath] [channelId]
./bin/crawler collections transform [inputPath] [outputPath]
./bin/crawler collections crawl [inputPath] [outputPath]
./bin/crawler collections push [inputPath]

./bin/crawler <misc|ost|upload> download-images [inputPath] [manifestPath]
./bin/crawler <misc|ost|upload> upload-images [inputPath] [outputPath]
./bin/crawler <misc|ost|upload> images [inputPath] [outputPath]
./bin/crawler check-links
./bin/crawler <misc|ost|upload> check-links
```

Pass `--dir <path>` to override the working directory for `.env.local` and `dist/`.
Pass `--include-collections` to include `collections`, `missing`, and `change-log` in `crawler all` runs (excluded by default).
Pass `--force-full` to ignore `modified_at` timestamps and perform a full crawl/push sync (and force re-check on explicit `check-links`).
Pass `--skip-notifications` to skip creating and dispatching collection release notifications during a run.
Link checking supports `--skip-link-check`, `--recheck-dead`, `--alive-ttl <dur>`, `--unknown-ttl <dur>`, and `--limit <n>`.

## Environment Variables

Copy [`.env.example`](./.env.example) to `.env.local` (or `.env`) in `crawler/`:

- `DATABASE_URL` - PostgreSQL connection string used by `push` commands (via `pgx/v5`)
- `DISCORD_BOT_TOKEN` - Discord bot token used by `fetch` commands (and by `all` / `<group> all` when configured)
- `R2_ACCOUNT_ID` - Cloudflare account ID for R2
- `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` / `R2_BUCKET_NAME` - Cloudflare R2 S3 credentials and bucket
- `WEB_BASE_URL` / `NOTIFICATION_DISPATCH_SECRET` - Optional web Worker base URL and shared Bearer secret for triggering Web Push fan-out after new collection releases are indexed

## Project Structure

```text
cmd/crawler/main.go         # CLI router and 3-phase concurrent DAG runner
internal/
├── config/                 # .env.local/.env loading, typed Config, and path resolution
├── db/                     # pgxpool, Neon wakeup, weighted tsvector helpers
├── discord/                # HTTP/2 Discord fetcher, shared rate limiter, mention/URL helpers
├── imaging/                # Pure-Go WebP / animated WebP optimizer
├── jsonfile/               # Atomic JSON and byte file I/O
├── linkcheck/              # Host-aware download link verification, rate limiters & circuit breakers
├── mega/                   # Native public MEGA folder/file metadata client
├── model/                  # JSON & domain structs
├── pipeline/               # collections, missing, sharing, and change-log pipelines + tests
├── r2/                     # Cloudflare R2 S3 client
├── romaji/                 # Goroutine-safe Kagome IPADIC + Hepburn romaji converter
├── tui/                    # Interactive terminal progress dashboard and log interceptor
└── work/                   # Bounded worker pools, retries, sleep, line & slice helpers
```
