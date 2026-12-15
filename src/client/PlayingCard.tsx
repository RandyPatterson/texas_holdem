import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Card } from '../shared/types';
import { sfx, soundsActive } from './sound';

const RANK_NAMES: Record<string, string> = {
  '2': 'Two', '3': 'Three', '4': 'Four', '5': 'Five', '6': 'Six', '7': 'Seven', '8': 'Eight', '9': 'Nine',
  T: 'Ten', J: 'Jack', Q: 'Queen', K: 'King', A: 'Ace',
};
const SUITS: Record<string, { symbol: string; name: string }> = {
  c: { symbol: '♣', name: 'clubs' },
  d: { symbol: '♦', name: 'diamonds' },
  h: { symbol: '♥', name: 'hearts' },
  s: { symbol: '♠', name: 'spades' },
};

export function cardLabel(card: Card): string {
  return `${RANK_NAMES[card[0]]} of ${SUITS[card[1]].name}`;
}

/** Suits are distinguished by symbol shape as well as color. */
export function PlayingCard({ card, small }: { card: Card; small?: boolean }) {
  const suit = SUITS[card[1]];
  const rank = card[0] === 'T' ? '10' : card[0];
  return (
    <span className={`card suit-${card[1]}${small ? ' small' : ''}`} role="img" aria-label={cardLabel(card)}>
      <span className="rank">{rank}</span>
      <span className="suit" aria-hidden="true">
        {suit.symbol}
      </span>
    </span>
  );
}

export function CardSlot() {
  return <span className="card slot" aria-hidden="true" />;
}

export const DEAL_SLIDE_MS = 700;
export const FLIP_MS = 600;
export const DEAL_STAGGER_MS = 300;

const ANIMATION_KEY = 'holdem.animations';

/** Players choose animations in the app; on by default regardless of the OS motion setting. */
export function animationsEnabled(): boolean {
  try {
    return localStorage.getItem(ANIMATION_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setAnimationsEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(ANIMATION_KEY, enabled ? 'on' : 'off');
  } catch {
    // Storage unavailable (e.g. private mode restrictions); the class below still applies.
  }
  document.documentElement.classList.toggle('no-animations', !enabled);
}

const prefersReducedMotion = () => !animationsEnabled();

/**
 * A table card that, when mounted, slides from the center of the felt to its
 * position face-down, then flips face-up once its value is known. If the value
 * arrives later (e.g. a showdown reveal), it flips in place.
 */
export function DealtCard({ card, delay = 0, small }: { card: Card | null; delay?: number; small?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  // Timing is fixed at mount so later re-renders do not restart the animation.
  const [mountDelay] = useState(() => (prefersReducedMotion() ? 0 : delay));
  const mountedAt = useRef(Date.now());
  const [faceUp, setFaceUp] = useState(false);
  // Cards already on the table when a snapshot loads (page load, reconnect) are silent;
  // a later reveal of such a card still plays its flip.
  const [audibleAtMount] = useState(soundsActive);
  const [cardAtMount] = useState(card);

  useLayoutEffect(() => {
    const el = ref.current;
    // Cards slide from the centre of the table (the player felt or the observer's oval table).
    const felt = el?.closest('.felt, .oval-table');
    // Measure once: a repeated effect run (StrictMode) would see the card already displaced.
    if (!el || !felt || el.classList.contains('dealing') || prefersReducedMotion()) return;
    const from = felt.getBoundingClientRect();
    const to = el.getBoundingClientRect();
    el.style.setProperty('--dx', `${from.left + from.width / 2 - (to.left + to.width / 2)}px`);
    el.style.setProperty('--dy', `${from.top + from.height / 2 - (to.top + to.height / 2)}px`);
    el.style.setProperty('--deal-delay', `${mountDelay}ms`);
    el.style.setProperty('--deal-duration', `${DEAL_SLIDE_MS}ms`);
    el.classList.add('dealing');
    if (audibleAtMount) sfx.deal(mountDelay);
  }, []);

  useEffect(() => {
    if (!card) {
      setFaceUp(false);
      return;
    }
    // Wait for the slide to finish before flipping; reveals after landing flip immediately.
    const landsAt = mountedAt.current + (prefersReducedMotion() ? 0 : mountDelay + DEAL_SLIDE_MS);
    const timer = setTimeout(() => {
      setFaceUp(true);
      if (audibleAtMount || card !== cardAtMount) sfx.flip();
    }, Math.max(0, landsAt - Date.now()));
    return () => clearTimeout(timer);
  }, [card]);

  const suit = card ? SUITS[card[1]] : null;
  return (
    <span ref={ref} className={`card3d${small ? ' small' : ''}`} role="img" aria-label={card && faceUp ? cardLabel(card) : 'Face-down card'}>
      <span className={`card3d-inner${faceUp ? ' face-up' : ''}`}>
        <span className={`card face back${small ? ' small' : ''}`} aria-hidden="true" />
        {card && suit && (
          <span className={`card face front suit-${card[1]}${small ? ' small' : ''}`} aria-hidden="true">
            <span className="rank">{card[0] === 'T' ? '10' : card[0]}</span>
            <span className="suit">{suit.symbol}</span>
          </span>
        )}
      </span>
    </span>
  );
}
