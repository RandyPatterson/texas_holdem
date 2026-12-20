import type { PlayerView, PublicActionRecord } from '../shared/types';

export type SoundCue =
  | { name: 'chips'; delayMs: number; bigBlinds: number }
  | { name: 'allIn' | 'check' | 'fold' | 'shuffle' | 'turn' | 'join' | 'paused' | 'resumed' | 'sessionEnd' | 'win'; delayMs: number };

const ACTION_GAP_MS = 140;
/** The shuffle plays first; blinds follow, then hole cards slide (TableView's SHUFFLE_LEAD_MS). */
const BLINDS_AFTER_SHUFFLE_MS = 500;
/** Approximate length of the money sounds (see sound.ts; all-in matches public/sounds/all-in.mp3). */
const MONEY_SOUND_MS = { chips: 450, allIn: 1000 } as const;
/** After money goes into the pot, the turn passes this long after its sound finishes. */
export const TURN_PAUSE_AFTER_MONEY_MS = 500;

function actionCue(action: PublicActionRecord, bigBlind: number, delayMs: number): SoundCue | null {
  switch (action.action) {
    case 'fold':
      return { name: 'fold', delayMs };
    case 'check':
      return { name: 'check', delayMs };
    case 'allIn':
      return { name: 'allIn', delayMs };
    default:
      // Blinds, calls and raises: coins dropping into the pot.
      return action.amount > 0 ? { name: 'chips', delayMs, bigBlinds: action.amount / bigBlind } : null;
  }
}

/** Sounds for the betting actions (and new-hand shuffle) since the previous view. */
function actionCues(prev: PlayerView, view: PlayerView): { cues: SoundCue[]; endMs: number } {
  const cues: SoundCue[] = [];
  const bigBlind = view.settings.bigBlind;
  let delay = 0;
  const play = (actions: PublicActionRecord[]) => {
    for (const action of actions) {
      const cue = actionCue(action, bigBlind, delay);
      if (cue) cues.push(cue);
      delay += ACTION_GAP_MS;
    }
  };
  const prevHand = prev.hand;
  if (view.hand && prevHand?.handNumber === view.hand.handNumber) {
    play(view.hand.actions.slice(prevHand.actions.length));
  } else if (view.hand) {
    cues.push({ name: 'shuffle', delayMs: 0 });
    delay = BLINDS_AFTER_SHUFFLE_MS;
    play(view.hand.actions); // the blinds
  } else if (prevHand && view.lastHand?.handNumber === prevHand.handNumber) {
    play(view.lastHand.actions.slice(prevHand.actions.length));
  }
  return { cues, endMs: delay };
}

function moneySoundEndMs(cues: SoundCue[]): number {
  let end = 0;
  for (const cue of cues) {
    if (cue.name === 'chips' || cue.name === 'allIn') end = Math.max(end, cue.delayMs + MONEY_SOUND_MS[cue.name]);
  }
  return end;
}

/**
 * How long to keep showing the previous player as active before switching to the new
 * one: when money went into the pot, wait for its sound plus TURN_PAUSE_AFTER_MONEY_MS.
 */
export function turnHoldMs(prev: PlayerView, view: PlayerView): number {
  const next = view.hand?.toActSeat ?? null;
  if (next === null) return 0;
  if (prev.hand?.handNumber === view.hand!.handNumber && prev.hand.toActSeat === next) return 0;
  const moneyEnd = moneySoundEndMs(actionCues(prev, view).cues);
  return moneyEnd > 0 ? moneyEnd + TURN_PAUSE_AFTER_MONEY_MS : 0;
}

/**
 * When a hand was just settled, how long until the pot is awarded on screen: after the
 * final actions, any all-in runout, and the showdown reveal flips. Null if no hand ended.
 */
export function winDelayMs(prev: PlayerView, view: PlayerView): number | null {
  const last = view.lastHand;
  if (!last || last.handNumber === prev.lastHand?.handNumber) return null;
  const prevHand = prev.hand;
  const runout = last.board.length - (prevHand?.handNumber === last.handNumber ? prevHand.board.length : 0);
  return actionCues(prev, view).endMs + (last.reveals.length ? 900 + runout * 300 : 250);
}

/**
 * Sounds for the change between two consecutive authoritative views. Card deal and
 * flip sounds are played by the animated cards themselves.
 */
export function soundCues(prev: PlayerView, view: PlayerView): SoundCue[] {
  const { cues, endMs: delay } = actionCues(prev, view);

  const winAt = winDelayMs(prev, view);
  if (winAt !== null) cues.push({ name: 'win', delayMs: winAt });

  // The ding plays when the turn actually passes to you (after any money sound and pause),
  // but not when a check handed you the turn: the knock already says it and the two clash.
  const checked = cues.some((cue) => cue.name === 'check');
  if (!prev.legalActions && view.legalActions && !checked) cues.push({ name: 'turn', delayMs: turnHoldMs(prev, view) });

  const seated = (v: PlayerView) => v.seats.filter(Boolean).length;
  if (seated(view) > seated(prev)) cues.push({ name: 'join', delayMs: 0 });

  if (prev.status === 'running' && view.status === 'paused') cues.push({ name: 'paused', delayMs: 0 });
  if (prev.status === 'paused' && view.status === 'running') cues.push({ name: 'resumed', delayMs: 0 });
  if (prev.status !== 'ended' && view.status === 'ended') cues.push({ name: 'sessionEnd', delayMs: delay + 1200 });
  return cues;
}
