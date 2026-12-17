import { describe, expect, it } from 'vitest';
import { fullDeck } from '../src/engine/cards';
import {
  addPlayer,
  applyPlayerAction,
  applyTurnTimeout,
  armTurnClock,
  createTable,
  DISCONNECT_GRACE_SECONDS,
  pauseTable,
  resumeTable,
  startSession,
  turnDeadline,
  type TableState,
} from '../src/engine/game';
import { projectPlayerView } from '../src/engine/view';

const T0 = '2026-01-01T00:00:00.000Z';
const at = (seconds: number) => new Date(Date.parse(T0) + seconds * 1000).toISOString();
const id = (seat: number) => `p${seat}`;

function table(players: number, turnSeconds?: number, graceSeconds?: number): TableState {
  let s = createTable('t', { startingStack: 1000, smallBlind: 5, bigBlind: 10, turnSeconds, graceSeconds }, { playerId: id(0), name: 'P0' });
  for (let i = 1; i < players; i++) s = addPlayer(s, { playerId: id(i), name: `P${i}` }).state;
  return startSession(s, id(0), fullDeck(), T0);
}
const toAct = (s: TableState) => s.hand!.toActSeat!;
const away = (seat: number) => (pid: string) => pid !== id(seat);

describe('turn clock for disconnected players', () => {
  it('starts only when the player to act is away, and is never reset', () => {
    let s = table(3, 45);
    const seat = toAct(s);
    expect(armTurnClock(s, () => true, T0)).toBe(s); // connected: no clock at all
    s = armTurnClock(s, away(seat), T0);
    expect(turnDeadline(s)).toBe(at(45));
    // Reconnecting and dropping again later in the same turn keeps the original deadline.
    expect(armTurnClock(s, away(seat), at(20))).toBe(s);
    expect(projectPlayerView(s, id((seat + 1) % 3), away(seat)).hand!.turnDeadline).toBe(at(45));
    expect(projectPlayerView(s, null, () => true).hand!.turnDeadline).toBeNull(); // back: not shown

    // Any action ends that turn's clock; the next away player gets their own.
    s = applyPlayerAction(s, id(seat), { type: 'call' }, at(5));
    expect(turnDeadline(s)).toBeNull();
    const next = toAct(s);
    s = armTurnClock(s, away(next), at(6));
    expect(turnDeadline(s)).toBe(at(6 + 45));
  });

  it('gives one grace period per player per hand, then checks or folds and sits the player out', () => {
    let s = table(3); // default 30 seconds
    const seat = toAct(s); // facing the big blind
    s = armTurnClock(s, away(seat), T0);
    expect(applyTurnTimeout(s, away(seat), at(29))).toBe(s); // not yet
    expect(applyTurnTimeout(s, () => true, at(31))).toBe(s); // reconnected in time: never timed out

    s = applyTurnTimeout(s, away(seat), at(30));
    expect(turnDeadline(s)).toBe(at(30 + DISCONNECT_GRACE_SECONDS));
    expect(s.hand!.graceUsedBy).toEqual([id(seat)]);
    expect(projectPlayerView(s, id(0), away(seat)).hand).toMatchObject({ turnGraceApplied: true });

    s = applyTurnTimeout(s, away(seat), at(60));
    expect(s.hand!.actions.at(-1)).toMatchObject({ seat, action: 'fold' }); // a bet to call: folded
    expect(s.seats[seat]!.sittingOut).toBe('disconnected');

    // Later in the same hand there is no second grace: the deadline goes straight to an action.
    let t = table(3);
    const bb = t.hand!.bigBlindSeat;
    t = { ...t, hand: { ...t.hand!, graceUsedBy: [id(bb)] } };
    while (toAct(t) !== bb) t = applyPlayerAction(t, id(toAct(t)), { type: 'call' }, T0);
    t = armTurnClock(t, away(bb), at(1));
    t = applyTurnTimeout(t, away(bb), at(31));
    expect(t.hand!.actions.filter((a) => a.seat === bb).at(-1)).toMatchObject({ action: 'check' }); // free: checked
  });

  it('never applies an overdue clock across a pause, and issues a fresh deadline on resume', () => {
    let s = table(2);
    const seat = toAct(s);
    s = armTurnClock(s, away(seat), T0);
    s = pauseTable(s, 'restart');
    expect(applyTurnTimeout(s, away(seat), at(600))).toBe(s); // paused: nothing happens
    s = resumeTable(s, id(0), at(600));
    expect(turnDeadline(s)).toBeNull();
    s = armTurnClock(s, away(seat), at(600));
    expect(turnDeadline(s)).toBe(at(630));
  });

  it('uses the extra time chosen for the table, and none at all when it is 0', () => {
    let s = table(2, 20, 90);
    const seat = toAct(s);
    s = applyTurnTimeout(armTurnClock(s, away(seat), T0), away(seat), at(20));
    expect(turnDeadline(s)).toBe(at(110));

    let none = table(2, 20, 0);
    const graceUsed = (h: TableState['hand']) => h?.graceUsedBy ?? [];
    none = applyTurnTimeout(armTurnClock(none, away(seat), T0), away(seat), at(20));
    // Straight to the action: the fold ends this heads-up hand.
    expect(none.lastHand!.actions.at(-1)).toMatchObject({ seat, action: 'fold' });
    expect(graceUsed(none.hand)).toEqual([]);
  });

  it('accepts turn times from 10 to 300 seconds and extra time from 0 to 300', () => {
    expect(() => table(2, 30, -1)).toThrow(/0 to 300/);
    expect(() => table(2, 30, 301)).toThrow(/0 to 300/);
    expect(() => table(2, 9)).toThrow(/10 to 300/);
    expect(() => table(2, 301)).toThrow(/10 to 300/);
    expect(() => table(2, 12.5)).toThrow(/10 to 300/);
    expect(table(2, 10).settings.turnSeconds).toBe(10);
  });
});
