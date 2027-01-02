# Kyros — web & API

Football club and academy platform for India. This repository holds the **REST API v1** (consumed by the [`kyros-app`](https://github.com/aadhi97x/kyros-app) mobile client) and the **web dashboards** for club owners, venue owners and platform admins.

Currency is INR throughout, stored as integer **paise** — never floats.

---

## Quick start

```bash
npm install
```

```bash
cp .env.example .env
```

Generate a JWT secret and paste it into `.env`:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"
```

You need Node.js 22.12 or newer and PostgreSQL 17, the version production will use. As the PostgreSQL superuser, create the role and databases that `.env.example` expects:

```bash
psql -h localhost -U postgres -c "CREATE ROLE kyros LOGIN CREATEDB PASSWORD 'kyros'" -c "CREATE DATABASE kyros OWNER kyros" -c "CREATE DATABASE kyros_test OWNER kyros"
```

Create the tables, load the demo data and start the server:

```bash
npm run db:deploy
```

```bash
npm run db:seed
```

```bash
npm run dev
```

The dashboard is at `http://localhost:3000/dashboard` (sign in as a club owner or the platform admin), the API at `/api/v1`.

Seeded accounts all share the password `kyros-dev-2026` — the seed output lists them.

Check your setup with `npm run verify`. Its integration tests wipe and use `kyros_test`, never the database in `DATABASE_URL`.

---

## Architecture

Two rules shape the layout, both taken from the specification:

> "Keep the club-config engine and the booking-lock logic isolated and well-tested."

> "The member-facing flow must branch on the club's `config` at runtime — never hardcode a single enrollment path."

So `src/domain/**` is **pure**: no Prisma, no Next.js, no I/O. Every business rule lives there and is unit-tested without a database. `src/app/api/**` and the `*/service.ts` files are the only places that touch Postgres.

```
src/
  domain/                  ← pure business logic, no I/O
    config/                ← THE club config engine (spec 3.2)
      schema.ts              versioned Zod schema, every toggle + default
      engine.ts              parse, migrate, normalise, patch, project
    enrollment/
      state-machine.ts     ← config-driven evaluator (spec 2.7)
      service.ts             database side of the same
    membership/
      policy.ts            ← pause / cancel / tier-change verdicts (spec 2.9)
      service.ts             applies those verdicts
    money/
      pricing.ts             price breakdowns, instalments, proration
      payments.ts            idempotent intake, wallet ledger
    consent/               ← DPDP (spec 2.3)
      scopes.ts              per-purpose definitions + notice text
      verification.ts        pluggable parent verifier (DigiLocker | mock | offline)
      verification-store.ts  request lifecycle: issue, prove, burn
      service.ts             grant / check / withdraw
    attendance/service.ts    offline sync, absentee list, geofenced check-in
    catalog/search.ts        discovery filters (spec 2.4)
    player/age.ts            is_minor derivation — the only place that decides it
  lib/
    api/                     handler wrapper, error vocabulary, envelopes
    auth/                    JWT, OTP, passwords, session, RBAC
    audit.ts                 append-only audit log with redaction
    db.ts, env.ts
  app/
    api/v1/**                REST route handlers
    dashboard/               owner dashboard
prisma/
  schema.prisma              every entity from spec section 6
  seed.ts                    two clubs with opposite configurations
tests/                       148 tests over the pure domain modules
```

### The config engine

Every club stores a `config` JSON object. `parseClubConfig()` is the **only** way to read it — nothing else may cast `club.config`, because a config written by an older build must still produce correct behaviour today. It:

- migrates old versions forward (`CLUB_CONFIG_VERSION`, with a registered migration per step),
- validates cross-field combinations (a required demo at a club with demos off is rejected — members would have no way to join),
- **normalises** contradictions that have an obvious resolution (chat off ⇒ batch chat off), so every consumer sees one canonical truth,
- projects a **member-facing subset**, so absentee thresholds and geofence settings never leak to members.

### The enrollment state machine

Not a transition table — a deterministic **evaluator**. Given the full observable state of one enrollment attempt it returns the single step the member is on. That makes it idempotent across refreshes, exhaustively testable with no history to set up, and safe when a club changes its config mid-enrollment.

The mobile app renders whatever `step` comes back and must not infer the next screen. `assertActionAllowed()` re-evaluates server-side on every mutation, so a client that skips a gate is rejected.

Gate order encodes the product's priorities: **consent → demo → placement → capacity → trial → money → approval.**

---

## The API contract

`src/contract/index.ts` describes every response the mobile app reads. The app keeps a copy and takes its types from it, and `tests/integration/contract.test.ts` calls each endpoint and compares the real response. When you change a response:

1. Change the contract here, and make `npm run test:integration` pass.
2. In kyros-app, run `npm run contract:sync` and fix what `npm run typecheck` reports.

---

## Things worth knowing before you change them

**Money is integer paise.** `assertPlanBalances()` will throw if an instalment schedule does not sum exactly to its total. Rounding remainders go to the last instalment.

**`Batch.activeCount` counts *claimed* places, not active members.** It is incremented by an atomic conditional `UPDATE … WHERE activeCount < capacity` at enrollment creation and released by `releaseBatchPlace()` on cancellation, rejection or failed payment. A SELECT-then-check inside a transaction is *not* sufficient at READ COMMITTED — two concurrent checkouts would both read 19/20 and both proceed.

**Payments are idempotent twice over:** a unique `idempotencyKey` on create, and a unique `gatewayPaymentId` on settle. Gateways retry webhooks; the second delivery must be a no-op. Until the Razorpay webhook arrives in milestone 8, nothing can settle a payment: the client-facing settle route refuses everyone.

**Attendance sync is replay-safe.** The device generates a `clientMutationId` per mark; the response's `acknowledgedMutationIds` tells it exactly which queue items to drop — including rejected ones, so a permanently-invalid mark cannot block the queue forever. Conflicts resolve by *device* time, not arrival time.

**`is_minor` is derived, never accepted from a client.** `src/domain/player/age.ts` is the only place that decides it.

**Consent records are immutable except for withdrawal.** Changing scope creates a new record so the history stays intact. Withdrawing a required purpose cancels the memberships that depend on it — that is the "honoured downstream" requirement, not an accident.

**A verification is proved, then burned.** `ConsentVerificationRequest` rows exist so the `requestId` quoted when consent is granted can be shown to correspond to a verification this server actually started, for this account and this child. `consumeCompleted()` accepts it once and only within 60 minutes of completion — one identity check cannot back two consent records, and a stale check cannot authorise today's consent. The DigiLocker token exchange happens in the server-side callback route, never in the app, because the client secret must not reach a bundle.

---

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Development server |
| `npm run verify` | Typecheck, lint and test — run before pushing |
| `npm test` | Unit tests over the domain modules, no database needed |
| `npm run test:integration` | API tests against a real `kyros_test` database |
| `npm run db:deploy` | Apply the existing migrations |
| `npm run db:migrate` | Create a migration after changing `schema.prisma`, and apply it |
| `npm run db:seed` | Load demo data (destructive) |
| `npm run db:studio` | Prisma Studio |

---

## Hosted demo copy

The demo copy runs on Vercel with a Supabase database, both in Mumbai. `vercel.json` sets the region; the rest is environment:

| Variable | Value |
|---|---|
| `APP_ENV` | `staging` |
| `APP_URL` | the public address |
| `DATABASE_URL` | Supabase transaction pooler (port 6543) with `?schema=kyros&pgbouncer=true&connection_limit=5` |
| `DIRECT_DATABASE_URL` | Supabase session pooler (port 5432) with `?schema=kyros` |
| `JWT_SECRET` | its own random value |
| `OTP_DEV_MODE` | `false` |
| `CONSENT_VERIFIER` | `digilocker` |

The tables live in a schema called `kyros`, not `public`, because Supabase serves `public` over its own web API.

To send real codes, set `SMS_PROVIDER=msg91`, `SMS_API_KEY` and `SMS_TEMPLATE_ID` (see `.env.example`).

Without SMS, Razorpay and DigiLocker keys, the copy refuses new sign-ups, payments and parent verification. The seeded accounts sign in with a password.

Migrations are not part of the build. With both database URLs set in the shell, run `npm run db:deploy`, and for a fresh set of demo data `npm run db:seed` with `SEED_PASSWORD` set. Seeding deletes everything first.

## Security & privacy

- `.env` is git-ignored; `.env.example` documents every variable. Rotate anything that has ever been committed.
- `env()` **refuses to boot production** with `OTP_DEV_MODE=true` or `CONSENT_VERIFIER=mock`, because either would ship a consent mechanism that verifies nothing.
- RBAC is enforced server-side in `src/lib/auth/rbac.ts`. Club staff can only read players who actually have a relationship with their club.
- The deployment decides how a parent is verified. A client cannot choose, each check backs one consent record, and a DigiLocker account must belong to an adult.
- Sign-up details are stored with the code that was sent, and apply only once that code is entered.
- The dashboard uses an HTTP-only session cookie. Owners see their own clubs only.
- The audit log redacts passwords, OTPs, tokens, identity numbers and medical notes before writing.
- Parent identity verification stores an **opaque hash**, never document contents.
- No profiling or behavioural tracking of minors — `privacy.childProfilingEnabled` is a `z.literal(false)` and cannot be configured otherwise.

---

## Build status against the specification

**Build 1 — complete:** accounts and player profiles, DPDP consent, club setup and the config engine, catalog and filters, the demo → batch → enroll flow, packages and the dual fee model, part payments, coach-tap attendance with offline sync, membership lifecycle (pause / upgrade / cancel / waitlist), absentee follow-up, batch chat.

**Build 2 — modelled, not yet wired:** the venue marketplace, booking soft-locks, syllabus tracking, performance reports, owner analytics. Every entity exists in `schema.prisma` so nothing blocks the work.

**Open decisions** still needing answers are listed in [`DECISIONS.md`](./DECISIONS.md).
