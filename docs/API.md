# API reference

The authoritative, machine-readable contract is **`openapi/openapi.json`** (OpenAPI 3.1). It is generated from the same Zod schemas and route specs that validate and authorize requests.

| Where                        | What                                                                                   |
| ---------------------------- | -------------------------------------------------------------------------------------- |
| `GET /api/docs`              | Swagger UI (when `API_DOCS_ENABLED`; default on outside production, off in production) |
| `GET /api/docs/openapi.json` | The document served by the running API                                                 |
| `npm run openapi:export`     | Writes `openapi/openapi.json` **without a database or a running server**               |
| `npm run openapi:check`      | Exits 1 when the committed file is out of date (for CI). A unit test checks the same.  |

Frontend types: run `npm run openapi:sync -- <path or URL>` in the frontend repository. Named schemas (`User`, `CurrentUser`, `AuthToken`, `File`, `Notification`, `AuditLog`, `Role`, `Permission`, `Category`, `ErrorResponse`, `PaginationMeta`) become named types.

## Conventions

- Base path `/api/v1`; probes at `/health` and `/health/ready`.
- Success `{ success: true, data }`; lists add `meta: { page, pageSize, totalItems, totalPages }`.
- Errors `{ success: false, error: { code, message, details? }, requestId }`. `details` lists field errors for `VALIDATION_ERROR`.
- `Authorization: Bearer <accessToken>` for protected endpoints; cookie endpoints are described in [AUTH.md](AUTH.md).
- Unknown body fields and unknown query parameters are rejected (`400`).
- File URLs (`url`, `avatarUrl`) are paths relative to the API origin.

| Status | Code                                | When                                                              |
| ------ | ----------------------------------- | ----------------------------------------------------------------- |
| 400    | `VALIDATION_ERROR`                  | invalid body, query or path parameter                             |
| 401    | `UNAUTHENTICATED` / `TOKEN_EXPIRED` | missing, invalid or expired token; session revoked                |
| 403    | `FORBIDDEN`                         | missing permission or a protection rule (self-change, escalation) |
| 404    | `NOT_FOUND`                         | missing — or not visible to you                                   |
| 409    | `CONFLICT`                          | duplicate email, role name or slug; last active administrator     |
| 413    | `PAYLOAD_TOO_LARGE`                 | file or body too large                                            |
| 415    | `UNSUPPORTED_MEDIA_TYPE`            | file type not allowed (by content); not multipart / not JSON      |
| 429    | `RATE_LIMITED`                      | rate limit exceeded                                               |
| 503    | `SERVICE_UNAVAILABLE`               | database or storage unavailable                                   |

## Endpoints

Permission column: `—` = any signed-in user; `public` = no token.

### Health

| Method | Path            | Auth   | Purpose                        |
| ------ | --------------- | ------ | ------------------------------ |
| GET    | `/health`       | public | liveness                       |
| GET    | `/health/ready` | public | readiness (database reachable) |

### Auth (`/api/v1/auth`) — details in [AUTH.md](AUTH.md)

| Method | Path                   | Auth           | Purpose                                  |
| ------ | ---------------------- | -------------- | ---------------------------------------- |
| POST   | `/register`            | public         | self-registration (if enabled)           |
| POST   | `/login`               | public         | sign in                                  |
| POST   | `/refresh`             | refresh cookie | rotate session, new access token         |
| POST   | `/logout`              | refresh cookie | end this session                         |
| POST   | `/logout-all`          | bearer         | end every session                        |
| GET    | `/me`                  | bearer         | current user with roles and permissions  |
| POST   | `/forgot-password`     | public         | request a reset email                    |
| POST   | `/reset-password`      | public         | set a password with a reset/invite token |
| POST   | `/change-password`     | bearer         | change own password                      |
| POST   | `/verify-email`        | public         | verify email with a token                |
| POST   | `/resend-verification` | public         | resend verification email                |

### Users (`/api/v1/users`)

| Method | Path                  | Permission             | Purpose                                                                                                  |
| ------ | --------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------- |
| GET    | `/`                   | `users:read`           | list; `q`, `status`, `role`, `verified`, date range; sort by `name`, `email`, `createdAt`, `lastLoginAt` |
| POST   | `/`                   | `users:create`         | create; invitation email when no password; `roleIds` also needs `users:assign-roles`                     |
| GET    | `/:id`                | `users:read`           | details                                                                                                  |
| PATCH  | `/:id`                | `users:update`         | name/email (see _Email changes_ below)                                                                   |
| PATCH  | `/:id/status`         | `users:update-status`  | activate/deactivate (deactivation ends every session)                                                    |
| PUT    | `/:id/roles`          | `users:assign-roles`   | replace roles (escalation guard)                                                                         |
| POST   | `/:id/password-reset` | `users:reset-password` | email the user a reset link                                                                              |
| PATCH  | `/me`                 | —                      | update own name                                                                                          |
| PUT    | `/me/avatar`          | —                      | upload/replace own avatar (multipart `file`, images only)                                                |
| DELETE | `/me/avatar`          | —                      | remove own avatar                                                                                        |

Protection rules on every administrative user action:

1. the route permission;
2. not on yourself (status, roles, admin reset; use `/me` and `/auth/change-password`);
3. not on a user holding permissions you lack;
4. roles you grant may only contain permissions you hold;
5. the last **active** administrator can't be deactivated or lose the `admin` role — enforced in a transaction that locks the admin role row, so two concurrent requests can't both succeed.

**Email changes.** When an administrator changes a user's email:

- the address becomes unverified;
- every link already emailed to the old address (verification, password reset, invitation) stops working;
- the old address is told that the email changed, without showing the new one;
- the new address gets a verification link, unless `AUTH_EMAIL_VERIFICATION=off`.

An invited user whose address was corrected needs a new invitation: `POST /:id/password-reset`.

### Roles and permissions (`/api/v1`)

| Method | Path                     | Permission     | Purpose                                                    |
| ------ | ------------------------ | -------------- | ---------------------------------------------------------- |
| GET    | `/roles`                 | `roles:read`   | roles with permissions and user counts                     |
| POST   | `/roles`                 | `roles:create` | create a custom role `{ name, description?, permissions }` |
| GET    | `/roles/:id`             | `roles:read`   | one role                                                   |
| PATCH  | `/roles/:id`             | `roles:update` | rename / change description                                |
| PUT    | `/roles/:id/permissions` | `roles:update` | replace the role's permissions                             |
| DELETE | `/roles/:id`             | `roles:delete` | delete a role no user holds (`409` otherwise)              |
| GET    | `/permissions`           | `roles:read`   | every permission                                           |

Roles are assigned to users through `PUT /users/:id/roles`. Role names are slugs (`2–50` lowercase letters, digits, hyphens), unique (`409`). Unknown permission keys → `400`.

Protection rules for role management (`src/modules/rbac/rbac.guards.ts`, `findRoleChangeViolations`):

1. **System roles** (`admin`, `user`) are read-only through the API. They are maintained by `npm run db:seed`, and `admin` always holds every permission — so the last-administrator protection above can't be bypassed by emptying or deleting the admin role.
2. Nobody edits or deletes a role they hold (no self-escalation or self-lockout).
3. A role can only be edited or deleted by someone who holds every permission it currently grants.
4. Only permissions you hold can be granted (no privilege escalation).

Permission changes take effect on the holders' next request: permissions are loaded per request, not stored in the access token. Audit events: `role.created`, `role.updated`, `role.permissions_changed` (added/removed/affected users), `role.deleted`.

### Files (`/api/v1/files`)

| Method | Path           | Permission                      | Purpose                                                  |
| ------ | -------------- | ------------------------------- | -------------------------------------------------------- |
| POST   | `/`            | `files:upload`                  | upload one or more (`files` parts)                       |
| GET    | `/`            | `files:upload`                  | own files (`files:manage`: everyone's, `ownerId` filter) |
| GET    | `/:id`         | owner / `files:manage` / public | metadata                                                 |
| GET    | `/:id/content` | owner / `files:manage` / public | bytes (local) or `302` to the provider                   |
| PUT    | `/:id/content` | owner / `files:manage`          | replace content, same id                                 |
| DELETE | `/:id`         | owner / `files:manage`          | delete                                                   |

### Notifications (`/api/v1/notifications`)

| Method | Path            | Auth | Purpose                                         |
| ------ | --------------- | ---- | ----------------------------------------------- |
| GET    | `/`             | —    | own notifications; `unread`, `type`, date range |
| GET    | `/unread-count` | —    | unread count                                    |
| PATCH  | `/:id/read`     | —    | mark one read (others' ids → 404)               |
| POST   | `/read-all`     | —    | mark all read                                   |

### Audit logs (`/api/v1/audit-logs`)

| Method | Path | Permission   | Purpose                                                                             |
| ------ | ---- | ------------ | ----------------------------------------------------------------------------------- |
| GET    | `/`  | `audit:read` | `actorId`, `action` (exact or `prefix.`), `entityType`, `entityId`, `q`, date range |

### Categories (`/api/v1/categories`) — ★ sample module

| Method | Path   | Permission          | Purpose                                                                                               |
| ------ | ------ | ------------------- | ----------------------------------------------------------------------------------------------------- |
| GET    | `/`    | `categories:read`   | list; `q` (name, slug, description), `isActive`, date range; sort by `name`, `createdAt`, `updatedAt` |
| POST   | `/`    | `categories:create` | create; the slug is derived from the name unless given; duplicate → `409` with the field              |
| GET    | `/:id` | `categories:read`   | details                                                                                               |
| PATCH  | `/:id` | `categories:update` | change the fields sent; renaming keeps the slug                                                       |
| DELETE | `/:id` | `categories:delete` | delete                                                                                                |

## Default permissions

| Permission                                                                            | `admin` | `user` |
| ------------------------------------------------------------------------------------- | ------- | ------ |
| `users:*`, `roles:*`, `files:manage`, `audit:read`, `categories:create/update/delete` | ✓       |        |
| `files:upload`, `categories:read`                                                     | ✓       | ✓      |

`admin` always receives every permission. Defaults are applied by `npm run db:seed` (re-run it after adding modules or permissions).
