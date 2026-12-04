# Secret Santa

A lightweight Secret Santa room app. Create a room, invite people with a six-character code or link, and privately reveal one recipient to each person after the host starts the draw.

## Requirements

- Node.js 20 or newer
- npm

## Quick start

```sh
npm install
npm run dev
```

Open the Vite URL printed in the terminal (normally `http://localhost:5173`). The development server proxies API and Socket.IO traffic to Express on port 3001. `npm run dev` starts both processes with one command.

## Configuration

Copy `.env.example` to `.env` and adjust values if needed:

```dotenv
PORT=3001
DATA_DIR=./data
NODE_ENV=development
```

`PORT` selects the backend port. `DATA_DIR` is the persistent directory for the SQLite database. Keep this directory on a persistent disk in production and back it up according to your needs. The SQLite database runs in WAL mode.

## Production

Build the React application and run the Express server:

```sh
npm run build
npm start
```

Set `NODE_ENV=production` and configure `PORT` and `DATA_DIR` in the deployment environment. The backend serves the generated `dist/` files when they exist. Place the application behind HTTPS in production; recovery codes and session tokens are bearer credentials.

## Tests

```sh
npm test
```

The tests cover secure shuffle/derangement invariants and an end-to-end room workflow including participant name uniqueness, permission checks, live Socket.IO events, session recovery and revocation, per-participant assignment privacy, closed draws, and persistence after a server restart.

## Privacy and draw behavior

Each participant receives a cryptographically random session token and a one-time recovery code. The browser remembers the session on that device. Recovery codes are shown once; save yours somewhere private because anyone with it can recover that participant's session. Recovering a session rotates its token and disconnects its previous live socket.

The host can remove non-host participants before the draw. At least three people are required to draw. The backend uses Node's cryptographic random-number generator for an unbiased Fisher–Yates shuffle, retries permutations with self-assignments, and stores the complete derangement in one SQLite transaction. The application API returns only the authenticated participant's recipient name; the full assignment list is never sent to the browser or broadcast over Socket.IO. Draws cannot be repeated and rooms cannot accept new participants after the draw.
