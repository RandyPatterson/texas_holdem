import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { io, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAppServer, type AppServer } from '../src/server/app';
import { backupDatabase, restoreDatabase } from '../src/server/backup';
import Database from 'better-sqlite3';
import { MIGRATIONS, openDatabase } from '../src/server/db';
import { TableService } from '../src/server/tableService';
import type { AdminTableSummary, AdminTablesResponse, CommandPayload, CommandResult, OpenTablesResponse, PlayerView, ResultsResponse, TableSettings } from '../src/shared/types';

let dir: string;
let dbPath: string;
const servers: AppServer[] = [];
const sockets: Socket[] = [];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'holdem-'));
  dbPath = path.join(dir, 'test.sqlite');
});

afterEach(async () => {
  for (const s of sockets.splice(0)) s.disconnect();
  for (const s of servers.splice(0)) await s.close().catch(() => {});
  fs.rmSync(dir, { recursive: true, force: true });
});

const ADMIN = { username: 'admin', password: 'correct horse battery staple' };

type StartExtra = { commandsPer5s?: number; loginAttemptsPer15Min?: number; adminSessionMs?: number; secondMs?: number };

async function start(file = dbPath, extra: StartExtra = {}): Promise<{ server: AppServer; base: string }> {
  const server = createAppServer({
    adminUsername: ADMIN.username,
    adminPassword: ADMIN.password,
    ...extra,
    databasePath: file,
    allowedOrigins: [],
    cookieSecure: false,
    trustProxy: false,
    nextHandDelayMs: 30,
    clientDir: null,
    log: () => {},
  });
  servers.push(server);
  const port = await server.listen(0);
  return { server, base: `http://127.0.0.1:${port}` };
}

async function stop(server: AppServer) {
  servers.splice(servers.indexOf(server), 1);
  await server.close();
}

function cookieFrom(res: Response): string {
  const header = res.headers.get('set-cookie');
  expect(header).toMatch(/HttpOnly/i);
  expect(header).toMatch(/SameSite=Strict/i);
  return header!.split(';')[0];
}

async function post(base: string, url: string, body: unknown, cookie?: string) {
  return fetch(base + url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
}

/** Logs in as the configured admin and returns the admin cookie (`th_admin=...`). */
async function adminLogin(base: string): Promise<string> {
  const res = await post(base, '/api/auth/login', ADMIN);
  expect(res.status).toBe(200);
  return cookieFrom(res);
}

async function setupTable(base: string, settings: TableSettings = { startingStack: 1000, smallBlind: 10, bigBlind: 20 }) {
  const admin = await adminLogin(base);
  const created = await post(base, '/api/tables', { hostName: 'Hosty', ...settings }, admin);
  expect(created.status).toBe(201);
  const { inviteId } = (await created.json()) as { inviteId: string };
  const hostCookie = cookieFrom(created);
  const joined = await post(base, `/api/tables/${inviteId}/join`, { name: 'Guest' });
  expect(joined.status).toBe(201);
  return { inviteId, hostCookie, guestCookie: cookieFrom(joined) };
}

interface Client {
  socket: Socket;
  views: PlayerView[];
  /** Every raw payload received, for privacy inspection. */
  payloads: string[];
  latest(): PlayerView;
  waitFor(pred: (v: PlayerView) => boolean): Promise<PlayerView>;
  send(payload: CommandPayload, opts?: { commandId?: string; version?: number }): Promise<CommandResult>;
}

let commandCounter = 0;

async function connect(base: string, invite: string, cookie: string): Promise<Client> {
  const socket = io(base, {
    auth: { invite },
    extraHeaders: { cookie },
    transports: ['websocket'],
    reconnection: false,
  });
  sockets.push(socket);
  const views: PlayerView[] = [];
  const payloads: string[] = [];
  const waiters: { pred: (v: PlayerView) => boolean; resolve: (v: PlayerView) => void }[] = [];
  socket.onAny((event, ...args) => payloads.push(`${event}:${JSON.stringify(args)}`));
  socket.on('state', (view: PlayerView) => {
    views.push(view);
    for (const w of [...waiters]) {
      if (w.pred(view)) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve(view);
      }
    }
  });
  const client: Client = {
    socket,
    views,
    payloads,
    latest: () => views[views.length - 1],
    waitFor: (pred) => {
      const current = views[views.length - 1];
      if (current && pred(current)) return Promise.resolve(current);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out waiting for view')), 5000);
        waiters.push({ pred, resolve: (v) => (clearTimeout(timer), resolve(v)) });
      });
    },
    send: (payload, opts = {}) =>
      socket.emitWithAck('command', {
        commandId: opts.commandId ?? `cmd-${++commandCounter}-${Date.now()}`,
        expectedVersion: opts.version ?? views[views.length - 1].version,
        payload,
      }),
  };
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('connect_error', reject);
  });
  await client.waitFor(() => true);
  return client;
}

const player = (type: 'fold' | 'check' | 'call' | 'raise' | 'allIn', amount?: number): CommandPayload => ({
  kind: 'player',
  action: { type, ...(amount !== undefined ? { amount } : {}) },
});
const host = (action: 'start' | 'resume' | 'endAfterHand' | 'pauseAfterHand'): CommandPayload => ({ kind: 'host', action });

/** Whoever is to act checks or calls until the hand completes. */
async function checkDown(a: Client, b: Client, handNumber: number) {
  for (let i = 0; i < 20; i++) {
    if (a.latest().handsCompleted >= handNumber) return;
    const actor = [a, b].find((c) => c.latest().legalActions);
    if (!actor) {
      await new Promise((r) => setTimeout(r, 20));
      continue;
    }
    const legal = actor.latest().legalActions!;
    const result = await actor.send(player(legal.canCheck ? 'check' : 'call'));
    expect(result.ok).toBe(true);
    await a.waitFor((v) => v.version >= (result as { version: number }).version);
    await b.waitFor((v) => v.version >= (result as { version: number }).version);
  }
  throw new Error('Hand did not complete');
}

describe('table HTTP API', () => {
  it('validates input, limits seats, and protects results', async () => {
    const { base } = await start();
    const admin = await adminLogin(base);
    expect((await post(base, '/api/tables', { hostName: '', startingStack: 100, smallBlind: 1, bigBlind: 2 }, admin)).status).toBe(400);
    expect((await post(base, '/api/tables', { hostName: 'A', startingStack: 100, smallBlind: 2, bigBlind: 2 }, admin)).status).toBe(400);
    expect((await post(base, '/api/tables', { hostName: 'A'.repeat(21), startingStack: 100, smallBlind: 1, bigBlind: 2 }, admin)).status).toBe(400);

    const { inviteId, hostCookie } = await setupTable(base);
    for (let i = 3; i <= 9; i++) {
      expect((await post(base, `/api/tables/${inviteId}/join`, { name: `Player ${i}` })).status).toBe(201);
    }
    const tenth = await post(base, `/api/tables/${inviteId}/join`, { name: 'Tenth' });
    expect(tenth.status).toBe(409);
    expect(((await tenth.json()) as { error: string }).error).toMatch(/full/);

    const info = await (await fetch(`${base}/api/tables/${inviteId}`)).json();
    expect(info).toMatchObject({ seatsTaken: 9, maxSeats: 9, joinable: false, seated: false, message: 'This table is full.' });
    const hostInfo = await (await fetch(`${base}/api/tables/${inviteId}`, { headers: { cookie: hostCookie } })).json();
    expect(hostInfo.seated).toBe(true);

    expect((await fetch(`${base}/api/tables/doesnotexist000000`)).status).toBe(404);
    expect((await fetch(`${base}/api/tables/${inviteId}/results`)).status).toBe(403);

    const crossSite = await fetch(`${base}/api/tables`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ hostName: 'X', startingStack: 100, smallBlind: 1, bigBlind: 2 }),
    });
    expect(crossSite.status).toBe(403);
  });

  it('rejects sockets without a valid seat credential', async () => {
    const { base } = await start();
    const { inviteId } = await setupTable(base);
    await expect(connect(base, inviteId, 'th_x=forged')).rejects.toThrow(/not-seated/);
  });

  it('serves six-digit table numbers and keeps legacy invite links working', async () => {
    const { base, server } = await start();
    const { inviteId, hostCookie, guestCookie } = await setupTable(base);
    expect(inviteId).toMatch(/^[1-9]\d{5}$/);
    expect(hostCookie.startsWith(`th_${inviteId}=`)).toBe(true);
    expect((await fetch(`${base}/api/tables/000000`)).status).toBe(404);
    const unused = inviteId === '999999' ? '100000' : String(Number(inviteId) + 1);
    expect((await fetch(`${base}/api/tables/${unused}`)).status).toBe(404);

    // A table created before table numbers keeps its original long invite id.
    const legacy = 'LegacyInvite_0123456789';
    server.db.prepare('UPDATE game_tables SET invite_id = ? WHERE invite_id = ?').run(legacy, inviteId);
    const asLegacy = (cookie: string) => cookie.replace(`th_${inviteId}=`, `th_${legacy}=`);
    const info = await (await fetch(`${base}/api/tables/${legacy}`, { headers: { cookie: asLegacy(hostCookie) } })).json();
    expect(info).toMatchObject({ seated: true, seatsTaken: 2 });
    const h = await connect(base, legacy, asLegacy(hostCookie));
    await connect(base, legacy, asLegacy(guestCookie));
    const watcher = io(base, { auth: { invite: legacy, observer: true }, transports: ['websocket'], reconnection: false });
    sockets.push(watcher);
    const seen = new Promise<PlayerView>((resolve) => watcher.once('state', resolve));
    expect(await h.send(host('start'))).toMatchObject({ ok: true });
    expect((await seen).youSeat).toBe(-1);
  });
});

describe('heads-up game over sockets', () => {
  it('plays hands end to end without leaking private cards and saves results', async () => {
    const { base } = await start();
    const { inviteId, hostCookie, guestCookie } = await setupTable(base);
    const h = await connect(base, inviteId, hostCookie);
    const g = await connect(base, inviteId, guestCookie);

    expect((await g.send(host('start'))).ok).toBe(false); // only the host may start
    expect((await h.send(host('start'))).ok).toBe(true);
    await h.waitFor((v) => v.hand?.handNumber === 1);
    await g.waitFor((v) => v.hand?.handNumber === 1);

    // Hand 1: checked down to showdown.
    const hostCards1 = h.latest().seats[h.latest().youSeat]!.holeCards!;
    const guestCards1 = g.latest().seats[g.latest().youSeat]!.holeCards!;
    await checkDown(h, g, 1);
    const afterShowdown = await g.waitFor((v) => v.handsCompleted === 1);
    expect(afterShowdown.lastHand!.reveals).toHaveLength(2);

    // Hand 2 (dealt automatically): the button folds preflop.
    const hand2 = await h.waitFor((v) => v.hand?.handNumber === 2);
    await g.waitFor((v) => v.hand?.handNumber === 2);
    const hostCards2 = hand2.seats[hand2.youSeat]!.holeCards!;
    const actor = h.latest().legalActions ? h : g;
    expect((await actor.send(player('fold'))).ok).toBe(true);
    await h.waitFor((v) => v.handsCompleted === 2);
    await g.waitFor((v) => v.handsCompleted === 2);
    expect(g.latest().lastHand!.reveals).toEqual([]);

    // Privacy: inspect every payload for the hand it describes, ignoring the
    // previous hand's (legitimately public) summary while a new hand is live.
    const parsed = (c: Client) =>
      c.payloads
        .filter((p) => p.startsWith('state:'))
        .map((p) => (JSON.parse(p.slice('state:'.length)) as PlayerView[])[0])
        .map((view) => ({ view, raw: JSON.stringify({ ...view, lastHand: view.hand ? null : view.lastHand }) }));
    const isHand = (v: PlayerView | undefined, n: number) =>
      !!v && (v.hand?.handNumber === n || (!v.hand && v.lastHand?.handNumber === n));
    for (const c of [h, g]) for (const p of c.payloads) expect(p).not.toMatch(/"deck"|"burns"/);
    for (const { raw, view } of parsed(g)) {
      if (view?.hand?.handNumber === 1) for (const c of hostCards1) expect(raw).not.toContain(`"${c}"`);
      if (isHand(view, 2)) for (const c of hostCards2) expect(raw).not.toContain(`"${c}"`);
    }
    for (const { raw, view } of parsed(h)) {
      if (view?.hand?.handNumber === 1) for (const c of guestCards1) expect(raw).not.toContain(`"${c}"`);
    }

    // Saved results reconcile to the initial allocations.
    const res = await fetch(`${base}/api/tables/${inviteId}/results`, { headers: { cookie: guestCookie } });
    const results = (await res.json()) as ResultsResponse;
    expect(results.hands.map((x) => x.handNumber)).toEqual([2, 1]);
    expect(results.totals.reduce((s, t) => s + t.netResult, 0)).toBe(0);
    expect(results.totals.reduce((s, t) => s + t.closingStack, 0)).toBe(2000);
    expect(JSON.stringify(results.hands[0])).not.toMatch(/"deck"/);
  });

  it('applies a repeated command once and rejects stale versions', async () => {
    const { base, server } = await start();
    const { inviteId, hostCookie, guestCookie } = await setupTable(base);
    const h = await connect(base, inviteId, hostCookie);
    const g = await connect(base, inviteId, guestCookie);
    await h.send(host('start'));
    const view = await h.waitFor((v) => !!v.legalActions);
    const stackBefore = view.seats[view.youSeat]!.stack;

    const first = await h.send(player('raise', 100), { commandId: 'raise-once-1' });
    expect(first).toMatchObject({ ok: true });
    const again = await h.send(player('raise', 100), { commandId: 'raise-once-1', version: view.version });
    expect(again).toMatchObject({ ok: true, duplicate: true, version: (first as { version: number }).version });
    const after = await h.waitFor((v) => v.version === (first as { version: number }).version);
    expect(after.seats[after.youSeat]!.stack).toBe(stackBefore - 90);

    const stale = await g.send(player('call'), { version: view.version });
    expect(stale).toMatchObject({ ok: false, code: 'stale' });
    const count = server.db.prepare("SELECT COUNT(*) AS n FROM commands WHERE command_id = 'raise-once-1'").get() as { n: number };
    expect(count.n).toBe(1);
  });

  it('keeps playing through a disconnect and restores the same seat and cards on reconnect', async () => {
    const { base } = await start();
    const { inviteId, hostCookie, guestCookie } = await setupTable(base);
    const h = await connect(base, inviteId, hostCookie);
    let g = await connect(base, inviteId, guestCookie);
    await h.send(host('start'));
    const before = await g.waitFor((v) => v.hand?.handNumber === 1);
    const cards = before.seats[before.youSeat]!.holeCards;

    g.socket.disconnect();
    const away = await h.waitFor((v) => v.seats[before.youSeat]?.connected === false);
    expect(away).toMatchObject({ status: 'running', notice: null });
    // The host acts; it becomes the disconnected guest's turn, and their clock starts.
    expect(await h.send(player('call'))).toMatchObject({ ok: true });
    const clocked = await h.waitFor((v) => !!v.hand?.turnDeadline);
    expect(Date.parse(clocked.hand!.turnDeadline!) - Date.now()).toBeGreaterThan(20_000);

    g = await connect(base, inviteId, guestCookie);
    expect(g.latest().youSeat).toBe(before.youSeat);
    expect(g.latest().seats[g.latest().youSeat]!.holeCards).toEqual(cards);
    // Back in time: no clock is shown or enforced while they are connected.
    await h.waitFor((v) => v.seats[before.youSeat]!.connected && v.hand!.turnDeadline === null);
    expect(await g.send(player('check'))).toMatchObject({ ok: true });
  });

  it('keeps a restart pause until the host resumes', async () => {
    let { base, server } = await start();
    const { inviteId, hostCookie, guestCookie } = await setupTable(base);
    let h = await connect(base, inviteId, hostCookie);
    let g = await connect(base, inviteId, guestCookie);
    await h.send(host('start'));
    await h.waitFor((v) => !!v.legalActions);
    await stop(server);
    ({ base, server } = await start());
    h = await connect(base, inviteId, hostCookie);
    g = await connect(base, inviteId, guestCookie);
    await new Promise((r) => setTimeout(r, 100));
    expect(g.latest()).toMatchObject({ status: 'paused', pauseReason: 'restart' });
    expect(g.latest().notice).toMatch(/host can resume/);
    expect(await h.send(host('resume'))).toMatchObject({ ok: true });
  });

  it('revokes the previous connection when a seat reconnects elsewhere', async () => {
    const { base } = await start();
    const { inviteId, hostCookie } = await setupTable(base);
    const first = await connect(base, inviteId, hostCookie);
    const superseded = new Promise<void>((resolve) => first.socket.once('superseded', () => resolve()));
    await connect(base, inviteId, hostCookie);
    await superseded;
  });

  it('restores the exact hand into a pause after restart and never repeats a command', async () => {
    let { base, server } = await start();
    const { inviteId, hostCookie, guestCookie } = await setupTable(base);
    let h = await connect(base, inviteId, hostCookie);
    let g = await connect(base, inviteId, guestCookie);
    await h.send(host('start'));
    await h.waitFor((v) => !!v.legalActions);
    const raise = await h.send(player('raise', 60), { commandId: 'pre-restart-raise' });
    expect(raise.ok).toBe(true);
    const beforeHost = await h.waitFor((v) => v.version === (raise as { version: number }).version);
    const beforeGuest = await g.waitFor((v) => v.version === (raise as { version: number }).version);

    await stop(server);
    ({ base, server } = await start());
    h = await connect(base, inviteId, hostCookie);
    g = await connect(base, inviteId, guestCookie);

    const restored = g.latest();
    expect(restored.status).toBe('paused');
    expect(restored.pauseReason).toBe('restart');
    expect(restored.hand).toEqual(beforeGuest.hand);
    expect(restored.seats.filter(Boolean).map((s) => s!.stack)).toEqual(beforeGuest.seats.filter(Boolean).map((s) => s!.stack));
    expect(restored.seats[restored.youSeat]!.holeCards).toEqual(beforeGuest.seats[beforeGuest.youSeat]!.holeCards);
    expect(h.latest().seats[h.latest().youSeat]!.holeCards).toEqual(beforeHost.seats[beforeHost.youSeat]!.holeCards);

    // A retry of the pre-restart command returns its saved outcome instead of raising again.
    const retry = await h.send(player('raise', 60), { commandId: 'pre-restart-raise', version: beforeHost.version });
    expect(retry).toMatchObject({ ok: true, duplicate: true });
    expect(await g.send(player('call'))).toMatchObject({ ok: false, code: 'illegal' });

    expect(await h.send(host('resume'))).toMatchObject({ ok: true });
    await g.waitFor((v) => v.status === 'running' && !!v.legalActions);
    expect(g.latest().legalActions!.callAmount).toBe(40);
    expect(await g.send(player('fold'))).toMatchObject({ ok: true });
    const done = await h.waitFor((v) => v.handsCompleted === 1);
    expect(done.seats.filter(Boolean).map((s) => s!.stack)).toEqual([1020, 980]);
  });

  it('ends after the current hand and records final results once', async () => {
    let { base, server } = await start();
    const { inviteId, hostCookie, guestCookie } = await setupTable(base);
    const h = await connect(base, inviteId, hostCookie);
    const g = await connect(base, inviteId, guestCookie);
    await h.send(host('start'));
    await h.waitFor((v) => !!v.legalActions);
    expect(await h.send(host('endAfterHand'))).toMatchObject({ ok: true });
    await h.waitFor((v) => v.endRequested);
    expect(await h.send(player('fold'))).toMatchObject({ ok: true });
    const ended = await g.waitFor((v) => v.status === 'ended');
    expect(ended.handsCompleted).toBe(1);

    await stop(server);
    ({ base, server } = await start());
    const res = await fetch(`${base}/api/tables/${inviteId}/results`, { headers: { cookie: hostCookie } });
    const results = (await res.json()) as ResultsResponse;
    expect(results.final).toBe(true);
    expect(results.totals.map((t) => [t.name, t.initialAllocation, t.closingStack, t.netResult])).toEqual([
      ['Hosty', 1000, 990, -10],
      ['Guest', 1000, 1010, 10],
    ]);
    const rows = server.db.prepare('SELECT COUNT(*) AS n FROM session_results').get() as { n: number };
    expect(rows.n).toBe(2);
  });
});

describe('backup and restore', () => {
  it('restores saved results and game state into a clean server', async () => {
    const { base, server } = await start();
    const { inviteId, hostCookie, guestCookie } = await setupTable(base);
    const h = await connect(base, inviteId, hostCookie);
    const g = await connect(base, inviteId, guestCookie);
    await h.send(host('start'));
    await h.waitFor((v) => !!v.legalActions);
    await h.send(player('fold'));
    await g.waitFor((v) => v.hand?.handNumber === 2);
    const expected = g.latest();

    // Online backup while the server is running.
    const backupPath = path.join(dir, 'backups', 'b1.sqlite');
    await backupDatabase(dbPath, backupPath);
    await stop(server);

    const freshPath = path.join(dir, 'fresh', 'restored.sqlite');
    expect(restoreDatabase(backupPath, freshPath)).toBeNull();
    const restoredServer = await start(freshPath);
    const g2 = await connect(restoredServer.base, inviteId, guestCookie);
    expect(g2.latest().hand).toEqual(expected.hand);
    expect(g2.latest().seats[g2.latest().youSeat]!.holeCards).toEqual(expected.seats[expected.youSeat]!.holeCards);
    const res = await fetch(`${restoredServer.base}/api/tables/${inviteId}/results`, { headers: { cookie: guestCookie } });
    expect(((await res.json()) as ResultsResponse).hands).toHaveLength(1);
  });
});

describe('nine-player table', () => {
  it('plays many hands with nine clients without skipped turns, stuck rounds, leaks, or duplicate settlement', async () => {
    // Bots act instantly, far faster than the per-player limit intended for humans.
    const { base, server } = await start(dbPath, { commandsPer5s: 1000 });
    const created = await post(base, '/api/tables', { hostName: 'Seat0', startingStack: 1000, smallBlind: 5, bigBlind: 10 }, await adminLogin(base));
    const { inviteId } = (await created.json()) as { inviteId: string };
    const cookies = [cookieFrom(created)];
    for (let i = 1; i < 9; i++) cookies.push(cookieFrom(await post(base, `/api/tables/${inviteId}/join`, { name: `Seat${i}` })));
    const clients: Client[] = [];
    for (const cookie of cookies) clients.push(await connect(base, inviteId, cookie));
    await clients[0].waitFor((v) => v.seats.filter(Boolean).length === 9);
    expect((await clients[0].send(host('start'))).ok).toBe(true);

    let seed = 99;
    const rand = (n: number) => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return (((t ^ (t >>> 14)) >>> 0) / 4294967296 * n) | 0;
    };
    const maxVersion = () => Math.max(...clients.map((c) => c.latest().version));
    const synced = async () => {
      const v = maxVersion();
      await Promise.all(clients.map((c) => c.waitFor((x) => x.version >= v)));
    };

    let actions = 0;
    while (clients[0].latest().handsCompleted < 15 && clients[0].latest().status === 'running') {
      await synced();
      const view = clients[0].latest();
      if (!view.hand) {
        await clients[0].waitFor((v) => !!v.hand || v.status !== 'running');
        continue;
      }
      // Exactly one seated client may act, and it is the seat the table says is to act.
      const actors = clients.filter((c) => c.latest().legalActions);
      expect(actors).toHaveLength(1);
      const actor = actors[0];
      expect(actor.latest().youSeat).toBe(view.hand.toActSeat);
      const legal = actor.latest().legalActions!;
      const options: CommandPayload[] = [];
      if (legal.canFold && rand(4) === 0) options.push(player('fold'));
      if (legal.canCheck) options.push(player('check'));
      if (legal.canCall) options.push(player('call'));
      if (legal.raise && rand(3) === 0) options.push(player('raise', legal.raise.min));
      const result = await actor.send(options[rand(options.length)]);
      if (!result.ok) throw new Error(`rejected: ${JSON.stringify(result)} after ${actions} actions`);
      actions++;
      expect(actions).toBeLessThan(2000);
    }
    await synced();
    const final = clients[0].latest();
    expect(final.handsCompleted).toBe(15);

    // Chips are conserved across every seat.
    const total = final.seats.reduce((sum, s) => sum + (s?.stack ?? 0), 0) + (final.hand?.pot ?? 0);
    expect(total).toBe(9000);

    // Each hand settled exactly once, with awards matching the saved summaries.
    const hands = server.db.prepare('SELECT hand_number, summary_json FROM hands ORDER BY hand_number').all() as {
      hand_number: number;
      summary_json: string;
    }[];
    expect(hands.map((h) => h.hand_number)).toEqual(Array.from({ length: final.handsCompleted }, (_, i) => i + 1));
    const awarded = server.db.prepare("SELECT COALESCE(SUM(amount), 0) AS n FROM hand_awards WHERE kind = 'pot'").get() as { n: number };
    const summaryTotal = hands.reduce(
      (sum, h) => sum + (JSON.parse(h.summary_json) as { awards: { amount: number }[] }).awards.reduce((a, p) => a + p.amount, 0),
      0,
    );
    expect(awarded.n).toBe(summaryTotal);

    // No client ever saw another seat's hole cards while that hand was live.
    const ownCards = new Map<string, string[]>(); // `${hand}:${seat}` -> cards
    const liveViews = clients.map((c) =>
      c.payloads
        .filter((p) => p.startsWith('state:'))
        .map((p) => (JSON.parse(p.slice('state:'.length)) as PlayerView[])[0])
        .filter((v) => v.hand),
    );
    liveViews.forEach((views) =>
      views.forEach((v) => {
        const own = v.seats[v.youSeat]!.holeCards;
        if (own) ownCards.set(`${v.hand!.handNumber}:${v.youSeat}`, own);
      }),
    );
    liveViews.forEach((views) =>
      views.forEach((v) => {
        const raw = JSON.stringify({ ...v, lastHand: null });
        for (const [key, cards] of ownCards) {
          const [hand, seat] = key.split(':').map(Number);
          if (hand !== v.hand!.handNumber || seat === v.youSeat) continue;
          for (const c of cards) expect(raw).not.toContain(`"${c}"`);
        }
      }),
    );
    expect(ownCards.size).toBeGreaterThan(9 * Math.min(final.handsCompleted, 3));
  }, 60000);
});

describe('busted players', () => {
  it('do not pause or block the table when they disconnect', () => {
    const db = openDatabase(':memory:');
    const service = new TableService(db, { nextHandDelayMs: 1e9, randomInt: () => 0, log: () => {} });
    const { inviteId, credential: hostCred } = service.createTable('Host', { startingStack: 1000, smallBlind: 5, bigBlind: 10 });
    const creds = [hostCred, service.joinTable(inviteId, 'Two').credential, service.joinTable(inviteId, 'Three').credential];
    const tableId = service.tableIdFor(inviteId)!;
    const ids = creds.map((c) => service.authenticate(inviteId, c)!.playerId);
    const conns = ids.map(() => ({ emit: () => {}, disconnect: () => {} }));
    ids.forEach((id, i) => service.connect(tableId, id, conns[i]));
    let n = 0;
    const send = (seat: number, payload: CommandPayload) =>
      service.handleCommand(tableId, ids[seat], {
        commandId: `cmd-busted-${n++}`,
        expectedVersion: service.viewFor(tableId, ids[0]).version,
        payload,
      });

    expect(send(0, host('start'))).toMatchObject({ ok: true });
    expect(send(0, player('allIn'))).toMatchObject({ ok: true });
    expect(send(1, player('call'))).toMatchObject({ ok: true });
    expect(send(2, player('fold'))).toMatchObject({ ok: true });
    const after = service.viewFor(tableId, ids[0]);
    const busted = after.seats.findIndex((s) => s?.stack === 0);
    expect(busted).toBeGreaterThanOrEqual(0);
    expect(after.status).toBe('running');

    service.disconnect(tableId, ids[busted], conns[busted]);
    expect(service.viewFor(tableId, ids[0]).status).toBe('running');

    // Between hands nobody pauses the table, funded or not: they are sat out at the next deal instead.
    const funded = [0, 1, 2].find((i) => i !== busted)!;
    service.disconnect(tableId, ids[funded], conns[funded]);
    expect(service.viewFor(tableId, ids[0])).toMatchObject({ status: 'running', notice: null });
    service.close();
    db.close();
  });
});

describe('showdown preference over sockets', () => {
  it('applies even with an old version, stays private, and survives a restart', async () => {
    let { base, server } = await start();
    const { inviteId, hostCookie, guestCookie } = await setupTable(base);
    let h = await connect(base, inviteId, hostCookie);
    const g = await connect(base, inviteId, guestCookie);
    await h.send(host('start'));
    const before = await h.waitFor((v) => !!v.hand);
    expect(before.youShowCards).toBe(true);

    // The guest toggles while the table has moved on: a preference is never stale.
    const result = await g.send({ kind: 'preference', showCards: false }, { version: 1 });
    expect(result).toMatchObject({ ok: true });
    await g.waitFor((v) => v.youShowCards === false);
    expect(h.latest().youShowCards).toBe(true);
    for (const p of h.payloads) expect(p).not.toMatch(/"showCards"/);

    // Setting the same value again changes nothing.
    const version = g.latest().version;
    expect(await g.send({ kind: 'preference', showCards: false })).toMatchObject({ ok: true, version });

    await stop(server);
    ({ base, server } = await start());
    const g2 = await connect(base, inviteId, guestCookie);
    expect(g2.latest().youShowCards).toBe(false);
  });
});

describe('observers over sockets', () => {
  it('watch without a seat, cannot act, never receive hole cards, and do not affect pausing', async () => {
    const { base } = await start();
    const { inviteId, hostCookie, guestCookie } = await setupTable(base);
    const observerSocket = io(base, { auth: { invite: inviteId, observer: true }, transports: ['websocket'], reconnection: false });
    sockets.push(observerSocket);
    const observed: PlayerView[] = [];
    observerSocket.on('state', (v: PlayerView) => observed.push(v));
    await new Promise<void>((resolve, reject) => {
      observerSocket.once('connect', () => resolve());
      observerSocket.once('connect_error', reject);
    });

    const h = await connect(base, inviteId, hostCookie);
    const g = await connect(base, inviteId, guestCookie);
    await h.send(host('start'));
    const hand = await h.waitFor((v) => !!v.legalActions);
    const hostCards = hand.seats[hand.youSeat]!.holeCards!;
    const guestCards = (await g.waitFor((v) => !!v.hand)).seats[g.latest().youSeat]!.holeCards!;

    // Observers cannot send commands.
    expect(await observerSocket.emitWithAck('command', { commandId: 'observer-cmd-1', expectedVersion: hand.version, payload: player('fold') })).toMatchObject({
      ok: false,
      code: 'forbidden',
    });

    // Play to an all-in showdown; observers see the board and results but never hole cards.
    await h.send(player('allIn'));
    await g.waitFor((v) => !!v.legalActions);
    await g.send(player('call'));
    await h.waitFor((v) => v.handsCompleted === 1);
    await new Promise((r) => setTimeout(r, 100));
    const final = observed.at(-1)!;
    expect(final.youSeat).toBe(-1);
    expect(final.lastHand!.board).toHaveLength(5);
    expect(final.lastHand!.reveals).toEqual([]);
    for (const v of observed) {
      const json = JSON.stringify(v);
      for (const card of [...hostCards, ...guestCards]) expect(json).not.toContain(`"${card}"`);
    }

    // An observer leaving never pauses the table.
    observerSocket.disconnect();
    await new Promise((r) => setTimeout(r, 100));
    expect(h.latest().status).not.toBe('paused');

    const bad = io(base, { auth: { invite: 'nosuchtable0000000', observer: true }, transports: ['websocket'], reconnection: false });
    sockets.push(bad);
    await expect(new Promise((_, reject) => bad.once('connect_error', reject))).rejects.toThrow(/invalid-table/);
  });
});

describe('admin authentication', () => {
  const settings = { hostName: 'Hosty', startingStack: 1000, smallBlind: 5, bigBlind: 10 };
  const tableCount = (server: AppServer) => (server.db.prepare('SELECT COUNT(*) AS n FROM game_tables').get() as { n: number }).n;
  const playerCount = (server: AppServer) => (server.db.prepare('SELECT COUNT(*) AS n FROM players').get() as { n: number }).n;
  const session = async (base: string, cookie?: string) =>
    (await fetch(`${base}/api/auth/session`, { headers: cookie ? { cookie } : {} })).json();

  /** A rejected create must answer 401 and leave no table, seat, or seat cookie behind. */
  async function expectCreateRejected(server: AppServer, base: string, cookie?: string) {
    const before = [tableCount(server), playerCount(server)];
    const res = await post(base, '/api/tables', settings, cookie);
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: string }).error).toMatch(/Admin login required/);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect([tableCount(server), playerCount(server)]).toEqual(before);
  }

  it('logs in only with the configured credentials, with secure cookie flags and no caching', async () => {
    const { base, server } = await start();
    for (const body of [
      { username: ADMIN.username, password: 'wrong' },
      { username: 'Admin', password: ADMIN.password },
      { username: ADMIN.username },
      {},
    ]) {
      const res = await post(base, '/api/auth/login', body);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: 'Invalid username or password' });
      expect(res.headers.get('set-cookie')).toBeNull();
    }

    const ok = await post(base, '/api/auth/login', ADMIN);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    const header = ok.headers.get('set-cookie')!;
    expect(header).toMatch(/^th_admin=/);
    expect(header).toMatch(/Max-Age=43200/);
    expect(header).not.toMatch(/Secure/); // cookieSecure is false for local http in these tests
    const admin = cookieFrom(ok);
    const body = (await ok.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['authenticated', 'expiresAt']);
    expect(JSON.stringify(body)).not.toContain(admin.split('=')[1]);

    const status = await fetch(`${base}/api/auth/session`, { headers: { cookie: admin } });
    expect(status.headers.get('cache-control')).toBe('no-store');
    expect(await status.json()).toMatchObject({ authenticated: true });
    expect(await session(base)).toEqual({ authenticated: false });

    const created = await post(base, '/api/tables', settings, admin);
    expect(created.status).toBe(201);
    expect(cookieFrom(created)).toMatch(/^th_[1-9]\d{5}=/); // the creator is still seated as host
    expect(tableCount(server)).toBe(1);
  });

  it('rejects missing, forged, logged-out, expired and pre-restart sessions without writing anything', async () => {
    const { base, server } = await start(dbPath, { adminSessionMs: 300 });
    await expectCreateRejected(server, base);
    await expectCreateRejected(server, base, 'th_admin=forged-token-value');

    const loggedOut = await adminLogin(base);
    const out = await post(base, '/api/auth/logout', {}, loggedOut);
    expect(out.headers.get('set-cookie')).toMatch(/^th_admin=;.*Max-Age=0/);
    expect(await session(base, loggedOut)).toEqual({ authenticated: false });
    await expectCreateRejected(server, base, loggedOut);

    const expiring = await adminLogin(base);
    expect((await post(base, '/api/tables', settings, expiring)).status).toBe(201);
    await new Promise((r) => setTimeout(r, 350));
    expect(await session(base, expiring)).toEqual({ authenticated: false });
    await expectCreateRejected(server, base, expiring);

    const beforeRestart = await adminLogin(base);
    await stop(server);
    const restarted = await start(dbPath);
    await expectCreateRejected(restarted.server, restarted.base, beforeRestart);
    expect(tableCount(restarted.server)).toBe(1);
  });

  it('never affects anonymous joining, observing, host controls or reconnects', async () => {
    const { base } = await start();
    const admin = await adminLogin(base);
    const created = await post(base, '/api/tables', settings, admin);
    const { inviteId } = (await created.json()) as { inviteId: string };
    const hostCookie = cookieFrom(created);

    // Logging out leaves the host seat cookie and later play untouched.
    const out = await post(base, '/api/auth/logout', {}, `${admin}; ${hostCookie}`);
    expect(out.headers.get('set-cookie')).not.toContain(`th_${inviteId}`);

    const joined = await post(base, `/api/tables/${inviteId}/join`, { name: 'Guest' });
    expect(joined.status).toBe(201);
    const guestCookie = cookieFrom(joined);
    const watcher = io(base, { auth: { invite: inviteId, observer: true }, transports: ['websocket'], reconnection: false });
    sockets.push(watcher);
    await new Promise((resolve, reject) => (watcher.once('state', resolve), watcher.once('connect_error', reject)));

    const h = await connect(base, inviteId, `${admin}; ${hostCookie}`);
    const g = await connect(base, inviteId, guestCookie);
    expect(await h.send(host('start'))).toMatchObject({ ok: true });
    await g.waitFor((v) => !!v.hand);
    h.socket.disconnect();
    await g.waitFor((v) => v.seats.some((s) => s?.isHost && !s.connected));
    const back = await connect(base, inviteId, hostCookie);
    expect((await back.waitFor((v) => v.status === 'running' && v.seats[v.youSeat]!.connected)).youAreHost).toBe(true);
  });

  it('grants no seat, cards, host controls or results to the admin cookie alone', async () => {
    const { base } = await start();
    const { inviteId } = await setupTable(base);
    const admin = await adminLogin(base);
    expect(await (await fetch(`${base}/api/tables/${inviteId}`, { headers: { cookie: admin } })).json()).toMatchObject({ seated: false });
    expect((await fetch(`${base}/api/tables/${inviteId}/results`, { headers: { cookie: admin } })).status).toBe(403);
    await expect(connect(base, inviteId, admin)).rejects.toThrow(/not-seated/);
  });

  it('throttles login attempts and rejects cross-site or non-JSON logins', async () => {
    const { base } = await start(dbPath, { loginAttemptsPer15Min: 3 });
    const crossSite = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify(ADMIN),
    });
    expect(crossSite.status).toBe(403);
    const form = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `username=${ADMIN.username}&password=x`,
    });
    expect(form.status).toBe(415);

    for (let i = 0; i < 3; i++) expect((await post(base, '/api/auth/login', { ...ADMIN, password: 'nope' })).status).toBe(401);
    const blocked = await post(base, '/api/auth/login', ADMIN);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('set-cookie')).toBeNull();
  });

  it('refuses to start without admin credentials', () => {
    const base = { databasePath: ':memory:', allowedOrigins: [], cookieSecure: false, trustProxy: false, nextHandDelayMs: 30, clientDir: null };
    for (const creds of [
      { adminUsername: '', adminPassword: 'x' },
      { adminUsername: 'admin', adminPassword: '' },
      { adminUsername: '  ', adminPassword: '  ' },
    ]) {
      expect(() => createAppServer({ ...base, ...creds })).toThrow(/Missing required admin configuration/);
    }
  });
});

describe('admin table management', () => {
  const list = (base: string, cookie?: string) => fetch(`${base}/api/admin/tables`, { headers: cookie ? { cookie } : {} });
  const tables = async (base: string, admin: string) => ((await (await list(base, admin)).json()) as AdminTablesResponse).tables;
  const remove = (base: string, invite: string, cookie?: string) =>
    fetch(`${base}/api/admin/tables/${invite}`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: '{}',
    });
  const rowsFor = (server: AppServer, invite: string) => {
    const id = (server.db.prepare('SELECT id FROM game_tables WHERE invite_id = ?').get(invite) as { id: string } | undefined)?.id;
    if (!id) return 0;
    return ['players', 'buy_ins', 'commands', 'hands'].reduce(
      (n, t) => n + (server.db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE table_id = ?`).get(id) as { n: number }).n,
      1,
    );
  };
  async function until(check: () => Promise<boolean>) {
    for (let i = 0; i < 100; i++) {
      if (await check()) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error('Condition not reached');
  }
  const row = async (base: string, admin: string, invite: string) => (await tables(base, admin)).find((t) => t.inviteId === invite);
  function observe(base: string, invite: string, cookie?: string): Promise<Socket> {
    const socket = io(base, { auth: { invite, observer: true }, transports: ['websocket'], reconnection: false, extraHeaders: cookie ? { cookie } : {} });
    sockets.push(socket);
    return new Promise((resolve, reject) => {
      socket.once('state', () => resolve(socket));
      socket.once('connect_error', reject);
    });
  }

  it('publicly lists only open tables, newest first, with current seats and player connections', async () => {
    const { base, server } = await start();
    const empty = await fetch(`${base}/api/tables`);
    expect(empty.status).toBe(200);
    expect(empty.headers.get('cache-control')).toBe('no-store');
    expect(await empty.json()).toEqual({ tables: [] });

    const older = await setupTable(base);
    const newer = await setupTable(base);
    const ended = await setupTable(base);
    server.db.prepare('UPDATE game_tables SET created_at = ? WHERE invite_id = ?').run('2026-01-01T00:00:00.000Z', older.inviteId);
    server.db.prepare('UPDATE game_tables SET created_at = ? WHERE invite_id = ?').run('2026-02-01T00:00:00.000Z', newer.inviteId);
    server.db.prepare("UPDATE game_tables SET status = 'ended' WHERE invite_id = ?").run(ended.inviteId);
    server.db.prepare("UPDATE players SET left_at = ? WHERE table_id = (SELECT id FROM game_tables WHERE invite_id = ?) AND is_host = 0")
      .run('2026-01-02T00:00:00.000Z', older.inviteId);
    await connect(base, newer.inviteId, newer.hostCookie);
    await observe(base, newer.inviteId);

    const response = await fetch(`${base}/api/tables`);
    const { tables: listed } = await response.json() as OpenTablesResponse;
    expect(listed).toEqual([
      {
        createdAt: '2026-02-01T00:00:00.000Z', occupiedSeats: 2, maxSeats: 9, connectedPlayers: 1,
        playerPath: `/t/${newer.inviteId}`, observerPath: `/observe/${newer.inviteId}`,
      },
      {
        createdAt: '2026-01-01T00:00:00.000Z', occupiedSeats: 1, maxSeats: 9, connectedPlayers: 0,
        playerPath: `/t/${older.inviteId}`, observerPath: `/observe/${older.inviteId}`,
      },
    ]);
    expect((await list(base)).status).toBe(401);
    expect((await remove(base, newer.inviteId)).status).toBe(401);
  });

  it('requires an admin session to list or delete, and never caches', async () => {
    const { base, server } = await start(dbPath, { adminSessionMs: 300 });
    const { inviteId } = await setupTable(base);
    const loggedOut = await adminLogin(base);
    await post(base, '/api/auth/logout', {}, loggedOut);
    const expiring = await adminLogin(base);
    await new Promise((r) => setTimeout(r, 350));
    for (const cookie of [undefined, 'th_admin=forged', loggedOut, expiring]) {
      const res = await list(base, cookie);
      expect(res.status).toBe(401);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect((await remove(base, inviteId, cookie)).status).toBe(401);
    }
    expect(rowsFor(server, inviteId)).toBeGreaterThan(1);
    const fresh = await adminLogin(base);
    expect((await list(base, fresh)).headers.get('cache-control')).toBe('no-store');
  });

  it('lists waiting, running and paused tables newest first, including after a restart, but never ended ones', async () => {
    const { base, server } = await start();
    const running = await setupTable(base);
    const legacy = await setupTable(base);
    const ended = await setupTable(base);
    const legacyId = 'LegacyInvite_0123456789';
    server.db.prepare('UPDATE game_tables SET invite_id = ?, created_at = ? WHERE invite_id = ?').run(legacyId, '2026-01-01T00:00:00.000Z', legacy.inviteId);
    server.db.prepare("UPDATE game_tables SET created_at = ? WHERE invite_id = ?").run('2026-02-01T00:00:00.000Z', running.inviteId);
    server.db.prepare("UPDATE game_tables SET status = 'ended', ended_at = ? WHERE invite_id = ?").run('2026-02-02T00:00:00.000Z', ended.inviteId);
    const h = await connect(base, running.inviteId, running.hostCookie);
    await connect(base, running.inviteId, running.guestCookie);
    expect(await h.send(host('start'))).toMatchObject({ ok: true });
    await observe(base, running.inviteId);

    const admin = await adminLogin(base);
    const listed = await tables(base, admin);
    expect(listed.map((t) => [t.inviteId, t.status])).toEqual([
      [running.inviteId, 'running'],
      [legacyId, 'waiting'],
    ]);
    expect(listed[0]).toEqual<AdminTableSummary>({
      inviteId: running.inviteId,
      status: 'running',
      createdAt: '2026-02-01T00:00:00.000Z',
      occupiedSeats: 2,
      maxSeats: 9,
      connectedPlayers: 2,
      connectedObservers: 1,
      playerPath: `/t/${running.inviteId}`,
      observerPath: `/observe/${running.inviteId}`,
      canDelete: false,
    });
    expect(listed[1]).toMatchObject({ playerPath: `/t/${legacyId}`, observerPath: `/observe/${legacyId}`, canDelete: true });
    const json = JSON.stringify(listed);
    for (const secret of [running.hostCookie, running.guestCookie, admin].map((c) => c.split('=')[1])) expect(json).not.toContain(secret);
    expect(json).not.toMatch(/holeCards|deck|state_json|credential/);

    // After a restart the running table comes back paused, and nobody is connected yet.
    for (const s of sockets.splice(0)) s.disconnect();
    await stop(server);
    const restarted = await start(dbPath);
    const afterRestart = await tables(restarted.base, await adminLogin(restarted.base));
    expect(afterRestart.map((t) => [t.inviteId, t.status, t.connectedPlayers, t.connectedObservers, t.canDelete])).toEqual([
      [running.inviteId, 'paused', 0, 0, true],
      [legacyId, 'waiting', 0, 0, true],
    ]);
  });

  it('refuses deletion while a player, an observer or the admin observing is connected, then deletes everything', async () => {
    const { base, server } = await start();
    const { inviteId, hostCookie, guestCookie } = await setupTable(base);
    const admin = await adminLogin(base);

    const h = await connect(base, inviteId, hostCookie);
    expect((await row(base, admin, inviteId))!.canDelete).toBe(false);
    const blocked = await remove(base, inviteId, admin);
    expect(blocked.status).toBe(409);
    expect(((await blocked.json()) as { error: string }).error).toMatch(/1 connected player\(s\) and 0 observer\(s\)/);
    h.socket.disconnect();
    await until(async () => (await row(base, admin, inviteId))!.connectedPlayers === 0);

    const watcher = await observe(base, inviteId);
    expect((await remove(base, inviteId, admin)).status).toBe(409);
    watcher.disconnect();
    await until(async () => (await row(base, admin, inviteId))!.canDelete);

    // The admin's browser also holds the host cookie, but the observer view stays anonymous and still blocks deletion.
    const adminView: PlayerView[] = [];
    const adminWatching = await observe(base, inviteId, `${admin}; ${hostCookie}`);
    adminWatching.on('state', (v: PlayerView) => adminView.push(v));
    adminWatching.emit('sync', (v: PlayerView) => adminView.push(v));
    await until(async () => adminView.length > 0);
    expect(adminView[0]).toMatchObject({ youSeat: -1, youAreHost: false, legalActions: null });
    expect(await row(base, admin, inviteId)).toMatchObject({ connectedPlayers: 0, connectedObservers: 1, canDelete: false });
    expect((await remove(base, inviteId, admin)).status).toBe(409);
    adminWatching.disconnect();
    await until(async () => (await row(base, admin, inviteId))!.canDelete);

    // Occupied seats with nobody connected do not block deletion.
    const done = await remove(base, inviteId, admin);
    expect(done.status).toBe(204);
    expect(await done.text()).toBe('');
    expect(rowsFor(server, inviteId)).toBe(0);
    expect(await row(base, admin, inviteId)).toBeUndefined();
    expect(server.db.pragma('foreign_key_check')).toEqual([]);

    // Stale links and reconnects fail with the missing-table behavior.
    expect((await fetch(`${base}/api/tables/${inviteId}`)).status).toBe(404);
    expect((await post(base, `/api/tables/${inviteId}/join`, { name: 'Late' })).status).toBe(404);
    expect((await fetch(`${base}/api/tables/${inviteId}/results`, { headers: { cookie: guestCookie } })).status).toBe(404);
    await expect(connect(base, inviteId, hostCookie)).rejects.toThrow(/invalid-table/);
    await expect(observe(base, inviteId)).rejects.toThrow(/invalid-table/);
    expect((await remove(base, inviteId, admin)).status).toBe(404);
  });

  it('deletes a table with an unfinished hand, but refuses ended tables', async () => {
    const { base, server } = await start();
    const paused = await setupTable(base);
    const h = await connect(base, paused.inviteId, paused.hostCookie);
    const g = await connect(base, paused.inviteId, paused.guestCookie);
    await h.send(host('start'));
    await h.waitFor((v) => !!v.hand);
    h.socket.disconnect();
    g.socket.disconnect();
    const admin = await adminLogin(base);
    await until(async () => !!(await row(base, admin, paused.inviteId))?.canDelete);
    expect((await row(base, admin, paused.inviteId))!.status).toBe('running'); // the hand is still unfinished
    expect((await remove(base, paused.inviteId, admin)).status).toBe(204);
    expect(rowsFor(server, paused.inviteId)).toBe(0);

    const ended = await setupTable(base);
    server.db.prepare("UPDATE game_tables SET status = 'ended', ended_at = ? WHERE invite_id = ?").run(new Date().toISOString(), ended.inviteId);
    const res = await remove(base, ended.inviteId, admin);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/no longer open/);
  });

  it('keeps the table and all its records when the database delete fails', async () => {
    const { base, server } = await start();
    const { inviteId, hostCookie } = await setupTable(base);
    const before = rowsFor(server, inviteId);
    server.db.exec("CREATE TRIGGER fail_delete BEFORE DELETE ON players BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;");
    const admin = await adminLogin(base);
    const res = await remove(base, inviteId, admin);
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).toMatch(/could not be deleted/);
    expect(rowsFor(server, inviteId)).toBe(before);
    expect(await row(base, admin, inviteId)).toBeDefined();
    const h = await connect(base, inviteId, hostCookie);
    expect(h.latest().status).toBe('waiting');
  });
});

describe('friends session over sockets', () => {
  const buyInRows = (server: AppServer) =>
    server.db.prepare("SELECT player_id AS playerId, amount, request_id AS requestId FROM buy_ins WHERE kind = 'rebuy'").all();
  async function playUntilEnded(h: Client, g: Client) {
    for (let i = 0; i < 10 && h.latest().status !== 'ended'; i++) {
      const hand = h.latest().hand;
      if (hand) await checkDown(h, g, hand.handNumber);
      else await new Promise((r) => setTimeout(r, 20));
    }
    return h.waitFor((v) => v.status === 'ended');
  }

  it('joins mid-hand, rebuys once, leaves with its balance, ends, and keeps private history after restart', async () => {
    const { base, server } = await start();
    const { inviteId, hostCookie, guestCookie } = await setupTable(base, { startingStack: 1000, smallBlind: 10, bigBlind: 20, allowRebuys: true });
    const h = await connect(base, inviteId, hostCookie);
    const g = await connect(base, inviteId, guestCookie);
    await h.send(host('start'));
    await h.waitFor((v) => !!v.hand);

    // A third player joins during hand 1: seated, but no cards and no actions until hand 2.
    const joined = await post(base, `/api/tables/${inviteId}/join`, { name: 'Late' });
    expect(joined.status).toBe(201);
    const lateCookie = cookieFrom(joined);
    const l = await connect(base, inviteId, lateCookie);
    const lateView = l.latest();
    expect(lateView.seats[lateView.youSeat]).toMatchObject({ inHand: false, holeCards: null, joinsNextHand: true });
    expect(lateView.legalActions).toBeNull();

    // The guest asks for a rebuy mid-hand; only the host can approve, and only once.
    expect(await g.send({ kind: 'rebuy', amount: 300 })).toMatchObject({ ok: true });
    const request = (await h.waitFor((v) => v.rebuyRequests.length === 1)).rebuyRequests[0];
    const approve: CommandPayload = { kind: 'rebuyDecision', requestId: request.id, approve: true };
    expect(await g.send(approve)).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await h.send(approve, { commandId: 'approve-rebuy-once' })).toMatchObject({ ok: true });
    expect(await h.send(approve, { commandId: 'approve-rebuy-once' })).toMatchObject({ ok: true, duplicate: true });
    expect(await h.send(approve)).toMatchObject({ ok: false, code: 'illegal' });
    const guestSeat = g.latest().youSeat;
    expect(g.latest().seats[guestSeat]).toMatchObject({ totalBuyIn: 1000, rebuyPending: { amount: 300, approved: true } });
    expect(buyInRows(server)).toEqual([]); // nothing applied during the hand

    await checkDown(h, g, 1);
    const afterHand1 = await g.waitFor((v) => v.handsCompleted === 1 && v.seats[guestSeat]!.totalBuyIn === 1300);
    expect(afterHand1.seats[guestSeat]!.rebuyPending).toBeNull();
    expect(buyInRows(server)).toEqual([{ playerId: afterHand1.seats[guestSeat]!.playerId, amount: 300, requestId: request.id }]);

    // Hand 2 deals the late joiner in; they leave during it and are removed when it ends.
    const hand2 = await l.waitFor((v) => v.hand?.handNumber === 2);
    const lateCards = hand2.seats[hand2.youSeat]!.holeCards!;
    expect(lateCards).toHaveLength(2);
    const leftEvent = new Promise<void>((resolve) => l.socket.once('left', () => resolve()));
    expect(await l.send({ kind: 'seat', action: 'leave' })).toMatchObject({ ok: true });
    await checkDown(h, g, 2);
    await leftEvent;
    await expect(connect(base, inviteId, lateCookie)).rejects.toThrow(/left-table/);
    const lateInfo = await (await fetch(`${base}/api/tables/${inviteId}`, { headers: { cookie: lateCookie } })).json();
    expect(lateInfo).toMatchObject({ seated: false, left: true, joinable: false });

    await h.send(host('endAfterHand'));
    await playUntilEnded(h, g);
    const results = async (cookie: string, url = base) =>
      (await (await fetch(`${url}/api/tables/${inviteId}/results`, { headers: { cookie } })).json()) as ResultsResponse;
    const final = await results(lateCookie);
    expect(final.final).toBe(true);
    expect(final.totals).toHaveLength(3);
    expect(final.totals.reduce((sum, t) => sum + t.netResult, 0)).toBe(0);
    expect(final.totals.find((t) => t.name === 'Late')).toMatchObject({ left: true, initialAllocation: 1000, rebuys: 0 });
    expect(final.totals.find((t) => t.name === 'Guest')).toMatchObject({ left: false, rebuys: 300 });
    expect((server.db.prepare('SELECT COUNT(*) AS n FROM session_results').get() as { n: number }).n).toBe(3);

    // After a restart the departed player can still read the history, which shows only permitted cards.
    for (const s of sockets.splice(0)) s.disconnect();
    await stop(server);
    const restarted = await start(dbPath);
    const history = await results(lateCookie, restarted.base);
    expect(history.final).toBe(true);
    const hand2Summary = history.hands.find((x) => x.handNumber === 2)!;
    if (!hand2Summary.reveals.some((r) => r.name === 'Late')) {
      const hand2Private = JSON.stringify({ ...hand2Summary, board: [] });
      for (const card of lateCards) expect(hand2Private).not.toContain(`"${card}"`);
    }
    expect((await fetch(`${restarted.base}/api/tables/${inviteId}/results`)).status).toBe(403);
  });

  it('creates tables without rebuys unless the host turns them on', async () => {
    const { base } = await start();
    const { inviteId, guestCookie } = await setupTable(base);
    const info = await (await fetch(`${base}/api/tables/${inviteId}`)).json();
    expect(info.settings.allowRebuys).toBe(false);
    const g = await connect(base, inviteId, guestCookie);
    expect(await g.send({ kind: 'rebuy', amount: 100 })).toMatchObject({ ok: false, code: 'illegal', error: expect.stringMatching(/not allowed/) });
    const admin = await adminLogin(base);
    const bad = await post(base, '/api/tables', { hostName: 'X', startingStack: 100, smallBlind: 1, bigBlind: 2, allowRebuys: 'yes' }, admin);
    expect(bad.status).toBe(400);
  });

  it('pauses after the hand on the host\'s request and deals again only after resume', async () => {
    const { base } = await start();
    const { inviteId, hostCookie, guestCookie } = await setupTable(base);
    const h = await connect(base, inviteId, hostCookie);
    const g = await connect(base, inviteId, guestCookie);
    await h.send(host('start'));
    await h.waitFor((v) => !!v.hand);
    expect(await g.send(host('pauseAfterHand'))).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await h.send(host('pauseAfterHand'))).toMatchObject({ ok: true });
    expect((await g.waitFor((v) => v.pauseRequested)).notice).toMatch(/pause the game after this hand/);
    await checkDown(h, g, 1);
    const paused = await g.waitFor((v) => v.status === 'paused');
    expect(paused).toMatchObject({ pauseReason: 'host', hand: null });
    await new Promise((r) => setTimeout(r, 120)); // longer than the next-hand delay
    expect(g.latest().hand).toBeNull();
    expect(await h.send(host('resume'))).toMatchObject({ ok: true });
    expect((await g.waitFor((v) => v.hand?.handNumber === 2)).status).toBe('running');
  });

  it('upgrades a phase 2 database, keeping rows and letting a freed seat be reused', () => {
    const file = path.join(dir, 'old.sqlite');
    const raw = new Database(file);
    raw.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    raw.exec(MIGRATIONS[0].sql);
    raw.prepare('INSERT INTO schema_migrations VALUES (1, ?)').run('2026-01-01T00:00:00.000Z');
    raw.prepare(
      `INSERT INTO game_tables (id, invite_id, status, starting_stack, small_blind, big_blind, host_player_id, state_version,
         engine_schema_version, state_json, created_at, updated_at) VALUES ('t1', '123456', 'running', 1000, 5, 10, 'p1', 1, 2, '{}', 'x', 'x')`,
    ).run();
    raw.prepare(
      `INSERT INTO players (id, table_id, seat, display_name, name_key, credential_hash, is_host, stack, created_at)
       VALUES ('p1', 't1', 0, 'Ann', 'ann', 'h1', 1, 1000, 'x'), ('p2', 't1', 1, 'Bob', 'bob', 'h2', 0, 1000, 'x')`,
    ).run();
    raw.prepare("INSERT INTO buy_ins (table_id, player_id, kind, amount, created_at) VALUES ('t1', 'p2', 'initial', 1000, 'x')").run();
    raw.close();

    const db = openDatabase(file);
    expect(db.prepare('SELECT version FROM schema_migrations ORDER BY version').all()).toEqual([{ version: 1 }, { version: 2 }]);
    expect(db.prepare('SELECT id, seat, left_at AS leftAt FROM players ORDER BY id').all()).toEqual([
      { id: 'p1', seat: 0, leftAt: null },
      { id: 'p2', seat: 1, leftAt: null },
    ]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    const insert = db.prepare(
      `INSERT INTO players (id, table_id, seat, display_name, name_key, credential_hash, is_host, stack, created_at)
       VALUES (?, 't1', 1, ?, ?, ?, 0, 1000, 'x')`,
    );
    expect(() => insert.run('p3', 'Cy', 'cy', 'h3')).toThrow(/UNIQUE/); // seat 1 is still taken
    db.prepare("UPDATE players SET left_at = 'x' WHERE id = 'p2'").run();
    insert.run('p3', 'Cy', 'cy', 'h3');
    db.close();
  });
});

describe('host removing a player over sockets', () => {
  it('removes a disconnected player mid-hand, then locks that browser out but keeps its results', async () => {
    const { base } = await start();
    const { inviteId, hostCookie, guestCookie } = await setupTable(base);
    const h = await connect(base, inviteId, hostCookie);
    const g = await connect(base, inviteId, guestCookie);
    await h.send(host('start'));
    const hand = await h.waitFor((v) => !!v.hand);
    const guestId = hand.seats.find((s) => s && !s.isYou)!.playerId;
    expect(await g.send({ kind: 'removePlayer', playerId: hand.seats[hand.youSeat]!.playerId })).toMatchObject({
      ok: false,
      code: 'forbidden',
    });

    g.socket.disconnect();
    await h.waitFor((v) => v.seats.some((s) => s?.playerId === guestId && !s.connected));
    expect(await h.send({ kind: 'removePlayer', playerId: guestId })).toMatchObject({ ok: true });
    // The host plays on; the guest is checked or folded by the rules, the hand ends, and their seat is freed.
    for (let i = 0; i < 10 && h.latest().hand; i++) {
      const legal = (await h.waitFor((v) => !v.hand || !!v.legalActions)).legalActions;
      if (!legal) break;
      await h.send(player(legal.canCheck ? 'check' : 'call'));
      await new Promise((r) => setTimeout(r, 20));
    }
    const after = await h.waitFor((v) => v.handsCompleted === 1 && v.seats.every((s) => !s || s.isYou));
    expect(after).toMatchObject({ status: 'running', waitingForPlayers: true });

    const info = await (await fetch(`${base}/api/tables/${inviteId}`, { headers: { cookie: guestCookie } })).json();
    expect(info).toMatchObject({ seated: false, left: true, removed: true, joinable: false, message: expect.stringMatching(/host removed you/) });
    expect((await post(base, `/api/tables/${inviteId}/join`, { name: 'Again' }, guestCookie)).status).toBe(409);
    await expect(connect(base, inviteId, guestCookie)).rejects.toThrow(/left-table/);
    const results = (await (await fetch(`${base}/api/tables/${inviteId}/results`, { headers: { cookie: guestCookie } })).json()) as ResultsResponse;
    expect(results.totals.find((t) => t.playerId === guestId)).toMatchObject({ left: true, removed: true });
    expect(results.totals.reduce((sum, t) => sum + t.netResult, 0)).toBe(0);
  });
});

describe('turn clock over sockets', () => {
  it('times out a disconnected player at their deadline, sits them out, and deals them back in on return', async () => {
    // 1 "second" = 5 ms: a 10-second turn is 50 ms.
    const { base } = await start(dbPath, { secondMs: 5 });
    const { inviteId, hostCookie, guestCookie } = await setupTable(base, { startingStack: 1000, smallBlind: 10, bigBlind: 20, turnSeconds: 10 });
    const h = await connect(base, inviteId, hostCookie);
    let g = await connect(base, inviteId, guestCookie);
    await h.send(host('start'));
    const first = await h.waitFor((v) => !!v.legalActions);
    const guestSeat = first.seats.findIndex((s) => s && !s.isYou);
    g.socket.disconnect();
    await h.waitFor((v) => !v.seats[guestSeat]!.connected);
    const calledAt = Date.now();
    expect(await h.send(player('call'))).toMatchObject({ ok: true });

    // After their turn time (about 50 ms) they are checked (free as the big blind).
    const checked = await h.waitFor((v) => v.hand?.actions.some((a) => a.seat === guestSeat && a.action === 'check') ?? false);
    expect(Date.now() - calledAt).toBeGreaterThanOrEqual(45);
    expect(checked.status).toBe('running');
    expect(checked.seats[guestSeat]!.sittingOut).toBe('disconnected');

    // Play continues: the host checks; the guest's later turns time out the same way.
    for (let i = 0; i < 20 && h.latest().handsCompleted < 1; i++) {
      const v = await h.waitFor((x) => x.handsCompleted >= 1 || !!x.legalActions);
      if (v.legalActions) await h.send(player(v.legalActions.canCheck ? 'check' : 'call'));
    }
    const done = await h.waitFor((v) => v.handsCompleted === 1);
    expect(done.status).toBe('running');
    expect(done.waitingForPlayers).toBe(true); // the guest sits out, so no hand 2 yet

    g = await connect(base, inviteId, guestCookie);
    await g.waitFor((v) => v.seats[v.youSeat]!.sittingOut === null);
    expect((await g.waitFor((v) => v.hand?.handNumber === 2)).seats[guestSeat]!.inHand).toBe(true);
  });

  it('does not apply an overdue deadline after a restart; the host resume starts a fresh one', async () => {
    let { base, server } = await start(dbPath, { secondMs: 5 });
    const { inviteId, hostCookie, guestCookie } = await setupTable(base, { startingStack: 1000, smallBlind: 10, bigBlind: 20, turnSeconds: 10 });
    let h = await connect(base, inviteId, hostCookie);
    const g = await connect(base, inviteId, guestCookie);
    await h.send(host('start'));
    await h.waitFor((v) => !!v.legalActions);
    g.socket.disconnect();
    await h.send(player('call'));
    const clocked = await h.waitFor((v) => !!v.hand?.turnDeadline);
    const version = clocked.version;
    await stop(server);
    await new Promise((r) => setTimeout(r, 300)); // long past the deadline
    ({ base, server } = await start(dbPath, { secondMs: 5 }));
    h = await connect(base, inviteId, hostCookie);
    await new Promise((r) => setTimeout(r, 100));
    const restored = h.latest();
    expect(restored).toMatchObject({ status: 'paused', pauseReason: 'restart' });
    expect(restored.hand!.actions.length).toBe(clocked.hand!.actions.length); // nothing was applied
    expect(restored.version).toBe(version + 1); // only the restart pause

    const resumedAt = Date.now();
    expect(await h.send(host('resume'))).toMatchObject({ ok: true });
    const fresh = await h.waitFor((v) => v.status === 'running' && !!v.hand?.turnDeadline);
    expect(Date.parse(fresh.hand!.turnDeadline!)).toBeGreaterThanOrEqual(resumedAt + 40);
  });
});
