import { describe, expect, it } from 'vitest';
import { fullDeck, shuffleDeck } from '../src/engine/cards';
import {
  addPlayer,
  applyPlayerAction,
  canDealNextHand,
  createTable,
  legalActionsFor,
  setShowCards,
  startNextHand,
  startSession,
  totalChips,
  upgradeState,
  type TableState,
} from '../src/engine/game';
import { projectPlayerView } from '../src/engine/view';
import type { Card, PlayerAction } from '../src/shared/types';

const NOW = '2026-01-01T00:00:00.000Z';
const id = (seat: number) => `p${seat}`;

/** Table with players p0..pN-1 in seats 0..N-1 holding the given stacks. */
function table(stackList: number[], blinds: [number, number] = [5, 10]): TableState {
  let s = createTable('t', { startingStack: 1000, smallBlind: blinds[0], bigBlind: blinds[1] }, { playerId: id(0), name: 'P0' });
  for (let i = 1; i < stackList.length; i++) s = addPlayer(s, { playerId: id(i), name: `P${i}` }).state;
  stackList.forEach((stack, i) => {
    s.seats[i]!.stack = stack;
    s.seats[i]!.totalBuyIn = stack;
  });
  return s;
}

/**
 * Deck for one hand where every seat 0..n-1 is dealt in. Cards go one at a time
 * starting left of the button, then burn/flop/burn/turn/burn/river.
 */
function deckFor(n: number, button: number, holes: Record<number, Card[]>, board: Card[]): Card[] {
  const order = Array.from({ length: n }, (_, i) => (button + 1 + i) % n);
  const used = new Set([...Object.values(holes).flat(), ...board]);
  const rest = fullDeck().filter((c) => !used.has(c));
  const hole = (seat: number, i: number) => holes[seat]?.[i] ?? rest.pop()!;
  const dealt = [...order.map((s) => hole(s, 0)), ...order.map((s) => hole(s, 1))];
  const [f1, f2, f3, turn, river] = board;
  const deck = [...dealt, rest.pop()!, f1, f2, f3, rest.pop()!, turn, rest.pop()!, river, ...rest];
  expect(new Set(deck).size).toBe(52);
  return deck;
}

const act = (s: TableState, seat: number, action: PlayerAction) => applyPlayerAction(s, id(seat), action, NOW);
const stacks = (s: TableState) => s.seats.filter(Boolean).map((x) => x!.stack);
const toAct = (s: TableState) => s.hand?.toActSeat;
const DRY_BOARD = ['2c', '7d', '9h', 'Js', '4c'];

describe('multiway positions and turn order', () => {
  it('uses button, small blind and big blind seats, and moves the button each hand', () => {
    let s = startSession(table([1000, 1000, 1000]), id(0), shuffleDeck((n) => n - 1), NOW);
    expect([s.hand!.buttonSeat, s.hand!.smallBlindSeat, s.hand!.bigBlindSeat]).toEqual([0, 1, 2]);
    expect(stacks(s)).toEqual([1000, 995, 990]);
    expect(toAct(s)).toBe(0); // left of the big blind

    s = act(s, 0, { type: 'call' });
    expect(toAct(s)).toBe(1);
    s = act(s, 1, { type: 'call' });
    expect(toAct(s)).toBe(2);
    s = act(s, 2, { type: 'check' });
    expect(s.hand!.street).toBe('flop');
    expect(toAct(s)).toBe(1); // first live seat left of the button

    s = act(s, 1, { type: 'check' });
    s = act(s, 2, { type: 'raise', amount: 20 });
    s = act(s, 0, { type: 'fold' });
    expect(toAct(s)).toBe(1); // folded seat 0 is skipped from now on
    s = act(s, 1, { type: 'fold' });
    expect(s.hand).toBeNull();

    s = startNextHand(s, shuffleDeck((n) => n - 1), NOW);
    expect([s.hand!.buttonSeat, s.hand!.smallBlindSeat, s.hand!.bigBlindSeat]).toEqual([1, 2, 0]);
    expect(toAct(s)).toBe(1);
  });

  it('switches to heads-up blinds when only two funded players remain', () => {
    const deck = deckFor(3, 0, { 0: ['Ah', 'Ad'], 1: ['Kh', 'Kd'], 2: ['3s', '8d'] }, DRY_BOARD);
    let s = startSession(table([1000, 1000, 10]), id(0), deck, NOW);
    expect(s.hand!.players.find((p) => p.seat === 2)!.allIn).toBe(true); // big blind all-in
    s = act(s, 0, { type: 'call' });
    s = act(s, 1, { type: 'call' });
    // The all-in big blind is skipped; the two live players keep betting.
    expect(s.hand!.street).toBe('flop');
    while (s.hand) s = act(s, toAct(s)!, { type: 'check' });
    expect(stacks(s)).toEqual([1020, 990, 0]);

    s = startNextHand(s, shuffleDeck((n) => n - 1), NOW);
    // Button moves to seat 1, which posts the small blind and acts first heads-up.
    expect([s.hand!.buttonSeat, s.hand!.smallBlindSeat, s.hand!.bigBlindSeat]).toEqual([1, 1, 0]);
    expect(s.hand!.players.map((p) => p.seat)).toEqual([0, 1]);
    expect(toAct(s)).toBe(1);
  });
});

describe('side pots', () => {
  it('awards a main pot and a side pot to different winners', () => {
    const deck = deckFor(3, 0, { 0: ['Kh', 'Kd'], 1: ['Ah', 'Ad'], 2: ['3h', '8s'] }, DRY_BOARD);
    let s = startSession(table([1000, 300, 1000]), id(0), deck, NOW);
    s = act(s, 0, { type: 'allIn' });
    expect(legalActionsFor(s, id(1))).toMatchObject({ callAmount: 295, raise: null });
    s = act(s, 1, { type: 'call' });
    s = act(s, 2, { type: 'call' });
    expect(s.lastHand!.board).toEqual(DRY_BOARD);
    expect(s.lastHand!.awards.map((a) => [a.amount, a.eligibleSeats, a.winners.map((w) => [w.seat, w.amount])])).toEqual([
      [900, [0, 1, 2], [[1, 900]]],
      [1400, [0, 2], [[0, 1400]]],
    ]);
    expect(stacks(s)).toEqual([1400, 900, 0]);
  });

  it('handles multiple all-ins, a folded contributor, a tied side pot and the odd chip', () => {
    // Seat 0 button, 1 small blind (folds after posting), 2 big blind, 3 first to act.
    const deck = deckFor(
      4,
      0,
      { 0: ['As', 'Kd'], 1: ['2d', '3d'], 2: ['Ac', 'Kh'], 3: ['7s', '7c'] },
      ['Qd', 'Jc', 'Th', '4s', '2h'],
    );
    let s = startSession(table([500, 200, 500, 200]), id(0), deck, NOW);
    s = act(s, 3, { type: 'allIn' });
    s = act(s, 0, { type: 'allIn' });
    s = act(s, 1, { type: 'fold' });
    s = act(s, 2, { type: 'call' });

    const [main, side] = s.lastHand!.awards;
    // Main: 200 x 3 plus the folded small blind's 5 = 605, split between the two straights.
    expect(main.amount).toBe(605);
    expect(main.eligibleSeats).toEqual([0, 2, 3]);
    // The odd chip goes to the first tied winner clockwise from the button (seat 2).
    expect(main.winners.map((w) => [w.seat, w.amount])).toEqual([[2, 303], [0, 302]]);
    expect(side.amount).toBe(600);
    expect(side.eligibleSeats).toEqual([0, 2]);
    expect(side.winners.map((w) => [w.seat, w.amount])).toEqual([[2, 300], [0, 300]]);
    expect(s.lastHand!.reveals.map((r) => r.seat)).toEqual([0, 2, 3]); // folded seat 1 stays hidden
    expect(stacks(s)).toEqual([602, 195, 603, 0]);
  });

  it('returns uncalled excess to the largest bettor in a multiway pot', () => {
    const deck = deckFor(3, 0, { 0: ['Kh', 'Kd'], 1: ['Ah', 'Ad'], 2: ['3h', '8s'] }, DRY_BOARD);
    let s = startSession(table([1000, 300, 1000]), id(0), deck, NOW);
    s = act(s, 0, { type: 'allIn' });
    s = act(s, 1, { type: 'call' });
    s = act(s, 2, { type: 'fold' });
    expect(s.lastHand!.refunds).toEqual([{ seat: 0, name: 'P0', amount: 700 }]);
    expect(s.lastHand!.awards).toHaveLength(1);
    expect(s.lastHand!.awards[0]).toMatchObject({ amount: 610, eligibleSeats: [0, 1] });
    expect(stacks(s)).toEqual([700, 610, 990]);
  });
});

describe('short big blind', () => {
  it('makes others call the full big blind and puts the excess in a side pot', () => {
    // Blinds 10/20; the big blind (seat 2) has only 15.
    let s = startSession(table([1000, 1000, 15], [10, 20]), id(0), shuffleDeck((n) => n - 1), NOW);
    expect(s.hand!.players.find((p) => p.seat === 2)).toMatchObject({ streetBet: 15, allIn: true });
    expect(legalActionsFor(s, id(0))).toMatchObject({ callAmount: 20, raise: { min: 40, max: 1000 } });
    s = act(s, 0, { type: 'call' });
    expect(legalActionsFor(s, id(1))).toMatchObject({ callAmount: 10 });
    s = act(s, 1, { type: 'call' });
    expect(s.hand!.street).toBe('flop');
    expect(projectPlayerView(s, id(0), () => true).hand!.pots).toEqual([
      { amount: 45, eligibleSeats: [0, 1, 2] },
      { amount: 10, eligibleSeats: [0, 1] },
    ]);
  });

  it('returns the unmatched part of the big blind when everyone folds to a short big blind', () => {
    let s = startSession(table([1000, 1000, 15], [10, 20]), id(0), shuffleDeck((n) => n - 1), NOW);
    s = act(s, 0, { type: 'fold' });
    s = act(s, 1, { type: 'fold' });
    expect(s.lastHand!.refunds).toEqual([{ seat: 2, name: 'P2', amount: 5 }]);
    expect(stacks(s)).toEqual([1000, 990, 25]);
  });
});

describe('raise rights after all-ins', () => {
  it('does not reopen betting for players who already acted when facing a short all-in', () => {
    let s = startSession(table([1000, 1000, 150]), id(0), shuffleDeck((n) => n - 1), NOW);
    s = act(s, 0, { type: 'raise', amount: 100 }); // full raise of 90
    s = act(s, 1, { type: 'call' });
    s = act(s, 2, { type: 'allIn' }); // to 150: a short raise of 50
    expect(legalActionsFor(s, id(0))).toEqual({
      canFold: true,
      canCheck: false,
      callAmount: 50,
      canCall: true,
      raise: null,
      allInTo: null,
    });
    expect(() => act(s, 0, { type: 'raise', amount: 240 })).toThrow(/not allowed/);
    expect(() => act(s, 0, { type: 'allIn' })).toThrow(/not allowed/);
    s = act(s, 0, { type: 'call' });
    expect(legalActionsFor(s, id(1))!.raise).toBeNull();
    s = act(s, 1, { type: 'call' });
    expect(s.hand!.street).toBe('flop');
  });

  it('lets players who have not acted raise, and reopens betting when short all-ins add up to a full raise', () => {
    // Seat 3 acts first, then the button (0), small blind (1) and big blind (2).
    let s = startSession(table([150, 220, 1000, 1000]), id(0), shuffleDeck((n) => n - 1), NOW);
    expect(toAct(s)).toBe(3);
    s = act(s, 3, { type: 'raise', amount: 100 }); // full raise of 90
    s = act(s, 0, { type: 'allIn' }); // to 150: short by itself
    s = act(s, 1, { type: 'allIn' }); // to 220: short by itself, but 120 above seat 3's bet
    // The big blind has not acted voluntarily, so it may raise; the minimum is 220 + 90.
    expect(legalActionsFor(s, id(2))!.raise).toEqual({ min: 310, max: 1000 });
    s = act(s, 2, { type: 'call' });
    // Seat 3 now faces at least a full raise in total, so betting is reopened for it.
    expect(legalActionsFor(s, id(3))!.raise).toEqual({ min: 310, max: 1000 });
    s = act(s, 3, { type: 'raise', amount: 400 });
    expect(toAct(s)).toBe(2); // all-in seats 0 and 1 are skipped
  });

  it('still requires a full raise after a short all-in for players yet to act', () => {
    let s = startSession(table([1000, 1000, 1000, 130]), id(0), shuffleDeck((n) => n - 1), NOW);
    s = act(s, 3, { type: 'allIn' }); // to 130: a full raise of 120 over the big blind
    expect(legalActionsFor(s, id(0))!.raise).toEqual({ min: 250, max: 1000 });
  });
});

describe('privacy with many players', () => {
  it('shows each player only their own hole cards', () => {
    const s = startSession(table([1000, 1000, 1000, 1000, 1000]), id(0), shuffleDeck((n) => n - 1), NOW);
    for (const viewer of s.hand!.players) {
      const json = JSON.stringify(projectPlayerView(s, viewer.playerId, () => true));
      for (const other of s.hand!.players) {
        for (const card of other.holeCards) {
          if (other.playerId === viewer.playerId) expect(json).toContain(`"${card}"`);
          else expect(json).not.toContain(`"${card}"`);
        }
      }
      expect(json).not.toMatch(/"deck"|"burns"/);
    }
  });

  it('reports main and side pots collected on earlier streets', () => {
    let s = startSession(table([1000, 100, 1000]), id(0), shuffleDeck((n) => n - 1), NOW);
    s = act(s, 0, { type: 'raise', amount: 300 });
    s = act(s, 1, { type: 'call' }); // all-in for 100
    s = act(s, 2, { type: 'call' });
    const view = projectPlayerView(s, id(0), () => true);
    expect(view.hand!.street).toBe('flop');
    expect(view.hand!.pots).toEqual([
      { amount: 300, eligibleSeats: [0, 1, 2] },
      { amount: 400, eligibleSeats: [0, 2] },
    ]);
  });
});

describe('saved state upgrade', () => {
  it('upgrades a phase 1 (schema 1) snapshot with an active hand', () => {
    let s = startSession(table([1000, 1000]), id(0), shuffleDeck((n) => n - 1), NOW);
    s = act(s, 0, { type: 'call' });
    const v1 = JSON.parse(JSON.stringify({ ...s, engineSchemaVersion: 1 }));
    for (const p of v1.hand.players) delete p.actedBetLevel;
    for (const key of ['pauseRequested', 'rebuys', 'departed']) delete v1[key];
    const upgraded = upgradeState(v1, 1);
    expect(upgraded.engineSchemaVersion).toBe(4);
    expect(upgraded).toMatchObject({ pauseRequested: false, rebuys: [], departed: [] });
    expect(legalActionsFor(upgraded, id(1))).toMatchObject({ canCheck: true, raise: { min: 20, max: 1000 } });
    expect(() => upgradeState(v1, 99)).toThrow(/schema 99/);
  });
});

describe('invariants over generated multiway play', () => {
  it('conserves chips, keeps cards unique, keeps stacks nonnegative and pays only eligible players', () => {
    // mulberry32: a small PRNG with well-distributed low bits (an LCG's are not).
    let seed = 2024;
    const rand = (n: number) => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return (((t ^ (t >>> 14)) >>> 0) / 4294967296 * n) | 0;
    };
    let handsChecked = 0;
    let sidePotHands = 0;
    let splitPotHands = 0;
    const sizes: number[] = [];
    for (let session = 0; session < 60; session++) {
      const n = 2 + rand(8);
      sizes.push(n);
      const stackList = Array.from({ length: n }, () => 15 + rand(1500));
      const total = stackList.reduce((a, b) => a + b, 0);
      let s = startSession(table(stackList), id(0), shuffleDeck(rand), NOW);
      let guard = 0;
      while ((s.hand || canDealNextHand(s)) && guard++ < 3000) {
        if (!s.hand) {
          s = startNextHand(s, shuffleDeck(rand), NOW);
        } else {
          const hand = s.hand;
          const cards = [...hand.players.flatMap((p) => p.holeCards), ...hand.board, ...hand.burns];
          expect(new Set(cards).size).toBe(cards.length);
          const actor = hand.players.find((p) => p.seat === hand.toActSeat)!;
          expect(actor.folded || actor.allIn).toBe(false);
          const legal = legalActionsFor(s, actor.playerId)!;
          const options: PlayerAction[] = [];
          if (legal.canFold && rand(3) === 0) options.push({ type: 'fold' });
          if (legal.canCheck) options.push({ type: 'check' });
          if (legal.canCall) options.push({ type: 'call' });
          if (legal.raise && rand(2) === 0) {
            const { min, max } = legal.raise;
            options.push({ type: 'raise', amount: min + rand(max - min + 1) });
          }
          if (legal.allInTo !== null && rand(3) === 0) options.push({ type: 'allIn' });
          const before = s;
          s = act(s, actor.seat, options[rand(options.length)]);

          if (s.handsCompleted > before.handsCompleted) {
            handsChecked++;
            if (s.lastHand!.awards.length > 1) sidePotHands++;
            if (s.lastHand!.awards.some((a) => a.winners.length > 1)) splitPotHands++;
            const folded = new Set(s.lastHand!.actions.filter((a) => a.action === 'fold').map((a) => a.seat));
            const contributed = before.hand!.players.reduce((sum, p) => sum + p.contribution, 0) +
              (s.lastHand!.actions.at(-1)?.amount ?? 0);
            let paid = s.lastHand!.refunds.reduce((sum, r) => sum + r.amount, 0);
            for (const pot of s.lastHand!.awards) {
              expect(pot.winners.reduce((sum, w) => sum + w.amount, 0)).toBe(pot.amount);
              for (const w of pot.winners) {
                expect(pot.eligibleSeats).toContain(w.seat);
                expect(folded.has(w.seat)).toBe(false);
              }
              for (const seat of pot.eligibleSeats) expect(folded.has(seat)).toBe(false);
              paid += pot.amount;
            }
            expect(paid).toBe(contributed);
          }
        }
        expect(totalChips(s)).toBe(total);
        for (const seat of s.seats) if (seat) expect(seat.stack).toBeGreaterThanOrEqual(0);
      }
    }
    expect(handsChecked).toBeGreaterThan(200);
    // The generated play must actually reach side pots and split pots.
    expect(sidePotHands).toBeGreaterThan(20);
    expect(splitPotHands).toBeGreaterThan(0);
    expect(new Set(sizes).size).toBe(8); // every table size from 2 to 9
  });
});

describe('showdown preference', () => {
  const holes = { 0: ['Kh', 'Kd'], 1: ['Ah', 'Ad'], 2: ['3h', '8s'] };
  const allInShowdown = (s: TableState) => {
    s = act(s, 0, { type: 'allIn' });
    s = act(s, 1, { type: 'call' });
    return act(s, 2, { type: 'call' });
  };

  it('mucks a losing hand when its player hides, and never sends those cards to others', () => {
    let s = startSession(table([1000, 1000, 1000]), id(0), deckFor(3, 0, holes, DRY_BOARD), NOW);
    s = setShowCards(s, id(0), false); // seat 0 (kings) will lose to aces
    expect(projectPlayerView(s, id(0), () => true).youShowCards).toBe(false);
    expect(projectPlayerView(s, id(1), () => true).youShowCards).toBe(true);
    s = allInShowdown(s);
    expect(s.lastHand!.reveals.map((r) => r.seat)).toEqual([1, 2]); // the winner and a loser who shows
    expect(s.lastHand!.mucked).toEqual([{ seat: 0, name: 'P0' }]);
    for (const viewer of [1, 2]) {
      const json = JSON.stringify(projectPlayerView(s, id(viewer), () => true));
      expect(json).not.toContain('"Kh"');
      expect(json).not.toContain('"Kd"');
    }
    // The player still sees their own mucked cards.
    expect(projectPlayerView(s, id(0), () => true).lastHandOwnCards).toEqual(['Kh', 'Kd']);
  });

  it('always shows a winner, including tied winners and side-pot-only winners', () => {
    let s = startSession(table([1000, 1000, 1000]), id(0), deckFor(3, 0, holes, DRY_BOARD), NOW);
    s = setShowCards(s, id(1), false); // the winner hides
    s = allInShowdown(s);
    expect(s.lastHand!.reveals.map((r) => r.seat)).toEqual([0, 1, 2]);
    expect(s.lastHand!.mucked).toEqual([]);

    const tie = deckFor(2, 0, { 0: ['2h', '3h'], 1: ['2d', '3d'] }, ['Ts', 'Js', 'Qd', 'Kh', 'Ac']);
    let t = startSession(table([1000, 1000]), id(0), tie, NOW);
    t = setShowCards(setShowCards(t, id(0), false), id(1), false);
    t = act(t, 0, { type: 'allIn' });
    t = act(t, 1, { type: 'call' });
    expect(t.lastHand!.reveals.map((r) => r.seat)).toEqual([0, 1]);

    // Seat 1 wins only the main pot; seat 0 wins the side pot; seat 2 loses both.
    let u = startSession(table([1000, 300, 1000]), id(0), deckFor(3, 0, holes, DRY_BOARD), NOW);
    for (const seat of [0, 1, 2]) u = setShowCards(u, id(seat), false);
    u = allInShowdown(u);
    expect(u.lastHand!.reveals.map((r) => r.seat)).toEqual([0, 1]);
    expect(u.lastHand!.mucked).toEqual([{ seat: 2, name: 'P2' }]);
  });

  it('ignores a repeated setting and refuses players who are not seated', () => {
    const s = table([1000, 1000]);
    expect(setShowCards(s, id(0), true)).toBe(s);
    expect(() => setShowCards(s, 'stranger', false)).toThrow(/not seated/);
  });
});
