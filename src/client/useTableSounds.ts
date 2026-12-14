import { useEffect, useRef } from 'react';
import type { PlayerView } from '../shared/types';
import { sfx, soundsActive } from './sound';
import { soundCues } from './soundCues';

/** Plays sound effects for changes between consecutive authoritative views. */
export function useTableSounds(view: PlayerView | null): void {
  const previous = useRef<PlayerView | null>(null);

  useEffect(() => {
    const prev = previous.current;
    previous.current = view;
    // The first snapshot after loading or reconnecting is a baseline, not news.
    if (!view || !prev || !soundsActive()) return;
    for (const cue of soundCues(prev, view)) {
      switch (cue.name) {
        case 'chips':
          sfx.chips(cue.bigBlinds, cue.delayMs);
          break;
        case 'win':
          sfx.win(cue.delayMs);
          sfx.cheer(cue.delayMs);
          break;
        case 'join':
          sfx.join();
          break;
        case 'paused':
          sfx.paused();
          break;
        case 'resumed':
          sfx.resumed();
          break;
        default:
          sfx[cue.name](cue.delayMs);
      }
    }
  }, [view]);
}
