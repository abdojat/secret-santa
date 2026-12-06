# Secret Santa

A lightweight Secret Santa room app. Create a room, invite people with a six-character code or link, and privately reveal one recipient to each person after the host starts the draw.

## Requirements

- Node.js 22.x
- npm
- MongoDB 6.0 or newer, configured as a replica set for local development, or a MongoDB Atlas cluster

The application uses MongoDB transactions to make room creation, participant changes, and draws consistent. Transactions require a replica set; a standalone local `mongod` is not sufficient. For a single-node local replica set, start MongoDB with `mongod --replSet rs0 --dbpath <database-directory>` and initialize it once with `mongosh --eval "rs.initiate()"`. The example connection string explicitly selects that replica set. Startup verifies transaction-capable topology and exits with an actionable error if MongoDB is running standalone.

## Configure environment

Copy the backend example to the repository root `.env` and the frontend example to `frontend/.env`:

```sh
cp .env.example .env
cp frontend/.env.example frontend/.env
```

PowerShell equivalent:

```powershell
Copy-Item .env.example .env
Copy-Item frontend/.env.example frontend/.env
```

Set a unique, private `SESSION_SECRET` of at least 32 characters before starting the server. For example, generate one with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`. Never commit `.env` files or share secrets.

| Variable | Used by | Description |
| --- | --- | --- |
| `PORT` | Backend | Express server port. |
| `NODE_ENV` | Backend | `development`, `test`, or `production`. |
| `MONGODB_URI` | Backend | Local `mongodb://` or Atlas `mongodb+srv://` connection string. Atlas credentials belong only in the backend `.env`/deployment secret store; URL-encode special characters in credentials. |
| `SESSION_SECRET` | Backend | Private HMAC key used to store account session tokens as hashes. |
| `CLIENT_URL` | Backend | Allowed frontend origin for HTTP and Socket.IO requests. |
| `VITE_API_URL` | Frontend | Backend base URL compiled into the browser bundle. This is public configuration, so never put secrets in `VITE_*` variables. |

For Atlas, create a database user with only the permissions the app needs, allow the application host in the Atlas network access list, and set `MONGODB_URI` to the Atlas-provided SRV string. Keep the URI out of source control and frontend configuration.

## Run locally

```sh
npm install
npm run dev
```

Open the Vite URL printed in the terminal (normally `http://localhost:5173`). The backend listens on the configured `PORT` (3000 in the example). The Vite client reads `frontend/.env`; the backend loads `.env` from the repository root. The server validates its required environment variables and connects to MongoDB before accepting requests.

## Production

Build the React application and run the Express server:

```sh
npm run build
npm start
```

Set `NODE_ENV=production` and provide `PORT`, `MONGODB_URI`, `SESSION_SECRET`, and `CLIENT_URL` through the deployment environment or secret manager. For the existing same-origin Render deployment, leave `VITE_API_URL` empty in the production frontend build so API and Socket.IO requests use the app origin. The backend serves the generated `dist/` files when they exist. Place the application behind HTTPS in production; account sessions use Secure, HttpOnly cookies and are valid for 30 days.

## Tests

```sh
npm test
```

The tests cover secure shuffle/derangement invariants and account-based workflows including unique case-insensitive usernames, password hashing, CSRF checks, invitation previews, duplicate membership, multi-device sessions, live Socket.IO authorization, leave/delete permissions, session expiry, account-based legacy linking, per-participant assignment privacy, concurrent joins and draws, and persistence after an application restart.

## Privacy and draw behavior

Accounts use case-insensitive usernames and passwords hashed with Node.js scrypt. Authentication sessions are stored in MongoDB; only an HMAC hash of each cryptographically random token is stored. The browser receives a 30-day HttpOnly cookie. Logout revokes that session, and CSRF tokens and Origin validation protect cookie-authenticated changes. Passwords are never stored in plaintext.

The host can remove non-host participants before the draw. Other participants can leave before the draw; the host deletes the room instead. Deleting a room removes its memberships and assignments atomically without deleting user accounts. At least three people are required to draw. The backend uses Node's cryptographic random-number generator for an unbiased Fisher–Yates shuffle, retries permutations with self-assignments, and stores the complete derangement in one MongoDB transaction. MongoDB's unique indexes prevent duplicate room codes, account memberships, and giver/recipient assignments. The transaction and conditional room-state update prevent concurrent membership changes and draw requests from invalidating assignments. The application API returns only the authenticated participant's recipient name and username; assignments are never sent to the browser or broadcast over Socket.IO. Draws cannot be repeated and rooms cannot accept new participants after the draw.

## Existing room data migration

Startup now prepares the database indexes before accepting requests. The old browser-based schema created non-sparse unique indexes on `sessionHash` and `recoveryHash`, plus a unique `roomId/normalizedName` index. Account-based memberships omit those fields, so leaving the old indexes in place rejects new room creation and joining with duplicate-key errors. Previously these were incorrectly displayed as database outages, and room creation could incorrectly say the account was already a member.

Startup checks for duplicate records across every required unique index, creates the declared account, session, membership and assignment indexes, then removes only those known obsolete unique participant indexes. It preserves all documents and unrelated indexes. Duplicate records stop startup before any index changes; an administrator must review those records. The database user needs permission to inspect, create and drop indexes. Repeated startup is safe. Unlinked legacy memberships still require their original browser credentials before drawing.

To inspect the planned changes or run the same repair separately, back up the database and run these commands against the intended database from a trusted administrator shell:

```sh
npm run migrate
npm run migrate -- --apply
```

The first command is read-only, including on an empty database: it reports obsolete indexes, missing declared indexes and counts of duplicate key groups without printing account data or session hashes. The second performs the same repair as startup. Neither uses syncIndexes, drops collections, rewrites assignments, deletes accounts, or removes unrelated indexes. Resolve index-build errors before starting the updated service. Keep the existing SESSION_SECRET; changing it invalidates existing sessions and legacy credentials.

Legacy membership transfer is isolated under **Transfer an old browser room** on the authenticated home screen. Nothing is transferred automatically during startup, signup, or login. The confirmation identifies the room code and destination account. The server requires the original browser credential, verifies its HMAC, serializes the transfer against room deletion, and preserves participant IDs and assignments. Display names never establish ownership. Concurrent transfers can succeed only once. Unlinked memberships remain stored and prevent new draws until securely transferred.

For inaccessible legacy rooms or hosts, retain a backup and the existing participant records. Restore an original browser profile/credential if possible. Without that credential, this application intentionally offers no self-service ownership recovery. An administrator must establish ownership independently before a reviewed, offline repair mapping exact participant IDs to verified account IDs, with a backup and an audit record. Never map by display name, discard old participants, regenerate completed draws, or expose recovery credentials. If ownership cannot be established, leave the original room intact and organize a separate new room.

## Authentication and security

Authentication is centralized in an AuthProvider. Internal routes are restricted to home and six-character room URLs. Protected 401 responses clear private screens and sockets while preserving the invitation URL; invalid login credentials do not trigger session expiration. Network errors retain established account state and offer retry. BroadcastChannel synchronizes browser tabs; focus/visibility checks revalidate account and room authorization. My Rooms uses server memberships and lastOpenedAt, with no shared last-room localStorage preference.

Sessions remain 30-day HttpOnly, SameSite=Lax, Path=/ cookies, with Secure in production. Successful login/signup atomically revokes only the superseded browser cookie and issues a new session; unrelated devices remain logged in. Logout revokes a session without changing memberships. API responses use Cache-Control: no-store. Realtime events contain no assignments.

CSRF tokens are signed, expire after one hour, and bind to the current session cookie. Anonymous tokens are signed too; Origin validation protects authentication requests. Concurrent initialization never writes a competing cookie. The client deduplicates initialization and retries a mutation once only for CSRF_INVALID, which middleware returns before executing the operation. Network failures and other rejected operations are not automatically replayed.

New passwords use versioned scrypt with N=131072, r=8, p=1 (128 MiB), following the [OWASP password-storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html). One derivation runs per process; concurrent attempts receive AUTH_BUSY (503) rather than consuming unbounded memory. Existing scrypt hashes remain compatible and upgrade after successful login. Passwords longer than 128 characters are rejected before hashing. Benchmark login latency and memory on the actual Render plan before increasing concurrency.

Origin checks cover Socket.IO polling and WebSocket requests. Browser requests must match CLIENT_URL exactly; native clients without an Origin still require valid sessions and room membership. Socket revocations are explicit, with membership/session checks after connection and every 15 seconds, expiry timers, reconnect validation, and focus/visibility revalidation. Temporary outages are separate from revocation. Room revisions and request generations prevent stale responses from replacing newer state.

HTTP headers constrain framing, content sources, referrers and browser permissions. Google Fonts and existing styles/animations remain supported. Error logs omit database error messages, cookies, credentials and request bodies.

## Render deployment checklist

- Use Node.js **22.x** (`NODE_VERSION=22` if an existing Render override takes precedence over package.json).
- Build: `npm ci --include=dev && npm run build`.
- Start: `npm start`.
- Health check: `/api/health`; returns 503 when database readiness/ping fails, without infrastructure details.
- Set NODE_ENV=production, MONGODB_URI, the unchanged SESSION_SECRET, and CLIENT_URL to the exact public HTTPS origin.
- Leave VITE_API_URL empty in the production build. Local Vite development can keep http://localhost:3000 in frontend/.env.
- Render supplies PORT. The app trusts one reverse-proxy hop; use that setting only behind the expected single Render proxy boundary.
- Startup prepares required indexes and removes only known obsolete participant indexes before listening. The MongoDB user must have index-management permissions. `npm run migrate` provides a read-only preflight; no migration runs in the Render build command.
- MongoDB must support transactions (Atlas or a replica set). Connection selection/connect timeouts are 10 seconds, the pool is capped at 10, and startup fails before listening if the database is unavailable.
- SIGTERM/SIGINT close sockets, HTTP and database connections. Session/assignment persistence lives in MongoDB across cold starts.

## Browser and migration verification

```sh
npm ci
npm test
npm run build
npx playwright install chromium
npm run test:e2e
npm audit --omit=dev
```

All integration and browser tests allocate their own MongoDB memory replica sets. They never use the production MONGODB_URI, and the browser server always binds a separate test database. Migration tests pass an isolated database URI explicitly to child processes. The test-only expiry endpoint exists only in scripts/e2e-server.js and is never loaded by npm start.

If Chromium cannot be downloaded, use an installed Chrome with PLAYWRIGHT_CHANNEL=chrome (PowerShell: `$env:PLAYWRIGHT_CHANNEL='chrome'`) before running npm run test:e2e. Multi-user browser tests use reduced motion so Playwright can click the animated present without bypassing its actionability checks. Browser test output and traces are ignored by Git.

The suite covers session replacement/independent devices, invalid credentials, token mismatch/expiry/concurrent initialization, username normalization, duplicate joins, invalid invitations, host permissions, join/leave/removal versus draw, deletion races, legacy transfer and password upgrades, assignment invariants/privacy/inconsistency, socket origins and revocation on both transports, malformed/oversized requests, database outage, migration dry-run/idempotence, invitation signup/login, refresh/history, multi-device My Rooms, removal/leave/delete synchronization, reveal, offline reconnect, cross-tab logout, mobile overflow, dialog focus/password clearing and temporary invitation failure/retry.

The index regression tests reproduce rejected room creation and joining with the original non-sparse unique indexes, restart with the production startup repair, then verify room creation, joining and a three-person draw. They also verify preservation of legacy memberships, assignments and unrelated indexes, rejection of duplicate accounts before index changes, and a truly read-only dry run on an empty database.

Known operational limits: rate limits are process-local, suitable for the single-service architecture; no multi-instance adapter is installed. Browser verification targets Chromium/Chrome, not Safari or Firefox. A network failure after a commit can leave an operation's result uncertain; the client revalidates rather than replaying arbitrary mutations. Inaccessible legacy credentials require independently verified administrative repair. This repository does not run load tests against Render or production Atlas.


## Hardening audit outcome (December 4, 2026)

| Confirmed defect / root cause | Implemented correction |
| --- | --- |
| Overlapping route/account effects accepted obsolete room responses and shared last-room preferences across accounts. | React Router, centralized account lifecycle, cancellation/generation guards, account-keyed private state and server lastOpenedAt ordering. |
| Global CSRF state raced cookie initialization and was independent of authentication. | Deduplicated initialization, signed expiring session-bound tokens, constant-time comparison and one retry only for explicit pre-operation CSRF_INVALID. |
| Expired protected requests and cross-tab account changes left stale private screens; outages were treated as logout. | Global protected-401 handling, distinct credential/network errors, BroadcastChannel and focus revalidation, room logout and password clearing. |
| Post-commit room reads could return null and report 500 after successful mutations. | Transactional state/membership checks, serialized room revisions, null-safe best-effort broadcasts and explicit deleted-room responses. |
| Socket disconnections lacked authorization reasons and WebSocket origin checks. | Revocation/deletion events, both-transport origin enforcement, connection/expiry/periodic authorization checks and reconnect/focus revalidation. |
| Legacy tokens transferred automatically to the next account; startup dropped indexes. | Explicit credential-backed transfer confirmation and a separate, idempotent index migration with a verified read-only dry run. |
| Recipient display names were ambiguous and assignment corruption produced a misleading placeholder. | Username secondary identifiers, a unique legacy recipient identifier, and recoverable assignment errors. The secure Fisher-Yates derangement algorithm is preserved. |
| Password derivations were weaker and unbounded; API fallback/errors could expose confusing HTML or sensitive database details. | Versioned stronger scrypt with bounded concurrency and rehashing, no-store responses, security headers, JSON API errors, sanitized logs, readiness and shutdown limits. |

Verification used Node.js 22.23.5: 36 unit/integration/migration checks passed, 0 failed; five Playwright scenarios passed, 0 failed; production build succeeded; npm audit --omit=dev reported zero vulnerabilities. npm ci completed successfully. The final clean install suppressed only the optional mongodb-memory-server postinstall download; tests then used the official MongoDB 8.2.6 server binary with independently allocated replica sets. Chrome was used through Playwright because the bundled browser download failed. No production database tests or production index migration were performed.

Changed files: backend app/config/database/draw/index and services/password; frontend App, api/client, auth/AuthProvider, components/Common and LegacyMigration, pages/Home and Room, and styles; existing config/draw/workflow tests plus client/hardening/migration tests and support/client; e2e/workflow and playwright.config; scripts/migrate and e2e-server; package.json and lockfile, .env.example, .gitignore and this README.
