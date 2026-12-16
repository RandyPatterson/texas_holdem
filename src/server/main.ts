import fs from 'node:fs';
import { createAppServer } from './app';
import { ConfigError, loadConfig, type ServerConfig } from './config';

// Local development convenience: a git-ignored .env file. Real environment variables take precedence.
if (fs.existsSync('.env')) process.loadEnvFile('.env');

let config: ServerConfig;
try {
  config = loadConfig();
} catch (err) {
  if (!(err instanceof ConfigError)) throw err;
  console.error(`Startup failed: ${err.message}`);
  process.exit(1);
}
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
