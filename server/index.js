import { loadConfig } from './config.js';
import { fileURLToPath } from 'node:url';
import { createApplication } from './app.js';
import { connectDatabase, disconnectDatabase } from './database.js';

const config = loadConfig();
const root = new URL('../', import.meta.url);
process.chdir(fileURLToPath(root));
let application;

try {
  await connectDatabase(config.mongoUri, { migrateIndexes: true });
  application = createApplication({
    clientUrl: config.clientUrl,
    sessionSecret: config.sessionSecret,
    production: config.nodeEnv === 'production'
  });
  const { port } = await application.listen(config.port);
  console.log(`Secret Santa server listening on port ${port}`);
} catch (error) {
  console.error(['MongoTransactionSupportError', 'DatabaseIndexMigrationError'].includes(error.name)
    ? error.message
    : 'Server startup failed. Verify environment configuration, MongoDB availability and index-management permissions. Run npm run migrate to inspect indexes.', {
    error: error.name
  });
  await disconnectDatabase().catch(() => {});
  process.exitCode = 1;
}

let shuttingDown = false;
if (application) {
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, async () => {
      if (shuttingDown) return;
      shuttingDown = true;
      const deadline = setTimeout(() => { console.error('Shutdown deadline exceeded.'); process.exit(1); }, 25000);
      deadline.unref();
      try {
        await application.close();
        process.exit(0);
      } catch (error) {
        console.error('Server shutdown failed.', { error: error.name });
        process.exit(1);
      } finally { clearTimeout(deadline); }
    });
  }
}
