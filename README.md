# Gym backend (NestJS API)

Requirements: Node 22, pnpm 11, PostgreSQL 14+.

```bash
pnpm install
cp .env.example .env        # set DATABASE_URL (and WEB_ORIGIN = the frontend URL, used in invite links)
createdb gym_rw
pnpm prisma:migrate         # apply migrations
pnpm seed                   # demo gym + platform admin
pnpm start:dev              # http://localhost:4000/api (restarts on changes)
```

Demo accounts after seeding: `owner@demo.rw` / `demo12345`, `reception@demo.rw` / `demo12345`,
`admin@gym.rw` / `admin12345` (platform admin; override with `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD`).

Production: `pnpm build && pnpm prisma:deploy && pnpm start:prod`. Set `COOKIE_SECURE=true` behind HTTPS. Servers (Docker + Caddy, CI deploys): see [deploy/README.md](deploy/README.md).
Schedule `scripts/backup.sh` (pg_dump) nightly.

## Layout

`src/<module>/` per domain: `auth`, `staff`, `tenant`, `plans`, `members`, `subscriptions`,
`payments`, `dashboard`, `admin`, `audit`, `files`, `public` (website: gym directory, gym pages,
contact form — unauthenticated, only exposes gyms that opted in). `src/shared/` = rules shared with the frontend
(see `../docs/README.md`).

## How the important rules are enforced

- **Tenant isolation** — `src/prisma/tenant-extension.ts` injects the session's `tenantId` into every
  query on gym-owned tables and throws when no gym is set. The gym always comes from the
  server-side session, never from the request.
- **Authorization** — `src/common/auth.guard.ts` resolves session → gym → permissions. Every route
  requires a gym unless marked otherwise, and declares its permissions with `@RequirePermissions`.
- **Membership status** is derived from subscription history on read, so it never goes stale.
- **Payments are tracked separately from membership status**; balances = total due − net paid.
- **Audit log** for member, membership, price, payment, staff, settings and export actions.
- Sessions are opaque tokens stored hashed (httpOnly SameSite=Lax cookie, revocable); bcrypt
  passwords; rate limits of 300/min per IP and 10/min on login/registration/invitations; mutations
  require an `X-Requested-With` header (CSRF).

## Tests

```bash
pnpm test
```

Runs the API end to end against a separate database (`<your database>_test`, created and emptied
automatically; tests refuse any database whose name does not end in `_test`). No messages or emails
are sent. Run one file again without resetting: `pnpm test:only .test-dist/test/money.test.js`.
Add a test with every feature and every bug fix (see `test/harness.ts` for helpers).
