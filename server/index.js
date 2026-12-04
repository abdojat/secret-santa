import { loadConfig } from './config.js';
import { fileURLToPath } from 'node:url';
import { createApplication } from './app.js';
import { connectDatabase, disconnectDatabase } from './database.js';

const config = loadConfig();
const root = new URL('../', import.meta.url);
process.chdir(fileURLToPath(root));
let application;

try {
  await connectDatabase(config.mongoUri);
  application = createApplication({
    clientUrl: config.clientUrl,
    sessionSecret: config.sessionSecret,
    production: config.nodeEnv === 'production'
  });
  const { port } = await application.listen(config.port);
  console.log(`Secret Santa server listening on port ${port}`);
} catch (error) {
  console.error('Server startup failed. Verify the environment configuration and MongoDB availability.', {
    error: error.name
  });
  await disconnectDatabase().catch(() => {});
  process.exitCode = 1;
}

if (application) {
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, async () => {
      try {
        await application.close();
        process.exit(0);
      } catch (error) {
        console.error('Server shutdown failed.', { error: error.name });
        process.exitCode = 1;
      }
    });
  }
}
