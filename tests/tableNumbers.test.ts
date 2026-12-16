import { describe, expect, it } from 'vitest';
import { isInviteId, randomTableNumber } from '../src/server/auth';
import { openDatabase, type DB } from '../src/server/db';
import { DEFAULT_RETENTION_MS, MAX_TABLE_NUMBER_ATTEMPTS, RequestError, TableService, type TableServiceOptions } from '../src/server/tableService';
import type { CommandPayload } from '../src/shared/types';

const SETTINGS = { startingStack: 1000, smallBlind: 5, bigBlind: 10 };
const T0 = new Date('2026-06-01T12:00:00.000Z');

function setup(options: Partial<TableServiceOptions> = {}) {
  const db = openDatabase(':memory:');
  let now = T0;
  const service = new TableService(db, { nextHandDelayMs: 1e9, randomInt: () => 0, log: () => {}, now: () => now, ...options });
  return { db, service, setNow: (d: Date) => (now = d) };
}

const count = (db: DB, table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

describe('table numbers', () => {
  it('are random six-digit numbers without a leading zero', () => {
    for (let i = 0; i < 2000; i++) expect(randomTableNumber()).toMatch(/^[1-9]\d{5}$/);
    const { service } = setup();
    const invites = Array.from({ length: 50 }, (_, i) => service.createTable(`Host ${i}`, SETTINGS).inviteId);
    for (const invite of invites) expect(invite).toMatch(/^[1-9]\d{5}$/);
    expect(new Set(invites).size).toBe(50);
  });

  it('retry when a number is already used by a retained table', () => {
    const candidates = ['123456', '123456', '123456', '654321'];
    const { service, db } = setup({ tableNumber: () => candidates.shift()! });
    expect(service.createTable('A', SETTINGS).inviteId).toBe('123456');
    expect(service.createTable('B', SETTINGS).inviteId).toBe('654321');
    expect(candidates).toEqual([]);
    expect(count(db, 'game_tables')).toBe(2);
  });

  it('report exhaustion after a bounded number of attempts without partial writes', () => {
    let calls = 0;
    const { service, db } = setup({ tableNumber: () => (calls++, '555555') });
    service.createTable('A', SETTINGS);
    calls = 0;
    let error: unknown;
    try {
      service.createTable('B', SETTINGS);
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(RequestError);
    expect(error).toMatchObject({ status: 503, message: expect.stringMatching(/No table numbers are available/) });
    expect(calls).toBe(MAX_TABLE_NUMBER_ATTEMPTS);
    expect(count(db, 'game_tables')).toBe(1);
    expect(count(db, 'players')).toBe(1);
  });

  it('validation accepts six-digit numbers and legacy ids only', () => {
    for (const ok of ['100000', '999999', '483920', 'sD0SJOV68zrHMwYc_j9jkA']) expect(isInviteId(ok)).toBe(true);
    for (const bad of ['012345', '12345', '1234567', '12345a', '', 'short-id', '../../etc', 123456]) expect(isInviteId(bad)).toBe(false);
  });
});

describe('completed-table cleanup', () => {
  /** A table that played one hand and then ended, so every dependent table has rows. */
  function endedTable(service: TableService, name: string) {
    const { inviteId, credential } = service.createTable(name, SETTINGS);
    const guest = service.joinTable(inviteId, `${name} guest`).credential;
    const tableId = service.tableIdFor(inviteId)!;
    const ids = [credential, guest].map((c) => service.authenticate(inviteId, c)!.playerId);
    for (const id of ids) service.connect(tableId, id, { emit: () => {}, disconnect: () => {} });
    let n = 0;
    const send = (playerId: string, payload: CommandPayload) =>
      service.handleCommand(tableId, playerId, {
        commandId: `cleanup-${name}-${n++}`,
        expectedVersion: service.viewFor(tableId, ids[0]).version,
        payload,
      });
    expect(send(ids[0], { kind: 'host', action: 'start' })).toMatchObject({ ok: true });
    const actor = ids.find((id) => service.viewFor(tableId, id).legalActions)!;
    expect(send(actor, { kind: 'player', action: { type: 'fold' } })).toMatchObject({ ok: true });
    expect(send(ids[0], { kind: 'host', action: 'endAfterHand' })).toMatchObject({ ok: true });
    expect(service.viewFor(tableId, ids[0]).status).toBe('ended');
    return { inviteId, tableId, ids };
  }

  it('purges ended tables exactly 24 hours after they end, with all their records', () => {
    const { db, service, setNow } = setup();
    const ended = endedTable(service, 'Old');
    for (const t of ['hands', 'hand_awards', 'commands', 'buy_ins', 'session_results', 'players']) {
      expect(count(db, t)).toBeGreaterThan(0);
    }
    const watcher = { emit: () => {}, disconnect: () => (watcherGone = true) };
    let watcherGone = false;
    let playerGone = false;
    service.connectObserver(ended.tableId, watcher);
    service.connect(ended.tableId, ended.ids[1], { emit: () => {}, disconnect: () => (playerGone = true) });

    setNow(new Date(T0.getTime() + DEFAULT_RETENTION_MS - 1));
    expect(service.purgeExpiredTables()).toBe(0);
    expect(service.tableIdFor(ended.inviteId)).toBe(ended.tableId);

    setNow(new Date(T0.getTime() + DEFAULT_RETENTION_MS));
    expect(service.purgeExpiredTables()).toBe(1);
    expect(service.tableIdFor(ended.inviteId)).toBeNull();
    for (const t of ['game_tables', 'players', 'buy_ins', 'commands', 'hands', 'hand_awards', 'session_results']) {
      expect(count(db, t)).toBe(0);
    }
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(watcherGone && playerGone).toBe(true);
    expect(() => service.viewFor(ended.tableId, ended.ids[0])).toThrow(/not found/i);
    expect(() => service.tableInfo(ended.inviteId)).toThrow();
  });

  it('never purges waiting, running or paused tables, however old', () => {
    const { db, service, setNow } = setup();
    const waiting = service.createTable('Waiting', SETTINGS).inviteId;
    const running = service.createTable('Running', SETTINGS);
    service.joinTable(running.inviteId, 'Guest');
    const runningId = service.tableIdFor(running.inviteId)!;
    const hostId = service.authenticate(running.inviteId, running.credential)!.playerId;
    for (const seat of service.viewFor(runningId, hostId).seats) {
      if (seat) service.connect(runningId, seat.playerId, { emit: () => {}, disconnect: () => {} });
    }
    expect(service.handleCommand(runningId, hostId, {
      commandId: 'start-running-1',
      expectedVersion: service.viewFor(runningId, hostId).version,
      payload: { kind: 'host', action: 'start' },
    })).toMatchObject({ ok: true });
    const paused = service.createTable('Paused', SETTINGS).inviteId;
    db.prepare("UPDATE game_tables SET status = 'paused' WHERE invite_id = ?").run(paused);
    endedTable(service, 'Ended');

    setNow(new Date(T0.getTime() + 30 * DEFAULT_RETENTION_MS));
    expect(service.purgeExpiredTables()).toBe(1);
    for (const invite of [waiting, running.inviteId, paused]) expect(service.tableIdFor(invite)).not.toBeNull();
    expect(service.viewFor(runningId, hostId).status).toBe('running');
  });

  it('frees the number of a purged table for reuse; old links then reach the new table', () => {
    const numbers = ['222222', '222222'];
    const { service, setNow } = setup({ tableNumber: () => numbers.shift()! });
    const old = endedTable(service, 'First');
    setNow(new Date(T0.getTime() + DEFAULT_RETENTION_MS));
    service.purgeExpiredTables();
    const fresh = service.createTable('Second', SETTINGS);
    expect(fresh.inviteId).toBe(old.inviteId);
    expect(service.tableIdFor('222222')).not.toBe(old.tableId);
    expect(service.tableInfo('222222')).toMatchObject({ status: 'waiting' });
  });
});

describe('admin table deletion (service)', () => {
  type Internals = { states: Map<string, unknown>; connections: Map<string, unknown>; observers: Map<string, unknown>; timers: Map<string, unknown> };
  const internals = (s: TableService) => s as unknown as Internals;
  const conn = () => ({ emit: () => {}, disconnect: () => {} });

  it('rejects a connection that registers after the deletion, without recreating any state', () => {
    const { service } = setup();
    const { inviteId, credential } = service.createTable('Host', SETTINGS);
    const tableId = service.tableIdFor(inviteId)!;
    const playerId = service.authenticate(inviteId, credential)!.playerId;
    expect(service.listOpenTables()[0]).toMatchObject({ inviteId, canDelete: true });

    // A socket that connects after the dashboard listed the table makes the delete fail.
    expect(service.connect(tableId, playerId, conn())).toBe(true);
    expect(() => service.deleteOpenTable(inviteId)).toThrow(expect.objectContaining({ status: 409 }));
    internals(service).connections.delete(tableId); // network loss, as if the socket were gone

    service.deleteOpenTable(inviteId);
    // Handshakes that began before the deletion now complete: they must be refused.
    expect(service.connect(tableId, playerId, conn())).toBe(false);
    expect(service.connectObserver(tableId, conn())).toBe('missing');
    const { states, connections, observers } = internals(service);
    expect([states.has(tableId), connections.has(tableId), observers.has(tableId)]).toEqual([false, false, false]);
    expect(service.listOpenTables()).toEqual([]);
  });

  it('cancels the next-hand timer so it cannot act on or resurrect the deleted table', async () => {
    const logs: string[] = [];
    const { service, db } = setup({ nextHandDelayMs: 30, log: (m) => logs.push(m) });
    const { inviteId, credential } = service.createTable('Host', SETTINGS);
    const guest = service.joinTable(inviteId, 'Guest').credential;
    const tableId = service.tableIdFor(inviteId)!;
    const ids = [credential, guest].map((c) => service.authenticate(inviteId, c)!.playerId);
    for (const id of ids) service.connect(tableId, id, conn());
    let n = 0;
    const send = (playerId: string, payload: CommandPayload) =>
      service.handleCommand(tableId, playerId, { commandId: `timer-test-${n++}`, expectedVersion: service.viewFor(tableId, ids[0]).version, payload });
    expect(send(ids[0], { kind: 'host', action: 'start' })).toMatchObject({ ok: true });
    const actor = ids.find((id) => service.viewFor(tableId, id).legalActions)!;
    expect(send(actor, { kind: 'player', action: { type: 'fold' } })).toMatchObject({ ok: true });
    expect(internals(service).timers.has(tableId)).toBe(true); // the next deal is scheduled

    internals(service).connections.delete(tableId);
    service.deleteOpenTable(inviteId);
    expect(internals(service).timers.has(tableId)).toBe(false);
    await new Promise((r) => setTimeout(r, 80));
    expect(internals(service).states.has(tableId)).toBe(false);
    expect(count(db, 'game_tables')).toBe(0);
    expect(logs.filter((l) => /failed/i.test(l))).toEqual([]);
    expect(logs).toContain(`Admin deleted table ${inviteId}`);
  });
});
