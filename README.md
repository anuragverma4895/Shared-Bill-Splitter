# Shared Bill Splitter

Shared Bill Splitter is a small household expense tracker. Create a home, add its members, record a bill, and the app divides the amount equally among the members who are in that home at the time the bill is created. Each member's share can then be marked as paid, and the dashboard shows what remains outstanding.

The app records expenses and payment status. It does **not** move money, send invitations, or require user accounts.

## What you can do

- Create more than one home in the same browser and switch between recently used homes.
- Add members to a home.
- Record a bill in whole cents and split it equally among the home's current members.
- See bills, individual shares, payment status, member balances, and total outstanding.
- Mark a share as paid. Requests use an idempotency key so retrying the same request cannot record the same payment twice.
- Continue using a home after a reload in the same browser; the data is stored in the API's D1 database, while the browser remembers the selected home ID.

### How splitting works

Amounts are stored as integer cents to avoid floating-point rounding. Any remainder cents go one by one to the first members in the order they were added. For example, `$10.00` split among three members becomes `$3.34`, `$3.33`, and `$3.33`. If there are fewer cents than members, some shares are `$0.00`; those shares have no amount due.

A bill's shares are fixed when the bill is created. Adding a member later affects future bills, not existing ones. “Mark paid” only changes the app's record; it does not verify or process a real-world payment.

## Screens and flow

1. **Create a home** by entering a name such as `Apartment 4B`.
2. **Add members** from the Members or Overview screen.
3. **Create a bill** with a description and a positive amount in USD. The app creates one share for each current member.
4. **Review bills and balances** in Overview or Bills & expenses. Unpaid shares contribute to each member's outstanding balance.
5. **Mark a share paid** after settling it outside the app. Refresh or reopen the home to load the saved status.

The browser stores up to eight recent home IDs in local storage and a pending payment retry key in session storage. Recent homes are browser-specific; there is no account-based sync or invitation flow.

## Technology and structure

- **Web app:** React 19, TypeScript, Vite, and TanStack Router (`web/`)
- **API:** Hono and TypeScript, running on Cloudflare Workers (`api/src/`)
- **Database:** Cloudflare D1, a SQLite database, with SQL migrations (`api/migrations/`)
- **Checks:** Biome, TypeScript, and Vitest with the Cloudflare Workers test runtime

```text
api/
  migrations/0001_init.sql  D1 tables, constraints, and indexes
  src/index.ts             API routes, validation, and database operations
  src/split.ts             Integer-cent split algorithm
  test/                    API behavior and edge-case tests
  wrangler.jsonc           Worker and D1 binding configuration
web/
  src/api.ts                Typed API client, validation, and request timeouts
  src/main.tsx              React application entry point
  src/routes/index.tsx      Home, member, bill, and balance dashboard
  src/routes/__root.tsx     Application error boundary
  src/styles/global.css     Responsive interface styles
  vite.config.ts            Development server and local API proxy
```

### Request flow

```text
Browser (Vite on :5173)
    │ /api requests are proxied during development
    ▼
Hono API (Wrangler on :8787)
    │ prepared SQL statements and D1 batch operations
    ▼
Cloudflare D1 (local database in development)
```

The API creates homes and members, reads home details and bills, creates a bill and all of its shares in a D1 batch, marks shares paid with a conditional update, and calculates unpaid balances from the stored shares. The web client validates API responses at runtime, times out slow requests, and keeps a payment's idempotency key for safe retries.

## Run locally

Install Node.js and pnpm, then from the repository root:

```bash
pnpm install
pnpm dev
```

The first API startup applies the SQL migrations to Wrangler's **local** D1 database. The web app is at [http://localhost:5173](http://localhost:5173), and the API is at [http://localhost:8787](http://localhost:8787). The API health endpoint is `GET /api/health`.

Local D1 data is managed by Wrangler under `.wrangler/` and is excluded from Git. The browser remembers home IDs separately in local storage. Clearing browser storage removes the recent-home list but does not delete database records.

## Commands

Run these from the repository root:

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Apply local D1 migrations and start the API and web development servers |
| `pnpm build` | Build the web app for production |
| `pnpm typecheck` | Run TypeScript checks for the API and web app |
| `pnpm check` | Run Biome formatting and lint checks |
| `pnpm check:fix` | Apply Biome's safe formatting and lint fixes |
| `pnpm test` | Run the API test suite in the Cloudflare Workers runtime |
| `pnpm --filter bill-splitter-api deploy` | Deploy the API Worker with Wrangler after configuring a real D1 database |

`pnpm build` builds the web app only; it does not deploy either part of the application.

## API reference

All routes are prefixed with `/api`. Request bodies are JSON. Validation and not-found errors use `{ "error": "message" }`.

| Method and path | Request | Success response | Notes |
| --- | --- | --- | --- |
| `GET /api/health` | — | `{ "status": "ok" }` | Health check |
| `POST /api/homes` | `{ "name": "Apartment 4B" }` | `{ "id", "name" }` (`201`) | Names must be non-empty and at most 160 characters |
| `POST /api/homes/:homeId/members` | `{ "name": "Asha" }` | `{ "id", "homeId", "name" }` (`201`) | Returns `404` if the home does not exist |
| `GET /api/homes/:homeId` | — | `{ "id", "name", "members": [...] }` | Members are returned in insertion order |
| `POST /api/homes/:homeId/bills` | `{ "title": "Electricity", "totalCents": 10000 }` | Bill and `shares` (`201`) | Requires members and a positive safe integer amount; invalid bills return `422` |
| `GET /api/homes/:homeId/bills` | — | `{ "bills": [...] }` | Bills are newest first; each includes its shares |
| `GET /api/homes/:homeId/balances` | — | `{ "balances": [{ "memberId", "name", "outstandingCents" }] }` | Includes members with zero outstanding balance |
| `POST /api/bills/:billId/shares/:shareId/pay` | `Idempotency-Key: <key>` header | Paid share (`200`) | Reusing the same key returns the original result; a different key for an already-paid share returns `409`; missing or oversized keys return `400` |

Missing homes, bills, or shares return `404`. The payment endpoint records a timestamp and idempotency key; it does not contact a payment provider.

## Data model

- **homes** have a generated ID, a name, and a creation timestamp.
- **members** belong to a home and retain their insertion order for split allocation.
- **bills** belong to a home and store a positive total in cents.
- **shares** connect a bill and member, store that member's cents, and optionally store payment time and idempotency key.

The initial migration adds foreign keys, non-empty text and positive amount checks, one-share-per-member-per-bill uniqueness, and a check that payment time and idempotency key are either both set or both empty. Creating a bill inserts its bill row and all share rows in one D1 batch.

## Cloudflare deployment notes

The checked-in Wrangler config is set up for local development and currently uses `database_id: "local-only"`. To deploy the API, create a D1 database in your Cloudflare account, replace that value in `api/wrangler.jsonc` with its real database ID, and apply the migrations remotely before deploying:

```bash
pnpm --filter bill-splitter-api exec wrangler d1 create bill-splitter
pnpm --filter bill-splitter-api exec wrangler d1 migrations apply DB --remote
pnpm --filter bill-splitter-api deploy
```

Use the database ID returned by the first command in `api/wrangler.jsonc` before running the migration and deploy commands. The web Vite proxy is for local development only. A production web host must route `/api` to the Worker on the same origin, or the app/API need additional production API URL and CORS configuration. No production frontend hosting configuration is included.

## Current scope and security

- There are no user accounts, authentication, roles, or per-member access controls. Anyone who knows a home ID can read and change that home through the API. Treat the ID as sensitive and do not use this version for confidential financial or personal data.
- The app has no invitation or notification system. To open a home in another browser, the home ID would need to be shared manually; recent-home lists are not synced.
- Payments are marked manually and are not processed or verified by a financial provider.
- Bills and members cannot currently be edited or deleted through the interface or API.
- The interface currently formats amounts as USD; there is no currency selection or conversion.
- The Wrangler config needs a real D1 database ID before Cloudflare deployment. The repository does not include production hosting or domain configuration.

## License

No license file is currently included. Unless the repository owner adds one, normal copyright restrictions apply.
