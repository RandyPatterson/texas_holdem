import type { Card } from '../shared/types';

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

export function CardBack({ small }: { small?: boolean }) {
  return <span className={`card back${small ? ' small' : ''}`} role="img" aria-label="Hidden card" />;
}

export function CardSlot() {
  return <span className="card slot" aria-hidden="true" />;
}
