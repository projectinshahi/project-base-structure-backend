# Backend Starter

Reusable, production-oriented REST API foundation: **Node.js 24 · Express 5 · TypeScript (strict) · Prisma 7 · PostgreSQL (Neon or any provider) · Zod · Vitest**.

Clone it, run `npm run setup`, connect a database, and start building features. Project-specific values live in environment variables. Nothing in the code is tied to one company or client.

> **Status:** foundation and database architecture are in place. Authentication, RBAC endpoints, shared services (mail, storage, jobs, audit, notifications), Swagger and the Category CRUD are being added in subsequent phases.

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

## Project structure

```
src/
├── server.ts / seed.ts        composition roots (process entry points)
├── app.ts                     createApp(): Express app without listen (used by tests)
├── config/                    env.ts (Zod validation) → index.ts (typed `config`, the only config import)
├── core/                      project-agnostic HTTP building blocks
│   ├── http/                  AppError + error codes, response envelope helpers
│   ├── middleware/            request-id, error-handler, not-found
│   ├── security/              password hashing (argon2id)
│   └── utils/
├── infrastructure/            adapters to the outside world
│   ├── database/              prisma client, transactions, health check, destructive-op safety guard
│   └── logger/                pino with redaction
├── modules/                   features; registered in modules/registry.ts
│   ├── module.types.ts        AppModule contract (router + permissions + sample seed)
│   ├── health/  rbac/  users/
│   └── categories/            ★ sample module (removable)
└── generated/prisma/          Prisma client (generated, git-ignored)
prisma/                        schema.prisma + migrations/
scripts/                       setup.ts, db-test-reset.ts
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

## Testing

- `npm test` runs DB-free unit tests: config validation, error mapping, envelopes, health, the safety guard, setup merge logic, and the module registry.
- `npm run test:integration` needs a **separate** test database. Copy `.env.test.example` to `.env.test` (or run `npm run setup -- --test`), set its URL, then deliberately set `TEST_DATABASE_RESET_ALLOWED=true`. The suite resets that database on every run, behind the guard described in [docs/DATABASE.md](docs/DATABASE.md#test-database-and-safety-guard).

## Further documentation

- [ARCHITECTURE.md](ARCHITECTURE.md): layers, decisions, dependencies
- [docs/DATABASE.md](docs/DATABASE.md): connection, schema, migrations, seeding, test DB guard
- [docs/ENVIRONMENT.md](docs/ENVIRONMENT.md): every environment variable
