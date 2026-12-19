# Developer guide

Day-to-day work in this repository. First time here? Do [NEW_PROJECT_SETUP.md](NEW_PROJECT_SETUP.md) first, or the short version in the [README](README.md#quick-start) if the project already exists.

## Your first day

1. Get the API running and sign in through Swagger ([setup, steps 11–12](NEW_PROJECT_SETUP.md#11-start-both-apps)).
2. Read [Request lifecycle](ARCHITECTURE.md#request-lifecycle) and the [Category walkthrough](ARCHITECTURE.md#walkthrough-the-category-module).
3. Open `src/modules/categories/` and follow one request from `category.routes.ts` to `category.repository.ts`.
4. Change something small, run `npm run verify`, and open a pull request ([GIT_WORKFLOW.md](GIT_WORKFLOW.md)).

## Commands

| Command                                           | What it does                                                                        | Database |
| ------------------------------------------------- | ----------------------------------------------------------------------------------- | -------- |
| `npm run setup`                                   | Creates or completes `.env`. Safe to repeat. [Flags](ENV_SETUP.md#first-time-setup) | no       |
| `npm run dev`                                     | Starts the API and restarts it on every change                                      | optional |
| `npm run build`, `npm start`                      | Compiles to `dist/`, runs the compiled API                                          | optional |
| `npm run lint`, `lint:fix`                        | ESLint                                                                              | no       |
| `npm run format`, `format:check`                  | Prettier                                                                            | no       |
| `npm run typecheck`                               | TypeScript                                                                          | no       |
| `npm test`, `test:watch`, `test:coverage`         | Unit and HTTP tests                                                                 | no       |
| `npm run test:integration`                        | Tests against the **test** database, which they wipe                                | **test** |
| `npm run verify`                                  | lint, format check, types, tests, build. Run it before every push.                  | no       |
| `npm run db:generate`, `db:validate`, `db:format` | Prisma client and schema file                                                       | no       |
| `npm run db:migrate:dev -- --name <change>`       | Creates a migration from schema changes and applies it                              | dev      |
| `npm run db:migrate:create -- --name <change>`    | Creates a migration without applying it, so you can edit the SQL                    | dev      |
| `npm run db:migrate:deploy`, `db:migrate:status`  | Applies existing migrations, shows their state                                      | yes      |
| `npm run db:seed`, `db:seed:prod`                 | Permissions, roles, first administrator, sample data (TypeScript / compiled)        | yes      |
| `npm run db:studio`                               | Browse the data in a browser                                                        | yes      |
| `npm run db:test:reset`                           | Wipes and rebuilds the **test** database, behind five safety checks                 | **test** |
| `npm run openapi:export`, `openapi:check`         | Writes `openapi/openapi.json`, or checks that it is current                         | no       |

## Common tasks

| Task                             | How                                                                                                                                                                                                 |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pull a teammate's changes        | `git pull`, `npm ci`, `npm run setup` (new variables), `npm run db:migrate:deploy`, `npm run db:seed`                                                                                               |
| Add an endpoint                  | [NEW_MODULE_GUIDE.md](NEW_MODULE_GUIDE.md#5-routes-brandroutests)                                                                                                                                   |
| Add a module                     | [NEW_MODULE_GUIDE.md](NEW_MODULE_GUIDE.md)                                                                                                                                                          |
| Add a column                     | `schema.prisma` → `db:migrate:dev` → `db:generate` → add it to the repository's `select`, the schemas and the service → `openapi:export`                                                            |
| Add a permission                 | `*.permissions.ts` → use it in `route()` → `npm run db:seed` → `npm run openapi:export`                                                                                                             |
| Add an environment variable      | `src/config/env.ts` → `src/config/index.ts` → `.env.example` → [ENV_SETUP.md](ENV_SETUP.md)                                                                                                         |
| Protect an endpoint              | `auth: 'bearer'` and `permissions: [...]` in `route()`                                                                                                                                              |
| Return an error                  | `throw AppError.conflict('…', [{ field: 'name', message: '…' }])`                                                                                                                                   |
| Send an email, notify, run a job | [docs/SERVICES.md](docs/SERVICES.md)                                                                                                                                                                |
| Add a dependency                 | Check that the platform or an installed package doesn't already do it. `npm install <pkg>`, run `npm audit`, and commit `package-lock.json`. Blocked install script? See [below](#install-scripts). |

## Conventions

- TypeScript strict. No `any`, no `!` assertions; ESLint refuses both.
- Files are `kebab-case` or `<entity>.<role>.ts` (`category.service.ts`). Imports end in `.js` (Node ES modules).
- Validate at the edge with Zod, then trust the types inside.
- Comments explain _why_, not _what_.
- Never read `process.env` outside `src/config/env.ts` and scripts. Never log request bodies or tokens.
- One helper beats two copies, but don't build an abstraction for a single use.

## Working without a database

The API starts, and `/health`, Swagger, unit tests, lint and builds work. Endpoints that need data answer `503`. Migrations, the seed and integration tests need a real database.

## Debugging

- **Find a failed request:** copy `requestId` from the error answer and search the terminal for it.
- **More detail:** `LOG_LEVEL=debug npm run dev`.
- **Emails:** with `MAIL_DRIVER=log` the full text, including links, is in the terminal.
- **Debugger:** `node --env-file=.env --inspect --import tsx src/server.ts`, then attach your editor or `chrome://inspect`.
- **One test:** `npx vitest run --project unit src/modules/users/users.service.test.ts -t "part of the name"`.

## Install scripts

npm 11 runs a dependency's install script only when it is approved. The approvals are in `package.json` → `allowScripts`:

| Package                                  | Why                                        |
| ---------------------------------------- | ------------------------------------------ |
| `argon2`                                 | native password-hashing code               |
| `prisma`, `@prisma/engines`              | Prisma's command line and schema engine    |
| `esbuild`                                | binary used by `tsx` and Vitest            |
| `fsevents`, `@scarf/scarf` (**refused**) | not needed; the second one sends telemetry |

For a new package that needs one, read the script first, then run `npm install-scripts approve <pkg>`.

## Working with Claude Code

The repository is prepared for [Claude Code](https://claude.com/claude-code), and works the same without it.

```bash
npm install -g @anthropic-ai/claude-code
cd acme-api && claude
```

| File                    | Purpose                                                                         |
| ----------------------- | ------------------------------------------------------------------------------- |
| `CLAUDE.md`             | Architecture rules and commands. Claude reads it at the start of every session. |
| `.claude/settings.json` | Blocks access to `.env` files and keys, and turns on the hooks below            |
| `.claude/hooks/`        | The hook scripts: plain Node, no dependencies                                   |

**Hooks** run automatically at fixed moments:

| When                       | Script                | What it does                                                                             |
| -------------------------- | --------------------- | ---------------------------------------------------------------------------------------- |
| before a file or shell use | `protect-secrets.mjs` | Refuses to read or change `.env`, `.env.*`, `PRIVATE_ENV.md`, keys and certificates      |
| after an edit              | `post-edit.mjs`       | Formats the file with Prettier and runs ESLint on it. Problems go back to Claude to fix. |
| when Claude finishes       | `on-stop.mjs`         | If code changed: type check and the tests related to the changed files                   |

- Claude Code asks you to trust the folder the first time. Read `.claude/` before you agree, as with any repository.
- Turn the formatting and test hooks off for one session with `CLAUDE_HOOKS=off claude`, or for good, only for you, with `{ "env": { "CLAUDE_HOOKS": "off" } }` in `.claude/settings.local.json`. Secret protection stays on.
- Personal settings belong in `.claude/settings.local.json`, which Git ignores.
- The hooks are a safety net, not a security boundary. Keep production secrets off development machines.

Useful first prompts:

- "Explain how a request to GET /categories is handled, with file names."
- "Add a `brands` module following NEW_MODULE_GUIDE.md. Stop before the migration."
- "Run npm run verify and fix what fails."

Review what it writes as you would a colleague's pull request, above all migrations, permissions and anything in `auth/`.
