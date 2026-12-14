import { useEffect, useRef, useState } from 'react';
import type { HandSummary, PlayerView } from '../shared/types';
import { soundsSuppressed } from './sound';
import { winDelayMs } from './soundCues';

export const WIN_BANNER_MS = 5000;

interface Banner {
  hand: HandSummary;
  youSeat: number;
}

/** Shows the winners of a just-settled hand for WIN_BANNER_MS, starting when the pot is awarded. */
export function useWinBanner(view: PlayerView | null): Banner | null {
  const [banner, setBanner] = useState<Banner | null>(null);
  const previous = useRef<PlayerView | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  useEffect(() => {
    const prev = previous.current;
    previous.current = view;
    // Not on page load or reconnect: that result is old news.
    if (!prev || !view || soundsSuppressed()) return;
    const delay = winDelayMs(prev, view);
    if (delay === null) return;
    const next = { hand: view.lastHand!, youSeat: view.youSeat };
    timers.current.push(
      setTimeout(() => setBanner(next), delay),
      setTimeout(() => setBanner((b) => (b === next ? null : b)), delay + WIN_BANNER_MS),
    );
  }, [view]);

  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  return banner;
}

/** Winners and their total winnings across all pots, in award order. */
export function winnersOf(hand: HandSummary): { seat: number; name: string; amount: number }[] {
  const totals = new Map<number, { seat: number; name: string; amount: number }>();
  for (const pot of hand.awards) {
    for (const w of pot.winners) {
      const entry = totals.get(w.seat) ?? { seat: w.seat, name: w.name, amount: 0 };
      entry.amount += w.amount;
      totals.set(w.seat, entry);
    }
  }
  return [...totals.values()];
}

function joinNames(names: string[]): string {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} & ${names[names.length - 1]}`;
}

export function WinBanner({ banner }: { banner: Banner | null }) {
  if (!banner) return null;
  const winners = winnersOf(banner.hand);
  const names = winners.map((w) => (w.seat === banner.youSeat ? `${w.name} (you)` : w.name));
  const split = winners.length > 1 && banner.hand.awards.length === 1;
  const headline = split ? `${joinNames(names)} split the pot!` : `${joinNames(names)} ${winners.length > 1 ? 'win' : 'wins'}!`;
  const description = banner.hand.awards[0]?.handDescription;
  return (
    <div className="win-banner" role="status" aria-live="assertive">
      <div className="win-banner-card" style={{ animationDuration: `${WIN_BANNER_MS}ms` }}>
        <div className="win-trophy" aria-hidden="true">
          🏆
        </div>
        <p className="win-headline">{headline}</p>
        <p className="win-detail">
          {winners.map((w) => `+${w.amount.toLocaleString()}`).join(' · ')}
          {description ? ` · ${description}` : ''}
        </p>
      </div>
    </div>
  );
}
