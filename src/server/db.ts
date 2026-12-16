import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export type DB = Database.Database;

// Append-only list of migrations. Never edit an applied migration; add a new one.
// `rebuildsTables` follows SQLite's table-rebuild procedure: foreign keys are switched off
// for the migration and every reference is re-checked before it commits.
export const MIGRATIONS: { version: number; sql: string; rebuildsTables?: boolean }[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE game_tables (
        id TEXT PRIMARY KEY,
        invite_id TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL CHECK (status IN ('waiting', 'running', 'paused', 'ended')),
        starting_stack INTEGER NOT NULL CHECK (starting_stack > 0),
        small_blind INTEGER NOT NULL CHECK (small_blind > 0),
        big_blind INTEGER NOT NULL CHECK (big_blind > small_blind),
        host_player_id TEXT NOT NULL,
        state_version INTEGER NOT NULL,
        engine_schema_version INTEGER NOT NULL,
        state_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        ended_at TEXT
      );

      CREATE TABLE players (
        id TEXT PRIMARY KEY,
        table_id TEXT NOT NULL REFERENCES game_tables(id),
        seat INTEGER NOT NULL,
        display_name TEXT NOT NULL,
        name_key TEXT NOT NULL,
        credential_hash TEXT NOT NULL UNIQUE,
        is_host INTEGER NOT NULL DEFAULT 0,
        stack INTEGER NOT NULL CHECK (stack >= 0),
        created_at TEXT NOT NULL,
        UNIQUE (table_id, seat),
        UNIQUE (table_id, name_key)
      );

      CREATE TABLE buy_ins (
        id INTEGER PRIMARY KEY,
        table_id TEXT NOT NULL REFERENCES game_tables(id),
        player_id TEXT NOT NULL REFERENCES players(id),
        kind TEXT NOT NULL CHECK (kind IN ('initial', 'rebuy')),
        amount INTEGER NOT NULL CHECK (amount > 0),
        approved_by TEXT,
        created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX buy_ins_one_initial ON buy_ins (player_id) WHERE kind = 'initial';

      CREATE TABLE commands (
        id INTEGER PRIMARY KEY,
        table_id TEXT NOT NULL REFERENCES game_tables(id),
        actor_id TEXT NOT NULL,
        command_id TEXT NOT NULL,
        hand_number INTEGER,
        command_type TEXT NOT NULL,
        amount INTEGER,
        resulting_version INTEGER NOT NULL,
        outcome_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (table_id, actor_id, command_id),
        UNIQUE (table_id, resulting_version)
      );

      CREATE TABLE hands (
        id INTEGER PRIMARY KEY,
        table_id TEXT NOT NULL REFERENCES game_tables(id),
        hand_number INTEGER NOT NULL,
        button_seat INTEGER NOT NULL,
        board_json TEXT NOT NULL,
        summary_json TEXT NOT NULL,
        completed_at TEXT NOT NULL,
        UNIQUE (table_id, hand_number)
      );

      CREATE TABLE hand_awards (
        id INTEGER PRIMARY KEY,
        hand_id INTEGER NOT NULL REFERENCES hands(id),
        pot_index INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('pot', 'refund')),
        player_id TEXT NOT NULL REFERENCES players(id),
        amount INTEGER NOT NULL CHECK (amount > 0)
      );

      CREATE TABLE session_results (
        table_id TEXT NOT NULL REFERENCES game_tables(id),
        player_id TEXT NOT NULL REFERENCES players(id),
        initial_allocation INTEGER NOT NULL,
        rebuys INTEGER NOT NULL,
        closing_stack INTEGER NOT NULL,
        net_result INTEGER NOT NULL,
        completed_at TEXT NOT NULL,
        PRIMARY KEY (table_id, player_id)
      );
    `,
  },
  {
    // Phase 3: players can leave (their row stays for results, the seat can be reused),
    // and each applied rebuy is recorded once, keyed by its request id.
    version: 2,
    rebuildsTables: true,
    sql: `
      CREATE TABLE players_new (
        id TEXT PRIMARY KEY,
        table_id TEXT NOT NULL REFERENCES game_tables(id),
        seat INTEGER NOT NULL,
        display_name TEXT NOT NULL,
        name_key TEXT NOT NULL,
        credential_hash TEXT NOT NULL UNIQUE,
        is_host INTEGER NOT NULL DEFAULT 0,
        stack INTEGER NOT NULL CHECK (stack >= 0),
        created_at TEXT NOT NULL,
        left_at TEXT,
        UNIQUE (table_id, name_key)
      );
      INSERT INTO players_new (id, table_id, seat, display_name, name_key, credential_hash, is_host, stack, created_at)
        SELECT id, table_id, seat, display_name, name_key, credential_hash, is_host, stack, created_at FROM players;
      DROP TABLE players;
      ALTER TABLE players_new RENAME TO players;
      CREATE UNIQUE INDEX players_active_seat ON players (table_id, seat) WHERE left_at IS NULL;

      ALTER TABLE buy_ins ADD COLUMN request_id TEXT;
      CREATE UNIQUE INDEX buy_ins_one_per_request ON buy_ins (table_id, request_id) WHERE request_id IS NOT NULL;
    `,
  },
];

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;

export function openDatabase(file: string): DB {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  // WAL with synchronous=FULL: a committed transaction survives power loss or OS crash,
  // at the cost of an fsync per commit. Requires a local (non-network) filesystem.
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = FULL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return db;
}

export function migrate(db: DB): void {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  const applied = new Set(
    db.prepare('SELECT version FROM schema_migrations').all().map((r) => (r as { version: number }).version),
  );
  const newest = Math.max(0, ...applied);
  if (newest > LATEST_SCHEMA_VERSION) {
    throw new Error(`Database schema ${newest} is newer than this server supports (${LATEST_SCHEMA_VERSION})`);
  }
  for (const m of MIGRATIONS) {
    if (applied.has(m.version)) continue;
    // PRAGMA foreign_keys cannot change inside a transaction.
    if (m.rebuildsTables) db.pragma('foreign_keys = OFF');
    try {
      db.transaction(() => {
        db.exec(m.sql);
        if (m.rebuildsTables) {
          const broken = db.pragma('foreign_key_check') as unknown[];
          if (broken.length) throw new Error(`Migration ${m.version} would break ${broken.length} foreign key reference(s)`);
        }
        db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
          m.version,
          new Date().toISOString(),
        );
      })();
    } finally {
      if (m.rebuildsTables) db.pragma('foreign_keys = ON');
    }
  }
}
