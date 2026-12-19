# Authentication, authorization and security

The `auth` module (`src/modules/auth`) is project-agnostic. Its behaviour comes from environment variables (see [ENV_SETUP.md](../ENV_SETUP.md#authentication)), and business code never checks role names.

## Endpoints

Base path: `/api/v1/auth`. Every response uses the standard envelope (see the [README](../README.md#api-conventions)).

| Method | Path                   | Auth           | Body                               | Success                                                              | Limits / protection             |
| ------ | ---------------------- | -------------- | ---------------------------------- | -------------------------------------------------------------------- | ------------------------------- |
| POST   | `/register`            | —              | `{ name, email, password }`        | `202` generic message                                                | auth limiter; 403 when disabled |
| POST   | `/login`               | —              | `{ email, password }`              | `200` token response + cookie                                        | auth limiter                    |
| POST   | `/refresh`             | refresh cookie | `{}`                               | `200` token response (+ cookie)                                      | CSRF check; global limiter      |
| POST   | `/logout`              | refresh cookie | `{}`                               | `204`, cookie cleared — always, also without a session (never `401`) | CSRF check                      |
| POST   | `/logout-all`          | Bearer         | `{}`                               | `204`, all sessions revoked                                          | —                               |
| GET    | `/me`                  | Bearer         | —                                  | `200` current user                                                   | —                               |
| POST   | `/forgot-password`     | —              | `{ email }`                        | `202` generic message                                                | auth limiter                    |
| POST   | `/reset-password`      | —              | `{ token, password }`              | `204`, all sessions revoked                                          | auth limiter                    |
| POST   | `/change-password`     | Bearer         | `{ currentPassword, newPassword }` | `200` token response + cookie                                        | auth limiter                    |
| POST   | `/verify-email`        | —              | `{ token }`                        | `204`                                                                | auth limiter; 403 when `off`    |
| POST   | `/resend-verification` | —              | `{ email }`                        | `202` generic message                                                | auth limiter; 403 when `off`    |

All bodies are **strict**: unknown fields are rejected with `400 VALIDATION_ERROR`. This blocks mass assignment, such as sending `role` on register. Emails are trimmed and lower-cased. Passwords must be 8–128 characters.

### Examples

```http
POST /api/v1/auth/login
Content-Type: application/json

{ "email": "ada@example.com", "password": "correct horse battery" }
```

```http
HTTP/1.1 200 OK
Set-Cookie: refresh_token=<43 chars>; Path=/api/v1/auth; Expires=…; HttpOnly; SameSite=Strict[; Secure]

{
  "success": true,
  "data": {
    "accessToken": "eyJhbGciOiJIUzI1NiIs…",
    "tokenType": "Bearer",
    "expiresIn": 900,
    "user": {
      "id": "0193…", "email": "ada@example.com", "name": "Ada", "status": "ACTIVE",
      "emailVerified": true, "emailVerifiedAt": "2026-12-17T10:00:00.000Z",
      "roles": ["user"], "permissions": ["categories:read"]
    }
  }
}
```

```http
POST /api/v1/auth/register        → 202
{ "success": true, "data": { "message": "If the details are valid, you will receive an email shortly." } }
```

```http
GET /api/v1/auth/me   (no/invalid token)       → 401
{ "success": false, "error": { "code": "UNAUTHENTICATED", "message": "Authentication required" }, "requestId": "…" }
```

```http
POST /api/v1/auth/register  { "name": "Eve", "email": "eve@example.com", "password": "…", "role": "admin" }  → 400
{ "success": false, "error": { "code": "VALIDATION_ERROR", "message": "Request validation failed",
  "details": [{ "field": "role", "message": "Unknown field" }] }, "requestId": "…" }
```

### Error codes used by auth

| Status | Code                     | When                                                                        |
| ------ | ------------------------ | --------------------------------------------------------------------------- |
| 400    | `VALIDATION_ERROR`       | invalid body, wrong current password, new password equals current           |
| 400    | `INVALID_TOKEN`          | reset or verification link is unknown, used or expired                      |
| 401    | `UNAUTHENTICATED`        | no or invalid access token, invalid credentials, revoked or expired session |
| 401    | `TOKEN_EXPIRED`          | access token expired: call `/refresh`, then retry                           |
| 403    | `FORBIDDEN`              | missing permission, registration or verification disabled, foreign Origin   |
| 403    | `ACCOUNT_DISABLED`       | the user is deactivated                                                     |
| 403    | `EMAIL_NOT_VERIFIED`     | `AUTH_EMAIL_VERIFICATION=required` and the email is unverified              |
| 415    | `UNSUPPORTED_MEDIA_TYPE` | cookie endpoints called without `Content-Type: application/json`            |
| 429    | `RATE_LIMITED`           | rate limit exceeded (`RateLimit` / `RateLimit-Policy` headers)              |
| 503    | `SERVICE_UNAVAILABLE`    | database unreachable                                                        |

## Flows

### Registration

`AUTH_REGISTRATION_ENABLED=false` → `403`.

Otherwise, the password is hashed with Argon2id **before** the lookup, so new and existing emails take comparable time.

- **Existing email:** nothing is created. The real owner receives an "account already exists" email. The response is identical `202`.
- **New email:** the user is created with `AUTH_DEFAULT_ROLE`. Unless verification is `off`, a verification link is emailed.

### Login

- **Unknown email:** a dummy Argon2 verification still runs, so timing doesn't reveal account existence.
- **Unknown email or wrong password:** the same `401 Invalid email or password`.
- **Account state:** `ACCOUNT_DISABLED` and `EMAIL_NOT_VERIFIED` are returned only after the password is proven.
- **Success:** a new session (refresh-token family) starts and `lastLoginAt` is updated.

### Email verification (`AUTH_EMAIL_VERIFICATION`)

| Mode       | Verification emails | Login while unverified                                           | `verify-email` / `resend-verification` |
| ---------- | ------------------- | ---------------------------------------------------------------- | -------------------------------------- |
| `off`      | none                | allowed                                                          | `403`                                  |
| `optional` | sent (default)      | allowed                                                          | available                              |
| `required` | sent                | `403 EMAIL_NOT_VERIFIED` (login and every authenticated request) | available                              |

The link goes to `${FRONTEND_URL}/verify-email?token=…`. The token is valid for `EMAIL_VERIFICATION_TOKEN_TTL` and is single-use. Issuing a new token invalidates older ones.

### Password reset

1. `forgot-password` always returns `202`. Only active accounts get a link: `${FRONTEND_URL}/reset-password?token=…`, valid for `PASSWORD_RESET_TOKEN_TTL`, single-use.
2. `reset-password` runs in **one transaction**:
   - consume the token (a conditional update, so concurrent use fails);
   - set the new hash;
   - mark the email as verified (the link proves inbox ownership);
   - **revoke every session**;
   - invalidate other reset links.

   A "password changed" email is then sent.

### Change password

- Requires the current password.
- Revokes **every** session, including the current one, then starts a fresh session for the caller, who gets a new token response and cookie.
- Other devices are signed out.

## Tokens and sessions

| Token         | Format                                                     | Where                                                                              | Lifetime                                                            |
| ------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Access        | JWT HS256: `sub`, `sid`, `iss`, `aud`, `jti`, `iat`, `exp` | response body → frontend **memory only**                                           | `JWT_ACCESS_TTL` (15m)                                              |
| Refresh       | 32 random bytes, base64url                                 | `refresh_token` cookie (httpOnly, path `/api/v1/auth`); DB stores **SHA-256 only** | `REFRESH_TOKEN_TTL` (7d) sliding, capped by `SESSION_MAX_AGE` (30d) |
| Reset, verify | 32 random bytes, base64url                                 | email link; DB stores **SHA-256 only**                                             | `PASSWORD_RESET_TOKEN_TTL` / `EMAIL_VERIFICATION_TOKEN_TTL`         |

The access token carries **no roles or permissions**. `authenticate` loads the user, roles, permissions and session state from the database **on every request** (a few indexed lookups), so the following take effect immediately for already-issued tokens:

- deactivation;
- role and permission changes;
- logout elsewhere;
- password change or reset.

### Session lifecycle

```
login ──► family F, token T1 (cookie)                       sessionExpiresAt = now + SESSION_MAX_AGE
refresh(T1) ──► T1 revoked "rotated" → T2 issued in F       expiresAt = min(now + REFRESH_TOKEN_TTL, sessionExpiresAt)
refresh(T1) again:
   concurrent request (two tabs) ONLY IF all hold:              new access token, cookie NOT changed
     · rotated ≤ REFRESH_TOKEN_REUSE_GRACE ago (default 5s; 0s disables)
     · user still ACTIVE
     · successor T2 neither revoked nor expired
     · same IP and User-Agent as recorded on T2
   anything else ──► REUSE DETECTED: all of F revoked, warning logged, audit "auth.refresh_token_reuse_detected", 401
logout ──► F revoked              logout-all / password change / reset ──► all families of the user revoked
user deactivated ──► next refresh revokes F (403); next API call 403 ACCOUNT_DISABLED
```

Rotation is atomic: a conditional update (`WHERE id = ? AND revoked_at IS NULL`). Two simultaneous refreshes therefore can't both rotate. The loser re-reads its token and goes through the same grace rules, so a replay from another client is treated as theft even while the window is open.

## Authorization (RBAC + permissions)

- **Permissions** are `resource:action` strings, declared in code with `definePermissions`. The seed syncs them to the database. `admin` gets all of them; other system roles get those listed in `defaultRoles`.
- **Roles** are named bundles of permissions. Code checks **permissions only**, never role names.

```ts
// src/modules/invoices/invoice.permissions.ts
export const INVOICE_PERMISSIONS = definePermissions('invoices', {
  read: { description: 'View invoices', defaultRoles: ['user'] },
  approve: { description: 'Approve invoices' },
});

// src/modules/invoices/index.ts
export const invoicesModule: AppModule = {
  name: 'invoices',
  router: invoiceRouter,
  permissions: INVOICE_PERMISSIONS.definitions,
};

// src/modules/invoices/invoice.routes.ts
import { authenticate, authorize, requireAuth, hasPermission } from '../auth/index.js';
const { keys } = INVOICE_PERMISSIONS;

invoiceRouter.use(authenticate); // every route below requires a valid session
invoiceRouter.get('/', authorize(keys.read), handler({ query: listSchema }, async ({ query }, req, res) => {
  const auth = requireAuth(req); // { userId, sessionId, user, roles, permissions }
  // fine-grained checks inside a handler:
  const canApprove = hasPermission(auth, keys.approve);
  …
}));
invoiceRouter.post('/:id/approve', authorize(keys.approve), handler(…));
```

| Situation                       | Result                               |
| ------------------------------- | ------------------------------------ |
| no / invalid / expired token    | `401` (`TOKEN_EXPIRED` when expired) |
| valid token, missing permission | `403 FORBIDDEN`                      |
| session revoked / user deleted  | `401`                                |
| user deactivated                | `403 ACCOUNT_DISABLED`               |

**Privilege escalation:** `src/modules/rbac/rbac.guards.ts` holds the rules. The user-management API ([API.md](API.md#users-apiv1users)) applies them:

1. nobody changes their own roles or status (`assertCanManageUser`, `assertCanAssignRoles`);
2. an actor can't manage a user whose permissions exceed their own (`findManageViolations`);
3. an actor can't grant a role whose permissions exceed their own;
4. the last active administrator can't be deactivated or lose the `admin` role (row lock on the admin role inside the transaction, so concurrent requests are serialized).

New endpoints should be declared with `route()` ([SERVICES.md](SERVICES.md#declaring-endpoints-route)): `auth` and `permissions` in the spec add `authenticate`/`authorize` and document them in OpenAPI.

## Security measures

| Area          | Measure                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Passwords     | Argon2id; length 8–128; dummy verification for unknown emails                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Enumeration   | Generic `202` responses for register, forgot and resend, which take at least 750 ms so timing reveals nothing; one generic login error; comparable work on both paths                                                                                                                                                                                                                                                                                                                 |
| Tokens        | Access JWT pinned to HS256 with issuer and audience checks (`alg=none` and other algorithms rejected); opaque refresh, reset and verify tokens stored hashed; single-use tokens consumed atomically                                                                                                                                                                                                                                                                                   |
| Cookies       | `httpOnly`, `SameSite=Strict` by default, path-scoped to `/api/v1/auth`, `Secure` forced in production (startup fails otherwise), `SameSite=None` only with `Secure`                                                                                                                                                                                                                                                                                                                  |
| CSRF          | Cookie endpoints require `Content-Type: application/json` (`415` otherwise) **and** a trusted origin: `Origin` must be allowlisted; when it is absent the `Referer`'s origin is used; missing both, `Origin: null` or a foreign origin → `403`. Non-browser clients must send an allowlisted `Origin`. Bearer endpoints are not CSRF-prone                                                                                                                                            |
| CORS          | Explicit allowlist (`CORS_ORIGINS`, default: `FRONTEND_URL` origin) with credentials; other origins get no CORS headers                                                                                                                                                                                                                                                                                                                                                               |
| Headers       | Helmet defaults: CSP, HSTS, `nosniff`, frame protection and more; `x-powered-by` disabled                                                                                                                                                                                                                                                                                                                                                                                             |
| Rate limiting | Global per IP (`RATE_LIMIT_MAX`/`RATE_LIMIT_WINDOW`); stricter per IP + email on login, register, forgot, reset, verify, resend and change-password (`AUTH_RATE_LIMIT_MAX`, separate budget per endpoint); `TRUST_PROXY` for correct client IPs ([DEPLOYMENT.md](../DEPLOYMENT.md#trust_proxy)). In-memory per instance: see [SERVICES.md](SERVICES.md#rate-limit-store-for-multiple-instances) for a shared store                                                                    |
| Validation    | Strict Zod schemas on every body (unknown keys rejected), trimmed and lower-cased emails                                                                                                                                                                                                                                                                                                                                                                                              |
| Logging       | pino redacts `authorization`, `cookie`, `set-cookie` and password/token/secret fields (incl. `currentPassword`, `newPassword`, `tokenHash`, `apiSecret`); request URLs are logged with token-like query values masked and without the parsed query object; the production mail driver logs only recipient and subject, so reset/verification/invitation links never reach production logs; mails carrying links are never persisted in the job queue; Prisma output goes through pino |
| Errors        | One central handler; internals never reach clients; DB outages → `503`                                                                                                                                                                                                                                                                                                                                                                                                                |
| Audit         | `auth.registered`, `auth.login`, `auth.login_failed`, `auth.logout`, `auth.logout_all`, `auth.password_reset_requested`, `auth.password_reset`, `auth.password_changed`, `auth.email_verified`, `auth.refresh_token_reuse_detected`; user/file events in [SERVICES.md](SERVICES.md#activity-and-audit-logs). Metadata is sanitized (no secrets)                                                                                                                                       |

## Frontend integration (summary)

1. Keep the access token in memory only, never in `localStorage`. Send it as `Authorization: Bearer …`.
2. On app start and on `401 TOKEN_EXPIRED`, call `POST /api/v1/auth/refresh` with `credentials: 'include'` and `Content-Type: application/json`, then retry once. Run one refresh at a time; the grace window covers tabs racing each other.
3. When refresh answers `401`, or `403 ACCOUNT_DISABLED`, treat the user as signed out. Any other failure (offline, `429`, `5xx`) must not end the session.
4. **Same-origin deployment** (recommended; the frontend proxies `/api`): keep `COOKIE_SAMESITE=strict`. **Cross-site** API domain: `COOKIE_SAMESITE=none`, `COOKIE_SECURE=true`, and list the frontend in `CORS_ORIGINS`.
