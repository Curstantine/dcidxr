# AGENTS.md

Guidance for coding agents working in the `dcidxr` monorepo.

## Monorepo Layout

- `db/` (`db` workspace package): Drizzle ORM PostgreSQL schema (`src/schema.ts`, `src/schema.auth.ts`), relations (`src/relations.ts`), and `drizzle-kit` configuration (`drizzle.config.ts`).
- `web/` (`web` workspace package): TanStack Start + React 19 + Vite + Cloudflare Workers (`@cloudflare/vite-plugin` / `cf`) + Tailwind CSS v4 + Base UI / shadcn UI + Better Auth (`node-postgres` Drizzle client via Cloudflare Hyperdrive).
- `crawler/` (Go CLI module): Pure-Go (`zero-CGO`) CLI pipeline for `collections`, `missing`, `misc`, `ost`, `upload`, and `change-log` (`pgx/v5` PostgreSQL driver + `kagome/v2` IPADIC romaji indexing + native MEGA client + pure-Go WebP optimization).

## Environment & Tooling

- Node version is pinned in `.node-version` (`v26.14.0`). Package manager is `pnpm@12.26.0`. Go `1.26+` is used for `crawler/`.
- Formatting and linting use `oxfmt` and `oxlint` (tabs for indentation, double quotes, configured in `.oxfmtrc.json` and `.oxlintrc.json`).
- Always verify JS/TS changes with `pnpm --filter <pkg> check` (or `pnpm run check` at root), which runs `oxlint && oxfmt --check && tsc --noEmit` in `db` and `web`, and Go changes with `go vet ./... && go test ./...` in `crawler/`.

## Database & Shared Schema

- All PostgreSQL tables and enums live in `db/src/schema.ts` and `db/src/schema.auth.ts`, with relations in `db/src/relations.ts`.
- Both `web` and `crawler` import from `db`, `db/schema`, and `db/relations` via `"db": "workspace:*"`.
- `db/drizzle.config.ts` loads env from `.env.local`, `.env`, `../web/.env.local`, and `../web/.env`.
- Run schema commands via root (`pnpm db:generate`, `pnpm db:migrate`, `pnpm db:push`, `pnpm db:pull`, `pnpm db:studio`) or `pnpm --filter db ...`.

## Web (`web/`)

- Routes live in `web/src/routes/` (TanStack Router file-based routing; `web/src/routeTree.gen.ts` is generated).
- Environment variables are validated in `web/src/env.ts` using `@t3-oss/env-core` and `zod/mini`.
- Authentication uses Better Auth (`web/src/auth/`) with Discord OAuth and role checks (`DISCORD_GUILD_ID`, `DISCORD_ROLE_IDS`), plus `pnpm --filter web seed:users` (`scripts/seed-users.ts`).
- Full-text search uses PostgreSQL `tsvector` (`simple` config with weighted `A`/`B`/`C` romaji + original text vectors populated by `crawler`).
- **Localization (i18n):** Never hardcode user-facing UI strings (labels, titles, descriptions, button text, `aria-label`s, etc.). Reuse existing keys from `import { m } from "@/paraglide/messages"` when available, or add new keys to **all** locale files in `web/messages/` (`en.json`, `id.json`, `ja.json`, `ru.json`, `zh-CN.json`). Recompile and verify with `pnpm --filter web i18n:compile && pnpm --filter web i18n:check` (also run by `pnpm --filter web check`).

## Crawler (`crawler/`)

- Entry point is `crawler/cmd/crawler/main.go`, dispatched as `all` or `<group> <action> [arg1] [arg2]`:
    - `all`: runs all channel pipelines as a 3-phase concurrent DAG (skips Discord `fetch` when `DISCORD_BOT_TOKEN` is unset, and skips image download/upload when R2 env vars are unset)
    - `collections`: `fetch`, `transform`, `crawl`, `push`
    - `missing`: `fetch`, `transform`, `push`
    - `misc` | `ost` | `upload`: `fetch`, `transform`, `download-images`, `upload-images`, `images`, `push`
    - `change-log`: `fetch`, `transform`, `push`
    - `sync-pending`: unified incremental post-processing for `pending_sync` rows across `collections`, `missing`, `change-log`, and `sharing` (`--entity`, `--id`, `--limit`)
- `crawler/internal/config/env.go` loads `.env.local` and `.env` from the working directory (or `--dir <path>`).
- `crawler/internal/db/` handles `pgxpool` connections, Neon wakeup retries, `kagome/v2` IPADIC romaji indexing, and weighted `tsvector` generation.
