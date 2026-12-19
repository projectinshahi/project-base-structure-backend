# New module guide

How to add a feature to the API, using the Category sample as the template. The example builds a `brands` module. Allow about 30 minutes for the first one.

The result: list with search, filters, sorting and pages; create, read, update, delete; validation; permissions; audit log; tests; API documentation.

## Fast path: copy Category

```bash
cp -R src/modules/categories src/modules/brands
for f in src/modules/brands/category.*; do mv "$f" "${f/category./brand.}"; done
perl -pi -e 's/categories/brands/g; s/Categories/Brands/g; s/CATEGORIES/BRANDS/g; s/category/brand/g; s/Category/Brand/g; s/CATEGORY/BRAND/g' src/modules/brands/*
```

(On Windows use Git Bash.) Run `npm run format` afterwards, because the new names change the line lengths. Then go through the steps below and adapt each file. Delete the "SAMPLE MODULE" comment in `index.ts` and the word `(sample)` in `TAGS`.

## 1. Table

In `prisma/schema.prisma`:

```prisma
model Brand {
  id          String   @id @default(uuid(7)) @db.Uuid
  name        String
  slug        String   @unique
  description String?
  isActive    Boolean  @default(true) @map("is_active")
  createdById String?  @map("created_by_id") @db.Uuid
  updatedById String?  @map("updated_by_id") @db.Uuid
  createdAt   DateTime @default(now()) @map("created_at")
  updatedAt   DateTime @updatedAt @map("updated_at")

  createdBy User? @relation("BrandCreatedBy", fields: [createdById], references: [id], onDelete: SetNull)
  updatedBy User? @relation("BrandUpdatedBy", fields: [updatedById], references: [id], onDelete: SetNull)

  @@index([isActive, createdAt])
  @@index([name])
  @@index([createdById])
  @@index([updatedById])
  @@map("brands")
}
```

Add the other side of the relations to `model User`:

```prisma
  brandsCreated Brand[] @relation("BrandCreatedBy")
  brandsUpdated Brand[] @relation("BrandUpdatedBy")
```

Rules: snake_case table and column names through `@map`; an index on every foreign key and on columns you filter or sort by. More in [docs/DATABASE.md](docs/DATABASE.md#conventions).

```bash
npm run db:generate                          # updates the typed client; no database needed
npm run db:migrate:dev -- --name add_brands  # writes and applies the migration; needs your dev database
```

Open the new file in `prisma/migrations/` and read the SQL before you commit it.

## 2. Permissions: `brand.permissions.ts`

```ts
export const BRAND_PERMISSIONS = definePermissions('brands', {
  read: { description: 'View brands', defaultRoles: ['user'] },
  create: { description: 'Create brands' },
  update: { description: 'Edit brands' },
  delete: { description: 'Delete brands' },
});
```

`admin` gets every permission automatically. `defaultRoles: ['user']` also gives it to ordinary users.

## 3. Schemas: `brand.schemas.ts`

- Requests: `z.strictObject`, so unknown fields are refused. Trim strings and limit their length.
- List: `listQuery({ sortable, defaultSort, filters })`. Only fields in `sortable` can be sorted by.
- Response: a normal `z.object` with `.meta({ id: 'Brand' })`. The id becomes the type name in the frontend.

## 4. Repository and service

- `brand.repository.ts` contains only Prisma calls. `select` lists the columns that may leave the API.
- `brand.service.ts` contains the rules. Throw `AppError.notFound('Brand')`, `AppError.conflict(message, [{ field, message }])` and so on; the field name lets the frontend show the message at the right input.
- Record changes with `recordAudit`. When several writes belong together, use `withTransaction` and pass `tx` to both the repository and `recordAudit`.

## 5. Routes: `brand.routes.ts`

Every endpoint is one `route()` call: method, path, summary, `auth`, `permissions`, `request`, `responses`, `errors`, `handle`. Keep `handle` to a few lines. All options: [docs/SERVICES.md](docs/SERVICES.md#declaring-endpoints-route).

To add **one endpoint** to an existing module, add a schema, a service function and a `route()` call:

```ts
route(brandsRouter, {
  method: 'post',
  path: '/:id/archive',
  summary: 'Archive a brand',
  tags: TAGS,
  auth: 'bearer',
  permissions: [P.update],
  request: { params: idParams },
  responses: one,
  errors: [404],
  handle: async ({ params }, req, res) => {
    const { userId } = requireAuth(req);
    sendOk(res, await brands.archiveBrand(params.id, userId, requestContext(req)));
  },
});
```

## 6. Register it

In `src/modules/registry.ts`:

```ts
import { brandsModule } from './brands/index.js';
// …
export const modules: readonly AppModule[] = [
  // …
  brandsModule,
];
```

The module is now available at `/api/v1/brands`.

`brand.seed.ts` still holds the sample categories ("Electronics", …). Replace them with your own examples, or delete the file and its line in `index.ts`.

```bash
npm run db:seed          # stores the new permissions; needs your dev database
npm run openapi:export   # updates openapi/openapi.json; commit it
```

## 7. Tests

- `brand.http.test.ts` (copied): sends real HTTP requests to the app with the repository mocked. Keep at least: not signed in → 401, missing permission → 403, invalid input → 400, duplicate → 409, success.
- `tests/integration/`: copy `categories.int.test.ts` for what only a database can prove, such as unique indexes, search and sorting.

```bash
npx vitest run --project unit src/modules/brands
npm run verify
```

## 8. Frontend

Commit and push the API first. Then, in the frontend repository:

```bash
npm run openapi:sync -- ../acme-api/openapi/openapi.json
```

and follow the frontend's `NEW_MODULE_GUIDE.md`.

## Definition of done

- [ ] The migration is reviewed and committed
- [ ] Every endpoint has a permission, or a comment explaining why not
- [ ] Every list field in `sortable` has an index, or the table stays small
- [ ] Changes are recorded in the audit log
- [ ] Tests cover 400, 401, 403, 404, 409 and success
- [ ] `openapi/openapi.json` is exported and `npm run verify` passes
- [ ] The frontend types are synced

## Using the shared services

| You need                                | Use                                                        |
| --------------------------------------- | ---------------------------------------------------------- |
| A file attached to a record             | [`attachFile`](docs/SERVICES.md#files-and-uploads)         |
| An email                                | [`queueMail`](docs/SERVICES.md#email) with a template      |
| A message in the app                    | [`notify`](docs/SERVICES.md#notifications)                 |
| Slow work after the response            | [`defineJob`](docs/SERVICES.md#background-jobs)            |
| Something every night                   | [`defineSchedule`](docs/SERVICES.md#background-jobs)       |
| An extra limit on an expensive endpoint | `createRateLimiter` from `src/core/middleware/security.ts` |
