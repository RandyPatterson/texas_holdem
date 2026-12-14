// Usage: npm run backup -- [destination]
// Defaults to backups/holdem-<timestamp>.sqlite next to the configured database.
import path from 'node:path';
import { backupDatabase } from '../src/server/backup';
import { loadConfig } from '../src/server/config';

const { databasePath } = loadConfig();
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const destination = path.resolve(process.argv[2] ?? path.join(path.dirname(databasePath), 'backups', `holdem-${stamp}.sqlite`));
await backupDatabase(databasePath, destination);
console.log(`Backup written and verified: ${destination}`);
