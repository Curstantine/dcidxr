# Crawler

CLI data pipeline for transforming, fetching MEGA metadata, and syncing Doujin Cafe channel exports into PostgreSQL.

## What It Does

The crawler supports multiple channel groups:

- **collections** - Main circle discographies (`transform` → `fetch` MEGA release metadata → `sync`)
- **missing** - Missing discographies and releases (`transform` → `sync`)
- **misc**, **ost**, **upload** - Shared release channels (`transform` → `download-images` → `upload-images` → `sync`)
- **change-log** - Changelog entries (`transform` → `sync`)

## Prerequisites

- Node.js (see [`.node-version`](../.node-version))
- pnpm `12.26.0+`
- PostgreSQL database (for `sync` commands)

## Environment Variables

Create `.env.local` or `.env` in the `crawler` directory (loaded via `dotenv` in `src/utils/prelude.ts`):

```env
DATABASE_URL=postgresql://user:password@localhost:5432/dcidxr

# Cloudflare R2 (required for download-images / upload-images)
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

- `DATABASE_URL` - PostgreSQL connection string used by `sync` commands (via `@neondatabase/serverless`)
- `R2_ACCOUNT_ID` (or `R2_ENDPOINT`) - Cloudflare account ID or explicit S3 endpoint URL for R2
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
# Transform raw collections messages
pnpm --filter crawler transform

# Fetch release metadata from MEGA
pnpm --filter crawler fetch

# Sync to database
pnpm --filter crawler sync
```

## Available Commands

### Package Scripts

- `pnpm all` - Run the full pipeline across all channels (`collections` transform/fetch/sync, then `missing`, `misc`, `ost`, `upload`, and `change-log` transform/sync)
- `pnpm transform [inputPath] [outputPath]` - Run `collections transform`
- `pnpm fetch [inputPath] [outputPath]` - Run `collections fetch`
- `pnpm sync [inputPath]` - Run `collections sync`
- `pnpm transform:missing [inputPath] [outputPath]` / `pnpm sync:missing [inputPath]`
- `pnpm transform:misc [inputPath] [outputPath]` / `pnpm download-images:misc` / `pnpm upload-images:misc` / `pnpm images:misc` / `pnpm sync:misc [inputPath]`
- `pnpm transform:ost [inputPath] [outputPath]` / `pnpm download-images:ost` / `pnpm upload-images:ost` / `pnpm images:ost` / `pnpm sync:ost [inputPath]`
- `pnpm transform:upload [inputPath] [outputPath]` / `pnpm download-images:upload` / `pnpm upload-images:upload` / `pnpm images:upload` / `pnpm sync:upload [inputPath]`
- `pnpm transform:change-log [inputPath] [outputPath]` / `pnpm sync:change-log [inputPath]`
- `pnpm format` - Format code with `oxfmt`
- `pnpm lint` - Lint code with `oxlint`
- `pnpm check` - Run `oxlint`, `oxfmt --check`, and `tsc --noEmit`

### Direct CLI Usage

```bash
node --experimental-strip-types ./src/index.ts <group> <action> [inputPath] [outputPath]
```

## Default Paths

- **collections transform**: `dist/collections/input.json` → `dist/collections/transformed.json`
- **collections fetch**: `dist/collections/transformed.json` → `dist/collections/releases.json`
- **collections sync**: `dist/collections/releases.json`
- **missing transform**: `dist/missing/input.json` → `dist/missing/transformed.json`
- **missing sync**: `dist/missing/transformed.json`
- **`<misc|ost|upload>` transform**: `dist/<channel>/input.json` → `dist/<channel>/transformed.json`
- **`<misc|ost|upload>` download-images**: `dist/<channel>/transformed.json` → `dist/<channel>/images/` + `dist/<channel>/images-manifest.json`
- **`<misc|ost|upload>` upload-images**: `dist/<channel>/transformed.json` + `dist/<channel>/images-manifest.json` → R2 + `dist/<channel>/images.json`
- **`<misc|ost|upload>` sync**: `dist/<channel>/transformed.json` (+ `dist/<channel>/images.json` if present)
- **change-log transform**: `dist/change-log/input.json` → `dist/change-log/transformed.json`
- **change-log sync**: `dist/change-log/transformed.json`

Pass `inputPath` (and `outputPath` for `transform`/`fetch`) to override defaults.

## Project Structure

```
src/
├── index.ts              # CLI entry point and command router
├── change-log/           # Changelog transform & sync
├── collections/          # Collections transform, MEGA fetch & sync
├── missing/              # Missing discographies/releases transform & sync
├── sharing/              # Shared releases (misc, ost, upload) transform & sync
├── types/                # Local ambient type declarations
└── utils/                # DB pooling, romaji search vectors, Discord/string/file helpers
```

## Notes

- Uses Node.js `--experimental-strip-types` to run TypeScript directly without a build step
- MEGA operations are handled by the `megajs` workspace package
- Database schema and relations are defined in the [`db`](../db) workspace package
- Search vectors are generated using `kuroshiro-enhance` + `kuroshiro-analyzer-kuromoji` for romaji indexing
