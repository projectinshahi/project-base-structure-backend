# New project setup

From two GitHub templates to a running project. Follow the steps in order; allow about an hour the first time. You need no database installed and no Docker.

- [Part 1: set up, step by step](#part-1-set-up-step-by-step) (steps 1–16)
- [Part 2: make it yours](#part-2-make-it-yours): name, branding, features, providers
- [Part 3: remove what you don't need](#part-3-remove-what-you-dont-need): sample data, the Category module
- [Checklist before the first release](#checklist-before-the-first-release)

Commands marked **API** run in the backend folder, **WEB** in the frontend folder.

You need: [Git](https://git-scm.com), [nvm](https://github.com/nvm-sh/nvm) (Windows: [nvm-windows](https://github.com/coreybutler/nvm-windows)), a GitHub account with access to the templates, and a free [Neon](https://neon.com) account.

## Part 1: set up, step by step

### 1. Create two repositories from the templates

On GitHub, open [project-base-structure-backend](https://github.com/projectinshahi/project-base-structure-backend) → **Use this template → Create a new repository**. Name it, for example, `acme-api`, and make it private. Do the same with [project-base-structure-frontend](https://github.com/projectinshahi/project-base-structure-frontend), for example `acme-web`. A 404 page means your account has no access yet; ask the owner of the repositories.

**Expected:** two new private repositories with one commit each.

**No "Use this template" button?** The template option isn't switched on yet. Create two empty private repositories on GitHub and start from copies without the old history:

```bash
mkdir acme && cd acme
git clone https://github.com/projectinshahi/project-base-structure-backend.git acme-api
git clone https://github.com/projectinshahi/project-base-structure-frontend.git acme-web
for app in acme-api acme-web; do
  (cd $app && rm -rf .git && git init -b main && git add . &&
    git commit -m "chore: start from the company starter" &&
    git remote add origin https://github.com/<your-org>/$app.git && git push -u origin main)
done
```

Then continue with step 3.

### 2. Clone both, side by side

```bash
mkdir acme && cd acme
git clone https://github.com/<your-org>/acme-api.git
git clone https://github.com/<your-org>/acme-web.git
```

**Expected:** the folders `acme/acme-api` and `acme/acme-web`.

### 3. Select the Node version

```bash
cd acme-api        # API
nvm install        # installs the version named in .nvmrc (Node 24)
nvm use
node -v
```

**Expected:** `v24.…`. `nvm use` affects this terminal only, so run it in every new terminal, in both folders. On Windows, run all commands in Git Bash, and use `nvm install 24` and `nvm use 24`: nvm-windows doesn't read `.nvmrc`.

### 4. Install the dependencies

```bash
npm ci             # API: exact versions from package-lock.json, then generates the Prisma client
cd ../acme-web && nvm use && npm ci     # WEB
```

**Expected:** both end without errors. The backend also prints `Generated Prisma Client`.

### 5. Run the setup scripts

```bash
cd ../acme-api && npm run setup -- --name=acme-api     # API
cd ../acme-web && npm run setup                        # WEB
```

The backend script creates `.env`, generates the JWT secret, and asks for the app name, the URLs and the first administrator's email. Answer `N` to the question about `.env.test`; only the integration tests need it. Press Enter to skip anything you don't have yet. The frontend script creates `.env.local`.

**Expected (API):** `✔ .env created; wrote: …`, and warnings such as `⚠ .env: DATABASE_URL still needs a real value`. Secrets are never printed. **Expected (WEB):** `✔ Created .env.local from .env.example`.

### 6. Check the configuration

Open both files in your editor:

| File              | Check                                                                           |
| ----------------- | ------------------------------------------------------------------------------- |
| API: `.env`       | `APP_NAME`, `FRONTEND_URL=http://localhost:3000`, `JWT_ACCESS_SECRET` filled in |
| WEB: `.env.local` | `API_PROXY_TARGET=http://localhost:4000`, `NEXT_PUBLIC_API_BASE_URL=/api/v1`    |

Every variable is explained in `ENV_SETUP.md` of each repository. The defaults suit local development.

### 7. Create and connect a Neon database

1. In the Neon console create a project, then a branch named `dev`.
2. Open **Connect** on that branch. Copy the string **with** connection pooling into `DATABASE_URL` and the one **without** into `DIRECT_URL`, in the backend's `.env`. End both with `?sslmode=verify-full`.
3. Test it:

```bash
cd ../acme-api
npm run db:migrate:status      # API
```

**Expected:** Prisma lists two migrations that have **not been applied yet**. The command exits with an error code for that reason; the connection is fine. If it can't connect, see [TROUBLESHOOTING.md](TROUBLESHOOTING.md#database).

Screens and details: [ENV_SETUP.md → Neon PostgreSQL](ENV_SETUP.md#guide-neon-postgresql).

### 8. Create the tables

```bash
npm run db:migrate:deploy      # API: applies prisma/migrations in order
```

**Expected:** `All migrations have been successfully applied.` Running `npm run db:migrate:status` again says the schema is up to date.

### 9. Fill in the basics

```bash
npm run db:seed                # API
```

This creates the permissions, the roles `admin` and `user`, and 25 sample categories. You can run it any number of times.

**Expected:** the log ends with `Seed completed`.

### 10. Create the first administrator

There is no default account. If you entered an administrator email in step 5, step 9 has already created the account, and its generated password is `SEED_ADMIN_PASSWORD` in `.env`. Otherwise set both values in `.env` (the password needs at least 12 characters) and run the seed again:

```ini
SEED_ADMIN_EMAIL=you@your-company.com
SEED_ADMIN_PASSWORD=<a long random password>
```

```bash
npm run db:seed                # API
```

**Expected:** the log contains `Initial admin ensured` with `created: true`. Once you have signed in and stored the password in your password manager, **empty both `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` in `.env`**. With only one of them set, every later seed stops with an error.

### 11. Start both apps

Use two terminals:

```bash
npm run dev                    # API  → http://localhost:4000
npm run dev                    # WEB  → http://localhost:3000
```

**Expected:** the API logs `… API listening on http://0.0.0.0:4000`; the web app prints `Ready`.

```bash
curl http://localhost:4000/health          # {"success":true,"data":{"status":"ok",…}}
curl http://localhost:4000/health/ready    # 200 when the database is reachable, otherwise 503
```

### 12. Open the API documentation

Go to http://localhost:4000/api/docs.

**Expected:** Swagger UI with all endpoints, grouped by module. To try a protected one: run **Auth → POST /auth/login**, copy `accessToken` from the answer, click **Authorize**, paste it, then try **GET /categories**.

### 13. Check that frontend and backend talk to each other

```bash
curl -i http://localhost:3000/api/v1/auth/me
```

**Expected:** status `401` with `"code":"UNAUTHENTICATED"`. That answer came from the API **through** the frontend, so the connection works. A `404` HTML page means `API_PROXY_TARGET` is not set; a `500` means the API isn't running.

### 14. Test signing in

1. Open http://localhost:3000/login and sign in as the administrator. **Expected:** the dashboard, with Categories, Users, Roles and Audit log in the menu.
2. Reload the page. **Expected:** still signed in (the refresh cookie works).
3. Open **Categories**, add one, edit it, delete it. **Expected:** the list updates each time, and the audit log shows three entries.
4. Invite a user under **Users**. **Expected:** the invitation email appears in the API's terminal (`MAIL_DRIVER=log`). Open its link in a private window and set a password.
5. Sign in as that user. **Expected:** no Users, Roles or Audit log in the menu, and no Add button under Categories.
6. Sign out. **Expected:** `/dashboard` sends you to the sign-in page.

### 15. Run the checks and the production build

```bash
npm run verify                 # API and WEB: lint, formatting, types, tests, build
npx playwright install chromium        # WEB, once
npm run test:e2e               # WEB: browser tests
```

**Expected:** everything passes. These checks use no database. For the tests that do, see [TESTING.md](TESTING.md#integration-tests).

To try the production builds locally, stop both `npm run dev` first, then run `npm run build && npm start` in each folder.

### 16. If something goes wrong

| What you see                                                   | Do this                                                                               |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `Invalid environment configuration: …`                         | Fix the listed variables in `.env`; each is explained in [ENV_SETUP.md](ENV_SETUP.md) |
| `EADDRINUSE`                                                   | Another program uses the port. Stop it, or change `PORT` (and `API_PROXY_TARGET`)     |
| `/health/ready` answers 503                                    | Check `DATABASE_URL` and that the Neon project is active                              |
| Sign-in page says "Can't reach the server"                     | Start the API; check `API_PROXY_TARGET`, then restart the web app                     |
| `403 Request origin is missing or not allowed` when refreshing | `FRONTEND_URL` must be exactly the address in the browser                             |

Many more in [TROUBLESHOOTING.md](TROUBLESHOOTING.md).

## Part 2: make it yours

### Rename the project

| What                               | Where                                                                                                                      |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Product name (emails, docs, logs)  | API: `APP_NAME` in `.env` and on the server                                                                                |
| Product and company name (website) | WEB: `src/config/site.ts`                                                                                                  |
| Package names                      | API: `npm run setup -- --name=acme-api`. WEB: `name` in `package.json`. Then run `npm install --package-lock-only` in both |
| Titles of `README.md`              | Both repositories                                                                                                          |

### Brand the emails

Set `MAIL_BRAND_COLOR`, `MAIL_LOGO_URL`, `MAIL_SUPPORT_EMAIL` and `MAIL_FROM` ([ENV_SETUP.md](ENV_SETUP.md#email)). Texts are in `src/infrastructure/mail/templates.ts`.

The website's logo, colors, fonts and navigation are covered in the frontend's `NEW_PROJECT_SETUP.md`.

### Turn features on or off

Sign-up, email verification, real email, cloud storage, the job queue and Swagger are environment variables: [ENV_SETUP.md → Feature flags](ENV_SETUP.md#guide-feature-flags). To remove a whole module from the API (for example `notifications`), check first which modules import it; only the sample module is designed to be deleted outright.

### Configure authentication

Pick the combination that fits your project in [ENV_SETUP.md → JWT and authentication](ENV_SETUP.md#guide-jwt-and-authentication).

### Add roles and permissions

- **A role:** in the app under **Roles → Create role**. No code needed.
- **A permission:** declare it in the module's `*.permissions.ts`, use it in `route({ permissions: […] })`, then run `npm run db:seed` and `npm run openapi:export`. It belongs to `admin` at once and can be given to other roles.

### Add endpoints and modules

[NEW_MODULE_GUIDE.md](NEW_MODULE_GUIDE.md), with Category as the model. Pages and forms: the frontend's guide of the same name.

### Configure storage and email providers

[S3](ENV_SETUP.md#guide-aws-s3-and-compatible) · [Cloudinary](ENV_SETUP.md#guide-cloudinary) · [SMTP](ENV_SETUP.md#guide-smtp) · [Mailpit](ENV_SETUP.md#guide-mailpit)

## Part 3: remove what you don't need

### Sample data only

Set `SEED_SAMPLE_DATA=false` before the first seed. If the sample categories already exist, delete them in the app. Production never receives sample data.

### Remove the sample module

Keep Category until you have built your first own module from it. Then remove it in **both** repositories; nothing else depends on it.

**API**

1. Delete the code:

   ```bash
   rm -r src/modules/categories tests/integration/categories.int.test.ts
   ```

2. In `src/modules/registry.ts`, delete the `categoriesModule` import and its line in the list.
3. In `prisma/schema.prisma`, delete the `SAMPLE MODULE` block (`model Category`) and the fields `categoriesCreated` and `categoriesUpdated` in `model User`.
4. Update the migrations. Choose **one**:

   - **You already ran migrations** (the normal case): create a migration that drops the table.

     ```bash
     npm run db:migrate:dev -- --name remove_categories
     ```

     Prisma warns that the table contains data. Confirm, if you no longer need the sample categories.

   - **No database has ever been migrated** with this project: replace the starter's migrations with one clean initial migration. This needs no database.

     ```bash
     rm -r prisma/migrations/2026*
     mkdir -p prisma/migrations/20270101000000_init
     npx prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script \
       -o prisma/migrations/20270101000000_init/migration.sql
     ```

5. Regenerate and check:

   ```bash
   npm run db:generate
   npm run openapi:export
   npm run verify
   npm run db:seed          # removes the categories:* permissions from the database
   ```

**WEB:** follow "Remove the sample module" in the frontend's `NEW_PROJECT_SETUP.md`.

**Expected:** `npm run verify` passes in both repositories. `categories` still appears in some examples in the documentation.

## Checklist before the first release

- [ ] Names, logo, colors and email branding are yours
- [ ] The sample module and the sample marketing page are removed
- [ ] `NODE_ENV=production` is set on the server, with its own `JWT_ACCESS_SECRET` and database
- [ ] Real email works: you received a password-reset link
- [ ] Sign-up is configured the way you want it, in both repositories
- [ ] Files survive a redeploy (S3 or a persistent disk)
- [ ] `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` are removed from every environment
- [ ] Integration tests passed against a test database ([TESTING.md](TESTING.md#integration-tests))
- [ ] `TRUST_PROXY` is checked: the audit log shows your real IP address ([DEPLOYMENT.md](DEPLOYMENT.md#trust_proxy))
- [ ] The database has backups or point-in-time restore, and you have tried a restore
