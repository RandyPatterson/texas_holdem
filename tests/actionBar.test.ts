import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ActionBar } from '../src/client/ActionBar';
import type { HandView, LegalActions } from '../src/shared/types';

const hand: HandView = {
  handNumber: 1,
  street: 'preflop',
  board: [],
  pot: 30,
  pots: [],
  currentBet: 20,
  actions: [],
  toActSeat: 0,
  smallBlindSeat: 1,
  bigBlindSeat: 2,
  turnDeadline: null,
};

const legal: LegalActions = {
  canFold: true,
  canCheck: false,
  canCall: true,
  callAmount: 20,
  raise: { min: 40, max: 1000 },
  allInTo: 1000,
};

function render(actions = legal, disabled = false, currentHand = hand) {
  return renderToStaticMarkup(createElement(ActionBar, {
    legal: actions,
    hand: currentHand,
    streetBet: 0,
    disabled,
    onAction: () => {},
  }));
}

describe('action button icons', () => {
  it('adds decorative icons without replacing action labels or amounts', () => {
    const buttons = render().match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [];
    expect(buttons).toHaveLength(4);
    for (const [index, label] of ['Fold', 'Call 20', 'Raise…', 'All-in (1,000)'].entries()) {
      expect(buttons[index]).toContain(label);
      expect(buttons[index]).toContain('<svg');
      expect(buttons[index]).toContain('aria-hidden="true"');
      expect(buttons[index]).toContain('focusable="false"');
    }
  });

  it('keeps unavailable actions hidden and disabled bet controls labelled', () => {
    const markup = render({
      ...legal,
      canFold: false,
      canCall: false,
      canCheck: true,
      allInTo: null,
    }, true, { ...hand, currentBet: 0 });
    const buttons = markup.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [];
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).toContain('Check');
    expect(buttons[0]).toContain('<svg');
    expect(buttons[0]).toContain('aria-hidden="true"');
    expect(buttons[0]).toContain('focusable="false"');
    expect(buttons[1]).toContain('Bet…');
    expect(buttons[1]).toContain('<svg');
    for (const button of buttons) expect(button).toContain('disabled=""');
  });
});
