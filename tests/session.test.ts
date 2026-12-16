import { describe, expect, it } from 'vitest';
import { fullDeck, shuffleDeck } from '../src/engine/cards';
import {
  addPlayer,
  applyPlayerAction,
  canDealNextHand,
  createTable,
  decideRebuy,
  EngineError,
  leaveTable,
  legalActionsFor,
  removePlayer,
  requestEnd,
  requestPause,
  requestRebuy,
  resumeTable,
  returnAfterReconnect,
  returnToPlay,
  sitOut,
  sitOutDisconnected,
  startNextHand,
  startSession,
  totalChips,
  type TableState,
} from '../src/engine/game';
import { projectPlayerView } from '../src/engine/view';
import type { PlayerAction } from '../src/shared/types';

const NOW = '2026-01-01T00:00:00.000Z';
const id = (seat: number) => `p${seat}`;

function table(players: number, stack = 1000, allowRebuys = true): TableState {
  let s = createTable('t', { startingStack: stack, smallBlind: 5, bigBlind: 10, allowRebuys }, { playerId: id(0), name: 'P0' });
  for (let i = 1; i < players; i++) s = addPlayer(s, { playerId: id(i), name: `P${i}` }).state;
  return s;
}
const act = (s: TableState, seat: number, action: PlayerAction) => applyPlayerAction(s, id(seat), action, NOW);
const toAct = (s: TableState) => s.hand?.toActSeat ?? null;
/** Fold or check around until the hand ends. */
function finishHand(s: TableState): TableState {
  for (let guard = 0; s.hand && guard < 50; guard++) {
    const seat = toAct(s)!;
    s = act(s, seat, legalActionsFor(s, id(seat))!.canCheck ? { type: 'check' } : { type: 'fold' });
  }
  return s;
}
const buyIns = (s: TableState) =>
  s.seats.reduce((sum, seat) => sum + (seat?.totalBuyIn ?? 0), 0) + s.departed.reduce((sum, d) => sum + d.totalBuyIn, 0);
/** Chips on the table plus chips that left with departed players always equal every buy-in. */
const expectReconciled = (s: TableState) => {
  const left = s.departed.reduce((sum, d) => sum + d.closingStack, 0);
  expect(totalChips(s) + left).toBe(buyIns(s));
};

describe('joining mid-session', () => {
  it('receives no cards until the next hand, then is dealt in', () => {
    let s = startSession(table(2), id(0), fullDeck(), NOW);
    s = addPlayer(s, { playerId: id(2), name: 'P2' }).state;
    expect(s.hand!.players.map((p) => p.seat)).toEqual([0, 1]);
    const view = projectPlayerView(s, id(2), () => true);
    expect(view.seats[2]).toMatchObject({ inHand: false, holeCards: null, joinsNextHand: true });
    expect(view.legalActions).toBeNull();
    const dealt = s.hand!.players.flatMap((p) => p.holeCards);
    for (const card of dealt) expect(JSON.stringify(view)).not.toContain(`"${card}"`);

    s = startNextHand(finishHand(s), fullDeck(), NOW);
    expect(s.hand!.players.map((p) => p.seat)).toEqual([0, 1, 2]);
    expect(s.hand!.players.find((p) => p.seat === 2)!.holeCards).toHaveLength(2);
    expectReconciled(s);
  });
});

describe('sitting out', () => {
  it('plays out the current hand, then skips the seat for dealing and the blinds', () => {
    let s = startSession(table(4), id(0), fullDeck(), NOW);
    expect([s.hand!.buttonSeat, s.hand!.smallBlindSeat, s.hand!.bigBlindSeat]).toEqual([0, 1, 2]);
    s = sitOut(s, id(2));
    // Still in this hand with its posted big blind.
    expect(s.hand!.players.find((p) => p.seat === 2)).toMatchObject({ contribution: 10, folded: false });
    s = finishHand(s);

    s = startNextHand(s, fullDeck(), NOW);
    expect(s.hand!.players.map((p) => p.seat)).toEqual([0, 1, 3]);
    expect([s.hand!.buttonSeat, s.hand!.smallBlindSeat, s.hand!.bigBlindSeat]).toEqual([1, 3, 0]);
    s = returnToPlay(finishHand(s), id(2));
    s = startNextHand(s, fullDeck(), NOW);
    expect([s.hand!.buttonSeat, s.hand!.smallBlindSeat, s.hand!.bigBlindSeat]).toEqual([2, 3, 0]);
    expectReconciled(s);
  });

  it('sits out disconnected players at the deal and deals them in again when they return', () => {
    let s = finishHand(startSession(table(3), id(0), fullDeck(), NOW));
    s = sitOutDisconnected(s, (pid) => pid !== id(1));
    expect(s.seats[1]!.sittingOut).toBe('disconnected');
    s = startNextHand(s, fullDeck(), NOW);
    expect(s.hand!.players.map((p) => p.seat)).toEqual([0, 2]);
    s = returnAfterReconnect(finishHand(s), id(1));
    expect(s.seats[1]!.sittingOut).toBeNull();
    // A player's own choice to sit out is not undone by reconnecting.
    expect(returnAfterReconnect(sitOut(s, id(2)), id(2)).seats[2]!.sittingOut).toBe('player');
  });
});

describe('leaving', () => {
  it('keeps committed chips in the pot, checks or folds on their turns, and frees the seat after the hand', () => {
    let s = startSession(table(4), id(0), fullDeck(), NOW);
    s = act(s, 3, { type: 'raise', amount: 40 });
    s = act(s, 0, { type: 'call' });
    s = act(s, 1, { type: 'fold' });
    expect(toAct(s)).toBe(2);
    s = leaveTable(s, id(2), NOW); // facing a raise on their turn: folded, big blind stays in the pot
    expect(s.hand!.actions.at(-1)).toMatchObject({ seat: 2, action: 'fold' });
    expect(s.hand!.players.find((p) => p.seat === 2)!.contribution).toBe(10);
    expect(s.seats[2]).toMatchObject({ leaving: true });

    expect(s.hand!.street).toBe('flop');
    expect(toAct(s)).toBe(3);
    s = leaveTable(s, id(3), NOW); // free to check
    expect(s.hand!.actions.at(-1)).toMatchObject({ seat: 3, action: 'check' });
    s = act(s, 0, { type: 'raise', amount: 50 }); // now facing a bet: folded automatically
    expect(s.hand).toBeNull();
    expect(s.lastHand!.actions.at(-1)).toMatchObject({ seat: 3, action: 'fold' });

    expect([s.seats[2], s.seats[3]]).toEqual([null, null]);
    expect(s.departed.map((d) => [d.seat, d.closingStack])).toEqual([
      [2, 990],
      [3, 960],
    ]);
    expect(s.seats[0]!.stack).toBe(1055);
    expectReconciled(s);
    expect(() => leaveTable(s, id(0), NOW)).toThrow(/host cannot leave/);
    // A freed seat goes to the next joiner; a departed name cannot be reused.
    expect(() => addPlayer(s, { playerId: 'x', name: 'p2' })).toThrow(/taken/);
    expect(addPlayer(s, { playerId: 'x', name: 'Newcomer' }).seat).toBe(2);
  });

  it('leaves at once between hands and moves the button past the empty seat', () => {
    let s = finishHand(startSession(table(3), id(0), fullDeck(), NOW));
    s = leaveTable(s, id(1), NOW);
    expect(s.seats[1]).toBeNull();
    s = startNextHand(s, fullDeck(), NOW);
    expect(s.hand!.buttonSeat).toBe(2); // the button skips the empty seat 1
    expect(s.hand!.players.map((p) => p.seat)).toEqual([0, 2]);
  });
});

describe('rebuys', () => {
  it('are refused at a table created without them (the default)', () => {
    for (const s of [table(2, 1000, false), createTable('t', { startingStack: 1000, smallBlind: 5, bigBlind: 10 }, { playerId: id(0), name: 'P0' })]) {
      expect(() => requestRebuy(s, id(0), 500, NOW)).toThrow(/not allowed/);
    }
    const allowed = requestRebuy(table(2), id(1), 500, NOW);
    const off = { ...allowed, settings: { ...allowed.settings, allowRebuys: false } };
    expect(() => decideRebuy(off, id(0), allowed.rebuys[0].id, true, NOW)).toThrow(/not allowed/);
  });

  it('need host approval once, never change a hand in progress, and apply between hands', () => {
    let s = startSession(table(2), id(0), fullDeck(), NOW);
    s = requestRebuy(s, id(1), 500, NOW);
    const id1 = s.rebuys[0].id;
    expect(() => decideRebuy(s, id(1), id1, true, NOW)).toThrow(/Only the host/);
    const legalBefore = legalActionsFor(s, id(toAct(s)!));
    s = decideRebuy(s, id(0), id1, true, NOW);
    expect(() => decideRebuy(s, id(0), id1, true, NOW)).toThrow(/already approved/);
    // Same hand: the stack and every betting option are unchanged.
    expect(s.seats[1]!.stack).toBe(990);
    expect(legalActionsFor(s, id(toAct(s)!))).toEqual(legalBefore);
    expect(() => requestRebuy(s, id(1), 100, NOW)).toThrow(/approved rebuy/);

    s = finishHand(s);
    expect(s.rebuys[0]).toMatchObject({ status: 'applied', appliedAt: NOW, approvedBy: id(0) });
    expect(s.seats[1]!.totalBuyIn).toBe(1500);
    expectReconciled(s);
  });

  it('let a busted player back in: the table waits instead of ending', () => {
    // Shuffle with a seeded generator until one all-in hand has a single winner.
    let seed = 7;
    const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
    let s = startSession(table(2), id(0), shuffleDeck(rand), NOW);
    for (let tries = 0; tries < 20; tries++) {
      s = act(s, toAct(s)!, { type: 'allIn' });
      s = act(s, toAct(s)!, { type: 'call' });
      if (s.seats.some((seat) => seat?.stack === 0)) break;
      s = startNextHand(s, shuffleDeck(rand), NOW);
    }
    const busted = s.seats.findIndex((seat) => seat?.stack === 0);
    expect(busted).toBeGreaterThanOrEqual(0);
    expect(s.status).toBe('running');
    expect(canDealNextHand(s)).toBe(false);
    expect(projectPlayerView(s, id(0), () => true)).toMatchObject({ waitingForPlayers: true });

    s = requestRebuy(s, id(busted), 1000, NOW);
    s = decideRebuy(s, id(0), s.rebuys[0].id, true, NOW); // between hands: applied at once
    expect(s.seats[busted]!.stack).toBe(1000);
    expect(canDealNextHand(s)).toBe(true);
    expectReconciled(s);
  });

  it('show requests to the host and the requester only, and lapse when the session ends', () => {
    let s = startSession(table(3), id(0), fullDeck(), NOW);
    s = requestRebuy(requestRebuy(s, id(1), 200, NOW), id(1), 300, NOW); // a new request replaces the old
    expect(s.rebuys).toHaveLength(1);
    expect(projectPlayerView(s, id(0), () => true).rebuyRequests.map((r) => r.amount)).toEqual([300]);
    expect(projectPlayerView(s, id(1), () => true).rebuyRequests).toHaveLength(1);
    expect(projectPlayerView(s, id(2), () => true).rebuyRequests).toEqual([]);
    expect(projectPlayerView(s, null, () => true).rebuyRequests).toEqual([]);
    expect(projectPlayerView(s, id(2), () => true).seats[1]!.rebuyPending).toEqual({ amount: 300, approved: false });

    s = finishHand(requestEnd(s, id(0), NOW));
    expect(s.status).toBe('ended');
    expect(s.rebuys[0].status).toBe('cancelled');
    expect(s.seats[1]!.totalBuyIn).toBe(1000);
  });
});

describe('host pause', () => {
  it('pauses after the current hand, only for the host, and resumes', () => {
    let s = startSession(table(2), id(0), fullDeck(), NOW);
    expect(() => requestPause(s, id(1))).toThrow(EngineError);
    s = requestPause(s, id(0));
    expect(s).toMatchObject({ status: 'running', pauseRequested: true });
    expect(resumeTable(s, id(0), NOW).pauseRequested).toBe(false); // resuming early cancels it

    s = finishHand(s);
    expect(s).toMatchObject({ status: 'paused', pauseReason: 'host', pauseRequested: false });
    expect(canDealNextHand(s)).toBe(false);
    expect(() => resumeTable(s, id(1), NOW)).toThrow(/host/);
    s = resumeTable(s, id(0), NOW);
    expect(canDealNextHand(s)).toBe(true);
    // With no hand in progress, the pause is immediate.
    expect(requestPause(s, id(0))).toMatchObject({ status: 'paused', pauseReason: 'host' });
  });
});

describe('host removing a player', () => {
  it('only the host can, never the host, and by the leaving rules', () => {
    let s = startSession(table(4), id(0), fullDeck(), NOW);
    expect(() => removePlayer(s, id(1), id(2), NOW)).toThrow(/Only the host/);
    expect(() => removePlayer(s, id(0), id(0), NOW)).toThrow(/cannot remove themselves/);
    expect(() => removePlayer(s, id(0), 'nobody', NOW)).toThrow(/not at this table/);

    // Seat 3 is first to act preflop facing the big blind: removed mid-hand, folded at once, blind-free.
    expect(toAct(s)).toBe(3);
    s = removePlayer(s, id(0), id(3), NOW);
    expect(s.hand!.actions.at(-1)).toMatchObject({ seat: 3, action: 'fold' });
    expect(s.seats[3]).toMatchObject({ leaving: true, removedByHost: true });
    expect(projectPlayerView(s, id(1), () => true).seats[3]).toMatchObject({ leaving: true, removedByHost: true });
    // Seat 2 (big blind, 10 in the pot) is removed while it's not their turn; their blind stays in the pot.
    s = removePlayer(s, id(0), id(2), NOW);
    expect(s.hand!.players.find((p) => p.seat === 2)!.contribution).toBe(10);
    s = finishHand(s);
    expect([s.seats[2], s.seats[3]]).toEqual([null, null]);
    // Still in the hand, seat 2 wins it when everyone else folds: being removed never forfeits the pot.
    expect(s.departed.map((d) => [d.seat, d.closingStack, d.removed])).toEqual([
      [2, 1005, true],
      [3, 1000, true],
    ]);
    expectReconciled(s);

    // Between hands removal is immediate, and cancels the player's open rebuy.
    s = requestRebuy(s, id(1), 200, NOW);
    s = removePlayer(s, id(0), id(1), NOW);
    expect(s.seats[1]).toBeNull();
    expect(s.rebuys[0].status).toBe('cancelled');
    expect(s.departed.at(-1)).toMatchObject({ playerId: id(1), removed: true });
  });
});
