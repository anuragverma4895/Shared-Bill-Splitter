# Shared Bill Splitter

A full-stack, strictly typed shared household bill splitter built with Hono on Cloudflare Workers, Cloudflare D1 (SQLite), and React with TanStack Router.

## Stack

- **API:** Hono on Cloudflare Workers (`api/`)
- **Database:** Cloudflare D1 (SQLite) with SQL migrations (`api/migrations/`)
- **Web:** React 19, Vite, TanStack Router, TypeScript (`web/`)
- **Testing & Quality:** Vitest (Cloudflare Workers runtime), TypeScript (`tsc --noEmit`), Biome (`pnpm check`)

## Getting started

```bash
pnpm install
pnpm dev
```

- Web app: http://localhost:5173
- API server: http://localhost:8787 (health check at `/api/health`)

`pnpm dev` applies D1 migrations to the local database before starting the API worker.

## Verification

```bash
pnpm check       # Biome format and lint checks
pnpm typecheck   # TypeScript checks across api and web
pnpm test        # Vitest suite inside the Workers runtime
pnpm build       # Production Vite bundle
```

## Architecture

```
api/
  migrations/0001_init.sql   # D1 schema, named constraints, and indexes
  src/split.ts               # Pure integer-cent bill splitting logic
  src/index.ts               # Hono routes, input validation, and D1 queries
  test/                      # Assessment tests + edge-case tests
web/
  src/api.ts                 # Typed API client, timeouts, runtime response validation
  src/routes/__root.tsx      # Root route with React ErrorBoundary
  src/routes/index.tsx       # Home, member, bill, payment, and balance dashboard
  src/styles/global.css      # Responsive dashboard styles
```

### API routes

| Method | Path                                     | Description                                                               |
| ------ | ---------------------------------------- | ------------------------------------------------------------------------- |
| GET    | `/api/health`                            | Service health check                                                      |
| POST   | `/api/homes`                             | Create a home (`201`)                                                     |
| POST   | `/api/homes/:homeId/members`             | Add a member to a home (`201`, `404` if missing)                          |
| POST   | `/api/homes/:homeId/bills`               | Split a bill across current home members (`201`, `404`/`422`)             |
| POST   | `/api/bills/:billId/shares/:shareId/pay` | Idempotent share payment via `Idempotency-Key` (`200`, `400`/`404`/`409`) |
| GET    | `/api/homes/:homeId/balances`            | Outstanding unpaid balances in member insertion order (`200`, `404`)      |
| GET    | `/api/homes/:homeId`                     | Home details and ordered members for the UI                               |
| GET    | `/api/homes/:homeId/bills`               | Bills and shares for the UI                                               |

All error responses return `{ "error": "message" }`.

## Database constraints (`api/migrations/0001_init.sql`)

- `homes_name_nonempty`, `members_name_nonempty`, `bills_title_nonempty`: Prevent blank or whitespace-only names/titles from ever entering the database.
- `members_home_fk`, `bills_home_fk`, `shares_bill_fk`, `shares_member_fk`: Enforce referential integrity so orphan members, bills, or shares cannot exist.
- `bills_positive`: Rejects zero or negative bill totals at the storage layer.
- `shares_nonnegative`: Prevents negative share amounts while allowing `0`-cent shares if a small bill has more members than cents.
- `shares_unique_member`: Guarantees a member has at most one share per bill.
- `shares_payment_consistency`: Guarantees a share cannot have a `paid_at` timestamp without an `idempotency_key` (or vice versa).

## Decisions

1. **Integer cents and deterministic remainder allocation (`api/src/split.ts`).**
   All money is stored and computed as whole integer cents (`Math.floor(totalCents / memberCount)` plus `1` cent each for the first `totalCents % memberCount` members in `rowid` insertion order). Using integers avoids binary floating-point rounding drift and guarantees `sum(shares) === totalCents`.
   _Trade-off:_ All amounts use whole cents without sub-cent precision or multi-currency conversion.

2. **Atomic conditional `UPDATE` for concurrent and idempotent payments (`api/src/index.ts`).**
   `POST /api/bills/:billId/shares/:shareId/pay` executes a single `UPDATE shares SET paid_at = ?, idempotency_key = ? WHERE id = ? AND bill_id = ? AND paid_at IS NULL RETURNING ...`. Because SQLite serializes writes, only the first request updates the row; concurrent or subsequent requests read the persisted `idempotency_key` and either replay `200` with the stored `paidAt` (same key) or return `409` (different key).
   _Trade-off:_ Idempotency keys are scoped per share on the `shares` row rather than in a separate idempotency ledger table, keeping the schema minimal for single-payment shares.

3. **Runtime response validation and timeout-guarded frontend (`web/src/api.ts`, `web/src/routes/index.tsx`).**
   The SPA validates JSON payloads at runtime with explicit type guards instead of unchecked casts, aborts stale or slow requests after 15 seconds, preserves the `Idempotency-Key` in `sessionStorage` when a payment fails so retries are safe, and keeps shares unpaid on error with a dedicated recovery state if initial loading fails.
   _Trade-off:_ Only two read-only endpoints (`GET /api/homes/:homeId` and `GET /api/homes/:homeId/bills`) were added beyond the core write routes, avoiding client-side state duplication or extra auth complexity.
