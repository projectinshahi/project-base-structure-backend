# CLAUDE.md

REST API starter: Node 24, Express 5, TypeScript strict (ESM, imports end in `.js`), Prisma 7 on PostgreSQL (Neon), Zod 4, Vitest. The frontend is a separate repository that generates its types from `openapi/openapi.json`.

## Commands

- `npm run verify`: lint, format check, types, unit tests, build. Must pass before you call work done.
- One test file: `npx vitest run --project unit <path>`
- After changing an endpoint or response schema: `npm run openapi:export`
- After changing `prisma/schema.prisma`: `npm run db:generate`
- Needs a database (ask first): `db:migrate:*`, `db:seed`, `db:test:reset`, `test:integration`

## Architecture rules

- Features live in `src/modules/<name>/` and are registered in `src/modules/registry.ts`. `src/core` and `src/infrastructure` never import from `modules/`.
- Declare every endpoint with `route()` (`src/modules/shared/route.ts`). Never call `router.get()` and friends directly; a test fails if you do.
- `*.routes.ts` translates HTTP only. Rules go in `*.service.ts`, queries in `*.repository.ts`, Zod schemas in `*.schemas.ts`.
- Check permissions (`categories:create`), never role names. Declare them with `definePermissions`.
- Throw `AppError.*` for expected failures. Never send an error response by hand.
- Answer with `sendOk`, `sendCreated`, `sendNoContent`, `sendPaginated`.
- Lists use `listQuery()`, `orderBy()`, `paging()`, `search()`.
- Record changes with `recordAudit`. Writes that belong together go in `withTransaction`; pass `tx` along.
- Read settings from `config`, never from `process.env`. A new variable goes in `src/config/env.ts`, `src/config/index.ts`, `.env.example` and `ENV_SETUP.md`.

## Creating a module

Follow `NEW_MODULE_GUIDE.md`, with `src/modules/categories/` as the model. Include `*.http.test.ts` covering 400, 401, 403, 404, 409 and success.

## Coding standards

- Smallest change that works. Reuse helpers in `src/core` before writing new ones. No new dependency without asking.
- No `any`, no non-null assertions, no unused code. Comments say why, not what.
- Tests may mock repositories, mail and storage. The app itself must never contain a mock database or a way around authentication.

## Safety

- Never read, print or edit `.env`, `.env.test`, `PRIVATE_ENV.md`, keys or certificates. Talk about variables by name. Hooks enforce this.
- Never run `prisma migrate reset`, `db push`, or any command against a database the user has not named in this conversation.
- Never edit a migration that has been applied. Create a new one.
- Don't commit, push or deploy unless asked.
- If something couldn't be run (for example, no database), say so. Never report it as passed.

## Where to look

`ARCHITECTURE.md` (request lifecycle, decisions) · `docs/SERVICES.md` (route(), lists, files, mail, jobs, audit) · `docs/AUTH.md` · `docs/DATABASE.md` · `TESTING.md`
