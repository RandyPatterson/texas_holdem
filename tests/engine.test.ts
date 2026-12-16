import { describe, expect, it } from 'vitest';
import { fullDeck, shuffleDeck } from '../src/engine/cards';
import { compareRanks, evaluateHand } from '../src/engine/evaluator';
import {
  addPlayer,
  applyPlayerAction,
  buildPots,
  canDealNextHand,
  createTable,
  EngineError,
  legalActionsFor,
  pauseTable,
  requestEnd,
  resumeTable,
  startNextHand,
  startSession,
  totalChips,
  type TableState,
} from '../src/engine/game';
import { projectPlayerView } from '../src/engine/view';
import type { Card, PlayerAction } from '../src/shared/types';

const NOW = '2026-01-01T00:00:00.000Z';
const HOST = 'host';
const GUEST = 'guest';

/**
 * Build a deck for one heads-up hand. Cards are dealt one at a time starting
 * left of the button, then burn/flop/burn/turn/burn/river.
 */
function stackedDeck(opts: { button: Card[]; other: Card[]; board: Card[] }): Card[] {
  const order = [opts.other[0], opts.button[0], opts.other[1], opts.button[1]];
  const [f1, f2, f3, turn, river] = opts.board;
  const used = new Set([...order, ...opts.board]);
  const rest = fullDeck().filter((c) => !used.has(c));
  const deck = [...order, rest.pop()!, f1, f2, f3, rest.pop()!, turn, rest.pop()!, river, ...rest];
  expect(new Set(deck).size).toBe(52);
  return deck;
}

function newTable(stacks: [number, number] = [1000, 1000], blinds: [number, number] = [10, 20]): TableState {
  let state = createTable('t1', { startingStack: 1000, smallBlind: blinds[0], bigBlind: blinds[1] }, {
    playerId: HOST,
    name: 'Hosty',
  });
  state = addPlayer(state, { playerId: GUEST, name: 'Guest' }).state;
  state.seats[0]!.stack = state.seats[0]!.totalBuyIn = stacks[0];
  state.seats[1]!.stack = state.seats[1]!.totalBuyIn = stacks[1];
  return state;
}

const act = (s: TableState, id: string, action: PlayerAction) => applyPlayerAction(s, id, action, NOW);
const stacks = (s: TableState) => s.seats.filter(Boolean).map((x) => x!.stack);

// Default board: no pair, no straight/flush possibilities for the hole cards below.
const DRY_BOARD = ['2c', '7d', '9h', 'Js', '4c'];

describe('hand evaluator', () => {
  const rank = (cards: string) => evaluateHand(cards.split(' '));

  it('orders categories and kickers', () => {
    const ordered = [
      'As Kd 9c 7h 4s 3d 2c', // high card
      '2s 2d 9c 7h 4s 3d Kc', // pair
      '2s 2d 9c 9h 4s 3d Kc', // two pair
      '2s 2d 2c 9h 4s 3d Kc', // trips
      'As 2d 3c 4h 5s 9d Kc', // wheel
      '6s 2d 3c 4h 5s 9d Kc', // six-high straight
      'As Ks 9s 7s 2s 3d 4c', // flush
      '2s 2d 2c 9h 9s 3d Kc', // full house
      '2s 2d 2c 2h 9s 3d Kc', // quads
      '9s Ts Js Qs Ks 3d 4c', // straight flush
      'Ts Js Qs Ks As 3d 4c', // royal flush
    ].map(rank);
    for (let i = 1; i < ordered.length; i++) expect(compareRanks(ordered[i], ordered[i - 1])).toBeGreaterThan(0);
    expect(ordered[4].description).toBe('Straight, Five high');
    expect(ordered[10].description).toBe('Royal flush');
  });

  it('uses kickers and picks the best five of seven', () => {
    expect(compareRanks(rank('As Ad Kc 7h 4s 3d 2c'), rank('As Ad Qc 7h 4s 3d 2c'))).toBeGreaterThan(0);
    // Second pair on board counterfeits the kicker difference.
    expect(compareRanks(rank('Ks Kd Qc Qh 9s 2d 3c'), rank('Ks Kd Qc Qh 9s 2d 4c'))).toBe(0);
    // A six-card straight picks the highest five.
    expect(rank('5s 6d 7c 8h 9s Td 2c').description).toBe('Straight, Ten high');
  });

  it('detects board-playing ties', () => {
    const board = 'Ts Js Qd Kh Ac';
    expect(compareRanks(rank(`2c 3d ${board}`), rank(`4c 5d ${board}`))).toBe(0);
  });
});

describe('deck', () => {
  it('shuffles into a permutation of 52 unique cards', () => {
    let seed = 7;
    const deck = shuffleDeck((n) => (seed = (seed * 48271) % 2147483647) % n);
    expect(new Set(deck).size).toBe(52);
    expect(deck).not.toEqual(fullDeck());
  });
});

describe('heads-up hand flow', () => {
  const deck = stackedDeck({ button: ['Ah', 'Kh'], other: ['3s', '5d'], board: DRY_BOARD });

  it('button posts the small blind, acts first preflop and last postflop', () => {
    let s = startSession(newTable(), HOST, deck, NOW);
    const hand = s.hand!;
    expect(hand.buttonSeat).toBe(0);
    expect(hand.smallBlindSeat).toBe(0);
    expect(hand.bigBlindSeat).toBe(1);
    expect(s.seats[0]!.stack).toBe(990);
    expect(s.seats[1]!.stack).toBe(980);
    expect(hand.toActSeat).toBe(0);

    s = act(s, HOST, { type: 'call' });
    // Big blind keeps the option.
    expect(s.hand!.toActSeat).toBe(1);
    expect(legalActionsFor(s, GUEST)).toMatchObject({ canCheck: true, raise: { min: 40, max: 1000 } });
    s = act(s, GUEST, { type: 'check' });

    expect(s.hand!.street).toBe('flop');
    expect(s.hand!.board).toEqual(DRY_BOARD.slice(0, 3));
    expect(s.hand!.toActSeat).toBe(1);
    s = act(s, GUEST, { type: 'check' });
    expect(s.hand!.toActSeat).toBe(0);
  });

  it('rejects out-of-turn and illegal actions without changing state', () => {
    const s = startSession(newTable(), HOST, deck, NOW);
    expect(() => act(s, GUEST, { type: 'call' })).toThrow(EngineError);
    expect(() => act(s, HOST, { type: 'check' })).toThrow(/cannot check/);
    expect(() => act(s, HOST, { type: 'raise', amount: 39 })).toThrow(/between 40 and 1000/);
    expect(() => act(s, HOST, { type: 'raise', amount: 40.5 })).toThrow(EngineError);
    expect(s.hand!.toActSeat).toBe(0);
  });

  it('enforces minimum re-raise increments', () => {
    let s = startSession(newTable(), HOST, deck, NOW);
    s = act(s, HOST, { type: 'raise', amount: 60 }); // raise by 40
    expect(legalActionsFor(s, GUEST)!.raise).toEqual({ min: 100, max: 1000 });
    s = act(s, GUEST, { type: 'raise', amount: 200 }); // raise by 140
    expect(legalActionsFor(s, HOST)!.raise).toEqual({ min: 340, max: 1000 });
  });

  it('settles a showdown and reveals both hands', () => {
    let s = startSession(newTable(), HOST, deck, NOW);
    s = act(s, HOST, { type: 'call' });
    s = act(s, GUEST, { type: 'check' });
    for (let street = 0; street < 3; street++) {
      s = act(s, GUEST, { type: 'check' });
      s = act(s, HOST, { type: 'check' });
    }
    expect(s.hand).toBeNull();
    expect(s.seats[0]!.stack).toBe(1020);
    expect(s.seats[1]!.stack).toBe(980);
    const summary = s.lastHand!;
    expect(summary.uncontested).toBe(false);
    expect(summary.reveals.map((r) => r.holeCards)).toEqual([['Ah', 'Kh'], ['3s', '5d']]);
    expect(summary.awards[0].winners).toEqual([{ seat: 0, playerId: HOST, name: 'Hosty', amount: 40 }]);
    expect(summary.completedAt).toBe(NOW);
  });

  it('awards an uncontested pot without revealing cards', () => {
    let s = startSession(newTable(), HOST, deck, NOW);
    s = act(s, HOST, { type: 'raise', amount: 100 });
    s = act(s, GUEST, { type: 'fold' });
    expect(s.seats[0]!.stack).toBe(1020);
    expect(s.seats[1]!.stack).toBe(980);
    expect(s.lastHand!.uncontested).toBe(true);
    expect(s.lastHand!.reveals).toEqual([]);
    expect(s.lastHand!.refunds).toEqual([{ seat: 0, name: 'Hosty', amount: 80 }]);
    expect(JSON.stringify(s.lastHand)).not.toContain('Ah');
  });

  it('runs out the board after an all-in and call', () => {
    let s = startSession(newTable(), HOST, deck, NOW);
    s = act(s, HOST, { type: 'allIn' });
    s = act(s, GUEST, { type: 'call' });
    expect(s.hand).toBeNull();
    expect(s.lastHand!.board).toEqual(DRY_BOARD);
    expect(stacks(s)).toEqual([2000, 0]);
    // A busted player can rebuy, so the table waits instead of ending.
    expect(s.status).toBe('running');
    expect(canDealNextHand(s)).toBe(false);
  });

  it('returns uncalled excess when stacks are unequal', () => {
    // Host covers; guest (300) calls all-in and loses.
    let s = startSession(newTable([1000, 300]), HOST, deck, NOW);
    s = act(s, HOST, { type: 'allIn' });
    expect(legalActionsFor(s, GUEST)).toMatchObject({ canCall: true, callAmount: 280, raise: null });
    s = act(s, GUEST, { type: 'call' });
    expect(s.lastHand!.refunds).toEqual([{ seat: 0, name: 'Hosty', amount: 700 }]);
    expect(s.lastHand!.awards[0].amount).toBe(600);
    expect(stacks(s)).toEqual([1300, 0]);
  });

  it('lets a short stack win only what it matched', () => {
    const shortWins = stackedDeck({ button: ['3s', '5d'], other: ['Ah', 'Kh'], board: DRY_BOARD });
    let s = startSession(newTable([1000, 300]), HOST, shortWins, NOW);
    s = act(s, HOST, { type: 'raise', amount: 500 });
    s = act(s, GUEST, { type: 'allIn' });
    expect(stacks(s)).toEqual([700, 600]);
  });

  it('handles a big blind too short to cover the small blind', () => {
    let s = newTable([1000, 5]);
    s = startSession(s, HOST, deck, NOW);
    // No betting is possible: the excess small blind is returned and the board runs out.
    expect(s.hand).toBeNull();
    expect(s.lastHand!.refunds).toEqual([{ seat: 0, name: 'Hosty', amount: 5 }]);
    expect(s.lastHand!.board).toHaveLength(5);
    expect(stacks(s)).toEqual([1005, 0]);
  });

  it('handles a small blind too short to post in full', () => {
    let s = newTable([5, 1000]);
    s = startSession(s, HOST, deck, NOW);
    expect(s.hand).toBeNull();
    expect(s.lastHand!.refunds).toEqual([{ seat: 1, name: 'Guest', amount: 15 }]);
    expect(stacks(s)).toEqual([10, 995]);
  });

  it('lets the small blind only call or fold against a short all-in big blind', () => {
    let s = startSession(newTable([1000, 15]), HOST, deck, NOW);
    expect(legalActionsFor(s, HOST)).toEqual({
      canFold: true,
      canCheck: false,
      callAmount: 5,
      canCall: true,
      raise: null,
      allInTo: null,
    });
    expect(() => act(s, HOST, { type: 'allIn' })).toThrow(EngineError);
    s = act(s, HOST, { type: 'call' });
    expect(stacks(s)).toEqual([1015, 0]);
  });

  it('splits tied pots', () => {
    const tie = stackedDeck({ button: ['2h', '3h'], other: ['2d', '3d'], board: ['Ts', 'Js', 'Qd', 'Kh', 'Ac'] });
    let s = startSession(newTable(), HOST, tie, NOW);
    s = act(s, HOST, { type: 'allIn' });
    s = act(s, GUEST, { type: 'call' });
    expect(stacks(s)).toEqual([1000, 1000]);
    expect(s.lastHand!.awards[0].winners.map((w) => w.amount)).toEqual([1000, 1000]);
    expect(s.status).toBe('running');
  });

  it('alternates the button between hands', () => {
    let s = startSession(newTable(), HOST, deck, NOW);
    s = act(s, HOST, { type: 'fold' });
    s = startNextHand(s, deck, NOW);
    expect(s.hand!.buttonSeat).toBe(1);
    expect(s.hand!.smallBlindSeat).toBe(1);
    expect(s.hand!.toActSeat).toBe(1);
    expect(s.hand!.handNumber).toBe(2);
  });
});

describe('table lifecycle', () => {
  const deck = stackedDeck({ button: ['Ah', 'Kh'], other: ['3s', '5d'], board: DRY_BOARD });

  it('limits the table to nine players with unique names, seated before play starts', () => {
    let s = createTable('t', { startingStack: 100, smallBlind: 1, bigBlind: 2 }, { playerId: 'a', name: 'Ann' });
    expect(() => addPlayer(s, { playerId: 'b', name: 'ann' })).toThrow(/taken/);
    for (let i = 1; i < 9; i++) s = addPlayer(s, { playerId: `p${i}`, name: `P${i}` }).state;
    expect(s.seats.every(Boolean)).toBe(true);
    expect(() => addPlayer(s, { playerId: 'x', name: 'Extra' })).toThrow(/full/);
    const started = startSession(addPlayer(createTable('t2', { startingStack: 100, smallBlind: 1, bigBlind: 2 }, { playerId: 'a', name: 'Ann' }), { playerId: 'b', name: 'Bob' }).state, 'a', fullDeck(), NOW);
    // Joining mid-session is allowed: the new player waits for the next hand.
    const joined = addPlayer(started, { playerId: 'c', name: 'Cy' }).state;
    expect(joined.hand!.players.map((p) => p.playerId)).toEqual(['a', 'b']);
  });

  it('validates settings', () => {
    const host = { playerId: 'a', name: 'Ann' };
    expect(() => createTable('t', { startingStack: 100, smallBlind: 2, bigBlind: 2 }, host)).toThrow(/less than/);
    expect(() => createTable('t', { startingStack: 0, smallBlind: 1, bigBlind: 2 }, host)).toThrow(/positive/);
    expect(() => createTable('t', { startingStack: 10.5, smallBlind: 1, bigBlind: 2 }, host)).toThrow(/integer/);
  });

  it('only the host starts, resumes and ends', () => {
    const s = newTable();
    expect(() => startSession(s, GUEST, deck, NOW)).toThrow(/host/);
    const running = startSession(s, HOST, deck, NOW);
    const paused = pauseTable(running, 'disconnect');
    expect(() => act(paused, HOST, { type: 'call' })).toThrow(/paused/);
    expect(() => resumeTable(paused, GUEST, NOW)).toThrow(/host/);
    expect(() => requestEnd(paused, GUEST, NOW)).toThrow(/host/);
    expect(resumeTable(paused, HOST, NOW).status).toBe('running');
  });

  it('finishes the current hand before a requested end', () => {
    let s = startSession(newTable(), HOST, deck, NOW);
    s = requestEnd(s, HOST, NOW);
    expect(s.status).toBe('running');
    s = act(s, HOST, { type: 'fold' });
    expect(s.status).toBe('ended');
    expect(() => startNextHand(s, deck, NOW)).toThrow(EngineError);
  });
});

describe('privacy projection', () => {
  it('never includes the deck or unrevealed opponent cards', () => {
    const deck = stackedDeck({ button: ['Ah', 'Kh'], other: ['3s', '5d'], board: DRY_BOARD });
    let s = startSession(newTable(), HOST, deck, NOW);
    const hostView = projectPlayerView(s, HOST, () => true);
    const guestView = projectPlayerView(s, GUEST, () => true);
    expect(hostView.seats[0]!.holeCards).toEqual(['Ah', 'Kh']);
    expect(hostView.seats[1]!.holeCards).toBeNull();
    expect(hostView.seats[1]!.hasHiddenCards).toBe(true);
    const hostJson = JSON.stringify(hostView);
    const guestJson = JSON.stringify(guestView);
    for (const card of ['3s', '5d', ...DRY_BOARD]) expect(hostJson).not.toContain(`"${card}"`);
    for (const card of ['Ah', 'Kh', ...DRY_BOARD]) expect(guestJson).not.toContain(`"${card}"`);

    // After an uncontested hand, each player still sees only their own cards.
    s = act(s, HOST, { type: 'fold' });
    const after = projectPlayerView(s, GUEST, () => true);
    expect(after.lastHandOwnCards).toEqual(['3s', '5d']);
    expect(JSON.stringify(after)).not.toContain('"Ah"');
  });
});

describe('invariants over random legal play', () => {
  it('conserves chips, keeps cards unique and stacks nonnegative', () => {
    let seed = 12345;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let session = 0; session < 40; session++) {
      const stacks: [number, number] = [50 + rand(2000), 50 + rand(2000)];
      let s = startSession(newTable(stacks, [5, 10]), HOST, shuffleDeck(rand), NOW);
      const total = stacks[0] + stacks[1];
      let guard = 0;
      while ((s.hand || canDealNextHand(s)) && guard++ < 2000) {
        if (!s.hand) {
          s = startNextHand(s, shuffleDeck(rand), NOW);
        } else {
          const hand = s.hand;
          const cards = [...hand.players.flatMap((p) => p.holeCards), ...hand.board, ...hand.burns];
          expect(new Set(cards).size).toBe(cards.length);
          const actor = hand.players.find((p) => p.seat === hand.toActSeat)!;
          const legal = legalActionsFor(s, actor.playerId)!;
          const options: PlayerAction[] = [];
          if (legal.canFold && rand(4) === 0) options.push({ type: 'fold' });
          if (legal.canCheck) options.push({ type: 'check' });
          if (legal.canCall) options.push({ type: 'call' });
          if (legal.raise) {
            const { min, max } = legal.raise;
            options.push({ type: 'raise', amount: min + rand(max - min + 1) });
          }
          if (legal.allInTo !== null && rand(6) === 0) options.push({ type: 'allIn' });
          s = act(s, actor.playerId, options[rand(options.length)]);
        }
        expect(totalChips(s)).toBe(total);
        for (const seat of s.seats) if (seat) expect(seat.stack).toBeGreaterThanOrEqual(0);
      }
      expect(s.handsCompleted).toBeGreaterThan(0);
    }
  });
});

describe('pot construction', () => {
  it('keeps folded contributions in the pot', () => {
    expect(
      buildPots([
        { seat: 0, contribution: 100, folded: false },
        { seat: 1, contribution: 40, folded: true },
      ]),
    ).toEqual([{ amount: 140, eligibleSeats: [0] }]);
  });
});
