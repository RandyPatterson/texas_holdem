import { useEffect, useState } from 'react';
import type { HandView, LegalActions, PlayerAction } from '../shared/types';
import { PokerIcon } from './PokerIcon';

/** Chips per step when dragging the bet slider (the amount box still accepts any whole number). */
const SLIDER_STEP = 5;

interface Props {
  legal: LegalActions;
  hand: HandView;
  streetBet: number;
  disabled: boolean;
  onAction: (action: PlayerAction) => void;
}

export function ActionBar({ legal, hand, streetBet, disabled, onAction }: Props) {
  const raise = legal.raise;
  const [amount, setAmount] = useState(raise?.min ?? 0);
  const [sizing, setSizing] = useState(false);

  // Reset the raise amount whenever the legal range changes.
  useEffect(() => {
    if (raise) setAmount(raise.min);
    setSizing(false);
  }, [raise?.min, raise?.max]);

  const clamp = (n: number) => (raise ? Math.min(Math.max(Math.round(n), raise.min), raise.max) : 0);
  const potRaiseTo = hand.currentBet + hand.pot + legal.callAmount;
  const isBet = hand.currentBet === 0;
  const verb = isBet ? 'Bet' : 'Raise to';
  const validAmount = raise !== null && Number.isSafeInteger(amount) && amount >= raise.min && amount <= raise.max;
  const showAllIn = legal.allInTo !== null && (!raise || raise.max !== raise.min);

  return (
    <div className="action-bar" role="group" aria-label="Your action">
      <div className="action-buttons">
        {legal.canCheck && (
          <button type="button" className="btn check" disabled={disabled} onClick={() => onAction({ type: 'check' })}>
            <PokerIcon action="check" />{' '}
            Check
          </button>
        )}
        {legal.canCall && (
          <button type="button" className="btn call" disabled={disabled} onClick={() => onAction({ type: 'call' })}>
            <PokerIcon action="call" />{' '}
            Call {legal.callAmount.toLocaleString()}
          </button>
        )}
        {raise && (
          <button
            type="button"
            className="btn raise-btn"
            aria-expanded={sizing}
            aria-controls="raise-form"
            disabled={disabled}
            onClick={() => setSizing((s) => !s)}
          >
            <PokerIcon action="raise" />{' '}
            {isBet ? 'Bet…' : 'Raise…'}
          </button>
        )}
        {showAllIn && (
          <button type="button" className="btn allin" disabled={disabled} onClick={() => onAction({ type: 'allIn' })}>
            <PokerIcon action="allIn" />{' '}
            All-in ({(legal.allInTo! - streetBet).toLocaleString()})
          </button>
        )}
        {legal.canFold && (
          <button type="button" className="btn fold" disabled={disabled} onClick={() => onAction({ type: 'fold' })}>
            <PokerIcon action="fold" />{' '}
            Fold
          </button>
        )}
      </div>
      {raise && sizing && (
        <form
          id="raise-form"
          className="raise"
          onSubmit={(e) => {
            e.preventDefault();
            if (validAmount) onAction({ type: 'raise', amount });
          }}
        >
          <label className="raise-label" htmlFor="raise-amount">
            {verb} (street total)
          </label>
          <div className="raise-row">
            <input
              id="raise-amount"
              type="number"
              inputMode="numeric"
              min={raise.min}
              max={raise.max}
              step={1}
              value={Number.isNaN(amount) ? '' : amount}
              onChange={(e) => setAmount(e.target.valueAsNumber)}
              aria-describedby="raise-range"
            />
            <button type="submit" className="btn raise-btn" disabled={disabled || !validAmount}>
              <PokerIcon action="raise" />{' '}
              {verb} {validAmount ? amount.toLocaleString() : ''}
            </button>
          </div>
          {raise.max > raise.min && (
            <input
              type="range"
              min={raise.min}
              max={raise.max}
              step={SLIDER_STEP}
              value={validAmount ? amount : raise.min}
              onChange={(e) => {
                const v = e.target.valueAsNumber;
                // Steps of 5 from the minimum; the last step lands exactly on the maximum.
                setAmount(v > raise.min && v + SLIDER_STEP > raise.max ? raise.max : v);
              }}
              aria-label={`${verb} amount`}
            />
          )}
          <div className="presets">
            <button type="button" className="btn small" onClick={() => setAmount(raise.min)}>
              Min
            </button>
            <button type="button" className="btn small" onClick={() => setAmount(clamp(hand.currentBet + (hand.pot + legal.callAmount) / 2))}>
              ½ pot
            </button>
            <button type="button" className="btn small" onClick={() => setAmount(clamp(potRaiseTo))}>
              Pot
            </button>
            <button type="button" className="btn small" onClick={() => setAmount(raise.max)}>
              Max
            </button>
          </div>
          <p id="raise-range" className="hint">
            Legal: {raise.min.toLocaleString()}–{raise.max.toLocaleString()}
          </p>
        </form>
      )}
    </div>
  );
}
