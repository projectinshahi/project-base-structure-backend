# Reusable services

Every service is configured through environment variables ([ENV_SETUP.md](../ENV_SETUP.md)) and needs **no external credentials while disabled**. Defaults run on a laptop without accounts: mail `log`, storage `local`, jobs `inline`.

## Contents

- [Declaring endpoints: `route()`](#declaring-endpoints-route)
- [List endpoints: pagination, search, sorting, filters](#list-endpoints-pagination-search-sorting-filters)
- [Files and uploads](#files-and-uploads)
- [Email](#email)
- [Notifications](#notifications)
- [Activity and audit logs](#activity-and-audit-logs)
- [Background jobs](#background-jobs)
- [Rate-limit store for multiple instances](#rate-limit-store-for-multiple-instances)

## Declaring endpoints: `route()`

`src/modules/shared/route.ts`. One spec drives the Express route, the enforcement, the validation and the OpenAPI documentation, so the docs can't drift from what runs.

```ts
import { route } from '../shared/route.js';
import { idParams, ok } from '../../core/http/schemas.js';

route(invoiceRouter, {
  method: 'post',
  path: '/:id/approve',
  summary: 'Approve an invoice',
  tags: ['Invoices'],
  auth: 'bearer', // 'none' | 'bearer' | 'cookie' (adds CSRF check) | 'optional'
  permissions: [INVOICE_PERMISSIONS.keys.approve], // adds authorize(...) and documents 403
  request: { params: idParams, body: approveSchema }, // validated; unknown fields → 400
  responses: { 200: { description: 'Approved invoice', schema: ok(invoiceSchema) } },
  errors: [404, 409], // 400/401/403/429 are added automatically when they apply
  handle: async ({ params, body }, req, res) => {
    sendOk(res, await invoices.approve(params.id, body, requireAuth(req), requestContext(req)));
  },
});
```

- Give response schemas an id (`.meta({ id: 'Invoice' })`). The id becomes a named component in OpenAPI and a named type in the frontend.
- A unit test (`src/openapi.test.ts`) fails if any registered route bypasses `route()`.

## List endpoints: pagination, search, sorting, filters

`src/core/http/list-query.ts`

```ts
const listInvoicesQuery = listQuery({
  sortable: ['number', 'total', 'createdAt'],
  defaultSort: '-createdAt',
  filters: { status: z.enum(['DRAFT', 'PAID']).optional(), overdue: queryBoolean.optional() },
});
// GET /invoices?page=2&pageSize=50&q=acme&sort=-total&status=PAID&createdFrom=2026-01-01&createdTo=2026-01-31

const where = {
  status: query.status,
  createdAt: dateRange(query.createdFrom, query.createdTo),
  ...search(query.q, ['number', 'customerName']),
};
const [items, total] = await Promise.all([
  prisma.invoice.findMany({ where, orderBy: orderBy(query.sort), ...paging(query) }),
  prisma.invoice.count({ where }),
]);
sendPaginated(res, items, paginationMeta(query.page, query.pageSize, total));
```

| Parameter                  | Rules                                                                                     |
| -------------------------- | ----------------------------------------------------------------------------------------- |
| `page`, `pageSize`         | integers; `pageSize` 1–100 (default 20)                                                   |
| `q`                        | trimmed, at most 100 characters, case-insensitive "contains"                              |
| `sort`                     | one of the declared fields, `-field` for descending; `id` is the tie-breaker              |
| `createdFrom`, `createdTo` | ISO date or date-time; a bare date as the upper bound includes the whole day; `from ≤ to` |
| filters                    | any Zod schema; `queryBoolean` (`true`/`false`) and `queryList(item)` (`a,b` or repeated) |
| anything else              | rejected with `400 VALIDATION_ERROR` (`Unknown field`)                                    |

## Files and uploads

`src/modules/files/files.service.ts` with drivers in `src/infrastructure/storage/`.

| Driver       | Bytes stored                    | Download                                                | Holds                           |
| ------------ | ------------------------------- | ------------------------------------------------------- | ------------------------------- |
| `local`      | `STORAGE_LOCAL_DIR` on disk     | streamed by the API after the authorization check       | private and public files        |
| `s3`         | private bucket (S3, R2, MinIO…) | `302` to a pre-signed URL valid for `S3_SIGNED_URL_TTL` | private and public files        |
| `cloudinary` | Cloudinary (signed REST API)    | `302` to the public delivery URL (unguessable key)      | **public files only** (avatars) |

**Which driver.** New private files go to `STORAGE_DRIVER` (`local` or `s3`). New public files (avatars) go to `STORAGE_PUBLIC_DRIVER`, which defaults to `STORAGE_DRIVER`. Cloudinary serves files from public URLs that skip the API's authorization checks, so:

- the environment schema refuses `STORAGE_DRIVER=cloudinary`;
- drivers declare `publicDelivery`, and the storage layer refuses to write a private file to such a driver, as a second line of defense.

Keep S3 buckets private: no public bucket policy or ACL.

**Changing providers.** Every file row records the driver that stored it. Reads, downloads and deletions always use that driver, not today's default, so changing `STORAGE_DRIVER` never strands existing files:

- keep the old provider's settings while it still holds files;
- if a file's driver is no longer configured, requests for it return `503`;
- the cleanup job processes every configured driver;
- replacing a file's content (`PUT /files/:id/content`) moves it to the current driver.

What every upload goes through:

1. `multipart/form-data` is streamed to temporary files in `<os tmpdir>/api-uploads`:
   - the directory is mode `0700`; the files have random names and are removed when the response ends, whatever the outcome;
   - memory use stays flat regardless of file size;
   - hard limits apply: `UPLOAD_MAX_FILE_SIZE_MB`, `UPLOAD_MAX_FILES`, 10 text fields;
   - an oversized file is cut off while streaming (`413`) and its partial file is removed.
2. The **real** type is detected from the content:
   - magic bytes, from the first 16 bytes;
   - text must be valid UTF-8 without control characters, checked in one streaming pass.

   Storage drivers then stream from the temp file: local copy, S3 PUT with `Content-Length`, Cloudinary file-backed `Blob`. The client's MIME type and extension are ignored. SVG and HTML are never accepted as images.

3. The type must be in `UPLOAD_ALLOWED_TYPES` (`415` otherwise). A multi-file upload is all-or-nothing.
4. The object key is generated (`uploads/<uuid>.<ext>`); the original name is only stored, sanitized, for display.
5. Downloads send `nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, and `Content-Disposition: attachment` for everything except images.

Access: the owner, anyone with `files:manage`, or anyone for public files (avatars). Others get `404`, so the existence of a private file is not revealed.

**Lifecycle.** An upload starts _pending_. The feature that uses it attaches it; pending uploads older than `FILE_ORPHAN_TTL` are deleted by the `files.cleanup` job. This lets a form upload a file first and reference it on save.

```ts
import { attachFile, detachFile, discardFile, storeFile, avatarRules } from '../files/index.js';

// Client uploads with POST /files, then submits { attachmentId } with the form:
await withTransaction(async (tx) => {
  await attachFile(body.attachmentId, auth.userId, tx); // only the uploader's own file; 400 otherwise
  await tx.invoice.update({ where: { id }, data: { attachmentId: body.attachmentId } });
});

// Server-side storage with custom rules (e.g. images only, 1 MB):
const file = await storeFile(upload, {
  ownerId: auth.userId,
  rules: { allowedTypes: ['image/png', 'image/jpeg'], maxFileSize: 1024 * 1024 },
  attached: true,
});

await detachFile(oldId); // no longer used → removed by the cleanup job
await discardFile(id); // hide now, delete bytes now (retried by the job on failure)
```

Replacing content (`PUT /files/:id/content`) keeps the id, so references stay valid. Deleting hides the row immediately; if the storage call fails, the row stays marked and the cleanup job retries.

## Email

`src/infrastructure/mail/` — `MAIL_DRIVER=log | smtp | mailpit`.

| Driver    | Behavior                                                                                                                                                                         |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `log`     | Never sends. Development logs the full message so links can be followed; **production logs recipient + subject only**.                                                           |
| `smtp`    | Any SMTP provider (nodemailer, loaded only when used). STARTTLS required unless `SMTP_SECURE=true`.                                                                              |
| `mailpit` | Local catcher on `127.0.0.1:1025` (UI on `:8025`). Refused in production. Optional: `docker compose up -d mailpit` (Mailpit only, see `docker-compose.yml`) or a native install. |

```ts
import { queueMail } from '../../infrastructure/mail/mail.service.js';
import { notificationEmail, renderEmail } from '../../infrastructure/mail/templates.js';

await queueMail(
  notificationEmail(user, 'Invoice #42 approved', 'It is ready to pay.', '/invoices/42'),
);

// A new template: same layout, branding and footer, HTML-escaped automatically.
export const invoiceOverdueEmail = (to: Recipient, number: string) =>
  renderEmail(to, {
    subject: `Invoice ${number} is overdue`,
    lines: [`Invoice ${number} is past its due date.`],
    action: { label: 'View invoice', url: frontendLink(`/invoices/${number}`) },
  });
```

Built-in templates: welcome (optionally with a set-password link for invited users), email verification, password reset, password changed, account activated, account deactivated, sign-up attempt for an existing account, generic notification. Branding comes from `APP_NAME`, `FRONTEND_URL`, `MAIL_BRAND_COLOR`, `MAIL_LOGO_URL`, `MAIL_SUPPORT_EMAIL`.

`queueMail` delivers in the background with retries. Messages that carry a single-use link are marked `sensitive` and always run in-process, so the raw token is never written to the job table, even with `JOBS_DRIVER=pgboss`. Use `sendMail` only in scripts that must wait for delivery.

## Notifications

`src/modules/notifications/notifications.service.ts`

```ts
import { notify } from '../notifications/index.js';

await notify(userId, {
  type: 'invoice.approved', // application-defined
  title: 'Invoice #42 approved',
  body: 'It is ready to pay.',
  data: { invoiceId }, // small JSON for the frontend; never secrets
  email: { link: `/invoices/${invoiceId}` }, // optional email copy
});
```

Endpoints (signed-in user only, recipient-scoped): list with `unread`/`type`/date filters, unread count, mark one read, mark all read. Someone else's notification id answers `404`.

## Activity and audit logs

```ts
await recordAudit(
  {
    action: 'invoice.approved', // dotted verb
    actorId: auth.userId,
    entityType: 'invoice',
    entityId: id,
    metadata: { total }, // sensitive-looking keys are redacted automatically
    context: requestContext(req), // IP, user agent, request id
  },
  tx,
); // pass a transaction client to make the record atomic with the change
```

- Outside a transaction, failures are logged and swallowed, so auditing never breaks the operation. Inside one (`tx` passed), a failure rolls the whole change back: the change and its record exist together or not at all.
- `metadata` is sanitized at any depth: keys matching password, token, secret, authorization, cookie, api key, signature or credential become `[REDACTED]`.
- Read access: `GET /api/v1/audit-logs` with `audit:read` (admin by default). Filters: `actorId`, `action` (exact, or a prefix ending in `.` such as `user.`), `entityType`, `entityId`, `q`, date range.

Recorded today: `auth.*`, `user.created`, `user.updated`, `user.activated`, `user.deactivated`, `user.roles_changed` (from/to role names), `user.password_reset_sent`, `user.profile_updated`, `role.created`, `role.updated`, `role.permissions_changed`, `role.deleted`, `user.avatar_updated`, `user.avatar_removed`, `file.uploaded`, `file.replaced`, `file.deleted`, and from the sample module `category.created`, `category.updated`, `category.deleted`.

## Background jobs

`src/infrastructure/jobs/jobs.ts` — `JOBS_DRIVER=inline | pgboss`.

| Driver   | Behavior                                                                                                                                       |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `inline` | Runs in the process right after the request; retries with exponential backoff. Jobs still running at shutdown get 5 s, then are lost.          |
| `pgboss` | Durable queue in PostgreSQL on `DIRECT_URL` (pg-boss creates its own `pgboss` schema on first start). Survives restarts; failed jobs are kept. |

```ts
export const invoicePdfJob = defineJob<{ invoiceId: string }>('invoices.pdf', async ({ invoiceId }) => {
  …
}, { retryLimit: 5 }); // defaults: JOBS_RETRY_LIMIT, JOBS_RETRY_DELAY (doubles each attempt)

await invoicePdfJob.dispatch({ invoiceId });

defineSchedule('invoices.reminders', { cron: '0 8 * * *', intervalMs: 24 * 3_600_000 }, sendReminders);
```

- Define jobs at module load (side-effect import), so workers exist before `startJobs()` runs in `server.ts`.
- Failures log the job name, id and attempt — never the payload.
- Built-in schedules (both idempotent, safe on several instances): `auth.token-cleanup` (hourly; tokens expired, revoked or used more than `AUTH_TOKEN_RETENTION` ago) and `files.cleanup` (hourly; orphaned uploads and pending deletions).
- `JOBS_SCHEDULER_ENABLED=false` turns schedules off for an instance (e.g. run them on one worker only).

## Rate-limit store for multiple instances

Rate limits are configurable (`RATE_LIMIT_WINDOW`, `RATE_LIMIT_MAX`, `AUTH_RATE_LIMIT_MAX`). Counters live **in memory per instance**, which is correct for one instance. With several instances each keeps its own counters, so a client can get up to N × the limit.

To share counters, replace the body of `createRateLimitStore(name)` in `src/infrastructure/rate-limit/store.ts`. Every limiter (`global`, `auth-login`, `auth-register`, …) calls it with its own name, so one change covers all of them:

```ts
// PostgreSQL (no extra infrastructure): npm install @acpr/rate-limit-postgresql
import { PostgresStore } from '@acpr/rate-limit-postgresql';
export function createRateLimitStore(name: string): Store | undefined {
  return new PostgresStore({ connectionString: config.database.url }, `rl_${name}`);
}

// Redis: npm install rate-limit-redis redis
import { RedisStore } from 'rate-limit-redis';
export function createRateLimitStore(name: string): Store | undefined {
  return new RedisStore({
    prefix: `rl:${name}:`,
    sendCommand: (...args) => redis.sendCommand(args),
  });
}
```

Check the package's README and maintenance status before adopting it; neither is installed by default.
