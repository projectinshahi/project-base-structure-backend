# Architecture

## Principles

- **Reusable core, pluggable features.**
  - `core/` (HTTP building blocks) and `infrastructure/` (DB, logging, later mail, storage and jobs) are project-agnostic.
  - Business features live in `modules/` and plug in through one registry.
- **Configuration over code.**
  - Everything project-specific comes from validated environment variables (`src/config`).
  - Optional providers are switched by env flags and need no credentials while disabled.
- **Simple and explicit.**
  - No DI container, no base repository classes, no dotenv. Node's `--env-file` / `process.loadEnvFile` load env files.
  - A new abstraction needs at least two real users.
- **Fail fast, fail safe.**
  - The app refuses to start with invalid env and refuses placeholder secrets in production.
  - Destructive DB operations sit behind a multi-layer guard.

## Request flow

```
request → requestId → pino-http → helmet → CORS allowlist → /health (probes)
        → global rate limit → express.json (1 MB) → cookie-parser → /api/v1 router
        → module route: [auth limiter | CSRF origin check] → authenticate → authorize(permission)
          → handler(Zod schemas) → service → repository
        → notFound → errorHandler (AppError | ZodError | Prisma | body-parser → envelope)
```

`authenticate` verifies the JWT and then loads the user, roles, permissions and session in one query. Revocation, deactivation and permission changes therefore apply on the next request. See [docs/AUTH.md](docs/AUTH.md).

## Layers

| Layer             | Folder                                       | May import                                      | Notes                                       |
| ----------------- | -------------------------------------------- | ----------------------------------------------- | ------------------------------------------- |
| Composition roots | `src/server.ts`, `src/seed.ts`, `src/app.ts` | anything                                        | Wire everything together                    |
| Config            | `src/config`                                 | —                                               | `config` is the only way app code reads env |
| Core              | `src/core`                                   | config, infrastructure                          | Never `modules/` (ESLint rule)              |
| Infrastructure    | `src/infrastructure`                         | config, core                                    | Never `modules/` (ESLint rule)              |
| Modules           | `src/modules/<name>`                         | everything above, other modules' public exports | One folder per feature                      |

## Module contract

`src/modules/module.types.ts`:

```ts
interface AppModule {
  name: string; // also the URL segment: /api/v1/<name>
  router?: Router;
  path?: string;
  permissions?: readonly PermissionDefinition[]; // "resource:action", synced to DB by the seed
  seedSampleData?: (ctx) => Promise<void>; // dev/demo data, never in production
}
```

- **Add a module:** create `src/modules/<name>/index.ts` and append it to `modules` in `src/modules/registry.ts`.
- **Remove a module:** delete its line and folder, then add a migration that drops its tables. The seed prunes its permissions. A unit test asserts that the sample `categories` module is referenced only by the registry.

## Data access

- `infrastructure/database/prisma.ts` exports the single `prisma` client. It uses the `pg` driver adapter, which Prisma 7 requires. Connections open lazily: the app boots without a database, and `/health/ready` reports it as down.
- `withTransaction(fn, options)` runs an interactive transaction. Repositories accept a `DbClient` (the client or a transaction client), so services can compose them atomically.
- **Runtime vs CLI URLs:**
  - runtime uses `DATABASE_URL` (Neon: pooled);
  - Prisma CLI uses `DIRECT_URL` (Neon: direct) via `prisma.config.ts`.

## Decisions (ADR summary)

| #   | Decision                                                       | Rationale                                                                                                                                                                                                  |
| --- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Prisma 7 (pinned 7.10.1) over TypeORM                          | Type safety, migration workflow, Neon support. npm's `latest` tag points at an 8.0 RC, so it's pinned explicitly.                                                                                          |
| 2   | Express 5                                                      | Async errors propagate natively. Stable and familiar.                                                                                                                                                      |
| 3   | Zod 4 for env, requests and (later) OpenAPI                    | One schema language. Generated docs can't drift from validation.                                                                                                                                           |
| 4   | ESM + `NodeNext`, `.js` import suffixes, tsx in dev            | Standard Node ESM. Build is plain `tsc`.                                                                                                                                                                   |
| 5   | TypeScript ~6.0                                                | `typescript-eslint` / `eslint-config-next` peer-require `<6.1`, so TS 7 is not usable yet.                                                                                                                 |
| 6   | Node 24 LTS                                                    | Node 20 is EOL, and current helmet/vitest/msw/pg-boss need ≥22.                                                                                                                                            |
| 7   | No dotenv                                                      | Node's `--env-file-if-exists` and `process.loadEnvFile` cover it. Already-set variables always win.                                                                                                        |
| 8   | UUID v7 keys, snake_case DB names                              | Time-ordered (index-friendly). Readable SQL for reporting tools.                                                                                                                                           |
| 9   | Permissions declared in code, synced by seed                   | Reviewable in PRs. Removing a module removes its permissions.                                                                                                                                              |
| 10  | `sslmode=verify-full` in templates                             | The `pg` driver already treats `require` as `verify-full` and warns. Explicit is clearer. Neon supports it.                                                                                                |
| 11  | Access JWT (HS256, in memory) + opaque rotating refresh cookie | Short-lived stateless access; refresh tokens are revocable and stored hashed; rotation with reuse detection and a concurrency grace window.                                                                |
| 12  | No roles/permissions inside the JWT                            | Loaded per request (one query), so deactivation and permission changes are immediate. The cost is one indexed query per authenticated request.                                                             |
| 13  | Permission-based checks only                                   | Roles are data (bundles). Code references typed permission constants from `definePermissions`, never role names.                                                                                           |
| 14  | CSRF via JSON content type + Origin allowlist + SameSite       | No CSRF token round trip is needed for the two cookie endpoints. Bearer endpoints are not CSRF-prone.                                                                                                      |
| 15  | In-memory rate-limit store                                     | Zero infrastructure. Per instance: replace `createRateLimitStore` when scaling horizontally ([SERVICES.md](docs/SERVICES.md#rate-limit-store-for-multiple-instances)).                                     |
| 16  | `route()` drives routing, enforcement, validation and OpenAPI  | One declaration per endpoint; a test fails if a route bypasses it, so docs can't drift.                                                                                                                    |
| 17  | Zod 4 native `z.toJSONSchema` for OpenAPI 3.1                  | **Deviation from PLAN** (`@asteasolutions/zod-to-openapi`): no extra dependency; OpenAPI 3.1 is JSON Schema 2020-12, which Zod emits natively.                                                             |
| 18  | S3 via `aws4fetch`, Cloudinary via its signed REST API         | **Deviation from PLAN** (AWS SDK / Cloudinary SDK): zero-dependency SigV4 and SHA-1 signing instead of two large SDKs; covered by tests with a fake `fetch` and Cloudinary's documented signature example. |
| 19  | Content-based upload validation                                | Magic bytes / UTF-8 check decide the type; client MIME type and extension are ignored; keys are generated.                                                                                                 |
| 20  | Inline jobs by default, pg-boss optional                       | No infrastructure for small projects; durable queue in the existing PostgreSQL when needed. Mails with secret links never enter the queue.                                                                 |
| 21  | Last-admin protection via row lock                             | `SELECT … FOR UPDATE` on the admin role serializes concurrent deactivations/role changes, so the last active admin can't be removed by a race.                                                             |
| 22  | Private/public storage split, per-row driver                   | Cloudinary URLs bypass authorization, so it may hold only public files (`STORAGE_PUBLIC_DRIVER`). Each file row keeps the driver that stored it, so changing the default never strands files.              |
| 23  | Uploads streamed via temp files                                | multer disk storage + streaming type detection and driver uploads: memory stays flat for large files; temp files are removed when the response ends.                                                       |
| 24  | Custom roles; system roles read-only                           | Roles are data, managed through the API within escalation rules. `admin`/`user` stay seed-managed so `admin` always holds every permission and last-admin protection holds.                                |

## Dependencies (Phases 2–4)

Versions were verified with `npm view` (version, peer ranges, engines) before installing: 2026-12-16 (Phase 2) and 2026-12-17 (Phases 3 and 4). `npm audit` reports 0 vulnerabilities. `package-lock.json` pins exact versions.

| Package                                                                                        | Version                                  | Purpose                                                  |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------- | -------------------------------------------------------- |
| express                                                                                        | 5.3.0                                    | HTTP framework                                           |
| @prisma/client, @prisma/adapter-pg                                                             | 7.10.1 (exact)                           | ORM runtime + `pg` driver adapter                        |
| pg                                                                                             | 8.23.1                                   | PostgreSQL driver (adapter + safety-guard checks)        |
| zod                                                                                            | 4.6.7                                    | Validation                                               |
| pino, pino-http                                                                                | 10.4.0, 11.0.0                           | Structured logging with redaction                        |
| argon2                                                                                         | 0.45.3                                   | Password hashing (argon2id)                              |
| jose                                                                                           | 6.3.1                                    | JWT sign/verify (zero dependencies)                      |
| helmet                                                                                         | 9.0.0                                    | Security headers                                         |
| cors                                                                                           | 2.8.6                                    | CORS allowlist with credentials                          |
| express-rate-limit                                                                             | 8.7.6                                    | Global and auth rate limiting (IETF `RateLimit` headers) |
| cookie-parser                                                                                  | 1.4.7                                    | Reads the refresh-token cookie                           |
| multer                                                                                         | 2.5.0                                    | multipart parsing with streaming limits (Phase 4)        |
| nodemailer                                                                                     | 10.6.7                                   | SMTP/Mailpit mail driver, lazy-loaded (Phase 4)          |
| pg-boss                                                                                        | 12.42.2                                  | Optional durable job queue, lazy-loaded (Phase 4)        |
| swagger-ui-express                                                                             | 5.0.1                                    | Swagger UI at `/api/docs` (Phase 4)                      |
| aws4fetch                                                                                      | 1.0.20                                   | SigV4 signing for the S3 driver, zero deps (Phase 4)     |
| **dev:** typescript                                                                            | 6.0.3                                    | Compiler (strict)                                        |
| prisma                                                                                         | 7.10.1 (exact)                           | CLI: generate, migrate, seed                             |
| tsx                                                                                            | 4.23.16                                  | Run TypeScript in dev, scripts and seed                  |
| vitest, @vitest/coverage-v8, supertest                                                         | 5.1.2, 5.1.2, 7.3.2                      | Unit and HTTP tests                                      |
| eslint, @eslint/js, typescript-eslint, eslint-config-prettier, globals                         | 10.17.0, 10.0.1, 8.76.0, 10.2.0, 17.15.0 | Linting (strict type-checked)                            |
| prettier                                                                                       | 3.10.3                                   | Formatting                                               |
| pino-pretty                                                                                    | 13.2.0                                   | Readable dev logs (development only)                     |
| @types/* (incl. cors, cookie-parser, multer 2.3.0, nodemailer 8.0.2, swagger-ui-express 4.1.8) | —                                        | Type definitions                                         |

### Overrides and install-script approvals

| Item               | Value                                                      | Reason                                                                                                                                                                                                                                                                          |
| ------------------ | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `overrides.effect` | `3.22.6`                                                   | `@prisma/config@7.10.1` pins `effect@3.20.0`, which is affected by GHSA-7589-6fvf-x4pw (ReDoS, ≤3.22.0). Same-major patched release. Verified: validate, generate, migrate diff and the production guard all still work. **Remove when Prisma ships a fixed `@prisma/config`.** |
| `allowScripts`     | `argon2`, `prisma`, `@prisma/engines`, `esbuild` (by name) | npm 11 blocks dependency install scripts by default. These need them for native/engine binaries. Approvals are by name so version bumps keep working. `fsevents` is denied (macOS-only, prebuilt). `@scarf/scarf` (install telemetry pulled in by `swagger-ui-dist`) is denied. |
