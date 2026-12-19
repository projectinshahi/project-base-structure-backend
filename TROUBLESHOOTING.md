# Troubleshooting

Find the message you see. Every error answer contains a `requestId`; search for it in the API's terminal or logs to see the cause.

## Installing and starting

| Message or symptom                                    | Cause                                       | Fix                                                                                                        |
| ----------------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `npm warn EBADENGINE`, odd syntax errors              | Wrong Node version                          | `nvm use` in this terminal; `node -v` must say 24                                                          |
| `npm ci can only install packages when … are in sync` | `package.json` changed without the lockfile | `npm install`, then commit `package-lock.json`                                                             |
| A package's install script was blocked                | npm 11 needs approval                       | [DEVELOPER_GUIDE.md → Install scripts](DEVELOPER_GUIDE.md#install-scripts)                                 |
| `Cannot find module '…/generated/prisma/client.js'`   | The Prisma client was not generated         | `npm run db:generate`                                                                                      |
| `Invalid environment configuration:` and a list       | Missing or wrong variables                  | Fix the listed names in `.env` ([ENV_SETUP.md](ENV_SETUP.md)). New variables after a pull: `npm run setup` |
| `renamed to AUTH_EMAIL_VERIFICATION`                  | Old variable name in `.env`                 | Replace it with `AUTH_EMAIL_VERIFICATION=required` (or `optional`, `off`)                                  |
| `MAIL_BRAND_COLOR: use a quoted hex color`            | `#` starts a comment in `.env`              | `MAIL_BRAND_COLOR="#2563eb"`                                                                               |
| `EADDRINUSE`                                          | Port already in use                         | `lsof -i :4000` shows the program. Stop it, or change `PORT` and the frontend's `API_PROXY_TARGET`         |
| I changed `.env` and nothing happens                  | Variables are read at start                 | Restart `npm run dev`. A variable exported in your shell wins over the file.                               |
| `placeholder value in production`                     | A template value on the server              | Set the real value in the hosting dashboard                                                                |

## Database

| Message or symptom                                                | Cause                                              | Fix                                                                                              |
| ----------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `/health/ready` or any data endpoint answers `503`                | The database can't be reached                      | Check `DATABASE_URL`, your network or VPN, and the Neon console                                  |
| `P1001: Can't reach database server`                              | Wrong host, paused project or firewall             | Copy the string again from Neon → **Connect**                                                    |
| `P1000: Authentication failed`                                    | Wrong user or password                             | Copy the string again. Special characters in a password must be URL-encoded (`@` → `%40`)        |
| Migration hangs or fails with a prepared-statement or lock error  | Migration runs through the pooler                  | `DIRECT_URL` must be the string **without** `-pooler`                                            |
| `The table … does not exist`                                      | Migrations not applied                             | `npm run db:migrate:deploy`                                                                      |
| `P3014` / can't create the shadow database                        | `migrate dev` may not create databases             | Create an empty database and set `SHADOW_DATABASE_URL`                                           |
| `migrate dev` wants to reset the database                         | The database and the migrations disagree           | **Stop** if the data matters. Usually an applied migration was edited: restore the file from Git |
| `Refusing "prisma …" with NODE_ENV=production`                    | Protection against data loss                       | Use `npm run db:migrate:deploy`                                                                  |
| `TLS` or certificate error with a company or self-hosted database | Its certificate isn't signed by a public authority | Prefer adding the CA certificate (`sslrootcert=`). Never switch verification off in production   |
| The first request after a break is slow                           | Neon paused the idle database                      | Normal; on paid plans you can turn it off                                                        |
| `update available … @prisma/client@latest`                        | Prisma suggests a release candidate                | Ignore it. Stay on 7.10.x ([why](docs/DATABASE.md#connecting))                                   |

## Signing in

| Message or symptom                                                    | Cause                                                            | Fix                                                                                                                  |
| --------------------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `401 Invalid email or password` for the administrator                 | The account doesn't exist, or has another password               | Was the seed run with both `SEED_ADMIN_*` values? The seed never changes an existing password: use "Forgot password" |
| Seed: `SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD must be set together` | Only one of them was removed                                     | Empty both. The administrator account stays                                                                          |
| Seed: `… already exists but its email is not verified`                | Someone signed up with that address                              | Verify or delete that account, or choose another `SEED_ADMIN_EMAIL`                                                  |
| Seed: `is too weak`                                                   | Password contains a common word such as `password`               | Use a generated password                                                                                             |
| Signed out after every reload                                         | The refresh cookie isn't stored or sent                          | Locally leave `COOKIE_SECURE` empty. Use one address: `localhost` **or** `127.0.0.1`, not both                       |
| `403 Request origin is missing or not allowed`                        | The browser's address is not `FRONTEND_URL` or in `CORS_ORIGINS` | Set it exactly: scheme, host and port                                                                                |
| `403 EMAIL_NOT_VERIFIED`                                              | `AUTH_EMAIL_VERIFICATION=required`                               | Open the link in the email. In development it is in the API's terminal                                               |
| `429 RATE_LIMITED`                                                    | More than 10 attempts in 15 minutes                              | Wait, or restart the API locally (the counter is in memory)                                                          |
| All users get `429` together in production                            | `TRUST_PROXY` too low: everyone looks like one client            | [DEPLOYMENT.md → TRUST_PROXY](DEPLOYMENT.md#trust_proxy)                                                             |
| `403 FORBIDDEN` although the role has the permission                  | The permission isn't in the database yet                         | `npm run db:seed` after adding permissions                                                                           |

## Email and files

| Message or symptom                        | Cause                                                  | Fix                                                                                             |
| ----------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| No email arrives                          | `MAIL_DRIVER=log`                                      | By design: read the email in the terminal, or use [Mailpit](ENV_SETUP.md#guide-mailpit) or SMTP |
| No email with `smtp`                      | Wrong port, credentials or sender                      | Search the log for `mail.send`. Port 587 ↔ `SMTP_SECURE=false`, 465 ↔ `true`                    |
| Links in emails lead to the wrong address | `FRONTEND_URL`                                         | Correct it and restart                                                                          |
| `413`                                     | File too large                                         | `UPLOAD_MAX_FILE_SIZE_MB`, and your proxy's own limit                                           |
| `415`                                     | Type not allowed. The **content** counts, not the name | `UPLOAD_ALLOWED_TYPES`                                                                          |
| Files disappear after a deployment        | `STORAGE_DRIVER=local` without a disk                  | [DEPLOYMENT.md → Files](DEPLOYMENT.md#files)                                                    |

## Tests and tools

| Message or symptom                             | Cause                                               | Fix                                                                         |
| ---------------------------------------------- | --------------------------------------------------- | --------------------------------------------------------------------------- |
| `openapi/openapi.json is out of date`          | An endpoint or schema changed                       | `npm run openapi:export`, commit the file                                   |
| `No test database configured`                  | `.env.test` is missing                              | [TESTING.md → Integration tests](TESTING.md#integration-tests)              |
| The test reset refuses to run                  | One of the five safety checks failed; it says which | Read the message. Don't work around it; create an empty database            |
| Prisma asks for consent before `migrate reset` | It detected an AI agent                             | Run the command yourself                                                    |
| Claude Code: `Blocked: … may contain secrets`  | The secret-protection hook                          | Intended. Tell Claude the variable **name** only, or edit the file yourself |
| Swagger answers 404                            | Off in production                                   | `API_DOCS_ENABLED=true` on a protected environment only                     |
