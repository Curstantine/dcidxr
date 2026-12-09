# Crawler (Go)

High-concurrency, zero-CGO Go port of the Doujin Cafe Indexer (`crawler`) CLI pipeline.

## Prerequisites

- Go `1.24+` (or `nix develop` via [`../flake.nix`](../flake.nix))
- PostgreSQL database (for `push` commands)
- Cloudflare R2 bucket (optional, for sharing channel cover images)

## Building

```bash
go build -o bin/crawler ./cmd/crawler
```

## Usage

```bash
./bin/crawler [--dir <path>] <group> <action> [arg1] [arg2]
./bin/crawler [--dir <path>] all
```

Pass `--dir ../crawler` to run directly against the Node crawler's `.env.local` and `dist/` directory during side-by-side verification.

## Environment Variables

Supports all environment variables from `crawler/.env.example`, plus Go concurrency overrides:

- `MEGA_CONCURRENCY` (default: `32`)
- `IMAGE_DOWNLOAD_CONCURRENCY` (default: `16`)
- `IMAGE_UPLOAD_CONCURRENCY` (default: `32`)
- `DB_POOL_MAX` (default: `16`)
- `DB_SYNC_CONCURRENCY` (default: `8`)
