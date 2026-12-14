// Usage (server must be stopped): npm run restore -- <backup-file>
import path from 'node:path';
import { restoreDatabase } from '../src/server/backup';
import { loadConfig } from '../src/server/config';

const source = process.argv[2];
if (!source) {
  console.error('Usage: npm run restore -- <backup-file>');
  process.exit(1);
}
const { databasePath } = loadConfig();
const preserved = restoreDatabase(path.resolve(source), databasePath);
console.log(`Restored ${source} to ${databasePath}`);
if (preserved) console.log(`Previous database preserved at ${preserved}`);
