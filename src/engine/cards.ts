import type { Card } from '../shared/types';

export const RANKS = '23456789TJQKA';
export const SUITS = 'cdhs';

export function rankValue(card: Card): number {
  const value = RANKS.indexOf(card[0]) + 2;
  if (value < 2) throw new Error(`Invalid card: ${card}`);
  return value;
}

export function suitOf(card: Card): string {
  return card[1];
}

export function isCard(value: unknown): value is Card {
  return typeof value === 'string' && value.length === 2 && RANKS.includes(value[0]) && SUITS.includes(value[1]);
}

export function fullDeck(): Card[] {
  const deck: Card[] = [];
  for (const suit of SUITS) for (const rank of RANKS) deck.push(rank + suit);
  return deck;
}

/**
 * Fisher-Yates shuffle driven by an injected integer source. `randomInt(n)` must
 * return an unbiased integer in [0, n). The server supplies crypto.randomInt.
 */
export function shuffleDeck(randomInt: (maxExclusive: number) => number): Card[] {
  const deck = fullDeck();
  for (let i = deck.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

export function assertValidDeck(deck: Card[]): void {
  if (deck.length !== 52 || new Set(deck).size !== 52 || !deck.every(isCard)) {
    throw new Error('Deck must contain each of the 52 cards exactly once');
  }
}
