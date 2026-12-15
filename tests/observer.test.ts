import { describe, expect, it } from 'vitest';
import { describeAction, handActivity, winnerEntry } from '../src/client/ObserverPage';
import { fullDeck, shuffleDeck } from '../src/engine/cards';
import { addPlayer, applyPlayerAction, createTable, startSession, type TableState } from '../src/engine/game';
import { projectPlayerView } from '../src/engine/view';
import type { PlayerAction } from '../src/shared/types';

const NOW = '2026-01-01T00:00:00.000Z';
const id = (seat: number) => `p${seat}`;

function table(players: number): TableState {
  let s = createTable('t', { startingStack: 1000, smallBlind: 5, bigBlind: 10 }, { playerId: id(0), name: 'P0' });
  for (let i = 1; i < players; i++) s = addPlayer(s, { playerId: id(i), name: `P${i}` }).state;
  return s;
}
const act = (s: TableState, seat: number, action: PlayerAction) => applyPlayerAction(s, id(seat), action, NOW);
const observe = (s: TableState) => projectPlayerView(s, null, () => true);

describe('observer view', () => {
  it('never contains a hole card, during the hand or after showdown', () => {
    let s = startSession(table(3), id(0), shuffleDeck((n) => n - 1), NOW);
    const holeCards = s.hand!.players.flatMap((p) => p.holeCards);
    const check = (state: TableState) => {
      const json = JSON.stringify(observe(state));
      for (const card of holeCards) expect(json).not.toContain(`"${card}"`);
      expect(json).not.toMatch(/"deck"|"burns"/);
    };
    const live = observe(s);
    expect(live).toMatchObject({ youSeat: -1, youAreHost: false, legalActions: null, lastHandOwnCards: null });
    expect(live.seats.filter(Boolean).every((seat) => seat!.holeCards === null && seat!.hasHiddenCards)).toBe(true);
    check(s);

    // All-in showdown: players see the reveals, observers do not.
    s = act(s, 0, { type: 'allIn' });
    s = act(s, 1, { type: 'call' });
    s = act(s, 2, { type: 'call' });
    expect(s.lastHand!.reveals.length).toBeGreaterThan(0);
    expect(projectPlayerView(s, id(1), () => true).lastHand!.reveals.length).toBeGreaterThan(0);
    const after = observe(s);
    expect(after.lastHand!.reveals).toEqual([]);
    expect(after.lastHand!.board).toHaveLength(5); // community cards are public
    expect(after.lastHand!.awards.reduce((sum, a) => sum + a.amount, 0)).toBe(3000);
    // The winning hand type is shown; the cards behind it are not.
    expect(after.lastHand!.awards[0].handDescription).toBeTruthy();
    check(s);
  });
});

describe('observer activity log', () => {
  it('describes bets, raises, calls and folds', () => {
    let s = startSession(table(3), id(0), fullDeck(), NOW);
    s = act(s, 0, { type: 'raise', amount: 30 });
    s = act(s, 1, { type: 'call' });
    s = act(s, 2, { type: 'fold' });
    // Flop: first bet is a "bet", the next is a "raise".
    s = act(s, 1, { type: 'raise', amount: 20 });
    s = act(s, 0, { type: 'raise', amount: 60 });
    const actions = s.hand!.actions;
    const lines = actions.map((a, i) => describeAction(a, actions.slice(0, i)));
    expect(lines).toEqual([
      'P1 posts the small blind (5)',
      'P2 posts the big blind (10)',
      'P0 raises to 30',
      'P1 calls 25',
      'P2 folds',
      'P1 bets 20',
      'P0 raises to 60',
    ]);
  });

  it('describes each winning hand with the community cards but no hole cards', () => {
    // Uncontested: everyone else folds before the flop.
    let s = startSession(table(3), id(0), fullDeck(), NOW);
    s = act(s, 0, { type: 'fold' });
    s = act(s, 1, { type: 'fold' });
    expect(winnerEntry(observe(s).lastHand!)).toEqual({
      id: 'hand-1',
      handNumber: 1,
      lines: ['P2 wins 10 (everyone else folded)'],
      board: [],
    });

    // Showdown: the winner and their hand type, plus all five community cards.
    let t = startSession(table(2), id(0), fullDeck(), NOW);
    t = act(t, 0, { type: 'allIn' });
    t = act(t, 1, { type: 'call' });
    const summary = observe(t).lastHand!;
    const entry = winnerEntry(summary);
    expect(entry.board).toEqual(summary.board);
    expect(entry.board).toHaveLength(5);
    expect(entry.lines).toHaveLength(1);
    expect(entry.lines[0]).toMatch(/^(P[01] wins 2,000|P[01] and P[01] split 2,000) with [a-z]/);
    const holeCards = Object.values(t.lastHandHoleCards!).flat();
    for (const card of holeCards) expect(JSON.stringify(entry)).not.toContain(`"${card}"`);
  });

  it('lists every action street by street, then refunds and winners', () => {
    let s = startSession(table(3), id(0), fullDeck(), NOW);
    s = act(s, 0, { type: 'call' });
    s = act(s, 1, { type: 'call' });
    s = act(s, 2, { type: 'check' });
    const live = observe(s).hand!;
    const text = (items: ReturnType<typeof handActivity>) =>
      items.map((i) => (i.kind === 'street' ? `${i.label}: ${i.cards.join(' ')}` : i.text));
    const inProgress = text(handActivity({ ...live, summary: null }));
    expect(inProgress.slice(0, 5)).toEqual([
      'P1 posts the small blind (5)',
      'P2 posts the big blind (10)',
      'P0 calls 10',
      'P1 calls 5',
      'P2 checks',
    ]);
    expect(inProgress[5]).toBe(`Flop: ${live.board.join(' ')}`);
    expect(inProgress).toHaveLength(6);

    s = act(s, 1, { type: 'raise', amount: 50 });
    s = act(s, 2, { type: 'fold' });
    s = act(s, 0, { type: 'fold' });
    const done = observe(s).lastHand!;
    const finished = text(handActivity({ ...done, street: 'flop', summary: done }));
    expect(finished.slice(6)).toEqual([
      'P1 bets 50',
      'P2 folds',
      'P0 folds',
      'Uncalled 50 returned to P1',
      'P1 wins 30 (everyone else folded)',
    ]);
  });
  it('labels main and side pots and splits', () => {
    const entry = winnerEntry({
      handNumber: 7,
      buttonSeat: 0,
      board: ['2c', '7d', '9h', 'Js', '4c'],
      refunds: [],
      reveals: [],
      uncontested: false,
      actions: [],
      completedAt: NOW,
      awards: [
        { potIndex: 0, amount: 900, eligibleSeats: [0, 1, 2], handDescription: 'Pair of Aces', winners: [{ seat: 1, playerId: 'p1', name: 'Bo', amount: 900 }] },
        {
          potIndex: 1,
          amount: 60,
          eligibleSeats: [0, 2],
          handDescription: 'Pair of Kings',
          winners: [
            { seat: 0, playerId: 'p0', name: 'Al', amount: 30 },
            { seat: 2, playerId: 'p2', name: 'Cy', amount: 30 },
          ],
        },
      ],
    });
    expect(entry.lines).toEqual(['Main pot: Bo wins 900 with pair of aces', 'Side pot 1: Al and Cy split 60 with pair of kings']);
  });
});