import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { io, type Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAppServer, type AppServer } from '../src/server/app';
import { backupDatabase, restoreDatabase } from '../src/server/backup';
import type { CommandPayload, CommandResult, PlayerView, ResultsResponse } from '../src/shared/types';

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

async function start(file = dbPath): Promise<{ server: AppServer; base: string }> {
  const server = createAppServer({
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

async function setupTable(base: string, settings = { startingStack: 1000, smallBlind: 10, bigBlind: 20 }) {
  const created = await post(base, '/api/tables', { hostName: 'Hosty', ...settings });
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
const host = (action: 'start' | 'resume' | 'endAfterHand'): CommandPayload => ({ kind: 'host', action });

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
    expect((await post(base, '/api/tables', { hostName: '', startingStack: 100, smallBlind: 1, bigBlind: 2 })).status).toBe(400);
    expect((await post(base, '/api/tables', { hostName: 'A', startingStack: 100, smallBlind: 2, bigBlind: 2 })).status).toBe(400);
    expect((await post(base, '/api/tables', { hostName: 'A'.repeat(21), startingStack: 100, smallBlind: 1, bigBlind: 2 })).status).toBe(400);

    const { inviteId, hostCookie } = await setupTable(base);
    const third = await post(base, `/api/tables/${inviteId}/join`, { name: 'Third' });
    expect(third.status).toBe(409);
    expect(((await third.json()) as { error: string }).error).toMatch(/full/);

    const info = await (await fetch(`${base}/api/tables/${inviteId}`)).json();
    expect(info).toMatchObject({ seatsTaken: 2, joinable: false, seated: false, message: 'This table is full.' });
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

  it('pauses on disconnect, restores the same seat, and resumes', async () => {
    const { base } = await start();
    const { inviteId, hostCookie, guestCookie } = await setupTable(base);
    const h = await connect(base, inviteId, hostCookie);
    let g = await connect(base, inviteId, guestCookie);
    await h.send(host('start'));
    const before = await g.waitFor((v) => v.hand?.handNumber === 1);
    const cards = before.seats[before.youSeat]!.holeCards;

    g.socket.disconnect();
    const paused = await h.waitFor((v) => v.status === 'paused');
    expect(paused.pauseReason).toBe('disconnect');
    expect(paused.seats[1]!.connected).toBe(false);
    expect(await h.send(host('resume'))).toMatchObject({ ok: false, error: expect.stringMatching(/Guest/) });

    g = await connect(base, inviteId, guestCookie);
    expect(g.latest().youSeat).toBe(before.youSeat);
    expect(g.latest().seats[g.latest().youSeat]!.holeCards).toEqual(cards);
    expect(g.latest().legalActions).toBeNull();
    expect(await h.send(host('resume'))).toMatchObject({ ok: true });
    await g.waitFor((v) => v.status === 'running');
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
    expect(restored.seats.map((s) => s!.stack)).toEqual(beforeGuest.seats.map((s) => s!.stack));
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
    expect(done.seats.map((s) => s!.stack)).toEqual([1020, 980]);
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
