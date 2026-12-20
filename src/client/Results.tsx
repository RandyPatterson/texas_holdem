import { useEffect, useState } from 'react';
import type { HandSummary, ResultsResponse } from '../shared/types';
import { api } from './api';
import { CollapsiblePanel } from './CollapsiblePanel';
import { navigate } from './navigation';
import { PlayingCard } from './PlayingCard';

const ACTION_LABELS: Record<string, string> = {
  smallBlind: 'posts small blind',
  bigBlind: 'posts big blind',
  fold: 'folds',
  check: 'checks',
  call: 'calls',
  raise: 'raises to',
  allIn: 'all-in',
};

export function HandSummaryView({ hand }: { hand: HandSummary }) {
  return (
    <div className="hand-summary">
      <ul className="awards">
        {hand.awards.map((a) => (
          <li key={a.potIndex}>
            {hand.awards.length > 1 && (
              <strong>
                {a.potIndex === 0 ? 'Main pot' : `Side pot ${a.potIndex}`} ({a.amount.toLocaleString()}):{' '}
              </strong>
            )}
            {a.winners.map((w) => `${w.name} wins ${w.amount.toLocaleString()}`).join(' · ')}
            {a.handDescription ? ` with ${a.handDescription.toLowerCase()}` : ''}
            {a.winners.length > 1 ? ' (split pot)' : ''}
            {hand.uncontested ? ' (uncontested)' : ''}
          </li>
        ))}
        {hand.refunds.map((r) => (
          <li key={`r${r.seat}`} className="muted">
            {r.amount.toLocaleString()} uncalled returned to {r.name}
          </li>
        ))}
      </ul>
      {hand.reveals.length > 0 && (
        <ul className="reveals">
          {hand.reveals.map((r) => (
            <li key={r.seat}>
              {r.name}: {r.holeCards.map((c) => <PlayingCard key={c} card={c} small />)} {r.handDescription}
            </li>
          ))}
        </ul>
      )}
      {hand.mucked && hand.mucked.length > 0 && (
        <p className="muted mucked">{hand.mucked.map((m) => m.name).join(', ')} mucked (cards not shown)</p>
      )}
      <details>
        <summary>Actions</summary>
        <ol className="action-log">
          {hand.actions.map((a, i) => (
            <li key={i}>
              <span className="muted">{a.street}</span> {a.name} {ACTION_LABELS[a.action]}
              {a.action === 'raise' || (a.action === 'allIn' && a.streetBetAfter > 0)
                ? ` ${a.streetBetAfter.toLocaleString()}`
                : a.amount > 0
                  ? ` ${a.amount.toLocaleString()}`
                  : ''}
            </li>
          ))}
        </ol>
      </details>
    </div>
  );
}

/** The session totals table; departed players are marked and keep the balance they left with. */
export function SessionTotals({ results }: { results: ResultsResponse }) {
  return (
    <CollapsiblePanel
      storageKey="totals"
      title={results.final ? 'Final results' : 'Session totals'}
      label="Session results"
      className="results"
    >
      <table>
        <thead>
          <tr>
            <th scope="col">Player</th>
            <th scope="col">Buy-in</th>
            <th scope="col">Chips</th>
            <th scope="col">Net</th>
          </tr>
        </thead>
        <tbody>
          {results.totals.map((t) => (
            <tr key={t.playerId} className={t.left ? 'left-player' : undefined}>
              <td>
                {t.name}
                {t.left && <span className="muted"> ({t.removed ? 'removed' : 'left'})</span>}
              </td>
              <td>
                {(t.initialAllocation + t.rebuys).toLocaleString()}
                {t.rebuys > 0 && <span className="muted"> (incl. {t.rebuys.toLocaleString()} rebuys)</span>}
              </td>
              <td>{t.closingStack.toLocaleString()}</td>
              <td className={t.netResult > 0 ? 'pos' : t.netResult < 0 ? 'neg' : ''}>
                {t.netResult > 0 ? '+' : ''}
                {t.netResult.toLocaleString()}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!results.final && <p className="hint">Live balances update between hands.</p>}
    </CollapsiblePanel>
  );
}

export function ResultsPanel({ invite, refreshKey }: { invite: string; refreshKey: string }) {
  const [results, setResults] = useState<ResultsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .results(invite)
      .then((r) => !cancelled && (setResults(r), setError(null)))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [invite, refreshKey]);

  if (error) return <p className="error">{error}</p>;
  if (!results) return null;
  return (
    <>
      <SessionTotals results={results} />
      {results.hands.length > 0 && (
        <p>
          <a
            href={`/t/${invite}/history`}
            onClick={(e) => {
              e.preventDefault();
              navigate(`/t/${invite}/history`);
            }}
          >
            Hand history ({results.hands.length} {results.hands.length === 1 ? 'hand' : 'hands'})
          </a>
        </p>
      )}
    </>
  );
}
