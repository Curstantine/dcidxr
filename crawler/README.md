# Crawler

CLI data pipeline for fetching Discord channel messages, transforming exports, crawling MEGA metadata, and pushing Doujin Cafe data into PostgreSQL.

## What It Does

The crawler supports multiple channel groups:

- **collections** - Main circle discographies (`fetch` Discord → `transform` → `crawl` MEGA release metadata → `push`)
- **missing** - Missing discographies and releases (`fetch` Discord → `transform` → `push`)
- **misc**, **ost**, **upload** - Shared release channels (`fetch` Discord → `transform` → `download-images` → `upload-images` → `push`)
- **change-log** - Changelog entries (`fetch` Discord → `transform` → `push`)

## Prerequisites

- Node.js (see [`.node-version`](../.node-version))
- pnpm `12.26.0+`
- PostgreSQL database (for `push` commands)

## Environment Variables

Copy [`.env.example`](./.env.example) to `.env.local` (or `.env`) in the `crawler` directory (loaded via `dotenv` in `src/utils/prelude.ts`):

```env
DATABASE_URL=postgresql://user:password@localhost:5432/dcidxr

# Discord Bot (required for fetch commands, and for `all` to include Discord fetching)
DISCORD_BOT_TOKEN=your-discord-bot-token
# Optional Discord ID overrides:
# DISCORD_GUILD_ID=505438028441845795
# DISCORD_CHANNEL_COLLECTIONS=701432222187782174
# DISCORD_CHANNEL_MISSING=790914061066829824
# DISCORD_CHANNEL_MISC=541811241824288779
# DISCORD_CHANNEL_OST=542287396943822851
# DISCORD_CHANNEL_UPLOAD=509386004944388097
# DISCORD_CHANNEL_CHANGE_LOG=778269331363856424

# Cloudflare R2 (required for upload-images / images, and for `all` to include image steps)
R2_ACCOUNT_ID=your-cloudflare-account-id
R2_ACCESS_KEY_ID=your-r2-access-key-id
R2_SECRET_ACCESS_KEY=your-r2-secret-access-key
R2_BUCKET_NAME=your-r2-bucket-name
# Optional overrides:
# R2_ENDPOINT=https://<account-id>.eu.r2.cloudflarestorage.com
# IMAGE_DOWNLOAD_CONCURRENCY=8
# IMAGE_UPLOAD_CONCURRENCY=16
```

### Variables

- `DATABASE_URL` - PostgreSQL connection string used by `push` commands (via `@neondatabase/serverless`)
- `DISCORD_BOT_TOKEN` - Discord bot token used by `fetch` commands (and by `all` / `<group> all` when configured)
- `DISCORD_GUILD_ID` / `DISCORD_CHANNEL_*` - Optional Discord guild and channel ID overrides
- `R2_ACCOUNT_ID` (or `R2_ENDPOINT`) - Cloudflare account ID or explicit S3 endpoint URL for R2 (required for `upload-images` / `images`; `download-images` itself does not require R2 credentials)
- `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` - Cloudflare R2 S3 API credentials
- `R2_BUCKET_NAME` - Target Cloudflare R2 bucket name
- `IMAGE_DOWNLOAD_CONCURRENCY` / `IMAGE_UPLOAD_CONCURRENCY` - Optional concurrency overrides (defaults: `8` / `16`)

## Getting Started

1. Install dependencies (from workspace root):

```bash
pnpm install
```

2. Run the collections pipeline stages manually in order:

```bash
# Fetch collections messages from Discord
pnpm --filter crawler fetch:collections

# Transform raw collections messages
pnpm --filter crawler transform:collections

# Crawl release metadata from MEGA
pnpm --filter crawler crawl:collections

# Push to database
pnpm --filter crawler push:collections
```

## Available Commands

### Package Scripts

- `pnpm all` - Run the full pipeline across all channels (includes Discord `fetch` when `DISCORD_BOT_TOKEN` is set, and sharing image download/upload when R2 env vars are configured)
- `pnpm fetch:collections [outputPath] [channelId]` - Run `collections fetch`
- `pnpm transform:collections [inputPath] [outputPath]` - Run `collections transform`
- `pnpm crawl:collections [inputPath] [outputPath]` - Run `collections crawl`
- `pnpm push:collections [inputPath]` - Run `collections push`
- `pnpm fetch:missing` / `pnpm transform:missing` / `pnpm push:missing`
- `pnpm fetch:misc` / `pnpm transform:misc` / `pnpm download-images:misc` / `pnpm upload-images:misc` / `pnpm images:misc` / `pnpm push:misc`
- `pnpm fetch:ost` / `pnpm transform:ost` / `pnpm download-images:ost` / `pnpm upload-images:ost` / `pnpm images:ost` / `pnpm push:ost`
- `pnpm fetch:upload` / `pnpm transform:upload` / `pnpm download-images:upload` / `pnpm upload-images:upload` / `pnpm images:upload` / `pnpm push:upload`
- `pnpm fetch:change-log` / `pnpm transform:change-log` / `pnpm push:change-log`
- `pnpm format` - Format code with `oxfmt`
- `pnpm lint` - Lint code with `oxlint`
- `pnpm check` - Run `oxlint`, `oxfmt --check`, and `tsc --noEmit`

### Direct CLI Usage

```bash
node --experimental-strip-types ./src/index.ts <group> <action> [arg1] [arg2]
```

## Default Paths

- **`<group>` fetch**: Discord channel → `dist/<group>/input.json`
- **collections transform**: `dist/collections/input.json` → `dist/collections/transformed.json`
- **collections crawl**: `dist/collections/transformed.json` → `dist/collections/releases.json`
- **collections push**: `dist/collections/releases.json`
- **missing transform**: `dist/missing/input.json` → `dist/missing/transformed.json`
- **missing push**: `dist/missing/transformed.json`
- **`<misc|ost|upload>` transform**: `dist/<channel>/input.json` → `dist/<channel>/transformed.json`
- **`<misc|ost|upload>` download-images**: `dist/<channel>/transformed.json` → `dist/<channel>/images/` + `dist/<channel>/images-manifest.json`
- **`<misc|ost|upload>` upload-images**: `dist/<channel>/transformed.json` + `dist/<channel>/images-manifest.json` → R2 + `dist/<channel>/images.json`
- **`<misc|ost|upload>` push**: `dist/<channel>/transformed.json` (+ `dist/<channel>/images.json` if present)
- **change-log transform**: `dist/change-log/input.json` → `dist/change-log/transformed.json`
- **change-log push**: `dist/change-log/transformed.json`

Pass positional arguments to override defaults (`[outputPath] [channelId]` for `fetch`, `[inputPath] [outputPath]` for `transform`/`crawl`, `[inputPath]` for `push`).

## Project Structure

```
src/
├── index.ts              # CLI entry point and command router
├── change-log/           # Changelog transform & push
├── collections/          # Collections transform, MEGA crawl & push
├── missing/              # Missing discographies/releases transform & push
├── sharing/              # Shared releases (misc, ost, upload) transform, image download/upload & push
├── types/                # Local ambient type declarations
└── utils/                # DB pooling, Discord API fetcher, R2 client, romaji search vectors, helpers
```

## Notes

- Uses Node.js `--experimental-strip-types` to run TypeScript directly without a build step
- Sharing channel images are optimized to WebP with `sharp` and uploaded to Cloudflare R2
- MEGA operations are handled by the `megajs` workspace package
- Database schema and relations are defined in the [`db`](../db) workspace package
- Search vectors are generated using `kuroshiro-enhance` + `kuroshiro-analyzer-kuromoji` for romaji indexing
