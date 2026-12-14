import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Consistent online backup using SQLite's backup API. Safe while the server is
 * running and includes committed data still held in the WAL file.
 */
export async function backupDatabase(sourcePath: string, destinationPath: string): Promise<void> {
  if (!fs.existsSync(sourcePath)) throw new Error(`Database not found: ${sourcePath}`);
  if (fs.existsSync(destinationPath)) throw new Error(`Refusing to overwrite existing backup: ${destinationPath}`);
  fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
  const db = new Database(sourcePath, { readonly: true, fileMustExist: true });
  try {
    await db.backup(destinationPath);
  } finally {
    db.close();
  }
  verifyDatabase(destinationPath);
}

/**
 * Restore a backup over the live database path. The server must be stopped.
 * The previous database (if any) is kept alongside with a timestamped suffix.
 */
export function restoreDatabase(backupPath: string, targetPath: string): string | null {
  verifyDatabase(backupPath);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  let preserved: string | null = null;
  if (fs.existsSync(targetPath)) {
    preserved = `${targetPath}.before-restore-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    // Checkpoint first so the preserved copy is self-contained.
    const current = new Database(targetPath);
    current.pragma('wal_checkpoint(TRUNCATE)');
    current.close();
    fs.renameSync(targetPath, preserved);
  }
  for (const suffix of ['-wal', '-shm']) fs.rmSync(targetPath + suffix, { force: true });
  fs.copyFileSync(backupPath, targetPath);
  return preserved;
}

export function verifyDatabase(file: string): void {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const result = db.pragma('integrity_check', { simple: true });
    if (result !== 'ok') throw new Error(`Integrity check failed for ${file}: ${String(result)}`);
    db.prepare('SELECT COUNT(*) FROM game_tables').get();
  } finally {
    db.close();
  }
}
