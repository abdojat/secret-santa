import { fileURLToPath } from 'node:url';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import express from 'express';
import { connectDatabase, Session } from '../server/database.js';
import { createApplication } from '../server/app.js';
// This harness always creates its own isolated replica set; it never reads MONGODB_URI.
const replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
await connectDatabase(replica.getUri('browser-test'));
const application = createApplication({ clientUrl: 'http://127.0.0.1:4173', sessionSecret: 'isolated-browser-test-secret-at-least-32-characters', production: false });
// Test-only expiry control, loopback-only test harness. Never installed in the production application.
application.app.post('/__test/expire', async (_req, res) => {
  await Session.updateMany({}, { $set: { expiresAt: new Date(0) } }); res.json({ ok: true });
});
application.app.use(express.static('dist'));
application.app.get('*splat', (_req, res) => res.sendFile(fileURLToPath(new URL('../dist/index.html', import.meta.url))));
await application.listen(4173, '127.0.0.1');
for (const signal of ['SIGINT','SIGTERM']) process.once(signal, async () => { await application.close(); await replica.stop(); process.exit(0); });
