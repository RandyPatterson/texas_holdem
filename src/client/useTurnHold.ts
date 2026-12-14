import { useEffect, useState } from 'react';
import type { PlayerView } from '../shared/types';
import { turnHoldMs } from './soundCues';

interface HoldState {
  view: PlayerView | null;
  holdUntil: number;
  heldSeat: number | null;
}

/**
 * Presentation pacing: after money goes into the pot, keep the previous player shown as
 * active (and nobody's action controls visible) until the chip sound has finished plus a
 * short pause. The authoritative view is unchanged; only what is displayed waits.
 */
export function useTurnHold(view: PlayerView | null): PlayerView | null {
  const [state, setState] = useState<HoldState>({ view, holdUntil: 0, heldSeat: null });
  const [, rerender] = useState(0);

  // Derive the hold while rendering so the new turn never flashes before the pause.
  let current = state;
  if (view !== state.view) {
    const now = Date.now();
    const hold = state.view && view ? turnHoldMs(state.view, view) : 0;
    const stillHolding = state.holdUntil > now && view?.hand?.handNumber === state.view?.hand?.handNumber;
    current = hold
      ? { view, holdUntil: now + hold, heldSeat: state.view?.hand?.toActSeat ?? null }
      : stillHolding
        ? { ...state, view }
        : { view, holdUntil: 0, heldSeat: null };
    setState(current);
  }

  useEffect(() => {
    const remaining = current.holdUntil - Date.now();
    if (remaining <= 0) return;
    const timer = setTimeout(() => rerender((n) => n + 1), remaining);
    return () => clearTimeout(timer);
  }, [current.holdUntil]);

  if (!view?.hand || current.holdUntil <= Date.now()) return view;
  return { ...view, legalActions: null, hand: { ...view.hand, toActSeat: current.heldSeat } };
}
