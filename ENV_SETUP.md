# Environment setup

How to configure this API: what every variable does, where its value comes from, and what happens when it is missing.

**You need three real values to run the whole API:** `DATABASE_URL`, `DIRECT_URL` and `JWT_ACCESS_SECRET`. `npm run setup` generates the secret. Everything else has a working default for local development.

## Contents

- [How configuration works](#how-configuration-works)
- [First-time setup](#first-time-setup)
- [Private notes: PRIVATE_ENV.md](#private-notes-private_envmd)
- [Variable reference](#variable-reference)
- Guides: [Neon PostgreSQL](#guide-neon-postgresql) · [Prisma](#guide-prisma) · [JWT and authentication](#guide-jwt-and-authentication) · [Frontend and backend URLs](#guide-frontend-and-backend-urls) · [CORS and cookies](#guide-cors-and-cookies) · [SMTP](#guide-smtp) · [Mailpit](#guide-mailpit) · [File uploads](#guide-file-uploads) · [AWS S3](#guide-aws-s3-and-compatible) · [Cloudinary](#guide-cloudinary) · [Background jobs](#guide-background-jobs) · [Feature flags](#guide-feature-flags) · [Testing environment](#guide-testing-environment)
- [What production refuses](#what-production-refuses)

## How configuration works

- `src/config/env.ts` validates every variable when the API starts. If something is wrong, the API exits and lists **all** problems at once. It never prints values, because they may be secrets.
- Code reads settings only through `config` from `src/config/index.ts`, never `process.env`.
- **Precedence:** a variable already set in the process (CI, Render, your shell) wins over the same variable in a file.

| File                | In Git | Purpose                                                                                         |
| ------------------- | ------ | ----------------------------------------------------------------------------------------------- |
| `.env.example`      | yes    | Template for development. `npm run setup` copies it to `.env`.                                  |
| `.env.test.example` | yes    | Template for integration tests. `npm run setup -- --test` copies it to `.env.test`.             |
| `.env`              | **no** | Your local values. Read by `npm run dev`, `npm start` and the Prisma commands.                  |
| `.env.test`         | **no** | Test values. Read **instead of** `.env`, never together with it.                                |
| `PRIVATE_ENV.md`    | **no** | Optional personal notes (see [below](#private-notes-private_envmd)).                            |
| _(no file)_         | —      | Production. Set variables in the hosting platform's dashboard ([DEPLOYMENT.md](DEPLOYMENT.md)). |

## First-time setup

```bash
npm run setup
```

The script checks your Node version, creates `.env` from the template and asks for the app name, the frontend URL, the database URLs and the first administrator's email. It also offers to create `.env.test`, which you need only for the integration tests. Press Enter to skip a question; you can edit `.env` later.

It is safe to run again at any time: it only **adds missing keys** and never changes or prints an existing value. Run it after pulling changes that add new variables.

| Flag           | Effect                                                                   |
| -------------- | ------------------------------------------------------------------------ |
| `-- --yes`     | No questions: keep the template defaults and generate secrets            |
| `-- --test`    | Also create or complete `.env.test`                                      |
| `-- --name=x`  | Set the package name in `package.json`                                   |
| `-- --migrate` | Afterwards run the migrations and the seed (needs a real `DATABASE_URL`) |

To edit a value, open `.env` in your editor. Restart `npm run dev` afterwards: variables are read once, at startup.

Writing rules for `.env` files:

- one `KEY=value` per line, no spaces around `=`;
- quote values that contain spaces or `#`: `APP_NAME="Acme Admin"`, `MAIL_BRAND_COLOR="#2563eb"`;
- `KEY=` (empty) means "not set".

## Private notes: PRIVATE_ENV.md

If you want a place for temporary notes while you collect values (which Neon project, who owns the SMTP account, what is still missing), create `PRIVATE_ENV.md` in the project root. Git already ignores it in both starters; check with:

```bash
git check-ignore PRIVATE_ENV.md     # prints the file name when it is ignored
```

Write down **where a secret is stored**, not the secret itself ("password manager → Acme → Neon prod"). `.env` is the only local file that should hold secrets. For a team, use a password manager or the hosting platform, not files or chat.

## Variable reference

"Required" means the API does not start without it. Examples are safe placeholders, not real values. Durations are written as `<number><s|m|h|d>`: `30s`, `15m`, `12h`, `7d`.

### Application

Used by: everything.

| Variable       | Required | Default / example       | What it does and where to get it                                                    | Development → production                                             | If missing or wrong                                                           |
| -------------- | -------- | ----------------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `NODE_ENV`     | no       | `development`           | `development`, `test` or `production`. Turns on the production safety rules.        | `development` → **`production`**. Set it explicitly on every server. | Unset means `development`: no production safety checks, and Swagger is public |
| `APP_NAME`     | **yes**  | `"Acme Admin"`          | Product name in emails, API docs and logs. You choose it.                           | Same, or add "(staging)"                                             | The API does not start                                                        |
| `PORT`         | no       | `4000`                  | HTTP port                                                                           | Render and similar platforms set it for you                          | Port in use → the API exits with `EADDRINUSE`                                 |
| `HOST`         | no       | `0.0.0.0`               | Network interface to listen on. `127.0.0.1` accepts only this machine.              | Keep `0.0.0.0` on hosting platforms                                  | `127.0.0.1` on a server makes it unreachable                                  |
| `LOG_LEVEL`    | no       | `info`                  | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`                      | `debug` helps locally; keep `info` in production                     | Invalid value → the API does not start                                        |
| `FRONTEND_URL` | **yes**  | `http://localhost:3000` | Public address of the frontend. Used in email links and as the default CORS origin. | Local URL → the real `https://` address                              | Missing → does not start. Wrong → email links and browser calls break         |

### Database

Used by: every endpoint except `/health`, plus migrations and the seed. See the [Neon guide](#guide-neon-postgresql).

| Variable              | Required | Default / example                                              | What it does and where to get it                                                        | Development → production                                   | If missing or wrong                                                                           |
| --------------------- | -------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `DATABASE_URL`        | **yes**  | `postgresql://USER:PASSWORD@HOST/DATABASE?sslmode=verify-full` | Connection the running API uses. Neon: the **pooled** string (host contains `-pooler`). | `dev` branch → production branch. Never the same database. | Missing → does not start. Unreachable → starts, `/health/ready` and data endpoints answer 503 |
| `DIRECT_URL`          | no       | same format, host **without** `-pooler`                        | Connection for migrations, Prisma Studio and pg-boss. Neon: the **direct** string.      | As above                                                   | Empty → `DATABASE_URL` is used. On Neon, migrations through the pooler can fail               |
| `DATABASE_POOL_MAX`   | no       | `10` (1–100)                                                   | Most open connections per running instance                                              | Instances × this value must stay below the server's limit  | Too low → slow under load. Too high → the database refuses connections                        |
| `SHADOW_DATABASE_URL` | no       | _(empty)_                                                      | A second, **empty** database for `migrate dev`, only when Prisma may not create its own | Development only                                           | `migrate dev` reports that it can't create the shadow database                                |

### HTTP and security

Used by: CORS, rate limiting, audit logs (client IP).

| Variable              | Required | Default / example                     | What it does and where to get it                                                                              | Development → production                                                  | If missing or wrong                                                            |
| --------------------- | -------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `CORS_ORIGINS`        | no       | _(empty)_ → the `FRONTEND_URL` origin | Browser origins allowed to call the API, comma-separated: `https://app.example.com,https://admin.example.com` | Usually empty in both. Never add origins you don't control.               | A missing origin → the browser blocks calls; refresh and logout answer 403     |
| `TRUST_PROXY`         | no       | `0` (0–10)                            | Number of proxies in front of the API. Decides which IP address counts as the client.                         | `0` → depends on your hosting: [DEPLOYMENT.md](DEPLOYMENT.md#trust_proxy) | Too low → all users share one rate limit. Too high → clients can fake their IP |
| `RATE_LIMIT_WINDOW`   | no       | `15m`                                 | Time window for both limits                                                                                   | Same                                                                      | Invalid → does not start                                                       |
| `RATE_LIMIT_MAX`      | no       | `300`                                 | Requests per window per client IP, whole API (`/health` is not counted)                                       | Raise it for offices where many people share one IP                       | Too low → real users get `429`                                                 |
| `AUTH_RATE_LIMIT_MAX` | no       | `10`                                  | Attempts per window per IP **and** email on each sign-in, sign-up and password endpoint                       | Keep it low                                                               | Too high → password guessing gets easier                                       |

### Authentication

Used by: sign-in, sessions, registration, invitations. Details in [docs/AUTH.md](docs/AUTH.md).

| Variable                       | Required | Default / example             | What it does and where to get it                                                                                           | Development → production                                                      | If missing or wrong                                           |
| ------------------------------ | -------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `JWT_ACCESS_SECRET`            | **yes**  | _(generated, 32+ characters)_ | Signs access tokens. `npm run setup` generates it; by hand: `openssl rand -base64 48`.                                     | **A different value per environment.** Changing it invalidates access tokens. | The API does not start                                        |
| `JWT_ACCESS_TTL`               | no       | `15m`                         | How long an access token works. The frontend renews it automatically.                                                      | Same                                                                          | Very short → many refreshes                                   |
| `REFRESH_TOKEN_TTL`            | no       | `7d`                          | A session ends after this long without activity                                                                            | Shorter for sensitive systems                                                 | Longer than `SESSION_MAX_AGE` → does not start                |
| `SESSION_MAX_AGE`              | no       | `30d`                         | A session ends after this long even with activity                                                                          | Shorter for sensitive systems                                                 | —                                                             |
| `REFRESH_TOKEN_REUSE_GRACE`    | no       | `5s`                          | Lets two tabs of one browser refresh at the same moment. `0s` turns it off.                                                | Same                                                                          | `0s` → busy multi-tab users may be signed out                 |
| `PASSWORD_RESET_TOKEN_TTL`     | no       | `30m`                         | How long a password-reset link works                                                                                       | Same                                                                          | —                                                             |
| `EMAIL_VERIFICATION_TOKEN_TTL` | no       | `24h`                         | How long an email-verification link works                                                                                  | Same                                                                          | —                                                             |
| `USER_INVITE_TOKEN_TTL`        | no       | `72h`                         | How long the "set your password" link in an invitation works                                                               | Same                                                                          | —                                                             |
| `AUTH_TOKEN_RETENTION`         | no       | `7d`                          | Used and expired tokens are deleted this long afterwards                                                                   | Same                                                                          | —                                                             |
| `AUTH_REGISTRATION_ENABLED`    | no       | `true`                        | Anyone may sign up. Set the frontend's `NEXT_PUBLIC_REGISTRATION_ENABLED` to the same value.                               | Internal tools: `false`                                                       | `false` → `/auth/register` answers 403                        |
| `AUTH_EMAIL_VERIFICATION`      | no       | `optional`                    | `off`: no verification emails. `optional`: emails are sent, sign-in works anyway. `required`: no sign-in before verifying. | Public sign-up: `required`, with a working mail driver                        | `required` without working email → nobody new can sign in     |
| `AUTH_DEFAULT_ROLE`            | no       | `user`                        | Role of people who sign up themselves. The role must exist; the seed creates `user`.                                       | Same                                                                          | `admin` is refused. A role that doesn't exist → sign-up fails |

### Refresh cookie

Used by: staying signed in. See [CORS and cookies](#guide-cors-and-cookies).

| Variable          | Required | Default / example                     | What it does and where to get it                                              | Development → production | If missing or wrong                                                                      |
| ----------------- | -------- | ------------------------------------- | ----------------------------------------------------------------------------- | ------------------------ | ---------------------------------------------------------------------------------------- |
| `COOKIE_SECURE`   | no       | _(empty)_ → `true` only in production | Send the cookie over HTTPS only                                               | Leave empty in both      | `false` in production → does not start. `true` on plain HTTP → sign-in is lost on reload |
| `COOKIE_SAMESITE` | no       | `strict`                              | `strict`, `lax` or `none`. `none` is only for a frontend on a different site. | Keep `strict`            | `none` without `COOKIE_SECURE=true` → does not start                                     |
| `COOKIE_DOMAIN`   | no       | _(empty)_                             | Shares the cookie across subdomains, e.g. `.example.com`. Rarely needed.      | Empty in both            | A domain that doesn't match → the browser drops the cookie                               |

### Email

Used by: verification, password reset, invitations, account notices. Guides: [SMTP](#guide-smtp), [Mailpit](#guide-mailpit).

| Variable                     | Required                     | Default / example                | What it does and where to get it                                                              | Development → production              | If missing or wrong                                        |
| ---------------------------- | ---------------------------- | -------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------- | ---------------------------------------------------------- |
| `MAIL_DRIVER`                | no                           | `log`                            | `log`: never sends, writes the email to the log. `smtp`: sends. `mailpit`: local catcher.     | `log` or `mailpit` → `smtp`           | `log` in production → users never receive links            |
| `MAIL_FROM`                  | with `smtp` in production    | `"Acme <no-reply@example.com>"`  | Sender. Must be an address your mail provider has verified.                                   | Any → verified address                | Unverified → the provider rejects mail or it lands in spam |
| `MAIL_REPLY_TO`              | no                           | `support@example.com`            | Where replies go                                                                              | Optional                              | Replies go to the sender                                   |
| `MAIL_SUPPORT_EMAIL`         | no                           | `support@example.com`            | Shown in the footer of every email                                                            | Optional                              | The line is left out                                       |
| `MAIL_BRAND_COLOR`           | no                           | `"#2563eb"`                      | Button color in emails. Keep the quotes.                                                      | Your brand color                      | Without quotes the value is cut off at `#`                 |
| `MAIL_LOGO_URL`              | no                           | `https://example.com/logo.png`   | Public image for the email header                                                             | Must be public                        | The app name is shown as text                              |
| `SMTP_HOST`                  | with `smtp`                  | `smtp.example.com`               | From your mail provider's SMTP page                                                           | —                                     | `smtp` without a host → does not start                     |
| `SMTP_PORT`                  | no                           | _(empty)_ → 587, or 465 with TLS | From your mail provider                                                                       | —                                     | Wrong port → sending fails after retries; see the log      |
| `SMTP_SECURE`                | no                           | `false`                          | `true` for port 465 (TLS from the start). `false` for port 587 (STARTTLS, which is enforced). | —                                     | Wrong combination → connection errors                      |
| `SMTP_USER`, `SMTP_PASSWORD` | when the provider needs them | _(empty)_                        | SMTP username and password or API key, from your mail provider                                | Secret: store only in the environment | Authentication errors in the log                           |

### Files and uploads

Used by: file uploads and avatars. Guides: [uploads](#guide-file-uploads), [S3](#guide-aws-s3-and-compatible), [Cloudinary](#guide-cloudinary).

| Variable                                                               | Required          | Default / example            | What it does and where to get it                                                                           | Development → production                                | If missing or wrong                                                   |
| ---------------------------------------------------------------------- | ----------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | --------------------------------------------------------------------- |
| `STORAGE_DRIVER`                                                       | no                | `local`                      | Where new **private** files go: `local` or `s3`                                                            | `local` → `s3`, unless the server has a persistent disk | `local` on a host without a disk → files disappear on the next deploy |
| `STORAGE_PUBLIC_DRIVER`                                                | no                | _(empty)_ → `STORAGE_DRIVER` | Where new **public** files (avatars) go: `local`, `s3` or `cloudinary`                                     | Optional                                                | —                                                                     |
| `STORAGE_LOCAL_DIR`                                                    | no                | `storage/uploads`            | Folder for the `local` driver                                                                              | Must be on a persistent disk                            | Not writable → uploads fail                                           |
| `S3_BUCKET`, `S3_REGION`                                               | with `s3`         | `acme-files`, `eu-central-1` | From the S3 console. Cloudflare R2 uses region `auto`.                                                     | A separate bucket per environment                       | Missing → does not start                                              |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`                             | with `s3`         | _(from IAM)_                 | Keys of an IAM user that may only use this bucket                                                          | Separate keys per environment. Secret.                  | Missing → does not start. Wrong → uploads answer 503                  |
| `S3_ENDPOINT`                                                          | no                | _(empty)_ → AWS              | Only for other S3-compatible services (R2, MinIO, Spaces)                                                  | —                                                       | Wrong → uploads answer 503                                            |
| `S3_FORCE_PATH_STYLE`                                                  | no                | `false`                      | `true` for MinIO-style addresses                                                                           | —                                                       | —                                                                     |
| `S3_SIGNED_URL_TTL`                                                    | no                | `5m`                         | How long a download link works                                                                             | Keep it short                                           | —                                                                     |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | with `cloudinary` | _(from Cloudinary)_          | Cloudinary console → API keys                                                                              | Separate product environment for production. Secret.    | Missing → does not start                                              |
| `UPLOAD_MAX_FILE_SIZE_MB`                                              | no                | `10` (1–100)                 | Largest file                                                                                               | Check your proxy's body limit too                       | Larger files → `413`                                                  |
| `UPLOAD_MAX_FILES`                                                     | no                | `5` (1–20)                   | Most files in one request                                                                                  | Same                                                    | More files → `400`                                                    |
| `UPLOAD_ALLOWED_TYPES`                                                 | no                | jpeg, png, webp, gif, pdf    | Comma-separated. Possible: `image/jpeg,image/png,image/webp,image/gif,application/pdf,text/plain,text/csv` | Allow only what you need                                | Unsupported type in the list → does not start. Other uploads → `415`  |
| `AVATAR_MAX_SIZE_MB`                                                   | no                | `2` (1–20)                   | Largest avatar                                                                                             | Same                                                    | —                                                                     |
| `FILE_ORPHAN_TTL`                                                      | no                | `24h`                        | Uploaded files that were never attached to a record are deleted after this long                            | Same                                                    | —                                                                     |

### Background jobs, API docs

| Variable                 | Required | Default / example                 | What it does and where to get it                                                     | Development → production                                     | If missing or wrong                                         |
| ------------------------ | -------- | --------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------ | ----------------------------------------------------------- |
| `JOBS_DRIVER`            | no       | `inline`                          | `inline`: in the API process. `pgboss`: a durable queue in your PostgreSQL database. | `inline` → `pgboss` when losing a job on restart matters     | `inline` loses unfinished jobs on restart                   |
| `JOBS_RETRY_LIMIT`       | no       | `3` (0–20)                        | Retries after a failed attempt                                                       | Same                                                         | —                                                           |
| `JOBS_RETRY_DELAY`       | no       | `30s`                             | Wait before the first retry; doubles each time                                       | Same                                                         | —                                                           |
| `JOBS_SCHEDULER_ENABLED` | no       | `true`                            | Runs the hourly cleanups (old tokens, unused files)                                  | Several instances: it is safe on all, enough on one          | `false` everywhere → old tokens and files are never removed |
| `API_DOCS_ENABLED`       | no       | _(empty)_ → on outside production | Swagger UI at `/api/docs`                                                            | On → off. `true` publishes your API description to everyone. | `/api/docs` answers 404 when off                            |

### Seed

Read only by `npm run db:seed` and `npm run db:seed:prod`.

| Variable              | Required                   | Default / example   | What it does and where to get it                                        | Development → production                                 | If missing or wrong                                                        |
| --------------------- | -------------------------- | ------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------- |
| `SEED_ADMIN_EMAIL`    | together with the password | `admin@example.com` | Email of the first administrator. You choose it.                        | A real inbox                                             | Both empty → no administrator is created (there is **no default account**) |
| `SEED_ADMIN_PASSWORD` | together with the email    | _(12+ characters)_  | First password. Not stored anywhere else; the seed refuses weak values. | **Remove it and the email after the first seed**         | Only one of the two set → the seed stops with an error                     |
| `SEED_ADMIN_NAME`     | no                         | `Administrator`     | Display name                                                            | —                                                        | —                                                                          |
| `SEED_SAMPLE_DATA`    | no                         | `true`              | Adds sample records (25 categories)                                     | Ignored in production: sample data is never seeded there | —                                                                          |

### Test only

| Variable                      | Required              | Default / example | What it does                                                                                                                                 |
| ----------------------------- | --------------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `TEST_DATABASE_RESET_ALLOWED` | for integration tests | `false`           | Your confirmation that the database in `.env.test` may be **wiped**. Set it to `true` only there. See [Testing](#guide-testing-environment). |

## Guide: Neon PostgreSQL

Neon is hosted PostgreSQL. You don't need to install a database or Docker.

1. Create an account at [neon.com](https://neon.com) and a **project**. Pick the region closest to where the API will run.
2. Create a **branch** for development (for example `dev`). Keep the default branch for production.
3. Open **Connect**, choose the `dev` branch, and copy the connection string twice:
   - **Connection pooling on** → `DATABASE_URL`. The host contains `-pooler`.
   - **Connection pooling off** → `DIRECT_URL`. Same string without `-pooler`.
4. Paste both into `.env`. Change the ending to `?sslmode=verify-full` if it says `sslmode=require`.
5. Check the connection:

   ```bash
   npm run db:migrate:status
   ```

   A new database answers that two migrations have not been applied yet. That is correct: the connection works.

**Why two URLs?** The pooled address shares a few database connections among many short queries, which suits the running API. Migrations need one uninterrupted connection, which only the direct address gives.

**Good to know:** on small plans Neon pauses an idle database. The first request after a pause takes a moment longer.

Another provider works too (RDS, Supabase, Render, Cloud SQL, self-hosted PostgreSQL 15+). Set `DATABASE_URL` and delete the example value of `DIRECT_URL`, so that the line reads `DIRECT_URL=`. Fill it in only if the provider also uses a pooler.

## Guide: Prisma

Prisma has no variables of its own; it uses `DIRECT_URL`, falling back to `DATABASE_URL`.

| Goal                                     | Command                                       | Needs a database |
| ---------------------------------------- | --------------------------------------------- | ---------------- |
| Generate the typed client                | `npm run db:generate` (also runs on install)  | no               |
| Check the schema                         | `npm run db:validate`                         | no               |
| Apply existing migrations                | `npm run db:migrate:deploy`                   | yes              |
| Create a migration after a schema change | `npm run db:migrate:dev -- --name add_orders` | yes              |
| Browse the data                          | `npm run db:studio`                           | yes              |

The commands read `.env`. `prisma.config.ts` refuses `migrate dev`, `migrate reset` and `db push` when `NODE_ENV=production`. More in [docs/DATABASE.md](docs/DATABASE.md).

## Guide: JWT and authentication

1. `JWT_ACCESS_SECRET` is generated by `npm run setup`. For a server, generate a new one: `openssl rand -base64 48`.
2. Decide who can get an account:

   | Project                           | `AUTH_REGISTRATION_ENABLED` | `AUTH_EMAIL_VERIFICATION` | Mail driver |
   | --------------------------------- | --------------------------- | ------------------------- | ----------- |
   | Internal tool, invited users only | `false`                     | `optional`                | `smtp`      |
   | Public product                    | `true`                      | `required`                | `smtp`      |
   | Local development                 | `true`                      | `optional`                | `log`       |

3. Set the frontend's `NEXT_PUBLIC_REGISTRATION_ENABLED` to the same value as `AUTH_REGISTRATION_ENABLED`.
4. Create the first administrator with the [seed variables](#seed).

**Rotating the secret:** change `JWT_ACCESS_SECRET` and restart. Access tokens stop working at once; signed-in users get a new one through their refresh cookie and notice nothing.

## Guide: frontend and backend URLs

| Setting                    | Where    | Local                   | Production (recommended: same origin) |
| -------------------------- | -------- | ----------------------- | ------------------------------------- |
| `FRONTEND_URL`             | backend  | `http://localhost:3000` | `https://app.example.com`             |
| `API_PROXY_TARGET`         | frontend | `http://localhost:4000` | `https://api.example.com`             |
| `NEXT_PUBLIC_API_BASE_URL` | frontend | `/api/v1`               | `/api/v1`                             |

The browser calls `/api/...` on the frontend's own address and Next.js forwards the call to this API. The refresh cookie stays first-party and CORS isn't involved. [DEPLOYMENT.md](DEPLOYMENT.md#topologies) compares this with calling the API directly.

## Guide: CORS and cookies

- **Same origin (default):** leave `CORS_ORIGINS`, `COOKIE_SAMESITE` and `COOKIE_DOMAIN` as they are.
- **Frontend and API on subdomains of one domain**, with the browser calling the API directly: set `CORS_ORIGINS` (or just `FRONTEND_URL`) to the frontend's origin. `COOKIE_SAMESITE=strict` still works, because both are the same _site_.
- **Two different domains:** `COOKIE_SAMESITE=none`, `COOKIE_SECURE=true`, and the frontend in `CORS_ORIGINS`. Some browsers block such third-party cookies, so avoid this setup.

An origin is scheme + host + port without a path: `https://app.example.com`.

## Guide: SMTP

Any provider with SMTP works (Amazon SES, Postmark, Resend, Mailgun, Brevo, your company's server).

1. In the provider's console, verify your sending domain (it asks for SPF and DKIM DNS records).
2. Create SMTP credentials.
3. Set:

   ```ini
   MAIL_DRIVER=smtp
   MAIL_FROM="Acme <no-reply@example.com>"
   SMTP_HOST=smtp.example.com
   SMTP_PORT=587
   SMTP_SECURE=false
   SMTP_USER=...
   SMTP_PASSWORD=...
   ```

4. Restart and request a password reset for your own account. If nothing arrives, look in the log for the failed `mail.send` job.

## Guide: Mailpit

Mailpit catches emails on your machine so you can see how they look. Nothing is sent. It is optional: with `MAIL_DRIVER=log` the email text, including links, appears in the API log.

```bash
brew install mailpit && mailpit      # without Docker
docker compose up -d mailpit         # or with Docker
```

Set `MAIL_DRIVER=mailpit`, restart, and open http://localhost:8025. Production refuses this driver.

## Guide: file uploads

- `local` needs no account. Files go to `storage/uploads`, which Git ignores.
- **Most hosting platforms delete local files on every deploy.** Use `s3`, or attach a persistent disk and point `STORAGE_LOCAL_DIR` at it.
- File types are detected from the content, not the name. Only the types listed in `UPLOAD_ALLOWED_TYPES` get in.
- Switching drivers affects new files only. Keep the old driver's variables while it still holds files.

## Guide: AWS S3 and compatible

1. Create a bucket and keep **Block all public access** on. Downloads use short-lived signed links.
2. Create an IAM user with this policy and nothing else:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"],
         "Resource": "arn:aws:s3:::acme-files/*"
       }
     ]
   }
   ```

3. Create an access key for that user and set `STORAGE_DRIVER=s3`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`.
4. Cloudflare R2: `S3_REGION=auto` and `S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com`. MinIO: set `S3_ENDPOINT` and `S3_FORCE_PATH_STYLE=true`.

## Guide: Cloudinary

Cloudinary links are public, so it may only hold public files (avatars). The API refuses it for private files.

1. Copy the cloud name, API key and API secret from the Cloudinary console.
2. Set `STORAGE_PUBLIC_DRIVER=cloudinary` and the three `CLOUDINARY_*` variables. Private files keep using `STORAGE_DRIVER`.

## Guide: background jobs

Emails, file clean-up and token clean-up run as background jobs.

- `inline` needs nothing. Jobs run inside the API and retry on failure, but unfinished ones are lost when the process stops.
- `pgboss` stores jobs in PostgreSQL, in its own `pgboss` schema, which it creates on first start. It uses `DIRECT_URL`. Emails with secret links never go through the queue. If the queue can't start, the API logs an error and keeps running.

## Guide: feature flags

| Feature             | Setting                                                                   |
| ------------------- | ------------------------------------------------------------------------- |
| Public sign-up      | `AUTH_REGISTRATION_ENABLED` + frontend `NEXT_PUBLIC_REGISTRATION_ENABLED` |
| Email verification  | `AUTH_EMAIL_VERIFICATION`                                                 |
| Real email          | `MAIL_DRIVER`                                                             |
| Cloud storage       | `STORAGE_DRIVER`, `STORAGE_PUBLIC_DRIVER`                                 |
| Durable job queue   | `JOBS_DRIVER`                                                             |
| Scheduled clean-ups | `JOBS_SCHEDULER_ENABLED`                                                  |
| Swagger UI          | `API_DOCS_ENABLED`                                                        |
| Sample data         | `SEED_SAMPLE_DATA`                                                        |

Disabled services need no credentials.

## Guide: testing environment

`npm test` needs **no configuration and no database**. Only the integration tests need a database of their own, because they **wipe it**.

1. In Neon, create a branch named `test` and in it a new, **empty** database named `app_test`. (The name must contain `test`, and a copy of your data is refused.)
2. Run `npm run setup -- --test` to create `.env.test`.
3. Put the `app_test` URLs into `.env.test`. Check the host and database name once more.
4. Set `TEST_DATABASE_RESET_ALLOWED=true` in `.env.test`.
5. Run `npm run db:test:reset`, then `npm run test:integration`.

Five independent checks protect your other databases; see [docs/DATABASE.md](docs/DATABASE.md#test-database-and-safety-guard).

## What production refuses

With `NODE_ENV=production` the API does not start when:

- `JWT_ACCESS_SECRET`, `DATABASE_URL`, `DIRECT_URL`, `SMTP_PASSWORD`, `S3_SECRET_ACCESS_KEY` or `CLOUDINARY_API_SECRET` still contains a placeholder (`USER:PASSWORD@HOST`, `change-me`, `example`, …);
- the refresh cookie would not be `Secure`;
- `MAIL_DRIVER=mailpit`, or `smtp` without `MAIL_FROM`.

In addition, Swagger UI is off by default, sample data is never seeded, and Prisma refuses destructive commands.
