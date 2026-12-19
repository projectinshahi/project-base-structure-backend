# Company Backend Starter

A reusable REST API to start new projects from: **Node.js 24, Express 5, TypeScript, Prisma 7, PostgreSQL (Neon)**.

You get sign-in with refresh tokens, roles and permissions, user administration, file uploads, email, notifications, background jobs, an audit log and generated API documentation. Everything project-specific is configuration. It works with [the frontend starter](https://github.com/projectinshahi/project-base-structure-frontend), or with any other client.

> **Status.** Unit and HTTP tests, builds, migrations, the seed and the integration tests pass; the last three ran on PostgreSQL 17 in GitHub Actions. **Not tried yet:** a Neon database and a deployment ([TESTING.md](TESTING.md#integration-tests)).

## Start here

| I want to…                             | Read                                                                       |
| -------------------------------------- | -------------------------------------------------------------------------- |
| start a new project from this template | [NEW_PROJECT_SETUP.md](NEW_PROJECT_SETUP.md)                               |
| work on an existing project            | [Quick start](#quick-start), then [DEVELOPER_GUIDE.md](DEVELOPER_GUIDE.md) |
| understand how it works                | [ARCHITECTURE.md](ARCHITECTURE.md)                                         |
| add a feature                          | [NEW_MODULE_GUIDE.md](NEW_MODULE_GUIDE.md)                                 |
| fix an error message                   | [TROUBLESHOOTING.md](TROUBLESHOOTING.md)                                   |

## Quick start

You need Node 24 ([nvm](https://github.com/nvm-sh/nvm) recommended) and a [Neon](https://neon.com) database. You don't need Docker.

```bash
nvm install && nvm use       # Node 24, from .nvmrc
npm ci                       # install, and generate the Prisma client
npm run setup                # create .env; asks for names and database URLs
npm run db:migrate:deploy    # create the tables
npm run db:seed              # roles, permissions, your administrator, sample data
npm run dev                  # http://localhost:4000
```

- API documentation: http://localhost:4000/api/docs
- Health: http://localhost:4000/health, and `/health/ready` for the database

**No database yet?** Skip the two `db:` commands. The API starts, Swagger and all unit tests work, and endpoints that need data answer `503`.

The commands you use every day are in [DEVELOPER_GUIDE.md](DEVELOPER_GUIDE.md#commands). Run `npm run verify` before every push.

## What's inside

| Area          | Included                                                                                                                     |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Accounts      | Registration (can be switched off), sign-in, email verification, password reset and change, invitations, sign out everywhere |
| Authorization | Permissions per endpoint, custom roles, protection against self-promotion and against losing the last administrator          |
| Files         | Upload, replace, download, avatars; local disk, S3-compatible storage or Cloudinary                                          |
| Messages      | Branded emails (SMTP or log), notifications in the app                                                                       |
| Operations    | Audit log, background jobs, scheduled clean-up, health checks, structured logs, graceful shutdown                            |
| API           | One response format, search, filters, sorting, pagination, OpenAPI 3.1 and Swagger UI                                        |
| Sample        | `categories`: a complete CRUD module to copy from, then [remove](NEW_PROJECT_SETUP.md#remove-the-sample-module)              |

## API conventions

- Base path `/api/v1`; health checks at `/health` and `/health/ready`.
- Success `{ "success": true, "data": … }`; lists add `"meta": { page, pageSize, totalItems, totalPages }`.
- Error `{ "success": false, "error": { code, message, details? }, "requestId" }`.
- Authentication: `Authorization: Bearer <accessToken>`; the refresh token is an httpOnly cookie.
- Lists accept `page`, `pageSize` (at most 100), `q`, `sort` (`name`, `-name`), `createdFrom`, `createdTo` and filters. Unknown parameters are an error.

## Documentation

| Guide                                        | Content                                                                                                                   |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| [NEW_PROJECT_SETUP.md](NEW_PROJECT_SETUP.md) | Template to running project in 16 steps; rename; customize                                                                |
| [ENV_SETUP.md](ENV_SETUP.md)                 | Every environment variable, and guides for each provider                                                                  |
| [DEVELOPER_GUIDE.md](DEVELOPER_GUIDE.md)     | Commands, common tasks, conventions, Claude Code                                                                          |
| [NEW_MODULE_GUIDE.md](NEW_MODULE_GUIDE.md)   | Adding endpoints and modules                                                                                              |
| [ARCHITECTURE.md](ARCHITECTURE.md)           | Structure, request lifecycle, decisions                                                                                   |
| [TESTING.md](TESTING.md)                     | Unit and integration tests, CI                                                                                            |
| [DEPLOYMENT.md](DEPLOYMENT.md)               | Render, Neon, rollback                                                                                                    |
| [GIT_WORKFLOW.md](GIT_WORKFLOW.md)           | Branches, commits, pull requests                                                                                          |
| [SECURITY.md](SECURITY.md)                   | Protections, known limitations, leaked secrets                                                                            |
| [TROUBLESHOOTING.md](TROUBLESHOOTING.md)     | Error messages and fixes                                                                                                  |
| [CLAUDE.md](CLAUDE.md)                       | Rules for Claude Code                                                                                                     |
| [docs/](docs)                                | Reference: [API](docs/API.md), [authentication](docs/AUTH.md), [database](docs/DATABASE.md), [services](docs/SERVICES.md) |
