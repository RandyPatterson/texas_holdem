import { useEffect, useState } from 'react';

/** Whether a CSS media query currently matches; follows live changes (resizes, rotation). */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener('change', update);
    return () => list.removeEventListener('change', update);
  }, [query]);
  return matches;
}

/**
 * Desktop and tablet screens (at least 720 px wide, matching the oval table's styles, and 500 px tall) get the oval
 * table; phones, including phones turned sideways, keep the stacked mobile layout.
 */
export const WIDE_LAYOUT_QUERY = '(min-width: 720px) and (min-height: 500px)';

export function useWideLayout(): boolean {
  return useMediaQuery(WIDE_LAYOUT_QUERY);
}

/**
 * Large desktop screens, wide and tall enough for every player's box at full size around the oval with the whole table
 * visible (see .player-oval.full-seats). Smaller screens keep compact boxes for the other players.
 */
export const FULL_SEATS_QUERY = '(min-width: 1260px) and (min-height: 820px)';
