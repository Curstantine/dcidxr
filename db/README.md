# db

Shared Drizzle ORM PostgreSQL schema, relations, and `drizzle-kit` configuration for the `dcidxr` monorepo.

## Exports

- `db` (`./src/index.ts`) - Re-exports schema tables/enums and `relations`
- `db/schema` (`./src/schema.ts`) - Application tables (`collection_circle`, `collection_release`, `collection_track`, `missing_discography`, `missing_release`, `shared_release`, `change_log`, `server_meta`), enums, and Better Auth tables (`user`, `session`, `account`, `verification` from `./src/schema.auth.ts`)
- `db/relations` (`./src/relations.ts`) - Drizzle v1 `defineRelations` definitions

## Environment Variables

`drizzle.config.ts` loads `.env.local`, `.env`, `../web/.env.local`, and `../web/.env`, and requires:

- `DATABASE_URL` - PostgreSQL connection string

## Scripts

Run from workspace root with `pnpm <script>` or `pnpm --filter db <script>`:

- `pnpm db:generate` - Generate Drizzle migrations
- `pnpm db:migrate` - Run Drizzle migrations
- `pnpm db:push` - Push schema directly to PostgreSQL
- `pnpm db:pull` - Introspect database into Drizzle schema
- `pnpm db:studio` - Open Drizzle Studio
- `pnpm format` - Format code with `oxfmt`
- `pnpm lint` - Lint code with `oxlint`
- `pnpm check` - Run `oxlint`, `oxfmt --check`, and `tsc --noEmit`
