# Database

PostgreSQL via **Prisma 7** using the `pg` driver adapter.

- **Neon** is the primary provider.
- The schema uses only standard PostgreSQL, so any provider works: RDS, Cloud SQL, Supabase, Render, or self-hosted.
- Docker is optional and never required.

## Contents

- [Connecting](#connecting)
- [Working without a database](#working-without-a-database)
- [Schema overview](#schema-overview)
- [Conventions](#conventions)
- [Indexing guidelines](#indexing-guidelines)
- [Migrations](#migrations)
- [Seeding](#seeding)
- [Transactions and the database service](#transactions-and-the-database-service)
- [Environment isolation](#environment-isolation)
- [Test database and safety guard](#test-database-and-safety-guard)
- [Removing the sample module's table](#removing-the-sample-modules-table)

## Connecting

| Variable              | Used by                                                                | Neon                                        | Other providers                         |
| --------------------- | ---------------------------------------------------------------------- | ------------------------------------------- | --------------------------------------- |
| `DATABASE_URL`        | the running app (`src/infrastructure/database/prisma.ts`)              | **pooled** string (host contains `-pooler`) | the normal connection string            |
| `DIRECT_URL`          | Prisma CLI: migrate, studio (`prisma.config.ts`)                       | **direct** string (no `-pooler`)            | optional; falls back to `DATABASE_URL`  |
| `SHADOW_DATABASE_URL` | `prisma migrate dev` only, when Prisma can't create a shadow DB itself | an extra empty branch/database              | rarely needed                           |
| `DATABASE_POOL_MAX`   | app pool size per instance (default 10)                                | keep modest; the pooler multiplexes         | size to your server's `max_connections` |

**Neon setup:**

1. Create a project.
2. Copy both connection strings from **Connect**: one with _Connection pooling_ on (→ `DATABASE_URL`) and one with it off (→ `DIRECT_URL`).
3. Use `sslmode=verify-full`. Neon's certificates validate against public CAs, and the `pg` driver already treats `require` as `verify-full`.

> **Why two URLs?** Neon's pooler is PgBouncer in transaction mode. It's ideal for many short app queries, but migrations need a direct session.

> **Prisma update banner:** Prisma may print "update available → `npm i @prisma/client@latest`". On npm, `latest` currently points at an **8.0 release candidate**. Stay on the pinned 7.10.x until 8.x is stable and has been evaluated.

## Working without a database

These work with **no** database (they are part of `npm run verify` and CI):

- `npm run db:validate`
- `npm run db:generate` (runs automatically on install)
- `npm run lint`, `typecheck`, `build`
- `npm test` (unit tests)

The app starts too. `GET /health` returns 200, and `GET /health/ready` returns 503 `SERVICE_UNAVAILABLE` until a database is reachable.

These **require a real database**. They are never simulated:

- `db:migrate:deploy`
- `db:migrate:status`
- `db:migrate:dev`
- `db:seed`
- `db:test:reset`
- `test:integration`
- a 200 from `/health/ready`

## Schema overview

```
users ─┬─< user_roles >─── roles ───< role_permissions >─── permissions
       ├─< refresh_tokens              (rotation chains grouped by family_id)
       ├─< verification_tokens         (PASSWORD_RESET | EMAIL_VERIFICATION)
       ├─< notifications
       ├─< audit_logs   (actor_id, SET NULL on user delete)
       ├─< files        (owner_id, SET NULL)   users.avatar_file_id ──1:1── files
       └─< categories   (created_by_id / updated_by_id, SET NULL)   ★ sample module
```

| Table                            | Purpose                                                                                                                                               | Key constraints / indexes                                                                         |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `users`                          | accounts; `status` ACTIVE/INACTIVE (deactivate, don't delete)                                                                                         | `email` unique; `avatar_file_id` unique; (`status`, `created_at`)                                 |
| `roles`                          | named roles; `is_system` marks seed-managed roles                                                                                                     | `name` unique                                                                                     |
| `permissions`                    | `resource:action` keys declared in code                                                                                                               | `key` unique                                                                                      |
| `role_permissions`, `user_roles` | many-to-many joins                                                                                                                                    | composite PKs; reverse-lookup index; CASCADE on both sides                                        |
| `refresh_tokens`                 | hashed refresh tokens; a family (`family_id`) is one login session. Rotation, reuse detection, absolute expiry (`session_expires_at`)                 | `token_hash` unique; `user_id`, `family_id`, `expires_at`                                         |
| `verification_tokens`            | hashed single-use tokens                                                                                                                              | `token_hash` unique; (`user_id`, `type`); `expires_at`                                            |
| `audit_logs`                     | append-only activity/audit trail                                                                                                                      | (`entity_type`, `entity_id`); (`actor_id`, `created_at`); (`action`, `created_at`); `created_at`  |
| `notifications`                  | in-app notifications                                                                                                                                  | (`user_id`, `read_at`, `created_at`)                                                              |
| `files`                          | metadata for uploads (bytes live in local/S3/Cloudinary); `is_public`, `attached_at` (null = pending upload), `deleted_at` (storage deletion pending) | (`driver`, `key`) unique; (`owner_id`, `created_at`); (`attached_at`, `created_at`); `deleted_at` |
| `categories`                     | ★ sample module                                                                                                                                       | `slug` unique; (`is_active`, `created_at`); `name`; FK indexes                                    |

**Delete behavior:**

| Relationship                                                      | On delete                       |
| ----------------------------------------------------------------- | ------------------------------- |
| Ownership (tokens, roles links, notifications)                    | `CASCADE`                       |
| Authorship and history (audit actor, file owner, category author) | `SET NULL`, so history survives |

## Conventions

- **Primary keys:** `String @id @default(uuid(7)) @db.Uuid`. UUID v7 is time-ordered, so it inserts efficiently into B-tree indexes.
- **Naming:** models are PascalCase and fields camelCase in code. Tables and columns are **snake_case** in the database (`@@map`, `@map`).
- **Timestamps:** `createdAt` on every table; `updatedAt` where rows change.
- **Emails:** stored trimmed and lower-cased by the application, with a unique index. _Upgrade path:_ add the `citext` extension or a unique index on `lower(email)` if data can arrive from outside the app.
- **Secrets:** tokens are stored only as SHA-256 hashes; passwords as argon2id.
- **Enums:** native PostgreSQL enums for closed sets. Use `String` for open-ended types (`notifications.type`, `audit_logs.action`).

## Indexing guidelines

1. Index every foreign key. PostgreSQL does not do it automatically.
2. Index the columns you filter or sort by on large tables. For combined filter+sort, use a composite index in **filter → sort** order (e.g. `(is_active, created_at)`).
3. Unique business keys get `@unique` (slug, email, token hash). That is both the constraint and the index.
4. `ILIKE '%term%'` search can't use B-tree indexes. When a table grows past ~100k rows, add `pg_trgm` with a GIN index in a migration:
   ```sql
   CREATE EXTENSION IF NOT EXISTS pg_trgm;
   CREATE INDEX categories_name_trgm_idx ON categories USING gin (name gin_trgm_ops);
   ```
5. Measure before adding: `EXPLAIN (ANALYZE, BUFFERS)` the real query. Every index costs write time and storage.

## Migrations

| Situation                                     | Command                                                                              |
| --------------------------------------------- | ------------------------------------------------------------------------------------ |
| Change the schema in development              | edit `prisma/schema.prisma` → `npm run db:migrate:dev -- --name <change>`            |
| Write SQL by hand (data migration, extension) | `npm run db:migrate:create -- --name <change>` → edit SQL → `npm run db:migrate:dev` |
| Apply in CI / staging / production            | `npm run db:migrate:deploy` (never `migrate dev` or `reset`)                         |
| Check state                                   | `npm run db:migrate:status`                                                          |

**Rules:**

- Commit every migration.
- Never edit a migration that has already been applied anywhere. Create a new one.
  - **Exception, recorded here:** in Phase 3, `20261216000000_init` was regenerated offline (`prisma migrate diff --from-empty --to-schema`) to add `refresh_tokens.session_expires_at`. It had never been applied to any database. From the first Neon deployment on, this rule has no exceptions.
- Destructive changes (dropping columns or tables) go in their own reviewed migration.
- `prisma.config.ts` **refuses** `migrate dev`, `migrate reset` and `db push` when `NODE_ENV=production`.

**The initial migration** (`prisma/migrations/20261216000000_init`) was generated **offline** from the schema, without a database:

```bash
npx prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script \
  -o prisma/migrations/20261216000000_init/migration.sql
```

It creates 11 tables, 2 enums, 26 indexes and 12 foreign keys.

**`20261217000000_files_lifecycle`** (Phase 4) adds `files.is_public`, `attached_at`, `deleted_at`, `updated_at` and two indexes. It was also generated offline, as a diff from the previous schema:

```bash
npx prisma migrate diff --from-schema <previous schema.prisma> --to-schema prisma/schema.prisma --script
```

Neither migration has **been applied to a real database yet**. That happens with `npm run db:migrate:deploy` once a database is connected. With `JOBS_DRIVER=pgboss`, pg-boss creates and migrates its own `pgboss` schema on first start (not managed by Prisma).

**Verify migrations match the schema** (needs a shadow DB):

```bash
SHADOW_DATABASE_URL=<empty db> npx prisma migrate diff \
  --from-migrations prisma/migrations --to-schema prisma/schema.prisma --exit-code
```

## Seeding

`npm run db:seed` (TypeScript), or `npm run db:seed:prod` (compiled, for production images without devDependencies). The seed is **idempotent**: run it after every deploy.

1. **RBAC sync, all environments.**
   - Upserts every permission declared in module code and deletes permissions no longer declared.
   - Upserts the system roles `admin` and `user`. `admin` gets every permission. Other system roles get their declared defaults _added_; grants an administrator made later are never removed.
2. **Initial admin, only if configured.**
   - Created only when **both** `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` are set. There are **no default credentials**.
   - The password must be at least 12 characters and not obviously weak.
   - An existing user's password is never changed.
   - Remove `SEED_ADMIN_PASSWORD` from the environment after the first seed.
3. **Sample data, development only.** Module `seedSampleData` hooks (e.g. 25 sample categories) run when `SEED_SAMPLE_DATA=true`. They are **never** run in production.

## Transactions and the database service

```ts
import { prisma, type DbClient } from '../../infrastructure/database/prisma.js';
import { withTransaction } from '../../infrastructure/database/transaction.js';

// Repository functions accept an optional client so services can compose them atomically:
export function createCategory(data: CategoryCreateInput, db: DbClient = prisma) {
  return db.category.create({ data });
}

// Service: everything inside commits or rolls back together.
await withTransaction(async (tx) => {
  const category = await createCategory(input, tx);
  await recordAudit({ action: 'category.created', entityId: category.id }, tx);
});
```

Defaults: `maxWait` 5 s, `timeout` 10 s. You can override them, along with `isolationLevel`, per call. Keep transactions short and don't call external services (email, HTTP) inside them.

## Environment isolation

| Environment | Env source                                                         | Database                                                       |
| ----------- | ------------------------------------------------------------------ | -------------------------------------------------------------- |
| Development | `.env`                                                             | your dev database (e.g. Neon `dev` branch)                     |
| Test        | `.env.test` **only** (never falls back to `.env`), or CI variables | a separate, disposable test database (e.g. Neon `test` branch) |
| Production  | platform env vars (Render), no files                               | production database (Neon `main` branch)                       |

Never put production URLs in a local `.env`.

## Test database and safety guard

`npm run db:test:reset` and the integration suite's global setup reset the test database. Every destructive operation must pass **all five** layers in `src/infrastructure/database/safety.ts`. A database name containing "test" is _not_ enough on its own.

| #   | Check                                                                                                                                                                                                        |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `NODE_ENV=test`                                                                                                                                                                                              |
| 2   | explicit opt-in `TEST_DATABASE_RESET_ALLOWED=true`. The template ships `false`; set it yourself after confirming the URL.                                                                                    |
| 3   | the database name contains `test`                                                                                                                                                                            |
| 4   | host, port and database **differ** from the development `DATABASE_URL`/`DIRECT_URL` in `.env`. Neon `-pooler` hosts are normalized, so pooled and direct URLs of the same database are detected as the same. |
| 5   | **Live:** the database is either completely empty, or carries the guard's marker table (`test_guard.marker`, written only after a guarded reset). A populated database without the marker is refused.        |

Prisma CLI child processes receive the test URLs explicitly, so they can't inherit a development URL.

**Setting up the test database (Neon):**

1. Create a branch named `test` (or a separate project).
2. Create a database such as `app_test`.
3. Put its URLs in `.env.test`.
4. Set `TEST_DATABASE_RESET_ALLOWED=true`.
5. Run `npm run db:test:reset`.

## Removing the sample module's table

When you remove the Category module (see the new-project guide), also:

1. Delete the `Category` model and the two `categoriesCreated` / `categoriesUpdated` relation fields on `User` in `schema.prisma`.
2. Create the drop migration:
   - **existing databases:** `npm run db:migrate:dev -- --name remove_categories`;
   - **brand-new project with no deployed database yet:** regenerate the initial migration instead.
3. Run `npm run db:seed` to prune the `categories:*` permissions.
