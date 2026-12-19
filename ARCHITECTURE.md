# Architecture

How this API is put together, why, and where to find things. New here? Read [Request lifecycle](#request-lifecycle) and the [Category walkthrough](#walkthrough-the-category-module) first.

## Contents

- [Principles](#principles)
- [Folders and responsibilities](#folders-and-responsibilities)
- [Request lifecycle](#request-lifecycle)
- [Middleware](#middleware)
- [Controllers, services, repositories](#controllers-services-repositories)
- [Walkthrough: the Category module](#walkthrough-the-category-module)
- [Authentication and refresh tokens](#authentication-and-refresh-tokens)
- [Roles and permissions](#roles-and-permissions)
- [Database](#database)
- [Responses and errors](#responses-and-errors)
- [Shared services](#shared-services): files, email, notifications, jobs, audit log
- [OpenAPI and the frontend](#openapi-and-the-frontend)
- [Decisions](#decisions-adr-summary) · [Dependencies](#dependencies)

## Principles

- **Reusable core, pluggable features.** `core/` (HTTP building blocks) and `infrastructure/` (database, logging, mail, storage, jobs) know nothing about your business. Features live in `modules/` and plug in through one registry.
- **Configuration over code.** Everything project-specific comes from validated environment variables. Optional providers need no credentials while they are off.
- **Simple and explicit.** No dependency-injection container, no base classes, no decorators. A new abstraction needs at least two real users.
- **Fail fast, fail safe.** The app refuses to start with invalid settings. Destructive database commands sit behind several guards.

## Folders and responsibilities

```
src/
├── server.ts                  starts the HTTP server, graceful shutdown
├── seed.ts                    roles, permissions, first admin, sample data
├── app.ts                     createApp(): builds the Express app (tests use it without listening)
├── openapi.ts                 collects the API document from every module
├── config/                    env.ts validates variables → index.ts exports the typed `config`
├── core/                      project-agnostic HTTP building blocks
│   ├── http/                  AppError, response envelopes, list queries, validated handler
│   ├── middleware/            request id, security headers, CORS, rate limits, CSRF, error handler
│   ├── openapi/               OpenAPI 3.1 builder (Zod → JSON Schema)
│   ├── security/              password hashing (Argon2id), random tokens
│   └── utils/                 durations, slugs
├── infrastructure/            connections to the outside world
│   ├── database/              Prisma client, transactions, health check, test-reset guard
│   ├── jobs/                  defineJob / defineSchedule (inline or pg-boss)
│   ├── logger/                pino, with secrets redacted
│   ├── mail/                  queueMail, templates, drivers (log, smtp, mailpit)
│   ├── rate-limit/            where to plug in a shared rate-limit store
│   └── storage/               local, S3 and Cloudinary drivers, file-type detection
├── modules/                   features, one folder each
│   ├── registry.ts            ← the list of active modules
│   ├── module.types.ts        the AppModule contract, definePermissions()
│   ├── shared/route.ts        route(): one declaration → route, auth, validation, docs
│   ├── auth/  users/  rbac/  files/  notifications/  audit/  health/
│   └── categories/            ★ sample module (removable)
└── generated/prisma/          generated client (not in Git)
openapi/openapi.json           exported API document (in Git; the frontend generates types from it)
prisma/                        schema.prisma and migrations/
scripts/                       setup, OpenAPI export, test-database reset
tests/integration/             tests that need a real database
```

**Import rules** (ESLint enforces the second):

| Layer                            | May import                                              |
| -------------------------------- | ------------------------------------------------------- |
| `server.ts`, `seed.ts`, `app.ts` | everything                                              |
| `core/`, `infrastructure/`       | `config` and each other, **never** `modules/`           |
| `modules/<name>/`                | the layers above, and other modules' exported functions |

## Request lifecycle

```mermaid
sequenceDiagram
    participant B as Browser
    participant N as Next.js (frontend)
    participant M as Middleware
    participant R as route()
    participant S as Service
    participant P as Repository / Prisma
    participant D as PostgreSQL
    B->>N: GET /api/v1/categories?page=1 (Bearer token)
    N->>M: same request, forwarded (rewrite)
    M->>M: request id, log, headers, CORS, rate limit, JSON
    M->>R: /api/v1 → categories router
    R->>D: authenticate: user, roles, permissions, session
    R->>R: authorize, validate with Zod
    R->>S: handle() → listCategories(query)
    S->>P: where, orderBy, paging
    P->>D: SELECT … / count
    D-->>B: { success, data, meta }
    Note over M,R: Any thrown error → error handler → { success: false, error, requestId }
```

## Middleware

Order matters; it is set in `src/app.ts`.

| #   | Middleware                     | Purpose                                                                                  |
| --- | ------------------------------ | ---------------------------------------------------------------------------------------- |
| 1   | `requestId`                    | Gives each request an id, returned as `X-Request-ID` and written to the logs             |
| 2   | `pino-http`                    | One log line per request. Tokens in URLs and headers are masked.                         |
| 3   | `securityHeaders` (helmet)     | CSP, HSTS, `nosniff`, frame protection                                                   |
| 4   | `corsPolicy`                   | Allows only the configured origins                                                       |
| 5   | `/health` routes               | Before the rate limit, so probes are never blocked                                       |
| 6   | `globalRateLimit`              | Requests per IP                                                                          |
| 7   | `express.json`, `cookieParser` | Parse the body (at most 1 MB) and cookies                                                |
| 8   | module routers                 | Per route, added by `route()`: authentication → permission → limits/uploads → validation |
| 9   | `notFound`, `errorHandler`     | Turn unknown routes and every error into the standard error response                     |

Add app-wide middleware in `src/app.ts`. For a single route, pass `middleware: [...]` to `route()`.

## Controllers, services, repositories

| File              | Job                                                                                      | Must not                          |
| ----------------- | ---------------------------------------------------------------------------------------- | --------------------------------- |
| `*.routes.ts`     | The controller. Declares the endpoint and translates between HTTP and the service.       | contain business rules or queries |
| `*.service.ts`    | Business rules. Throws `AppError` for expected failures, writes the audit log.           | know about `req` and `res`        |
| `*.repository.ts` | Prisma queries. Optionally takes a transaction client.                                   | decide anything                   |
| `*.schemas.ts`    | Zod schemas for requests **and** responses. They validate and generate the API document. | —                                 |

Small modules may skip the repository; add it when queries are shared or get in the way of reading the service.

## Walkthrough: the Category module

One feature, from the database to the screen. Use it as the pattern for your own modules ([NEW_MODULE_GUIDE.md](NEW_MODULE_GUIDE.md)).

```mermaid
flowchart LR
    subgraph Backend
        DB[(categories table)] --- A[schema.prisma]
        A --> REPO[category.repository]
        REPO --> SVC[category.service]
        SVC --> RT[category.routes]
        SCH[category.schemas] --> RT
        PERM[category.permissions] --> RT
        RT --> OAS[openapi.json]
    end
    subgraph Frontend
        OAS --> TYPES[schema.d.ts]
        TYPES --> API[categories.api.ts]
        API --> PAGE[categories-page.tsx]
        PAGE --> DLG[category-dialog.tsx]
    end
```

| Step | File                                | What happens when someone adds a category                                                                          |
| ---- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| 1    | `prisma/schema.prisma` → `Category` | The table, its unique `slug` and its indexes                                                                       |
| 2    | `category.schemas.ts`               | `createCategorySchema` trims and checks `name`, `slug`, `description`. Unknown fields are refused.                 |
| 3    | `category.permissions.ts`           | Declares `categories:create`. The seed stores it and gives it to `admin`.                                          |
| 4    | `category.routes.ts`                | `route({ method: 'post', auth: 'bearer', permissions: [P.create], … })` checks the token, the permission, the body |
| 5    | `category.service.ts`               | Derives the slug, saves, turns a duplicate into `409` with the field name, records `category.created`              |
| 6    | `category.repository.ts`            | `prisma.category.create(…)` returning only the public columns                                                      |
| 7    | `index.ts` + `registry.ts`          | Plug the module in at `/api/v1/categories`                                                                         |
| 8    | `openapi/openapi.json`              | `npm run openapi:export` updates the contract; the frontend runs `openapi:sync`                                    |
| 9    | frontend `features/categories`      | The form submits, the list refreshes itself, a `409` appears on the _Name_ field                                   |

## Authentication and refresh tokens

Two tokens: a short **access token** (15 minutes, in browser memory, sent as `Authorization: Bearer`) and a long **refresh token** (7 days, in a cookie JavaScript can't read). Each refresh replaces the refresh token. If an old one is used again, someone may have copied it, so the whole session is ended.

```mermaid
sequenceDiagram
    participant F as Frontend
    participant A as API
    participant D as Database
    F->>A: POST /auth/login
    A->>D: check password, store hash of refresh token T1
    A-->>F: access token + cookie T1
    F->>A: GET /categories (access token)
    A-->>F: 401 TOKEN_EXPIRED (after 15 minutes)
    F->>A: POST /auth/refresh (cookie T1)
    A->>D: revoke T1, store T2
    A-->>F: new access token + cookie T2
    F->>A: GET /categories (retried once)
    Note over A,D: T1 used again later → theft suspected → all tokens of this session revoked
```

The access token contains no roles. `authenticate` loads the user, roles, permissions and session from the database on every request, so deactivating someone or changing a role works immediately. All flows and edge cases: [docs/AUTH.md](docs/AUTH.md).

## Roles and permissions

- A **permission** is a string like `categories:create`, declared in the module's code with `definePermissions`.
- A **role** is a named set of permissions stored in the database. `admin` always has all of them. Administrators create more roles in the app.
- Code checks **permissions, never role names**: `permissions: [P.create]` on a route, or `hasPermission(auth, key)` inside a handler.
- `npm run db:seed` copies declared permissions to the database. **Run it after adding a module or a permission.**
- People can't grant permissions they don't have, change their own role, or remove the last administrator ([docs/API.md](docs/API.md#roles-and-permissions-apiv1)).

## Database

Schema, indexes, migrations, seeding and the test-database guard: [docs/DATABASE.md](docs/DATABASE.md).

- `infrastructure/database/prisma.ts` exports the one `prisma` client. It connects on first use, so the API starts without a database and `/health/ready` reports the problem.
- The running API uses `DATABASE_URL` (pooled on Neon). Prisma commands use `DIRECT_URL`.
- `withTransaction(async (tx) => …)` groups writes that must succeed or fail together. Pass `tx` on to repositories and `recordAudit`.

## Responses and errors

| Case  | Body                                                                                     | Helper                                            |
| ----- | ---------------------------------------------------------------------------------------- | ------------------------------------------------- |
| One   | `{ "success": true, "data": { … } }`                                                     | `sendOk`, `sendCreated`                           |
| List  | `{ "success": true, "data": [ … ], "meta": { page, pageSize, totalItems, totalPages } }` | `sendPaginated`                                   |
| Empty | status 204                                                                               | `sendNoContent`                                   |
| Error | `{ "success": false, "error": { code, message, details? }, "requestId" }`                | `throw AppError.notFound('Category')` and similar |

Throw an `AppError` for every failure you expect. The central error handler also translates validation errors (`400`), unique-constraint violations (`409`), missing records (`404`) and database outages (`503`). Anything else becomes a `500` without internal details; find the cause in the log by `requestId`.

## Shared services

All of them are documented with examples in [docs/SERVICES.md](docs/SERVICES.md).

| Service         | Use it with                             | How it works                                                                                              |
| --------------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Files           | `attachFile`, `storeFile`, `detachFile` | Streamed to a temporary file, checked by content, stored by the chosen driver; unused uploads are removed |
| Email           | `queueMail(template(…))`                | Branded templates, sent in the background with retries                                                    |
| Notifications   | `notify(userId, { … })`                 | Shown in the app, optionally also emailed                                                                 |
| Background jobs | `defineJob`, `defineSchedule`           | In the API process, or a durable PostgreSQL queue                                                         |
| Audit log       | `recordAudit({ action, entityId, … })`  | Who did what, when, from where. Secret-looking values are removed.                                        |

## OpenAPI and the frontend

```mermaid
flowchart LR
    Z[Zod schemas + route] -->|npm run openapi:export| J[openapi/openapi.json]
    J -->|npm run openapi:sync| C[copy in the frontend]
    C --> T[TypeScript types]
```

Because one declaration produces the route, its checks and its documentation, they can't disagree. A test fails when a route bypasses `route()`, and `npm run openapi:check` fails when the exported file is out of date.

## Decisions (ADR summary)

| #   | Decision                                                       | Rationale                                                                                                                                                                                     |
| --- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Prisma 7 (pinned 7.10.1) over TypeORM                          | Type safety, migration workflow, Neon support. npm's `latest` tag points at an 8.0 RC, so it's pinned explicitly.                                                                             |
| 2   | Express 5                                                      | Async errors propagate natively. Stable and familiar.                                                                                                                                         |
| 3   | Zod 4 for env, requests and OpenAPI                            | One schema language. Generated docs can't drift from validation.                                                                                                                              |
| 4   | ESM + `NodeNext`, `.js` import suffixes, tsx in dev            | Standard Node ESM. Build is plain `tsc`.                                                                                                                                                      |
| 5   | TypeScript ~6.0                                                | `typescript-eslint` / `eslint-config-next` peer-require `<6.1`, so TS 7 is not usable yet.                                                                                                    |
| 6   | Node 24 LTS                                                    | Node 20 is EOL, and current helmet/vitest/msw/pg-boss need ≥22.                                                                                                                               |
| 7   | No dotenv                                                      | Node's `--env-file-if-exists` and `process.loadEnvFile` cover it. Already-set variables always win.                                                                                           |
| 8   | UUID v7 keys, snake_case DB names                              | Time-ordered (index-friendly). Readable SQL for reporting tools.                                                                                                                              |
| 9   | Permissions declared in code, synced by seed                   | Reviewable in PRs. Removing a module removes its permissions.                                                                                                                                 |
| 10  | `sslmode=verify-full` in templates                             | The `pg` driver already treats `require` as `verify-full` and warns. Explicit is clearer. Neon supports it.                                                                                   |
| 11  | Access JWT (HS256, in memory) + opaque rotating refresh cookie | Short-lived stateless access; refresh tokens are revocable and stored hashed; rotation with reuse detection and a concurrency grace window.                                                   |
| 12  | No roles/permissions inside the JWT                            | Loaded per request, so deactivation and permission changes are immediate. The cost is a few indexed lookups per authenticated request.                                                        |
| 13  | Permission-based checks only                                   | Roles are data (bundles). Code references typed permission constants from `definePermissions`, never role names.                                                                              |
| 14  | CSRF via JSON content type + Origin allowlist + SameSite       | No CSRF token round trip is needed for the two cookie endpoints. Bearer endpoints are not CSRF-prone.                                                                                         |
| 15  | In-memory rate-limit store                                     | Zero infrastructure. Per instance: replace `createRateLimitStore` when scaling horizontally ([SERVICES.md](docs/SERVICES.md#rate-limit-store-for-multiple-instances)).                        |
| 16  | `route()` drives routing, enforcement, validation and OpenAPI  | One declaration per endpoint; a test fails if a route bypasses it, so docs can't drift.                                                                                                       |
| 17  | Zod 4 native `z.toJSONSchema` for OpenAPI 3.1                  | No extra dependency; OpenAPI 3.1 is JSON Schema 2020-12, which Zod emits natively.                                                                                                            |
| 18  | S3 via `aws4fetch`, Cloudinary via its signed REST API         | Zero-dependency SigV4 and SHA-1 signing instead of two large SDKs; covered by tests with a fake `fetch` and Cloudinary's documented signature example.                                        |
| 19  | Content-based upload validation                                | Magic bytes / UTF-8 check decide the type; client MIME type and extension are ignored; keys are generated.                                                                                    |
| 20  | Inline jobs by default, pg-boss optional                       | No infrastructure for small projects; durable queue in the existing PostgreSQL when needed. Mails with secret links never enter the queue.                                                    |
| 21  | Last-admin protection via row lock                             | `SELECT … FOR UPDATE` on the admin role serializes concurrent deactivations/role changes, so the last active admin can't be removed by a race.                                                |
| 22  | Private/public storage split, per-row driver                   | Cloudinary URLs bypass authorization, so it may hold only public files (`STORAGE_PUBLIC_DRIVER`). Each file row keeps the driver that stored it, so changing the default never strands files. |
| 23  | Uploads streamed via temp files                                | multer disk storage + streaming type detection and driver uploads: memory stays flat for large files; temp files are removed when the response ends.                                          |
| 24  | Custom roles; system roles read-only                           | Roles are data, managed through the API within escalation rules. `admin`/`user` stay seed-managed so `admin` always holds every permission and last-admin protection holds.                   |

## Dependencies

Versions were checked with `npm view` (version, peer ranges, engines) before installing, on 2026-12-16 and 2026-12-17. `package-lock.json` pins exact versions.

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
| multer                                                                                         | 2.5.0                                    | multipart parsing with streaming limits                  |
| nodemailer                                                                                     | 10.6.7                                   | SMTP/Mailpit mail driver, lazy-loaded                    |
| pg-boss                                                                                        | 12.42.2                                  | Optional durable job queue, lazy-loaded                  |
| swagger-ui-express                                                                             | 5.0.1                                    | Swagger UI at `/api/docs`                                |
| aws4fetch                                                                                      | 1.0.20                                   | SigV4 signing for the S3 driver, zero deps               |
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
