# Git workflow

Short-lived branches, small pull requests, `main` always deployable.

## A change from start to finish

```bash
git switch main && git pull
git switch -c feat/order-export        # 1. branch
# … work, commit in small steps …
npm run verify                         # 2. check
git push -u origin feat/order-export   # 3. push and open a pull request
```

4. CI must be green and one person approves.
5. **Squash and merge.** The pull-request title becomes the commit on `main`.
6. Delete the branch.

## Names

| Branch          | For                                  |
| --------------- | ------------------------------------ |
| `feat/<topic>`  | a feature                            |
| `fix/<topic>`   | a bug fix                            |
| `chore/<topic>` | dependencies, tooling, documentation |

Commits and pull-request titles follow [Conventional Commits](https://www.conventionalcommits.org): `type(scope): what changes`, in the imperative.

```
feat(orders): export orders as CSV
fix(auth): keep the session when the database is briefly unavailable
docs: explain how to rotate the JWT secret
```

Types: `feat`, `fix`, `refactor`, `perf`, `test`, `docs`, `chore`, `ci`. A breaking API change gets `!`: `feat(orders)!: rename total to amount`.

## Before you push

- [ ] `npm run verify` passes
- [ ] Endpoint or schema changed → `npm run openapi:export`, and the file is committed
- [ ] `schema.prisma` changed → the migration is committed and you have read its SQL
- [ ] New variable → `.env.example` and `ENV_SETUP.md`
- [ ] `git diff --staged` shows no secrets, no `.env`, no unrelated changes

## Rules

- Never commit `.env` files, keys, dumps or real customer data. `.gitignore` covers the usual names; check anyway.
- Never change a migration that has run anywhere. Add a new one.
- Never force-push `main`.
- Commit `package-lock.json` together with `package.json`.
- A secret reached Git? Deleting the file isn't enough. **Replace the secret first**, then see [SECURITY.md](SECURITY.md#if-a-secret-leaks).

## Two repositories

Backend and frontend are versioned separately. For a change that needs both:

1. Merge and deploy the **backend** first, in a way the old frontend still works with (add fields, don't rename them).
2. In the frontend, run `openapi:sync` and merge the change.
3. Remove old fields in a later backend release.

## GitHub settings

**Settings → Rules → Rulesets** for `main`: require a pull request with one approval, require the status checks `verify` and `secrets`, block force pushes and deletion. Add `integration` as a required check once it has passed for the first time.

**Settings → Code security:** turn on Dependabot alerts and, if your plan includes them, secret scanning and push protection.

**Settings → General:** for the starter itself, tick **Template repository**. In projects made from it, leave it off.

## Getting starter updates into an existing project

A repository created from a template has no link to it. To take over a later fix, add the starter as a second remote and pick the commit:

```bash
git remote add starter https://github.com/projectinshahi/project-base-structure-backend.git
git fetch starter
git cherry-pick <commit>
```
