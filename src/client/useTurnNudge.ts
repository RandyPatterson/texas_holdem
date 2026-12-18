import { useEffect, useState } from 'react';
import type { PlayerView } from '../shared/types';

/** How long it can be your turn before your own screen starts nudging you. */
export const TURN_NUDGE_MS = 30_000;

/**
 * True once it has been your turn for TURN_NUDGE_MS with no action. Any action (yours or a new turn) resets it.
 * This is display-only, on the acting player's own screen; nothing is sent to the server or other players.
 */
export function useTurnNudge(view: PlayerView | null, delayMs = TURN_NUDGE_MS): boolean {
  const turnKey = view?.legalActions && view.hand ? `${view.hand.handNumber}-${view.hand.actions.length}` : null;
  const [nudge, setNudge] = useState(false);
  useEffect(() => {
    setNudge(false);
    if (!turnKey) return;
    const timer = setTimeout(() => setNudge(true), delayMs);
    return () => clearTimeout(timer);
  }, [turnKey, delayMs]);
  return nudge && !!turnKey;
}
