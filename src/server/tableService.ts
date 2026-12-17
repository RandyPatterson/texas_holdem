import crypto from 'node:crypto';
import { shuffleDeck } from '../engine/cards';
import {
  addPlayer,
  applyPlayerAction,
  applyTurnTimeout,
  armTurnClock,
  canDealNextHand,
  cancelRebuy,
  createTable,
  decideRebuy,
  DEFAULT_TURN_SECONDS,
  DISCONNECT_GRACE_SECONDS,
  ENGINE_SCHEMA_VERSION,
  EngineError,
  leaveTable,
  pauseTable,
  participantIds,
  removePlayer,
  requestEnd,
  requestPause,
  requestRebuy,
  resumeAfterReconnect,
  resumeTable,
  returnAfterReconnect,
  returnToPlay,
  seatOf,
  setShowCards,
  sitOut,
  sitOutDisconnected,
  startNextHand,
  startSession,
  turnDeadline,
  upgradeState,
  type TableState,
} from '../engine/game';
import { projectPlayerView } from '../engine/view';
import type {
  Card,
  CommandRequest,
  CommandResult,
  HandSummary,
  PlayerView,
  ResultsResponse,
  SessionResultRow,
  TableInfoResponse,
  TableSettings,
} from '../shared/types';
import { MAX_NAME_LENGTH, MAX_SEATS, type AdminTableSummary } from '../shared/types';
import { hashCredential, newCredential, randomId, randomTableNumber } from './auth';
import type { DB } from './db';

/** Minimal connection surface so the service does not depend on Socket.IO. */
export interface Connection {
  emit(event: 'state', view: PlayerView): void;
  emit(event: 'superseded'): void;
  /** The player left the table; their live view closes. */
  emit(event: 'left'): void;
  disconnect(): void;
}

export class RequestError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export interface TableServiceOptions {
  nextHandDelayMs: number;
  now?: () => Date;
  /** Unbiased integer in [0, n). Defaults to crypto.randomInt. */
  randomInt?: (maxExclusive: number) => number;
  /** Candidate six-digit table number for a new table. Defaults to a secure random one. */
  tableNumber?: () => string;
  /** How long an ended table is kept before it is purged. Defaults to 24 hours. */
  retentionMs?: number;
  /** Milliseconds per second of turn time (1000 in production; smaller in tests). */
  secondMs?: number;
  log?: (message: string) => void;
}

interface Seated {
  tableId: string;
  playerId: string;
  /** The player has left the table. */
  left: boolean;
}

const MAX_OBSERVERS_PER_TABLE = 50;
/** Attempts to find an unused table number before reporting that none are available. */
export const MAX_TABLE_NUMBER_ATTEMPTS = 25;
export const DEFAULT_RETENTION_MS = 24 * 60 * 60 * 1000;
const PLAYER_ACTIONS = new Set(['fold', 'check', 'call', 'raise', 'allIn']);
const HOST_ACTIONS = new Set(['start', 'resume', 'endAfterHand', 'pauseAfterHand']);
const SEAT_ACTIONS = new Set(['sitOut', 'return', 'leave']);

export function normalizeName(raw: unknown): string {
  if (typeof raw !== 'string') throw new RequestError(400, 'Display name is required');
  const name = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!name) throw new RequestError(400, 'Display name is required');
  if ([...name].length > MAX_NAME_LENGTH) {
    throw new RequestError(400, `Display name must be at most ${MAX_NAME_LENGTH} characters`);
  }
  if (/\p{C}/u.test(name)) throw new RequestError(400, 'Display name contains invalid characters');
  return name;
}

export function parseCommand(raw: unknown): CommandRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const { commandId, expectedVersion, payload } = raw as Record<string, unknown>;
  if (typeof commandId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(commandId)) return null;
  if (!Number.isSafeInteger(expectedVersion)) return null;
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as Record<string, unknown>;
  if (p.kind === 'preference' && typeof p.showCards === 'boolean') {
    return { commandId, expectedVersion: expectedVersion as number, payload: { kind: 'preference', showCards: p.showCards } };
  }
  if (p.kind === 'host' && typeof p.action === 'string' && HOST_ACTIONS.has(p.action)) {
    return { commandId, expectedVersion: expectedVersion as number, payload: { kind: 'host', action: p.action as never } };
  }
  if (p.kind === 'seat' && typeof p.action === 'string' && SEAT_ACTIONS.has(p.action)) {
    return { commandId, expectedVersion: expectedVersion as number, payload: { kind: 'seat', action: p.action as never } };
  }
  if (p.kind === 'rebuy' && (p.amount === null || Number.isSafeInteger(p.amount))) {
    return { commandId, expectedVersion: expectedVersion as number, payload: { kind: 'rebuy', amount: p.amount as number | null } };
  }
  if (p.kind === 'removePlayer' && typeof p.playerId === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(p.playerId)) {
    return { commandId, expectedVersion: expectedVersion as number, payload: { kind: 'removePlayer', playerId: p.playerId } };
  }
  if (p.kind === 'rebuyDecision' && typeof p.requestId === 'string' && /^r\d{1,6}$/.test(p.requestId) && typeof p.approve === 'boolean') {
    return {
      commandId,
      expectedVersion: expectedVersion as number,
      payload: { kind: 'rebuyDecision', requestId: p.requestId, approve: p.approve },
    };
  }
  if (p.kind === 'player' && p.action && typeof p.action === 'object') {
    const { type, amount } = p.action as Record<string, unknown>;
    if (typeof type !== 'string' || !PLAYER_ACTIONS.has(type)) return null;
    if (amount !== undefined && !Number.isSafeInteger(amount)) return null;
    if (type === 'raise' && amount === undefined) return null;
    return {
      commandId,
      expectedVersion: expectedVersion as number,
      payload: { kind: 'player', action: { type: type as never, ...(type === 'raise' ? { amount: amount as number } : {}) } },
    };
  }
  return null;
}

/**
 * Owns the authoritative table states. All methods run synchronously
 * (better-sqlite3 is synchronous), so commands for a table are processed one at a
 * time in arrival order: no two transitions can interleave.
 */
export class TableService {
  private states = new Map<string, TableState>();
  private connections = new Map<string, Map<string, Connection>>();
  private observers = new Map<string, Set<Connection>>();
  private timers = new Map<string, NodeJS.Timeout>();
  /** Turn-clock timers: one per table, only while the player to act is disconnected. */
  private clockTimers = new Map<string, NodeJS.Timeout>();
  private closing = false;
  private cleanupTimer: NodeJS.Timeout | null = null;
  private now: () => Date;
  private randomInt: (n: number) => number;
  private tableNumber: () => string;
  private retentionMs: number;
  private log: (message: string) => void;

  constructor(private db: DB, private options: TableServiceOptions) {
    this.now = options.now ?? (() => new Date());
    this.randomInt = options.randomInt ?? ((n) => crypto.randomInt(n));
    this.tableNumber = options.tableNumber ?? randomTableNumber;
    this.retentionMs = options.retentionMs ?? DEFAULT_RETENTION_MS;
    this.log = options.log ?? ((m) => console.log(m));
  }

  // ---- Lifecycle -----------------------------------------------------------

  /** Restore unfinished games into a host-resumed pause after a restart. */
  recoverAfterRestart(): void {
    const rows = this.db
      .prepare("SELECT id FROM game_tables WHERE status IN ('running', 'paused')")
      .all() as { id: string }[];
    for (const { id } of rows) {
      try {
        const state = this.load(id);
        if (state.status === 'running') {
          this.runSystem(id, `restart-${state.version}`, 'pause', (s) => pauseTable(s, 'restart'));
        }
      } catch (err) {
        this.log(`Table ${id} could not be recovered: ${(err as Error).message}`);
      }
    }
  }

  close(): void {
    this.closing = true;
    this.stopCleanup();
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    for (const timer of this.clockTimers.values()) clearTimeout(timer);
    this.clockTimers.clear();
  }

  /** Purge expired ended tables now, then every `intervalMs` until `close()`. */
  startCleanup(intervalMs: number): void {
    this.stopCleanup();
    this.runCleanup();
    this.cleanupTimer = setInterval(() => this.runCleanup(), intervalMs);
    this.cleanupTimer.unref();
  }

  stopCleanup(): void {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    this.cleanupTimer = null;
  }

  private runCleanup(): void {
    try {
      const purged = this.purgeExpiredTables();
      if (purged) this.log(`Purged ${purged} ended table(s) older than the retention period`);
    } catch (err) {
      this.log(`Table cleanup failed: ${(err as Error).message}`);
    }
  }

  /**
   * Delete every ended table whose `ended_at` is at least the retention period ago, with all its
   * records, in one transaction. Waiting, running and paused tables are never purged. Its table
   * number becomes free for reuse. Returns the number of tables purged.
   */
  purgeExpiredTables(): number {
    const cutoff = new Date(this.now().getTime() - this.retentionMs).toISOString();
    const ids = (
      this.db
        .prepare("SELECT id FROM game_tables WHERE status = 'ended' AND ended_at IS NOT NULL AND ended_at <= ?")
        .all(cutoff) as { id: string }[]
    ).map((r) => r.id);
    if (!ids.length) return 0;
    this.deleteTableRecords(ids);
    for (const id of ids) this.forget(id);
    return ids.length;
  }

  /** Delete tables and every dependent record in one transaction (throws and rolls back on failure). */
  private deleteTableRecords(ids: string[]): void {
    // Children before parents so foreign keys are never violated.
    const statements = [
      'DELETE FROM hand_awards WHERE hand_id IN (SELECT id FROM hands WHERE table_id = ?)',
      'DELETE FROM hands WHERE table_id = ?',
      'DELETE FROM session_results WHERE table_id = ?',
      'DELETE FROM buy_ins WHERE table_id = ?',
      'DELETE FROM commands WHERE table_id = ?',
      'DELETE FROM players WHERE table_id = ?',
      'DELETE FROM game_tables WHERE id = ?',
    ].map((sql) => this.db.prepare(sql));
    this.db.transaction(() => {
      for (const id of ids) for (const stmt of statements) stmt.run(id);
    })();
  }

  // ---- Admin table management ------------------------------------------------

  /** Open (waiting, running, paused) tables from the database, newest first, with live connection counts. */
  listOpenTables(): AdminTableSummary[] {
    const rows = this.db
      .prepare(
        `SELECT t.id, t.invite_id AS inviteId, t.status, t.created_at AS createdAt,
           (SELECT COUNT(*) FROM players p WHERE p.table_id = t.id) AS occupiedSeats
         FROM game_tables t WHERE t.status IN ('waiting', 'running', 'paused')
         ORDER BY t.created_at DESC, t.invite_id ASC`,
      )
      .all() as { id: string; inviteId: string; status: AdminTableSummary['status']; createdAt: string; occupiedSeats: number }[];
    return rows.map(({ id, ...row }) => {
      const connectedPlayers = this.connections.get(id)?.size ?? 0;
      const connectedObservers = this.observers.get(id)?.size ?? 0;
      return {
        ...row,
        maxSeats: MAX_SEATS,
        connectedPlayers,
        connectedObservers,
        playerPath: `/t/${row.inviteId}`,
        observerPath: `/observe/${row.inviteId}`,
        canDelete: connectedPlayers === 0 && connectedObservers === 0,
      };
    });
  }

  /**
   * Permanently delete an open table with no live connections, including any unfinished hand
   * (nothing is settled). Eligibility is rechecked here, synchronously with the deletion, so no
   * connection can register in between. Throws RequestError 404, 409 or 500.
   */
  deleteOpenTable(inviteId: string): void {
    if (this.closing) throw new RequestError(500, 'The server is shutting down; connection state is unavailable.');
    const row = this.db.prepare('SELECT id, status FROM game_tables WHERE invite_id = ?').get(inviteId) as
      | { id: string; status: string }
      | undefined;
    if (!row) throw new RequestError(404, 'This table no longer exists.');
    if (row.status === 'ended') throw new RequestError(409, 'This table has ended and is no longer open.');
    const players = this.connections.get(row.id)?.size ?? 0;
    const watchers = this.observers.get(row.id)?.size ?? 0;
    if (players || watchers) {
      throw new RequestError(
        409,
        `Table ${inviteId} has ${players} connected player(s) and ${watchers} observer(s); it can only be deleted when nobody is connected.`,
      );
    }
    try {
      this.deleteTableRecords([row.id]);
    } catch (err) {
      this.log(`Admin delete of table ${inviteId} failed: ${(err as Error).message}`);
      throw new RequestError(500, 'The table could not be deleted. Nothing was changed.');
    }
    this.forget(row.id);
    this.log(`Admin deleted table ${inviteId}`);
  }

  /** Whether the table still exists (cached or saved); used before registering a connection. */
  private tableExists(tableId: string): boolean {
    return this.states.has(tableId) || !!this.db.prepare('SELECT 1 FROM game_tables WHERE id = ?').get(tableId);
  }

  /** Drop cached state, timers and live connections for a table that no longer exists. */
  private forget(tableId: string): void {
    this.states.delete(tableId);
    const timer = this.timers.get(tableId);
    if (timer) clearTimeout(timer);
    this.timers.delete(tableId);
    this.cancelClock(tableId);
    const players = this.connections.get(tableId);
    const watchers = this.observers.get(tableId);
    // Remove the maps first so the disconnect handlers find nothing left to update.
    this.connections.delete(tableId);
    this.observers.delete(tableId);
    for (const conn of players?.values() ?? []) conn.disconnect();
    for (const conn of watchers ?? []) conn.disconnect();
  }

  // ---- HTTP-facing operations ---------------------------------------------

  createTable(hostNameRaw: unknown, settingsRaw: unknown): { inviteId: string; credential: string } {
    const hostName = normalizeName(hostNameRaw);
    const settings = parseSettings(settingsRaw);
    const tableId = randomId();
    const playerId = randomId();
    const credential = newCredential();
    let state: TableState;
    try {
      state = createTable(tableId, settings, { playerId, name: hostName });
    } catch (err) {
      if (err instanceof EngineError) throw new RequestError(400, err.message);
      throw err;
    }
    const now = this.now().toISOString();
    const insertTable = this.db.transaction((inviteId: string) => {
      this.db
        .prepare(
          `INSERT INTO game_tables (id, invite_id, status, starting_stack, small_blind, big_blind, host_player_id,
             state_version, engine_schema_version, state_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(tableId, inviteId, state.status, settings.startingStack, settings.smallBlind, settings.bigBlind,
          playerId, state.version, ENGINE_SCHEMA_VERSION, JSON.stringify(state), now, now);
      this.insertPlayer(tableId, playerId, 0, hostName, credential, true, settings.startingStack, now);
    });
    // The UNIQUE constraint on invite_id is the source of truth for collisions among retained tables.
    for (let attempt = 0; attempt < MAX_TABLE_NUMBER_ATTEMPTS; attempt++) {
      const inviteId = this.tableNumber();
      try {
        insertTable(inviteId);
      } catch (err) {
        if (isInviteCollision(err)) continue;
        throw err;
      }
      this.states.set(tableId, state);
      return { inviteId, credential };
    }
    this.log(`No unused table number found after ${MAX_TABLE_NUMBER_ATTEMPTS} attempts`);
    throw new RequestError(503, 'No table numbers are available right now. Please try again later.');
  }

  joinTable(inviteId: string, nameRaw: unknown, existingCredential?: string): { credential: string } {
    const name = normalizeName(nameRaw);
    const tableId = this.tableIdForInvite(inviteId);
    if (!tableId) throw new RequestError(404, 'This invite link is not valid');
    const existing = existingCredential ? this.authenticate(inviteId, existingCredential) : null;
    if (existing?.left) throw new RequestError(409, 'This browser already left this table and cannot take a new seat');
    if (existing) throw new RequestError(409, 'You already have a seat at this table');
    const state = this.load(tableId);
    const playerId = randomId();
    const credential = newCredential();
    let next: TableState;
    let seat: number;
    try {
      ({ state: next, seat } = addPlayer(state, { playerId, name }));
    } catch (err) {
      if (err instanceof EngineError) throw new RequestError(409, err.message);
      throw err;
    }
    const now = this.now().toISOString();
    const committed = this.commit(state, next, { actorId: playerId, commandId: 'join', commandType: 'join' }, () => {
      this.insertPlayer(tableId, playerId, seat, name, credential, false, state.settings.startingStack, now);
    });
    // A mid-session joiner may make the next deal possible.
    this.afterCommit(committed);
    return { credential };
  }

  tableInfo(inviteId: string, credential?: string): TableInfoResponse {
    const tableId = this.tableIdForInvite(inviteId);
    if (!tableId) throw new RequestError(404, 'This invite link is not valid');
    const state = this.load(tableId);
    const seatsTaken = state.seats.filter(Boolean).length;
    const auth = credential ? this.authenticate(inviteId, credential) : null;
    const seated = !!auth && !auth.left;
    const left = !!auth?.left;
    const removed = left && state.departed.some((d) => d.playerId === auth!.playerId && d.removed);
    let message: string | null = null;
    if (removed) message = 'The host removed you from this table. Your results stay available below.';
    else if (left) message = 'You left this table. Your results stay available below.';
    else if (!seated) {
      if (state.status === 'ended') message = 'This session has ended.';
      else if (seatsTaken >= state.seats.length) message = 'This table is full.';
    }
    return {
      status: state.status,
      settings: { ...state.settings },
      seatsTaken,
      maxSeats: state.seats.length,
      joinable: !seated && !left && message === null,
      seated,
      left,
      removed,
      message,
    };
  }

  /** The seat behind a credential. `left` seats may still read results but no longer play. */
  authenticate(inviteId: string, credential: string): Seated | null {
    if (typeof credential !== 'string' || credential.length < 20 || credential.length > 100) return null;
    const row = this.db
      .prepare(
        `SELECT p.id AS playerId, p.table_id AS tableId, p.left_at IS NOT NULL AS left FROM players p
         JOIN game_tables t ON t.id = p.table_id
         WHERE p.credential_hash = ? AND t.invite_id = ?`,
      )
      .get(hashCredential(credential), inviteId) as { playerId: string; tableId: string; left: number } | undefined;
    return row ? { playerId: row.playerId, tableId: row.tableId, left: row.left === 1 } : null;
  }

  results(tableId: string): ResultsResponse {
    const state = this.load(tableId);
    const hands = (
      this.db
        .prepare('SELECT summary_json FROM hands WHERE table_id = ? ORDER BY hand_number DESC LIMIT 200')
        .all(tableId) as { summary_json: string }[]
    ).map((r) => JSON.parse(r.summary_json) as HandSummary);
    const final = state.status === 'ended';
    const rows = (
      final
        ? this.db.prepare(
            `SELECT r.player_id AS playerId, p.display_name AS name, p.seat, r.initial_allocation AS initialAllocation,
               r.rebuys, r.closing_stack AS closingStack, r.net_result AS netResult, p.left_at IS NOT NULL AS left
             FROM session_results r JOIN players p ON p.id = r.player_id
             WHERE r.table_id = ? ORDER BY p.left_at IS NOT NULL, p.seat, p.created_at`,
          )
        : this.db.prepare(
            `SELECT p.id AS playerId, p.display_name AS name, p.seat,
               COALESCE(SUM(CASE WHEN b.kind = 'initial' THEN b.amount END), 0) AS initialAllocation,
               COALESCE(SUM(CASE WHEN b.kind = 'rebuy' THEN b.amount END), 0) AS rebuys,
               p.stack AS closingStack,
               p.stack - COALESCE(SUM(b.amount), 0) AS netResult,
               p.left_at IS NOT NULL AS left
             FROM players p LEFT JOIN buy_ins b ON b.player_id = p.id
             WHERE p.table_id = ? GROUP BY p.id ORDER BY p.left_at IS NOT NULL, p.seat, p.created_at`,
          )
    ).all(tableId) as (Omit<SessionResultRow, 'left'> & { left: number })[];
    const removedIds = new Set(state.departed.filter((d) => d.removed).map((d) => d.playerId));
    const totals: SessionResultRow[] = rows.map((r) => ({ ...r, left: r.left === 1, removed: removedIds.has(r.playerId) }));
    return { status: state.status, hands, totals, final };
  }

  // ---- Live connections ----------------------------------------------------

  /**
   * Register a player's socket. Returns false, registering nothing, when the table was deleted
   * after the socket's handshake looked it up.
   */
  connect(tableId: string, playerId: string, conn: Connection): boolean {
    if (!this.tableExists(tableId)) return false;
    let conns = this.connections.get(tableId);
    if (!conns) this.connections.set(tableId, (conns = new Map()));
    const previous = conns.get(playerId);
    conns.set(playerId, conn);
    if (previous && previous !== conn) {
      // Only the newest connection may act for a seat.
      previous.emit('superseded');
      previous.disconnect();
    }
    let state: TableState | undefined;
    try {
      state = this.load(tableId);
    } catch {
      state = undefined;
    }
    const now = () => this.now().toISOString();
    if (state && seatOf(state, playerId)?.sittingOut === 'disconnected') {
      // Sat out by the server while away: deal them in again now that they are back.
      this.runSystem(tableId, `back-${playerId}-${state.version}`, 'return', (s) => returnAfterReconnect(s, playerId));
      state = this.states.get(tableId);
    }
    if (state?.status === 'paused' && state.pauseReason === 'disconnect' && this.everyoneConnected(tableId, state)) {
      this.runSystem(tableId, `resume-${state.version}`, 'resume', (s) => resumeAfterReconnect(s, now()));
    } else {
      this.broadcast(tableId);
    }
    const latest = this.states.get(tableId);
    if (latest) this.scheduleDeal(latest);
    // Back in time: their turn clock stops (the saved deadline is kept, not reset).
    this.syncTurnClock(tableId);
    return true;
  }

  disconnect(tableId: string, playerId: string, conn: Connection): void {
    const conns = this.connections.get(tableId);
    if (this.closing || !conns || conns.get(playerId) !== conn) return;
    conns.delete(playerId);
    // Play never pauses for a disconnect: if it is (or becomes) their turn, the turn clock runs.
    // Between hands, disconnected players are sat out at the next deal.
    this.broadcast(tableId);
    this.syncTurnClock(tableId);
  }

  private everyoneConnected(tableId: string, state: TableState): boolean {
    return participantIds(state).every((id) => this.isConnected(tableId, id));
  }

  isConnected(tableId: string, playerId: string): boolean {
    return this.connections.get(tableId)?.has(playerId) ?? false;
  }

  isCurrentConnection(tableId: string, playerId: string, conn: Connection): boolean {
    return this.connections.get(tableId)?.get(playerId) === conn;
  }

  viewFor(tableId: string, playerId: string): PlayerView {
    const state = this.load(tableId);
    return projectPlayerView(state, playerId, (id) => this.isConnected(tableId, id));
  }

  // ---- Observers (read-only; never see hole cards; do not affect pausing) ----

  observerView(tableId: string): PlayerView {
    return projectPlayerView(this.load(tableId), null, (id) => this.isConnected(tableId, id));
  }

  /** 'missing' (nothing registered) when the table was deleted after the socket's handshake looked it up. */
  connectObserver(tableId: string, conn: Connection): 'ok' | 'full' | 'missing' {
    if (!this.tableExists(tableId)) return 'missing';
    let set = this.observers.get(tableId);
    if (set && set.size >= MAX_OBSERVERS_PER_TABLE) return 'full';
    if (!set) this.observers.set(tableId, (set = new Set()));
    set.add(conn);
    conn.emit('state', this.observerView(tableId));
    return 'ok';
  }

  disconnectObserver(tableId: string, conn: Connection): void {
    this.observers.get(tableId)?.delete(conn);
  }

  // ---- Commands --------------------------------------------------------------

  handleCommand(tableId: string, actorId: string, raw: unknown): CommandResult {
    const request = parseCommand(raw);
    if (!request) return { ok: false, code: 'invalid', error: 'Malformed command' };

    const prior = this.db
      .prepare('SELECT outcome_json FROM commands WHERE table_id = ? AND actor_id = ? AND command_id = ?')
      .get(tableId, actorId, request.commandId) as { outcome_json: string } | undefined;
    if (prior) return { ...(JSON.parse(prior.outcome_json) as CommandResult), duplicate: true };

    let state: TableState;
    try {
      state = this.load(tableId);
    } catch (err) {
      return { ok: false, code: 'unavailable', error: (err as Error).message };
    }
    // Turn actions and start/resume depend on the exact table state, so a stale client is
    // asked to refresh. Preferences, seat changes, rebuys and pause/end requests are
    // validated against the current state instead (and deduplicated by command id).
    const versionSensitive =
      request.payload.kind === 'player' ||
      (request.payload.kind === 'host' && (request.payload.action === 'start' || request.payload.action === 'resume'));
    if (versionSensitive && request.expectedVersion !== state.version) {
      return { ok: false, code: 'stale', error: 'The table has changed; refreshing.' };
    }

    const now = this.now().toISOString();
    const { payload } = request;
    const connected = (id: string) => this.isConnected(tableId, id);
    let next: TableState;
    let commandType: string;
    let amount: number | null = null;
    try {
      if (payload.kind === 'player') {
        commandType = payload.action.type;
        amount = payload.action.amount ?? null;
        next = applyPlayerAction(state, actorId, payload.action, now);
      } else if (payload.kind === 'preference') {
        commandType = payload.showCards ? 'showCards' : 'hideCards';
        next = setShowCards(state, actorId, payload.showCards);
      } else if (payload.kind === 'seat') {
        commandType = payload.action;
        next =
          payload.action === 'sitOut'
            ? sitOut(state, actorId)
            : payload.action === 'return'
              ? returnToPlay(state, actorId)
              : leaveTable(state, actorId, now);
      } else if (payload.kind === 'rebuy') {
        commandType = payload.amount === null ? 'cancelRebuy' : 'requestRebuy';
        amount = payload.amount;
        next = payload.amount === null ? cancelRebuy(state, actorId, now) : requestRebuy(state, actorId, payload.amount, now);
      } else if (payload.kind === 'rebuyDecision') {
        commandType = payload.approve ? 'approveRebuy' : 'declineRebuy';
        next = decideRebuy(state, actorId, payload.requestId, payload.approve, now);
      } else if (payload.kind === 'removePlayer') {
        commandType = 'removePlayer';
        next = removePlayer(state, actorId, payload.playerId, now);
      } else {
        commandType = payload.action;
        if (payload.action === 'start') {
          // Players who are not connected are sat out rather than dealt in.
          next = startSession(sitOutDisconnected(state, connected), actorId, this.newDeck(), now);
        } else if (payload.action === 'resume') {
          // Players who are still away get fresh turn clocks; nobody has to reconnect first.
          next = resumeTable(state, actorId, now);
        } else if (payload.action === 'pauseAfterHand') {
          next = requestPause(state, actorId);
        } else {
          next = requestEnd(state, actorId, now);
        }
      }
    } catch (err) {
      if (err instanceof EngineError) return { ok: false, code: err.code, error: err.message };
      throw err;
    }
    if (next === state) return { ok: true, version: state.version };

    try {
      const committed = this.commit(state, next, {
        actorId,
        commandId: request.commandId,
        commandType,
        amount,
        handNumber: state.hand?.handNumber ?? null,
      });
      this.afterCommit(committed);
      // Removing someone the table was paused for may mean everyone left in the hand is now here.
      if (
        payload.kind === 'removePlayer' &&
        committed.status === 'paused' &&
        committed.pauseReason === 'disconnect' &&
        this.everyoneConnected(tableId, committed)
      ) {
        this.runSystem(tableId, `resume-${committed.version}`, 'resume', (s) => resumeAfterReconnect(s, now));
      }
      return { ok: true, version: committed.version };
    } catch (err) {
      this.log(`Commit failed for table ${tableId}: ${(err as Error).message}`);
      return { ok: false, code: 'unavailable', error: 'The action could not be saved. Please retry.' };
    }
  }

  // ---- Internals -------------------------------------------------------------

  private cancelClock(tableId: string): void {
    const timer = this.clockTimers.get(tableId);
    if (timer) clearTimeout(timer);
    this.clockTimers.delete(tableId);
  }

  /**
   * Keep the turn clock in step with connections: start (and persist) a deadline when the player
   * to act is disconnected, and set a timer for it; stop the timer while they are connected.
   * The persisted deadline itself is never reset by reconnecting.
   */
  private syncTurnClock(tableId: string): void {
    this.cancelClock(tableId);
    const state = this.states.get(tableId);
    if (this.closing || !state || state.status !== 'running' || !state.hand || state.hand.toActSeat === null) return;
    const connected = (id: string) => this.isConnected(tableId, id);
    const secondMs = this.options.secondMs ?? 1000;
    const now = this.now().toISOString();
    const armed = armTurnClock(state, connected, now, secondMs);
    if (armed !== state) {
      // Committing comes back here through afterCommit, which then sets the timer.
      this.runSystem(tableId, `clock-${state.version}`, 'turnClock', (s) => armTurnClock(s, connected, now, secondMs));
      return;
    }
    const deadline = turnDeadline(state);
    const toAct = state.seats[state.hand.toActSeat];
    if (!deadline || !toAct || connected(toAct.playerId)) return;
    const timer = setTimeout(() => {
      this.clockTimers.delete(tableId);
      const at = this.states.get(tableId);
      if (!at) return;
      this.runSystem(tableId, `timeout-${at.version}`, 'timeout', (s) =>
        applyTurnTimeout(s, connected, this.now().toISOString(), secondMs),
      );
      // Fired a little early, so nothing changed: wait for the rest of the deadline.
      if (this.states.get(tableId) === at) this.syncTurnClock(tableId);
    }, Math.max(0, Date.parse(deadline) - this.now().getTime()));
    this.clockTimers.set(tableId, timer);
  }

  private newDeck(): Card[] {
    return shuffleDeck(this.randomInt);
  }

  private runSystem(
    tableId: string,
    commandId: string,
    commandType: string,
    transition: (state: TableState) => TableState,
  ): void {
    // A timer or reconnect racing a deletion must not act on (or log errors for) a removed table.
    if (!this.tableExists(tableId)) return;
    const exists = this.db
      .prepare("SELECT 1 FROM commands WHERE table_id = ? AND actor_id = 'system' AND command_id = ?")
      .get(tableId, commandId);
    if (exists) return;
    try {
      const state = this.load(tableId);
      const next = transition(state);
      if (next === state) {
        this.broadcast(tableId);
        return;
      }
      const committed = this.commit(state, next, {
        actorId: 'system',
        commandId,
        commandType,
        handNumber: state.hand?.handNumber ?? null,
      });
      this.afterCommit(committed);
    } catch (err) {
      if (!(err instanceof EngineError)) this.log(`System ${commandType} failed for ${tableId}: ${(err as Error).message}`);
      this.broadcast(tableId);
    }
  }

  private afterCommit(state: TableState): void {
    this.broadcast(state.tableId);
    const existing = this.timers.get(state.tableId);
    if (existing) clearTimeout(existing);
    this.timers.delete(state.tableId);
    this.scheduleDeal(state);
    this.syncTurnClock(state.tableId);
  }

  /**
   * Deal the next hand after the usual delay, if one can be dealt and none is scheduled.
   * With fewer than two players able to play nothing is scheduled: the next join, return,
   * applied rebuy, or reconnect arrives back here.
   */
  private scheduleDeal(state: TableState): void {
    if (!canDealNextHand(state) || this.timers.has(state.tableId) || this.closing) return;
    const handNumber = state.handsCompleted + 1;
    const timer = setTimeout(() => {
      this.timers.delete(state.tableId);
      // Version in the id: after a failed attempt (e.g. too few players connected), a later one can still deal.
      this.runSystem(state.tableId, `deal-${handNumber}-${state.version}`, 'deal', (s) =>
        startNextHand(sitOutDisconnected(s, (id) => this.isConnected(state.tableId, id)), this.newDeck(), this.now().toISOString()),
      );
    }, this.options.nextHandDelayMs);
    this.timers.set(state.tableId, timer);
  }

  private broadcast(tableId: string): void {
    const state = this.states.get(tableId);
    const conns = this.connections.get(tableId) ?? new Map<string, Connection>();
    if (!state) return;
    for (const [playerId, conn] of conns) {
      if (!seatOf(state, playerId)) {
        // This player left the table: close their live view (they can still open results).
        conns.delete(playerId);
        conn.emit('left');
        conn.disconnect();
        continue;
      }
      conn.emit('state', projectPlayerView(state, playerId, (id) => this.isConnected(tableId, id)));
    }
    const watching = this.observers.get(tableId);
    if (watching?.size) {
      const view = projectPlayerView(state, null, (id) => this.isConnected(tableId, id));
      for (const conn of watching) conn.emit('state', view);
    }
  }

  private tableIdForInvite(inviteId: string): string | null {
    const row = this.db.prepare('SELECT id FROM game_tables WHERE invite_id = ?').get(inviteId) as
      | { id: string }
      | undefined;
    return row?.id ?? null;
  }

  tableIdFor(inviteId: string): string | null {
    return this.tableIdForInvite(inviteId);
  }

  private load(tableId: string): TableState {
    const cached = this.states.get(tableId);
    if (cached) return cached;
    const row = this.db
      .prepare('SELECT state_json, state_version, engine_schema_version FROM game_tables WHERE id = ?')
      .get(tableId) as { state_json: string; state_version: number; engine_schema_version: number } | undefined;
    if (!row) throw new RequestError(404, 'Table not found');
    // Older snapshots are upgraded explicitly; unknown versions throw rather than
    // starting a replacement hand.
    const state = upgradeState(JSON.parse(row.state_json), row.engine_schema_version);
    if (state.version !== row.state_version) throw new Error('Saved game state version mismatch');
    this.states.set(tableId, state);
    return state;
  }

  private insertPlayer(
    tableId: string,
    playerId: string,
    seat: number,
    name: string,
    credential: string,
    isHost: boolean,
    stack: number,
    now: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO players (id, table_id, seat, display_name, name_key, credential_hash, is_host, stack, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(playerId, tableId, seat, name, name.toLocaleLowerCase(), hashCredential(credential), isHost ? 1 : 0, stack, now);
    this.db
      .prepare(`INSERT INTO buy_ins (table_id, player_id, kind, amount, created_at) VALUES (?, ?, 'initial', ?, ?)`)
      .run(tableId, playerId, stack, now);
  }

  /**
   * Persist a transition atomically: state snapshot, command outcome, and any
   * settlement or session results. In-memory state changes only after commit.
   */
  private commit(
    prev: TableState,
    next: TableState,
    meta: { actorId: string; commandId: string; commandType: string; amount?: number | null; handNumber?: number | null },
    extra?: () => void,
  ): TableState {
    const committed: TableState = { ...next, version: prev.version + 1 };
    const now = this.now().toISOString();
    const tableId = prev.tableId;
    const outcome: CommandResult = { ok: true, version: committed.version };

    this.db.transaction(() => {
      extra?.();
      const updated = this.db
        .prepare(
          `UPDATE game_tables SET state_json = ?, status = ?, state_version = ?, engine_schema_version = ?, updated_at = ?,
             ended_at = CASE WHEN ? = 'ended' THEN COALESCE(ended_at, ?) ELSE ended_at END
           WHERE id = ? AND state_version = ?`,
        )
        .run(JSON.stringify(committed), committed.status, committed.version, ENGINE_SCHEMA_VERSION, now,
          committed.status, now, tableId, prev.version);
      if (updated.changes !== 1) throw new Error('Table state changed concurrently');

      this.db
        .prepare(
          `INSERT INTO commands (table_id, actor_id, command_id, hand_number, command_type, amount, resulting_version,
             outcome_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(tableId, meta.actorId, meta.commandId, meta.handNumber ?? null, meta.commandType, meta.amount ?? null,
          committed.version, JSON.stringify(outcome), now);

      if (committed.handsCompleted > prev.handsCompleted && committed.lastHand) {
        this.recordHand(tableId, committed, committed.lastHand);
      }
      if (!committed.hand) {
        const setStack = this.db.prepare('UPDATE players SET stack = ? WHERE id = ?');
        for (const seat of committed.seats) if (seat) setStack.run(seat.stack, seat.playerId);
      }
      this.recordRebuysAndDepartures(tableId, prev, committed, now);
      if (committed.status === 'ended' && prev.status !== 'ended') {
        this.recordSessionResults(tableId, committed, now);
      }
    })();

    this.states.set(tableId, committed);
    return committed;
  }

  private recordHand(tableId: string, state: TableState, summary: HandSummary): void {
    const info = this.db
      .prepare(
        `INSERT INTO hands (table_id, hand_number, button_seat, board_json, summary_json, completed_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(tableId, summary.handNumber, summary.buttonSeat, JSON.stringify(summary.board), JSON.stringify(summary),
        summary.completedAt);
    const handId = info.lastInsertRowid;
    const insert = this.db.prepare(
      'INSERT INTO hand_awards (hand_id, pot_index, kind, player_id, amount) VALUES (?, ?, ?, ?, ?)',
    );
    for (const award of summary.awards) {
      for (const w of award.winners) if (w.amount > 0) insert.run(handId, award.potIndex, 'pot', w.playerId, w.amount);
    }
    for (const r of summary.refunds) insert.run(handId, -1, 'refund', state.seats[r.seat]!.playerId, r.amount);
  }

  /**
   * Record rebuys that became chips in this transition (the unique request id makes a second
   * insert fail rather than add chips twice) and players who left, with their closing stack.
   */
  private recordRebuysAndDepartures(tableId: string, prev: TableState, next: TableState, now: string): void {
    const wasApplied = new Set(prev.rebuys.filter((r) => r.status === 'applied').map((r) => r.id));
    const insert = this.db.prepare(
      `INSERT INTO buy_ins (table_id, player_id, kind, amount, approved_by, created_at, request_id)
       VALUES (?, ?, 'rebuy', ?, ?, ?, ?)`,
    );
    for (const r of next.rebuys) {
      if (r.status === 'applied' && !wasApplied.has(r.id)) insert.run(tableId, r.playerId, r.amount, r.approvedBy ?? null, r.appliedAt ?? now, r.id);
    }
    const alreadyLeft = new Set(prev.departed.map((d) => d.playerId));
    const markLeft = this.db.prepare('UPDATE players SET stack = ?, left_at = ? WHERE id = ? AND left_at IS NULL');
    for (const d of next.departed) {
      if (!alreadyLeft.has(d.playerId)) markLeft.run(d.closingStack, d.leftAt, d.playerId);
    }
  }

  private recordSessionResults(tableId: string, state: TableState, now: string): void {
    const players = this.db
      .prepare(
        `SELECT p.id, p.stack, p.left_at AS leftAt,
           COALESCE(SUM(CASE WHEN b.kind = 'initial' THEN b.amount END), 0) AS initial,
           COALESCE(SUM(CASE WHEN b.kind = 'rebuy' THEN b.amount END), 0) AS rebuys
         FROM players p LEFT JOIN buy_ins b ON b.player_id = p.id
         WHERE p.table_id = ? GROUP BY p.id`,
      )
      .all(tableId) as { id: string; stack: number; leftAt: string | null; initial: number; rebuys: number }[];
    const insert = this.db.prepare(
      `INSERT INTO session_results (table_id, player_id, initial_allocation, rebuys, closing_stack, net_result, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    let net = 0;
    for (const p of players) {
      // Seated players close with their final stack; departed players with what they left with.
      const closing = p.leftAt ? p.stack : (seatOf(state, p.id)?.stack ?? p.stack);
      const result = closing - p.initial - p.rebuys;
      net += result;
      insert.run(tableId, p.id, p.initial, p.rebuys, closing, result, now);
    }
    if (net !== 0) throw new Error('Session results do not reconcile to zero');
  }
}

function isInviteCollision(err: unknown): boolean {
  const e = err as { code?: string; message?: string };
  return e?.code === 'SQLITE_CONSTRAINT_UNIQUE' && /game_tables\.invite_id/.test(e.message ?? '');
}

function parseSettings(raw: unknown): TableSettings {
  if (!raw || typeof raw !== 'object') throw new RequestError(400, 'Table settings are required');
  const r = raw as Record<string, unknown>;
  const numbers = { startingStack: r.startingStack, smallBlind: r.smallBlind, bigBlind: r.bigBlind };
  for (const [key, value] of Object.entries(numbers)) {
    if (!Number.isSafeInteger(value) || (value as number) <= 0) {
      throw new RequestError(400, `${key} must be a positive whole number`);
    }
  }
  if (r.allowRebuys !== undefined && typeof r.allowRebuys !== 'boolean') {
    throw new RequestError(400, 'allowRebuys must be true or false');
  }
  for (const key of ['turnSeconds', 'graceSeconds'] as const) {
    if (r[key] !== undefined && !Number.isSafeInteger(r[key])) throw new RequestError(400, `${key} must be a whole number of seconds`);
  }
  // Off unless the host explicitly turns it on; the engine validates the turn time's range.
  return {
    ...(numbers as Pick<TableSettings, 'startingStack' | 'smallBlind' | 'bigBlind'>),
    allowRebuys: r.allowRebuys === true,
    turnSeconds: (r.turnSeconds as number | undefined) ?? DEFAULT_TURN_SECONDS,
    graceSeconds: (r.graceSeconds as number | undefined) ?? DISCONNECT_GRACE_SECONDS,
  };
}
