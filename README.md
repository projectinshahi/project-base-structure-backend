# Backend Starter

Reusable, production-oriented REST API foundation: **Node.js 24 · Express 5 · TypeScript (strict) · Prisma 7 · PostgreSQL (Neon or any provider) · Zod · Vitest**.

Clone it, run `npm run setup`, connect a database, and start building features. Project-specific values live in environment variables. Nothing in the code is tied to one company or client.

> **Status:** foundation, database architecture, authentication, authorization, HTTP security, user/role management and the shared services (files, mail, notifications, audit logs, background jobs, OpenAPI/Swagger) are in place. The Category CRUD sample comes in Phase 7. Database-backed verification is pending until a Neon database is connected (see TASKS.md).

## Contents

- [Prerequisites](#prerequisites)
- [Quick start](#quick-start)
- [Scripts](#scripts)
- [Project structure](#project-structure)
- [API conventions](#api-conventions)
- [Testing](#testing)
- [Further documentation](#further-documentation)

## Prerequisites

| Tool       | Version                   | Notes                                                                      |
| ---------- | ------------------------- | -------------------------------------------------------------------------- |
| Node.js    | **24.x** (see `.nvmrc`)   | `nvm install && nvm use`. Node 20 is EOL.                                  |
| npm        | 11.x (ships with Node 24) | npm 11 blocks dependency install scripts unless approved (see below).      |
| PostgreSQL | 15+                       | **Neon** is recommended. Any PostgreSQL works. Docker is **not** required. |

### Approved install scripts

npm 11 blocks dependency install scripts unless they are approved. The approvals are committed in `package.json` → `allowScripts`:

| Package                     | Why its install script is needed     |
| --------------------------- | ------------------------------------ |
| `argon2`                    | Native password-hashing binding      |
| `prisma`, `@prisma/engines` | Prisma CLI and schema engine         |
| `esbuild`                   | Platform binary used by `tsx`/Vitest |

`fsevents` is explicitly denied. It is macOS-only and ships prebuilt.

When a new dependency needs a script, review it, then run `npm install-scripts approve <pkg>`.

## Quick start

```bash
nvm use                       # Node 24
npm ci                        # installs deps + generates the Prisma client (postinstall)
npm run setup                 # creates .env safely (never overwrites existing values)
# edit .env → DATABASE_URL / DIRECT_URL (Neon: pooled / direct connection strings)
npm run db:migrate:deploy     # apply migrations
npm run db:seed               # roles, permissions, optional admin, dev sample data
npm run dev                   # http://localhost:4000/health
```

Running without a database? Everything except migrations, seeding, readiness and integration tests works without one. See [docs/DATABASE.md](docs/DATABASE.md#working-without-a-database).

## Scripts

| Script                                                    | What it does                                                                                                                                                                                                             |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `setup`                                                   | Safe, repeatable initialization. Creates `.env` (and `.env.test` with `--test`). Only appends missing keys. Generates secrets. Never prints or overwrites values. Flags: `--yes`, `--test`, `--name=<pkg>`, `--migrate`. |
| `dev`                                                     | Watch mode via `node --watch --import tsx`, loading `.env`                                                                                                                                                               |
| `build` / `start`                                         | Compile to `dist/` / run the compiled server                                                                                                                                                                             |
| `lint`, `lint:fix`, `format`, `format:check`, `typecheck` | Code quality                                                                                                                                                                                                             |
| `test`                                                    | Unit tests. **No database needed.**                                                                                                                                                                                      |
| `test:integration`                                        | Integration tests against the isolated **test** database (`.env.test`)                                                                                                                                                   |
| `test:coverage`                                           | Unit tests with coverage                                                                                                                                                                                                 |
| `verify`                                                  | lint + format check + typecheck + unit tests + build                                                                                                                                                                     |
| `db:generate`, `db:validate`, `db:format`                 | Prisma client / schema tooling (no DB needed)                                                                                                                                                                            |
| `db:migrate:dev` / `db:migrate:create`                    | Create (and apply) a migration in development                                                                                                                                                                            |
| `db:migrate:deploy` / `db:migrate:status`                 | Apply / inspect migrations (CI, production)                                                                                                                                                                              |
| `db:seed` / `db:seed:prod`                                | Idempotent seed (TypeScript / compiled)                                                                                                                                                                                  |
| `db:test:reset`                                           | **Guarded** reset of the test database (5 safety layers)                                                                                                                                                                 |
| `db:studio`                                               | Prisma Studio                                                                                                                                                                                                            |
| `openapi:export` / `openapi:check`                        | Write `openapi/openapi.json` (no database or server needed) / fail if it is out of date                                                                                                                                  |

## Project structure

```
src/
├── server.ts / seed.ts        composition roots (process entry points)
├── app.ts                     createApp(): Express app without listen (used by tests)
├── config/                    env.ts (Zod validation) → index.ts (typed `config`, the only config import)
├── core/                      project-agnostic HTTP building blocks
│   ├── http/                  AppError + error codes, envelopes, list-query (paging/search/sort/filters), request context
│   ├── http/handler.ts        typed Zod validation wrapper for routes
│   ├── openapi/               OpenAPI 3.1 builder (Zod → JSON Schema)
│   ├── middleware/            request-id, error-handler, not-found, security (helmet, CORS, rate limits, CSRF)
│   ├── security/              password hashing (argon2id), opaque tokens
│   └── utils/
├── infrastructure/            adapters to the outside world
│   ├── database/              prisma client, transactions, health check, destructive-op safety guard
│   ├── jobs/                  defineJob / defineSchedule (inline or pg-boss)
│   ├── logger/                pino with redaction
│   ├── mail/                  queueMail/sendMail (log | smtp | mailpit) + branded templates
│   ├── rate-limit/            rate-limit store extension point
│   └── storage/               local | s3 | cloudinary drivers, content-type detection
├── modules/                   features; registered in modules/registry.ts
│   ├── module.types.ts        AppModule contract (router + permissions + sample seed)
│   ├── shared/route.ts        route(): one spec → route + auth + validation + OpenAPI
│   ├── auth/                  sessions, passwords, email verification, authenticate/authorize
│   ├── users/                 user administration + own profile/avatar
│   ├── rbac/                  roles & permissions API, escalation guards
│   ├── files/                 uploads, downloads, file lifecycle + cleanup
│   ├── notifications/         in-app notifications, notify()
│   ├── audit/                 recordAudit() + audit-log API
│   ├── health/
│   └── categories/            ★ sample module (removable)
├── openapi.ts                 assembles the API document from every module
└── generated/prisma/          Prisma client (generated, git-ignored)
openapi/openapi.json           exported OpenAPI document (committed; frontend types are generated from it)
prisma/                        schema.prisma + migrations/
scripts/                       setup.ts, db-test-reset.ts, openapi-export.ts
tests/integration/             DB-backed tests (+ guarded global setup)
```

Layering rules:

- `core/` and `infrastructure/` never import from `modules/`. ESLint enforces this.
- Controllers stay HTTP-only. Services hold business rules. Repositories hold queries.

See [ARCHITECTURE.md](ARCHITECTURE.md).

## API conventions

- **Versioned base path:** `/api/v1`.
- **Probes (unversioned):** `GET /health` (liveness) and `GET /health/ready` (database reachable).
- **Success:** `{ "success": true, "data": … }`. Lists add `"meta": { page, pageSize, totalItems, totalPages }`.
- **Error:** `{ "success": false, "error": { code, message, details? }, "requestId" }`. Error codes are listed in `src/core/http/app-error.ts`.
- Every response carries an `X-Request-ID` header, which also appears in the logs.
- **Auth:** `Authorization: Bearer <accessToken>`. The refresh token lives only in an httpOnly cookie. Endpoints, flows and RBAC usage are in [docs/AUTH.md](docs/AUTH.md).
- **Lists:** `page`, `pageSize` (≤ 100), `q`, `sort` (`field` / `-field`), `createdFrom`/`createdTo` and per-endpoint filters. Unknown query parameters → `400`.
- **Docs:** Swagger UI at `/api/docs` (outside production by default); every endpoint in [docs/API.md](docs/API.md).

## Testing

- `npm test` runs DB-free unit tests:
  - config validation, error mapping, envelopes, health, the safety guard, setup merge logic and the module registry;
  - auth: token, session rotation and reuse, flows and flags, HTTP-level security, RBAC guards;
  - services: list queries, content-type detection, storage drivers and registry (temp directory; fake `fetch` or a loopback server for S3/Cloudinary — no external network), role management rules, jobs (retries/backoff), mail templates and log driver, audit sanitizer, users/files services, HTTP-level enforcement for every new endpoint, OpenAPI completeness and freshness.

  Only repositories, Prisma, mail transport, audit writer and provider HTTP calls are mocked, and only in isolated unit tests.

- `npm run test:integration` needs a **separate** test database. Copy `.env.test.example` to `.env.test` (or run `npm run setup -- --test`), set its URL, then deliberately set `TEST_DATABASE_RESET_ALLOWED=true`. The suite resets that database on every run, behind the guard described in [docs/DATABASE.md](docs/DATABASE.md#test-database-and-safety-guard).

## Further documentation

- [ARCHITECTURE.md](ARCHITECTURE.md): layers, decisions, dependencies
- [docs/DATABASE.md](docs/DATABASE.md): connection, schema, migrations, seeding, test DB guard
- [docs/ENVIRONMENT.md](docs/ENVIRONMENT.md): every environment variable
- [docs/AUTH.md](docs/AUTH.md): auth endpoints, token/session lifecycle, RBAC usage, security measures
- [docs/API.md](docs/API.md): every endpoint, permissions, status codes, OpenAPI export
- [docs/SERVICES.md](docs/SERVICES.md): reusable services (route(), list queries, files, mail, notifications, audit, jobs, rate-limit store) with examples
