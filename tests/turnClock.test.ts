import { describe, expect, it } from 'vitest';
import { fullDeck } from '../src/engine/cards';
import {
  addPlayer,
  applyPlayerAction,
  applyTurnTimeout,
  armTurnClock,
  createTable,
  pauseTable,
  resumeTable,
  startSession,
  turnDeadline,
  upgradeState,
  type TableState,
} from '../src/engine/game';
import { projectPlayerView } from '../src/engine/view';

const T0 = '2026-01-01T00:00:00.000Z';
const at = (seconds: number) => new Date(Date.parse(T0) + seconds * 1000).toISOString();
const id = (seat: number) => `p${seat}`;

function table(players: number, turnSeconds?: number): TableState {
  let s = createTable('t', { startingStack: 1000, smallBlind: 5, bigBlind: 10, turnSeconds }, { playerId: id(0), name: 'P0' });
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


  it('at the deadline checks when free, otherwise folds, and sits the player out', () => {
    let s = table(3); // default 30 seconds
    const seat = toAct(s); // facing the big blind
    s = armTurnClock(s, away(seat), T0);
    expect(applyTurnTimeout(s, away(seat), at(29))).toBe(s); // not yet
    expect(applyTurnTimeout(s, () => true, at(31))).toBe(s); // reconnected in time: never timed out

    s = applyTurnTimeout(s, away(seat), at(30));
    expect(s.hand!.actions.at(-1)).toMatchObject({ seat, action: 'fold' }); // a bet to call: folded
    expect(s.seats[seat]!.sittingOut).toBe('disconnected');

    // The big blind can check for free, so a timeout checks instead of folding.
    let t = table(3);
    const bb = t.hand!.bigBlindSeat;
    while (toAct(t) !== bb) t = applyPlayerAction(t, id(toAct(t)), { type: 'call' }, T0);
    t = armTurnClock(t, away(bb), at(1));
    t = applyTurnTimeout(t, away(bb), at(31));
    expect(t.hand!.actions.filter((a) => a.seat === bb).at(-1)).toMatchObject({ action: 'check' });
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

  it('upgrades saved tables by dropping the removed extra-time setting and bookkeeping', () => {
    const start = table(2);
    const s = armTurnClock(start, away(toAct(start)), T0);
    const v3 = JSON.parse(JSON.stringify(s));
    v3.engineSchemaVersion = 3;
    v3.settings.graceSeconds = 30;
    v3.hand.graceUsedBy = [id(0)];
    v3.hand.turnClock.graceApplied = true;
    const upgraded = upgradeState(v3, 3);
    expect(upgraded.engineSchemaVersion).toBe(4);
    expect(JSON.stringify(upgraded)).not.toMatch(/grace/i);
    expect(turnDeadline(upgraded)).toBe(turnDeadline(s)); // the deadline itself is kept
  });

  it('accepts turn times from 10 to 300 seconds', () => {
    expect(() => table(2, 9)).toThrow(/10 to 300/);
    expect(() => table(2, 301)).toThrow(/10 to 300/);
    expect(() => table(2, 12.5)).toThrow(/10 to 300/);
    expect(table(2, 10).settings.turnSeconds).toBe(10);
  });
});