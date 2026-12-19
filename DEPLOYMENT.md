# Deployment

The documented setup is **Render** for this API, **Neon** for the database and **Vercel** for the frontend. Any host that runs Node 24 works; the [general steps](#any-other-host) are the same.

> The starter has never been deployed. `render.yaml` follows Render's documentation but is untested until your first deployment.

## Topologies

Decide first how the browser reaches the API.

|                   | A. Through the frontend (default)                                   | B. Directly, on a subdomain                                                |
| ----------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Browser calls     | `https://app.example.com/api/…` → Next.js forwards to the API       | `https://api.example.com/api/…`                                            |
| Frontend settings | `API_PROXY_TARGET=https://api.example.com`                          | `NEXT_PUBLIC_API_BASE_URL=https://api.example.com/api/v1`, no proxy target |
| Backend settings  | nothing extra                                                       | `FRONTEND_URL=https://app.example.com` is enough for CORS                  |
| Cookie            | first-party                                                         | `SameSite=strict` still works: same site, different subdomain              |
| Real client IP    | depends on one more proxy; can be faked by calling the API directly | reliable                                                                   |
| Choose it when    | you want the simplest start, or have no own domain yet              | the app is public and rate limits or IP addresses in the audit log matter  |

### TRUST_PROXY

The API needs to know how many proxies pass each request along. Otherwise it takes a proxy's address for the client's.

| Path                                         | `TRUST_PROXY` |
| -------------------------------------------- | ------------- |
| Local development                            | `0`           |
| Browser → Render → API (topology B)          | `1`           |
| Browser → Vercel → Render → API (topology A) | `2`           |

These are starting values. Hosting platforms change their network, so **check after the first deployment**: sign in, open the audit log, and compare the IP address of `auth.login` with your own (search the web for "my IP").

- It shows another address (the platform's): the value is too low. All users then share one rate limit.
- Never set it higher than needed: clients could then invent their address.
- Topology A has a limit that no value fixes: someone who calls the Render address directly passes one proxy less and can fake their IP. Use topology B if that matters.

## First deployment with Render

### 1. Database

In Neon, use the default branch for production. Copy the pooled and the direct connection string ([guide](ENV_SETUP.md#guide-neon-postgresql)). Set up a backup or restore window in Neon now.

### 2. Service

1. Push the repository to GitHub, with CI green.
2. In Render: **New → Blueprint** and select the repository. Render reads [`render.yaml`](render.yaml).
3. Enter the values it asks for: `APP_NAME`, `FRONTEND_URL`, `DATABASE_URL`, `DIRECT_URL`. `JWT_ACCESS_SECRET` is generated.
4. Add what you use: `MAIL_*`, `SMTP_*`, `S3_*` ([reference](ENV_SETUP.md#variable-reference)).

What the blueprint does on each deployment:

| Phase      | Command                                             | Why                                                                                 |
| ---------- | --------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Build      | `npm ci --include=dev && npm run build`             | With `NODE_ENV=production`, npm would skip the compiler and the Prisma command line |
| Pre-deploy | `npm run db:migrate:deploy && npm run db:seed:prod` | Applies new migrations and permissions. If it fails, the old version keeps running. |
| Start      | `node dist/server.js`                               | Directly, so the stop signal reaches the API and it can finish open requests        |
| Health     | `/health`                                           | Not `/health/ready`: a short database outage should not restart the API             |

Pre-deploy commands need a paid instance type. On a free one, run the two commands yourself before each deployment, with the production URLs set only in that terminal.

### 3. First administrator

Set `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` in Render, deploy once, sign in, then **delete both**. If only one is left, the seed and with it the next deployment fails.

### 4. Frontend

Deploy it with Vercel following its own `DEPLOYMENT.md`, then make sure `FRONTEND_URL` here is its final address.

### 5. Check

```bash
curl https://api.example.com/health          # 200
curl https://api.example.com/health/ready    # 200: the database is connected
curl -i https://api.example.com/api/docs     # 404: Swagger is off
```

Then sign in, reload, upload an avatar, deploy again, and see whether the avatar is still there. Request a password reset and follow the link. Check the IP address in the audit log.

## Files

Render's disk is wiped on every deployment. Use `STORAGE_DRIVER=s3`, or add a persistent disk and point `STORAGE_LOCAL_DIR` at it. A service with a disk can't run several instances.

## Every later deployment

Merge to `main`. Render deploys when CI has passed (`autoDeployTrigger: checksPass`).

**Migrations must work with the old code too**, because the old version keeps running while the new one starts:

1. Add columns and tables first (nullable or with a default), deploy code that uses them, and remove the old ones in a later release.
2. Create indexes on large tables with `CREATE INDEX CONCURRENTLY`, alone in a hand-written migration.

## Rollback

| Problem                                  | Do this                                                                                                                                                                                                             |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New code is broken, database unchanged   | Render → **Events** → previous deployment → **Rollback**. Then revert the commit on `main`, or the next deployment brings the problem back.                                                                         |
| New code is broken, migration only added | The same. The old code ignores the new columns. Don't undo the migration.                                                                                                                                           |
| The migration failed half-way            | The old version is still running. Check the state with `db:migrate:status`, repair the database, then `npx prisma migrate resolve --rolled-back <name>` (or `--applied`), fix the migration, deploy again.          |
| A migration destroyed data               | Stop writes. In Neon, restore the branch to a time just before the deployment, or create a branch from that time and compare. Everything written since is lost on a restore, so decide that with the project owner. |
| A secret leaked                          | [SECURITY.md → If a secret leaks](SECURITY.md#if-a-secret-leaks)                                                                                                                                                    |

Practise a code rollback once before you need it.

## Staging

Create a second Neon branch, a second Render service and a separate Vercel environment. Every environment has its own `JWT_ACCESS_SECRET`, database, bucket and SMTP credentials.

## Running more than one instance

- Rate limits count per instance until you add a shared store ([guide](docs/SERVICES.md#rate-limit-store-for-multiple-instances)).
- Use `STORAGE_DRIVER=s3`.
- Use `JOBS_DRIVER=pgboss`, so restarts don't lose jobs.
- Instances × `DATABASE_POOL_MAX` must fit your database's connection limit.

## Any other host

1. Node 24, with the variables from [ENV_SETUP.md](ENV_SETUP.md) and `NODE_ENV=production`.
2. Build: `npm ci --include=dev && npm run build`.
3. Before switching traffic: `npm run db:migrate:deploy && npm run db:seed:prod`.
4. Start: `node dist/server.js`. Stop with `SIGTERM`; the API finishes open requests within 10 seconds.
5. HTTPS in front of it, and `TRUST_PROXY` set to the number of proxies.

## Operating it

- **Logs** are JSON, one line per event, with `requestId`. Set an alert on `level >= 50` (errors).
- **Uptime:** point a monitor at `/health/ready`.
- **Watch for** `auth.refresh_token_reuse_detected` (possible stolen session) and `Background jobs failed to start`.
