import { useEffect, useState } from 'react';
import type { OpenTableSummary } from '../shared/types';
import { api } from './api';
import { PokerIcon } from './PokerIcon';

export function OpenTablesList({ tables }: { tables: OpenTableSummary[] }) {
  if (tables.length === 0) return <p className="muted">No open tables right now.</p>;
  return (
    <table className="public-tables-list">
      <thead>
        <tr>
          <th scope="col">Created</th>
          <th scope="col">Seats</th>
          <th scope="col">Players connected</th>
          <th scope="col">Join</th>
        </tr>
      </thead>
      <tbody>
        {tables.map((table) => (
          <tr key={table.playerPath}>
            <td><time dateTime={table.createdAt}>{new Date(table.createdAt).toLocaleString()}</time></td>
            <td>{table.occupiedSeats} / {table.maxSeats}</td>
            <td>{table.connectedPlayers}</td>
            <td>
              <div className="public-table-actions">
                <span className="tooltip-wrap">
                  <a className="btn small icon-toggle" href={table.playerPath} aria-label="Connect as a player" aria-describedby={`${table.playerPath}-tip`}>
                    <PokerIcon action="deal" />
                  </a>
                  <span id={`${table.playerPath}-tip`} role="tooltip" className="tooltip">Connect as a player</span>
                </span>
                <span className="tooltip-wrap">
                  <a className="btn small icon-toggle" href={table.observerPath} aria-label="Connect as an observer" aria-describedby={`${table.observerPath}-tip`}>
                    <PokerIcon action="observe" />
                  </a>
                  <span id={`${table.observerPath}-tip`} role="tooltip" className="tooltip">Connect as an observer</span>
                </span>
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function PublicOpenTables() {
  const [tables, setTables] = useState<OpenTableSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let inFlight = false;
    const refresh = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const result = await api.openTables();
        if (active) {
          setTables(result.tables);
          setError(null);
        }
      } catch (err) {
        if (active) setError((err as Error).message);
      } finally {
        inFlight = false;
      }
    };
    const onVisible = () => {
      if (!document.hidden) void refresh();
    };
    void refresh();
    const timer = setInterval(onVisible, 10_000);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  return (
    <section className="panel public-tables" aria-labelledby="public-open-tables-title">
      <h2 id="public-open-tables-title">Open tables</h2>
      <p className="muted refresh-time">Updates every 10 seconds</p>
      {error && <p className="banner warn" role="alert">Could not refresh open tables: {error}{tables && ' The list may be out of date.'}</p>}
      {tables ? <OpenTablesList tables={tables} /> : !error && <p className="muted">Loading…</p>}
    </section>
  );
}
