## What and why

<!-- One or two sentences. Link the issue. -->

## How to check it

<!-- Steps for the reviewer, or a screenshot for visible changes. -->

## Checklist

- [ ] `npm run verify` passes
- [ ] New or changed endpoints declare `auth` and `permissions`, and have tests
- [ ] API changed: `openapi/openapi.json` is exported
- [ ] Schema changed: the migration is included and works with the code that is live now
- [ ] New variables are in `.env.example` and `ENV_SETUP.md`
- [ ] No secrets, `.env` files or customer data in the diff
- [ ] Documentation updated where behavior changed
