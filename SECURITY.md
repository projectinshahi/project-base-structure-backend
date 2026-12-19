# Security

What is built in, what you have to do yourself, and what the starter does not cover.

## Reporting a problem

Don't open a public issue. Contact the repository owner directly (replace this line with your team's security contact). Describe the steps and the impact; don't include real customer data.

## Rules for everyone

1. **No secrets in Git**, in code, tests, documentation, screenshots or issues. Secrets belong in `.env` locally and in the hosting platform in production.
2. Every environment has its own secrets and its own database.
3. Every endpoint declares `auth` and, where it applies, `permissions`. The frontend only hides things; this API decides.
4. Validate every input with a strict Zod schema. Return only the columns you mean to return (`select`).
5. Never build SQL by joining strings. Prisma's normal queries and the tagged `$queryRaw` template are safe; `$queryRawUnsafe` is not.
6. Don't log bodies, tokens or personal data.

## Built in

Details and reasons: [docs/AUTH.md → Security measures](docs/AUTH.md#security-measures).

| Area          | Protection                                                                                                                               |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Passwords     | Argon2id, 8–128 characters                                                                                                               |
| Sessions      | 15-minute access token; rotating refresh token in an `HttpOnly`, `SameSite=Strict`, `Secure` cookie, stored as a hash; theft detection   |
| Permissions   | Checked on every request against the database; nobody can grant more than they have; the last administrator can't be removed             |
| Requests      | Strict validation, 1 MB body limit, rate limits per IP and per account, CORS allowlist, CSRF check on cookie endpoints, security headers |
| Guessing      | Same answer and similar timing whether or not an account exists                                                                          |
| Files         | Type detected from content, size limits, private by default, random names, downloads that can't run scripts                              |
| Logs          | Passwords, tokens, cookies and links with tokens are masked. Audit log for sensitive actions                                             |
| Configuration | Production refuses placeholders, insecure cookies and the local mail driver. No default administrator                                    |
| Database      | Destructive commands are refused in production and guarded in tests                                                                      |

## Known limitations

Know these before you go live.

| Limitation                                                                                                                                                  | What to do when it matters                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| No two-factor authentication or single sign-on                                                                                                              | Add it for sensitive systems                                                                                  |
| Passwords are not compared with lists of leaked passwords                                                                                                   | Add a check, for example against Have I Been Pwned                                                            |
| Rate limits are kept in memory, per instance, and reset on restart                                                                                          | [Shared store](docs/SERVICES.md#rate-limit-store-for-multiple-instances)                                      |
| When the browser reaches the API through the frontend, a client that calls the API address directly can fake its IP for rate limits and the audit log       | Topology B in [DEPLOYMENT.md](DEPLOYMENT.md#topologies)                                                       |
| Register, "forgot password" and "resend" take at least 750 ms so that timing doesn't reveal accounts. Under very heavy load the difference could show again | Watch for unusual traffic on these endpoints                                                                  |
| A sign-in that runs at the very moment of a password reset could keep its new session                                                                       | Use "Sign out of all devices" after an incident                                                               |
| Uploaded files are not scanned for viruses                                                                                                                  | Add a scanner if users exchange files                                                                         |
| Cloudinary files are public to anyone with the link                                                                                                         | Only avatars are allowed there                                                                                |
| Two avatar uploads at the same moment can leave one unused file in storage                                                                                  | Harmless; costs a little space                                                                                |
| `JOBS_DRIVER=pgboss`: if the queue can't start, the API logs an error and continues without it                                                              | Alert on `Background jobs failed to start`                                                                    |
| The audit log can be changed by anyone with direct database access, and is kept forever                                                                     | Export it elsewhere and define a retention period if rules require it                                         |
| Row locks and token rotation are tested on plain PostgreSQL, **not yet through Neon's connection pooler**                                                   | Run the [integration tests](TESTING.md#integration-tests) against a Neon test branch before the first release |

## Personal data

The database stores names, email addresses, IP addresses and browser names (sessions, audit log). Mention this in your privacy notice and decide how long to keep it. Deactivating a user doesn't delete their data.

## If a secret leaks

1. **Replace it immediately** at the provider (Neon: reset the password; SMTP, S3, Cloudinary: new key; `JWT_ACCESS_SECRET`: new random value) and update the hosting platform. From that moment the leaked value is worthless.
2. Check the audit log and the provider's logs for use.
3. If it was committed, removing it from the latest version is not enough; it stays in the history. After replacing it, decide as a team whether to rewrite the history (`git filter-repo`); everyone must clone again afterwards.

To end all sessions after an incident, delete all rows in `refresh_tokens`. Everyone must sign in again within 15 minutes.

## Dependencies

- `npm audit` runs in CI and fails on high and critical findings. Dependabot proposes updates every week.
- `package.json` → `overrides.effect` replaces a vulnerable version that Prisma pins ([details](ARCHITECTURE.md#overrides-and-install-script-approvals)). Remove it when Prisma updates.
- Install scripts run only for approved packages ([list](DEVELOPER_GUIDE.md#install-scripts)).
