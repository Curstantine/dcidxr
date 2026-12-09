# Crawler

High-concurrency, zero-CGO Go CLI pipeline for fetching Discord channel messages, transforming exports, crawling MEGA metadata, optimizing/uploading sharing images to Cloudflare R2, and pushing Doujin Cafe data into PostgreSQL.

## What It Does

- **collections** - Main circle discographies (`fetch` Discord → `transform` → `crawl` MEGA release metadata → `push`)
- **missing** - Missing discographies and releases (`fetch` Discord → `transform` → `push`)
- **misc**, **ost**, **upload** - Shared release channels (`fetch` Discord → `transform` → `download-images` → `upload-images` → `push`)
- **change-log** - Changelog entries (`fetch` Discord → `transform` → `push`)

## Prerequisites

- Go `1.24+` (or `nix develop` via [`../flake.nix`](../flake.nix))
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
# Run the full 3-phase concurrent DAG across all channels
./bin/crawler all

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
```

Pass `--dir <path>` to override the working directory for `.env.local` and `dist/`.

## Environment Variables

Copy [`.env.example`](./.env.example) to `.env.local` (or `.env`) in `crawler/`:

- `DATABASE_URL` - PostgreSQL connection string used by `push` commands (via `pgx/v5`)
- `DISCORD_BOT_TOKEN` - Discord bot token used by `fetch` commands (and by `all` / `<group> all` when configured)
- `DISCORD_GUILD_ID` / `DISCORD_CHANNEL_*` - Optional Discord guild and channel ID overrides
- `R2_ACCOUNT_ID` (or `R2_ENDPOINT`) - Cloudflare account ID or explicit S3 endpoint URL for R2
- `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` / `R2_BUCKET_NAME` - Cloudflare R2 S3 credentials and bucket
- Concurrency overrides:
  - `MEGA_CONCURRENCY` (default: `32`)
  - `IMAGE_DOWNLOAD_CONCURRENCY` (default: `16`)
  - `IMAGE_UPLOAD_CONCURRENCY` (default: `32`)
  - `DB_POOL_MAX` (default: `16`)
  - `DB_SYNC_CONCURRENCY` (default: `8`)

## Project Structure

```text
cmd/crawler/main.go         # CLI router and 3-phase concurrent DAG runner
internal/
├── config/                 # .env.local/.env loading and path resolution
├── db/                     # pgxpool, Neon wakeup, weighted tsvector helpers
├── discord/                # HTTP/2 Discord fetcher, shared rate limiter, mention/URL helpers
├── imaging/                # Pure-Go WebP / animated WebP optimizer
├── mega/                   # Native public MEGA folder/file metadata client
├── model/                  # JSON & domain structs
├── pipeline/               # collections, missing, sharing, and change-log pipelines + parity tests
├── r2/                     # Cloudflare R2 S3 client
├── romaji/                 # Goroutine-safe Kagome IPADIC + Hepburn romaji converter
└── util/                   # Atomic file I/O, retries, bounded worker pool, string helpers
```
