import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApplication } from './app.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
process.chdir(root);
const application = createApplication();
application.listen().then(({ port }) => {
  console.log(`Secret Santa server listening on http://localhost:${port}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    await application.close();
    process.exit(0);
  });
}
