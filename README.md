# Secret Santa

A lightweight Secret Santa room app. Create a room, invite people with a six-character code or link, and privately reveal one recipient to each person after the host starts the draw.

## Requirements

- Node.js 20.19 or newer
- npm
- MongoDB 6.0 or newer, configured as a replica set for local development, or a MongoDB Atlas cluster

The application uses MongoDB transactions to make room creation, participant changes, and draws consistent. Transactions require a replica set; a standalone local `mongod` is not sufficient. For a single-node local replica set, start MongoDB with `mongod --replSet rs0 --dbpath <database-directory>` and initialize it once with `mongosh --eval "rs.initiate()"`. The example connection string works with the default local replica set.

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

The host can remove non-host participants before the draw. Other participants can leave before the draw; the host deletes the room instead. Deleting a room removes its memberships and assignments atomically without deleting user accounts. At least three people are required to draw. The backend uses Node's cryptographic random-number generator for an unbiased Fisher–Yates shuffle, retries permutations with self-assignments, and stores the complete derangement in one MongoDB transaction. MongoDB's unique indexes prevent duplicate room codes, account memberships, and giver/recipient assignments. The transaction and conditional room-state update prevent concurrent membership changes and draw requests from invalidating assignments. The application API returns only the authenticated participant's recipient name; assignments are never sent to the browser or broadcast over Socket.IO. Draws cannot be repeated and rooms cannot accept new participants after the draw.

## Existing room data migration

The application does not delete existing room, participant, or assignment documents, and it never links legacy participants based on display-name matches. On startup it removes only the obsolete unique participant indexes (`sessionHash`, `recoveryHash`, and room/name uniqueness) so the new account membership index can be created; it does not drop collections or documents.

Participants from the previous recovery-code version can be linked after signing into an account when that browser still has the old room session token. The app verifies the stored token hash, then associates that exact participant record with the signed-in user and uses the account display name. Legacy participants whose token is no longer available remain stored but cannot enter the new draw until securely linked; users can still access any account-linked rooms. Back up the database before deploying this schema transition, and do not manually map participants to accounts by matching names.
