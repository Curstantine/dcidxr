# Crawler

CLI data pipeline for transforming, fetching MEGA metadata, and syncing Doujin Cafe channel exports into PostgreSQL.

## What It Does

The crawler supports multiple channel groups:

- **collections** - Main circle discographies (`transform` → `fetch` MEGA release metadata → `sync`, plus `start` to download and run the full pipeline)
- **missing** - Missing discographies and releases (`transform` → `sync`)
- **misc**, **ost**, **upload** - Shared release channels (`transform` → `sync`)
- **change-log** - Changelog entries (`transform` → `sync`)

## Prerequisites

- Node.js (see [`.node-version`](../.node-version))
- pnpm `12.26.0+`
- PostgreSQL database (for `sync` commands)

## Environment Variables

Create `.env.local` or `.env` in the `crawler` directory (loaded via `dotenv` in `src/utils/prelude.ts`):

```env
DATABASE_URL=postgresql://user:password@localhost:5432/dcidxr
MESSAGES_DL_URL=https://example.com/messages.json
```

### Variables

- `DATABASE_URL` - PostgreSQL connection string used by `sync` commands (via `@neondatabase/serverless`)
- `MESSAGES_DL_URL` - URL returning raw collections messages JSON, used by `collections start`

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

Or run the full `collections` pipeline from `MESSAGES_DL_URL`:

```bash
pnpm --filter crawler start
```

## Available Commands

### Package Scripts

- `pnpm all` - Run the full pipeline across all channels (`collections` transform/fetch/sync, then `missing`, `misc`, `ost`, `upload`, and `change-log` transform/sync)
- `pnpm start` - Run `collections start` (download `MESSAGES_DL_URL` to `dist/collections/input.json`, then `transform`, `fetch`, `sync`)
- `pnpm transform [inputPath] [outputPath]` - Run `collections transform`
- `pnpm fetch [inputPath] [outputPath]` - Run `collections fetch`
- `pnpm sync [inputPath]` - Run `collections sync`
- `pnpm transform:missing [inputPath] [outputPath]` / `pnpm sync:missing [inputPath]`
- `pnpm transform:misc [inputPath] [outputPath]` / `pnpm sync:misc [inputPath]`
- `pnpm transform:ost [inputPath] [outputPath]` / `pnpm sync:ost [inputPath]`
- `pnpm transform:upload [inputPath] [outputPath]` / `pnpm sync:upload [inputPath]`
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
- **`<misc|ost|upload>` sync**: `dist/<channel>/transformed.json`
- **change-log transform**: `dist/change-log/input.json` → `dist/change-log/transformed.json`
- **change-log sync**: `dist/change-log/transformed.json`

Pass `inputPath` (and `outputPath` for `transform`/`fetch`) to override defaults.

## Project Structure

```
src/
├── index.ts              # CLI entry point and command router
├── change-log/           # Changelog transform & sync
├── collections/          # Collections start, transform, MEGA fetch & sync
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
