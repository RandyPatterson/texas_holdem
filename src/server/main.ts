import { createAppServer } from './app';
import { loadConfig } from './config';

const config = loadConfig();
const server = createAppServer(config);
const port = await server.listen(config.port);
console.log(`Hold'em server listening on port ${port} (database: ${config.databasePath})`);

let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log('Shutting down...');
    await server.close();
    process.exit(0);
  });
}
