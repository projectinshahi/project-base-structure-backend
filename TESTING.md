# Testing

| Kind             | Command                    | Needs                        | Answers                                                             |
| ---------------- | -------------------------- | ---------------------------- | ------------------------------------------------------------------- |
| Unit and HTTP    | `npm test`                 | nothing                      | Do the rules, validation, permissions and error answers work?       |
| Integration      | `npm run test:integration` | a separate **test** database | Do queries, constraints, transactions and locks work in PostgreSQL? |
| Everything local | `npm run verify`           | nothing                      | May I push?                                                         |
| In a browser     | in the frontend repository | —                            | Does the whole product work?                                        |

## Unit and HTTP tests

They live next to the code (`*.test.ts`) and run in seconds without a database, network or `.env`.

```bash
npm test                                              # all
npm run test:watch                                    # re-run on change
npx vitest run --project unit src/modules/users       # one folder
npx vitest run --project unit -t "last active administrator" # by name
npm run test:coverage                                 # report in coverage/index.html
```

- **HTTP tests** (`*.http.test.ts`) send real requests to the real Express app with `supertest`. Only the repository and the sign-in lookup are replaced. Start from `src/modules/categories/category.http.test.ts`.
- Mocks exist **only inside tests**. The app has no mock database and no switch that skips authentication.
- The configured `DATABASE_URL` in these tests points at a closed port on purpose, so a test that accidentally needs a database fails.
- Coverage must stay above the limits in `vitest.config.ts` (75 % statements, branches and lines; 65 % functions). Repositories count as uncovered here, because only the integration tests run them.

## Integration tests

> They **delete everything** in the test database on every run. Use a database that contains nothing else.

1. Create an empty database whose name contains `test`, for example `app_test` in a Neon branch called `test` ([ENV_SETUP.md](ENV_SETUP.md#guide-testing-environment)).
2. `npm run setup -- --test` creates `.env.test`. Put the database URLs in it.
3. Check the URLs once more, then set `TEST_DATABASE_RESET_ALLOWED=true` in `.env.test`.
4. Run:

   ```bash
   npm run db:test:reset        # optional: checks the safety guards and the connection first
   npm run test:integration
   ```

| File                     | Covers                                                                           |
| ------------------------ | -------------------------------------------------------------------------------- |
| `auth.int.test.ts`       | register, sign in, rotation and theft detection, revocation, reset, verification |
| `database.int.test.ts`   | migrations, seed, duplicate errors, transactions                                 |
| `services.int.test.ts`   | user administration, last-administrator lock, files, notifications, audit log    |
| `categories.int.test.ts` | ★ sample module: unique slug, search, filter, audit trail                        |

**Guards.** The reset refuses to run unless `NODE_ENV=test`, the opt-in is set, the name contains `test`, the database differs from the one in `.env`, and it is empty or was created by an earlier test run ([details](docs/DATABASE.md#test-database-and-safety-guard)).

**When Claude Code runs it:** Prisma may refuse `migrate reset` when an AI agent starts it, and asks for a person's consent. Run the command yourself in that case.

> **Status in this starter (2026-12-19):** all 33 integration tests pass on PostgreSQL 17 in GitHub Actions ([run for commit `39dac78`](https://github.com/projectinshahi/project-base-structure-backend/actions/runs/50457263673)), after migrating and seeding an empty database. The first run failed one test and revealed a real bug: duplicate errors didn't name the field.
>
> **Not covered yet:** Neon with its connection pooler, a second seed run on the same data, sorting in SQL, and the `pgboss` job queue.

## What to test in a new module

- not signed in → `401`; missing permission → `403`;
- invalid input → `400`, including unknown fields;
- missing record → `404`; duplicate → `409` with the field name;
- success, and the audit entry;
- every business rule that would hurt if it broke.

Don't test Express, Zod or Prisma themselves.

## Continuous integration

`.github/workflows/ci.yml` runs on every pull request and on `main`:

| Job           | Steps                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------- |
| `verify`      | install, lint, format, types, unit tests with coverage, build, OpenAPI check, `npm audit` (high and critical) |
| `secrets`     | scans the whole Git history for credentials                                                                   |
| `integration` | integration tests in a throw-away PostgreSQL container that exists only during the job                        |

The `integration` job needs no setup and no Neon account. It runs only on GitHub.

## Manual check after changing authentication

Sign in, reload, wait for a token renewal (set `JWT_ACCESS_TTL=1m` locally), sign out in one of two tabs, and try a link from a reset email twice. The second time must fail.

## Verification by another developer

Before you rely on the template, ask someone who did not write it to follow [NEW_PROJECT_SETUP.md](NEW_PROJECT_SETUP.md) alone, steps 1–16, and note every point where they got stuck. Their notes are the most useful test of this documentation.

| Step                              | Result | Notes |
| --------------------------------- | ------ | ----- |
| 1–6 clone, install, configure     |        |       |
| 7–10 database, seed, admin        |        |       |
| 11–13 start, Swagger, connection  |        |       |
| 14 sign-in, categories, roles     |        |       |
| 15 `verify`, integration, browser |        |       |
| Remove the sample module          |        |       |
