# Doujin Cafe Indexer

A monorepo for indexing and browsing doujin music collections, missing releases, shared uploads, OSTs, and changelogs from Doujin Cafe.

## Projects

- **[db](./db)** - Shared Drizzle ORM PostgreSQL schema and relations
- **[web](./web)** - TanStack Start web app (Cloudflare Workers) for browsing and searching the indexed data
- **[crawler](./crawler)** - Go CLI data pipeline for fetching Discord channels, transforming exports, crawling MEGA metadata, optimizing/uploading sharing images to Cloudflare R2, and syncing to PostgreSQL

## Prerequisites

- Node.js (see [`.node-version`](./.node-version) for required version, or use `nix develop` with [`flake.nix`](./flake.nix))
- Go `1.24+` (for `crawler/`, also included in `flake.nix`)
- pnpm `12.26.0+` (via Corepack)
- PostgreSQL database
- Cloudflare R2 bucket (optional, for sharing channel cover images)

## Getting Started

1. Install dependencies:

```bash
pnpm install
```

2. Set up environment variables (see [web/README.md](./web/README.md) and [crawler/README.md](./crawler/README.md)) and push the database schema:

```bash
pnpm db:push
```

## Root Scripts

- `pnpm build:web` - Build the web application
- `pnpm db:generate` - Generate Drizzle migrations
- `pnpm db:migrate` - Run Drizzle migrations
- `pnpm db:push` - Push schema directly to the database
- `pnpm db:pull` - Pull schema from the database
- `pnpm db:studio` - Open Drizzle Studio
- `pnpm format` - Format all workspace packages with `oxfmt`
- `pnpm lint` - Lint all workspace packages with `oxlint`
- `pnpm check` - Run `check` across all workspace packages

## Contributing

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Run `pnpm run check` to ensure formatting, linting, and type-checking pass
5. Submit a pull request

## License

[MIT](./LICENSE.md)
