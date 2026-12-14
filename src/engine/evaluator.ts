import type { Card } from '../shared/types';
import { rankValue, suitOf } from './cards';

// Application-owned Hold'em evaluator. Kept behind this small interface so a
// validated third-party evaluator (e.g. poker-utils) can be swapped in later.

export enum HandCategory {
  HighCard = 0,
  Pair = 1,
  TwoPair = 2,
  ThreeOfAKind = 3,
  Straight = 4,
  Flush = 5,
  FullHouse = 6,
  FourOfAKind = 7,
  StraightFlush = 8,
}

const CATEGORY_NAMES = [
  'High card',
  'Pair',
  'Two pair',
  'Three of a kind',
  'Straight',
  'Flush',
  'Full house',
  'Four of a kind',
  'Straight flush',
];

const RANK_NAMES: Record<number, string> = {
  2: 'Twos', 3: 'Threes', 4: 'Fours', 5: 'Fives', 6: 'Sixes', 7: 'Sevens', 8: 'Eights',
  9: 'Nines', 10: 'Tens', 11: 'Jacks', 12: 'Queens', 13: 'Kings', 14: 'Aces',
};
const HIGH_NAMES: Record<number, string> = {
  2: 'Two', 3: 'Three', 4: 'Four', 5: 'Five', 6: 'Six', 7: 'Seven', 8: 'Eight',
  9: 'Nine', 10: 'Ten', 11: 'Jack', 12: 'Queen', 13: 'King', 14: 'Ace',
};

export interface HandRank {
  category: HandCategory;
  /** Category followed by tie-break ranks, compared lexicographically. */
  score: number[];
  best: Card[];
  description: string;
}

export function compareRanks(a: HandRank, b: HandRank): number {
  for (let i = 0; i < Math.max(a.score.length, b.score.length); i++) {
    const diff = (a.score[i] ?? 0) - (b.score[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function straightHigh(uniqueDesc: number[]): number | null {
  const ranks = uniqueDesc.includes(14) ? [...uniqueDesc, 1] : uniqueDesc;
  for (let i = 0; i + 4 < ranks.length; i++) {
    if (ranks[i] - ranks[i + 4] === 4) return ranks[i];
  }
  return null;
}

function evaluateFive(cards: Card[]): HandRank {
  const values = cards.map(rankValue).sort((a, b) => b - a);
  const isFlush = cards.every((c) => suitOf(c) === suitOf(cards[0]));
  const unique = [...new Set(values)];
  const straight = unique.length === 5 ? straightHigh(unique) : null;

  const counts = new Map<number, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  // Group by count desc, then rank desc.
  const groups = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const groupRanks = groups.map((g) => g[0]);

  let category: HandCategory;
  let tiebreak: number[];
  let description: string;

  if (straight && isFlush) {
    category = HandCategory.StraightFlush;
    tiebreak = [straight];
    description = straight === 14 ? 'Royal flush' : `Straight flush, ${HIGH_NAMES[straight]} high`;
  } else if (groups[0][1] === 4) {
    category = HandCategory.FourOfAKind;
    tiebreak = groupRanks;
    description = `Four of a kind, ${RANK_NAMES[groupRanks[0]]}`;
  } else if (groups[0][1] === 3 && groups[1][1] === 2) {
    category = HandCategory.FullHouse;
    tiebreak = groupRanks;
    description = `Full house, ${RANK_NAMES[groupRanks[0]]} full of ${RANK_NAMES[groupRanks[1]]}`;
  } else if (isFlush) {
    category = HandCategory.Flush;
    tiebreak = values;
    description = `Flush, ${HIGH_NAMES[values[0]]} high`;
  } else if (straight) {
    category = HandCategory.Straight;
    tiebreak = [straight];
    description = `Straight, ${HIGH_NAMES[straight]} high`;
  } else if (groups[0][1] === 3) {
    category = HandCategory.ThreeOfAKind;
    tiebreak = groupRanks;
    description = `Three of a kind, ${RANK_NAMES[groupRanks[0]]}`;
  } else if (groups[0][1] === 2 && groups[1][1] === 2) {
    category = HandCategory.TwoPair;
    tiebreak = groupRanks;
    description = `Two pair, ${RANK_NAMES[groupRanks[0]]} and ${RANK_NAMES[groupRanks[1]]}`;
  } else if (groups[0][1] === 2) {
    category = HandCategory.Pair;
    tiebreak = groupRanks;
    description = `Pair of ${RANK_NAMES[groupRanks[0]]}`;
  } else {
    category = HandCategory.HighCard;
    tiebreak = values;
    description = `High card, ${HIGH_NAMES[values[0]]}`;
  }

  return { category, score: [category, ...tiebreak], best: [...cards], description };
}

/** Best five-card hand from five to seven cards. */
export function evaluateHand(cards: Card[]): HandRank {
  if (cards.length < 5 || cards.length > 7) throw new Error('Evaluate 5-7 cards');
  if (new Set(cards).size !== cards.length) throw new Error('Duplicate cards');
  let best: HandRank | null = null;
  const n = cards.length;
  for (let a = 0; a < n; a++)
    for (let b = a + 1; b < n; b++)
      for (let c = b + 1; c < n; c++)
        for (let d = c + 1; d < n; d++)
          for (let e = d + 1; e < n; e++) {
            const rank = evaluateFive([cards[a], cards[b], cards[c], cards[d], cards[e]]);
            if (!best || compareRanks(rank, best) > 0) best = rank;
          }
  return best!;
}

export function categoryName(category: HandCategory): string {
  return CATEGORY_NAMES[category];
}
