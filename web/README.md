# web

TanStack Start web application for browsing and searching the Doujin Cafe indexed collections, missing releases, shared uploads, OSTs, and changelogs.

## Prerequisites

- Node.js (see [`.node-version`](../.node-version))
- pnpm `12.26.0+`
- PostgreSQL database

## Environment Variables

Copy [`.env.example`](./.env.example) to `.env.local` and fill in the required values:

- `DATABASE_URL` - PostgreSQL connection string for local scripts (`seed:users`, `drizzle-kit`)
- `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_CACHE_DISABLED` - PostgreSQL connection string for Cloudflare Hyperdrive emulation in the dev server (`vite dev`)
- `BETTER_AUTH_URL` - Base URL of the web app (e.g. `http://localhost:3000`)
- `BETTER_AUTH_SECRET` - Signing secret for Better Auth (`pnpx @better-auth/cli secret`)
- `DISCORD_ID` / `DISCORD_SECRET` - Discord OAuth application credentials
- `DISCORD_GUILD_ID` - Required Discord server ID for member access (`user` role)
- `DISCORD_ROLE_IDS` - Optional semicolon-separated list of Discord role IDs that grant `collector` access (Collections, Missing, and Changelog)
- `VITE_SOURCE_URL` - Build-time source repository URL shown in the UI (configure under Cloudflare Workers Builds → Build variables and secrets for production)
- `ADMIN_USERS` - Optional semicolon-separated `email;password` pairs used by `pnpm seed:users`
- `R2_PUBLIC_URL` - Optional public Cloudflare R2 URL (custom domain or `r2.dev` URL) prepended to sharing channel cover image keys (when omitted, cover images are disabled)
- `GITHUB_DISPATCH_TOKEN` - Optional fine-grained GitHub PAT (`Actions: Read and write` on the repository) used by the Worker to dispatch the unified pending-sync workflow when entries are created, updated, or approved
- `GITHUB_REPO` / `GITHUB_SYNC_WORKFLOW` / `GITHUB_SYNC_REF` - Optional GitHub repository (`owner/repo`), workflow filename (default `sync-pending.yml`), and branch ref (default `master`) for `workflow_dispatch`
- `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` - Optional Web Push VAPID credentials (generate with `pnpm --filter web vapid:generate`) for delivering browser/PWA push notifications
- `NOTIFICATION_DISPATCH_SECRET` - Optional shared Bearer secret authenticating `POST /api/internal/notifications/dispatch` calls from the Go crawler

## Getting Started

1. Install dependencies (from workspace root):

```bash
pnpm install
```

2. Set up the database (schema lives in the [`db`](../db) workspace package):

```bash
pnpm db:push
```

3. Optionally seed admin users:

```bash
pnpm --filter web seed:users
```

4. Start the development server:

```bash
pnpm --filter web dev
```

The application will be available at `http://localhost:3000`.

## Available Scripts

- `pnpm dev` - Start Vite development server on port 3000
- `pnpm build` - Build for production (Cloudflare Workers via `@cloudflare/vite-plugin`)
- `pnpm deploy` - Build and deploy to Cloudflare Workers (`cf deploy`)
- `pnpm preview` - Build and preview locally (`vite preview`)
- `pnpm cf-typegen` - Generate Cloudflare Worker binding types (`cf workers types`)
- `pnpm seed:users` - Seed admin users from `ADMIN_USERS` (`tsx scripts/seed-users.ts`)
- `pnpm vapid:generate` - Generate a Base64URL ECDSA P-256 VAPID keypair for Web Push notifications
- `pnpm format` - Format code with `oxfmt`
- `pnpm lint` - Lint code with `oxlint`
- `pnpm i18n:compile` - Compile Paraglide JS message catalogs (`messages/*.json` → `src/paraglide/`)
- `pnpm i18n:check` - Validate key, placeholder, and `LOCALE_LABELS` parity across all locales
- `pnpm check` - Run `i18n:compile`, `i18n:check`, `oxlint`, `oxfmt --check`, and `tsc --noEmit`

### Database Scripts

The `web` package proxies Drizzle commands to the [`db`](../db) package:

- `pnpm db:generate` - Generate Drizzle migrations
- `pnpm db:migrate` - Run Drizzle migrations
- `pnpm db:push` - Push schema directly to database
- `pnpm db:pull` - Introspect database into Drizzle schema
- `pnpm db:studio` - Open Drizzle Studio

## Localization (i18n)

Localization is powered by **Paraglide JS** (`@inlang/paraglide-js`) with version-controlled JSON message catalogs in `messages/`. The active locale is resolved per request via cookie (`dcidxr_locale`), browser `Accept-Language` header, and fallback to English (`en`).

Supported locales: `en` (default), `id`, `ja`, `zh-CN`, `ru`.

### Adding a New Language

1. Add the BCP 47 locale code (e.g. `"ko"`) to `locales` in [`project.inlang/settings.json`](./project.inlang/settings.json).
2. Add its native display label (e.g. `ko: "한국어"`) to `LOCALE_LABELS` in [`src/utils/locale.ts`](./src/utils/locale.ts).
3. Copy `messages/en.json` to `messages/ko.json` and translate the values.
4. Run `pnpm --filter web check` to compile Paraglide messages and verify 100% key and placeholder parity.

## Project Structure

```
messages/           # Paraglide JS translation catalogs (en, id, ja, zh-CN, ru)
project.inlang/     # Paraglide / inlang locale configuration
scripts/
├── check-i18n.ts   # Locale key & placeholder parity checker
└── seed-users.ts   # Admin user seeding script

src/
├── assets/         # Static assets (download host SVG icons)
├── auth/           # Better Auth configuration, client, roles, and server helpers
├── components/     # Reusable UI components
├── db/             # Drizzle client initialization (Cloudflare Hyperdrive + `db/relations`)
├── hooks/          # Custom React hooks
├── integrations/   # TanStack Query, Router, Pacer devtools, logging, auth
├── paraglide/      # Generated at build/check time (gitignored)
├── queries/        # Server functions and data fetching queries
├── routes/         # TanStack Router file-based routes (`/`, `/missing`, `/upload`, `/ost`, `/misc`, `/changelog`, `/users`, `/help`, `/auth/login`, `/api/auth/$`)
├── types/          # TypeScript types
└── utils/          # Utility functions
```

## Contributing

1. Create a feature branch
2. Make your changes
3. Run `pnpm check` to ensure code quality
4. Submit a pull request

## Deployment

Built with Vite and `@cloudflare/vite-plugin` (`vite build`), and deployed to Cloudflare Workers via `pnpm deploy` (`cf deploy`). Worker configuration and bindings (`HYPERDRIVE_CACHE_DISABLED`, `ASSETS` R2 bucket, `IMAGES`, and `NOTIFICATIONS_QUEUE`) live in [`cloudflare.config.ts`](./cloudflare.config.ts). Ensure all required runtime secrets and environment variables from [`.env.example`](./.env.example) are configured in your Cloudflare Workers environment, and provision the queue once with `pnpm --filter web exec cf queues create --queue-name dcidxr-notifications`.
