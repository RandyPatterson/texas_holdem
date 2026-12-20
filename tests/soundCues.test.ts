import { describe, expect, it } from 'vitest';
import { soundCues, turnHoldMs, winDelayMs } from '../src/client/soundCues';
import { winnersOf } from '../src/client/WinBanner';
import { fullDeck } from '../src/engine/cards';
import {
  addPlayer,
  applyPlayerAction,
  createTable,
  pauseTable,
  requestEnd,
  resumeAfterReconnect,
  startSession,
  type TableState,
} from '../src/engine/game';
import { projectPlayerView } from '../src/engine/view';
import type { HandSummary, PlayerAction } from '../src/shared/types';

const NOW = '2026-01-01T00:00:00.000Z';
const id = (seat: number) => `p${seat}`;

function table(players: number): TableState {
  let s = createTable('t', { startingStack: 1000, smallBlind: 5, bigBlind: 10 }, { playerId: id(0), name: 'P0' });
  for (let i = 1; i < players; i++) s = addPlayer(s, { playerId: id(i), name: `P${i}` }).state;
  return s;
}

const view = (s: TableState, seat: number) => projectPlayerView(s, id(seat), () => true);
const cues = (a: TableState, b: TableState, seat = 0) => soundCues(view(a, seat), view(b, seat));
const names = (a: TableState, b: TableState, seat = 0) => cues(a, b, seat).map((c) => c.name);
const act = (s: TableState, seat: number, action: PlayerAction) => applyPlayerAction(s, id(seat), action, NOW);

describe('sound cues', () => {
  it('plays a join pop when someone sits down', () => {
    const one = table(1);
    expect(names(one, addPlayer(one, { playerId: id(1), name: 'P1' }).state)).toEqual(['join']);
  });

  it('shuffles, then drops the blinds, then dings for the first player to act', () => {
    const waiting = table(3);
    const dealt = startSession(waiting, id(0), fullDeck(), NOW);
    expect(cues(waiting, dealt, 0)).toEqual([
      { name: 'shuffle', delayMs: 0 },
      { name: 'chips', delayMs: 500, bigBlinds: 0.5 },
      { name: 'chips', delayMs: 640, bigBlinds: 1 },
      // Big blind chips start at 640 ms, sound for ~450 ms, then a 500 ms pause.
      { name: 'turn', delayMs: 640 + 450 + 500 },
    ]);
    // Seat 1 is not to act, so no ding there.
    expect(names(waiting, dealt, 1)).toEqual(['shuffle', 'chips', 'chips']);
  });

  it('maps each betting action to its sound and dings only when the turn arrives', () => {
    const s0 = startSession(table(3), id(0), fullDeck(), NOW);
    const s1 = act(s0, 0, { type: 'call' });
    expect(names(s0, s1, 0)).toEqual(['chips']);
    expect(names(s0, s1, 1)).toEqual(['chips', 'turn']);
    const s2 = act(s1, 1, { type: 'fold' });
    expect(names(s1, s2, 2)).toEqual(['fold', 'turn']);
    const s3 = act(s2, 2, { type: 'check' }); // closes preflop
    expect(names(s2, s3, 0)).toEqual(['check']);
    // A check that passes the turn to you plays only the knock, without the ding.
    const s3b = act(s3, 2, { type: 'check' });
    expect(view(s3b, 0).legalActions).toBeTruthy();
    expect(names(s3, s3b, 0)).toEqual(['check']);
    const s4 = act(s3, 2, { type: 'allIn' });
    expect(names(s3, s4, 0)).toEqual(['allIn', 'turn']);
    // A repeated snapshot (e.g. a connection change) plays nothing.
    expect(names(s4, s4, 0)).toEqual([]);
  });

  it('plays the last action and then the win, for every player at the table', () => {
    const s0 = startSession(table(3), id(0), fullDeck(), NOW);
    const s1 = act(s0, 0, { type: 'fold' });
    const s2 = act(s1, 1, { type: 'fold' }); // big blind (seat 2) wins uncontested
    for (const seat of [0, 2]) {
      expect(cues(s1, s2, seat)).toEqual([
        { name: 'fold', delayMs: 0 },
        { name: 'win', delayMs: 140 + 250 },
      ]);
      expect(winDelayMs(view(s1, seat), view(s2, seat))).toBe(140 + 250);
    }
    // No hand ended: no win.
    expect(winDelayMs(view(s0, 0), view(s1, 0))).toBeNull();
  });

  it('names every winner once with their total across pots', () => {
    const hand = {
      awards: [
        { potIndex: 0, amount: 900, eligibleSeats: [0, 1, 2], winners: [{ seat: 1, playerId: 'p1', name: 'Bo', amount: 900 }] },
        {
          potIndex: 1,
          amount: 60,
          eligibleSeats: [0, 1],
          winners: [
            { seat: 1, playerId: 'p1', name: 'Bo', amount: 30 },
            { seat: 0, playerId: 'p0', name: 'Al', amount: 30 },
          ],
        },
      ],
    } as unknown as HandSummary;
    expect(winnersOf(hand)).toEqual([
      { seat: 1, name: 'Bo', amount: 930 },
      { seat: 0, name: 'Al', amount: 30 },
    ]);
  });

  it('waits for the runout and reveals before the showdown win', () => {
    const s0 = startSession(table(2), id(0), fullDeck(), NOW);
    const s1 = act(s0, 0, { type: 'allIn' });
    const s2 = act(s1, 1, { type: 'call' });
    const win = cues(s1, s2, 0).find((c) => c.name === 'win')!;
    expect(win.delayMs).toBe(140 + 900 + 5 * 300);
  });

  it('marks pauses, automatic resumes and the end of the session', () => {
    const running = startSession(table(2), id(0), fullDeck(), NOW);
    const paused = pauseTable(running, 'disconnect');
    expect(names(running, paused)).toEqual(['paused']);
    expect(names(paused, resumeAfterReconnect(paused, NOW))).toEqual(['turn', 'resumed']);

    const folded = act(running, 0, { type: 'fold' });
    expect(names(folded, requestEnd(folded, id(0), NOW))).toEqual(['sessionEnd']);
  });

  it('holds the turn after money enters the pot, but not after a check or fold', () => {
    const s0 = startSession(table(3), id(0), fullDeck(), NOW);
    const hold = (a: TableState, b: TableState) => turnHoldMs(view(a, 0), view(b, 0));
    const called = act(s0, 0, { type: 'call' });
    expect(hold(s0, called)).toBe(450 + 500);
    const folded = act(called, 1, { type: 'fold' });
    expect(hold(called, folded)).toBe(0);
    const checked = act(folded, 2, { type: 'check' });
    expect(hold(folded, checked)).toBe(0);
    const shoved = act(checked, 2, { type: 'allIn' });
    expect(hold(checked, shoved)).toBe(1000 + 500);
    // The ding for the next player waits for the same hold.
    expect(cues(checked, shoved, 0).find((c) => c.name === 'turn')).toEqual({ name: 'turn', delayMs: 1500 });
    // Same player still to act (e.g. a connection-only update): no hold.
    expect(hold(shoved, shoved)).toBe(0);
  });
});
