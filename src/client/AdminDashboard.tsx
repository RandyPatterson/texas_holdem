import { useEffect, useRef, useState } from 'react';
import type { AdminTableSummary } from '../shared/types';
import { api, ApiError } from './api';
import { navigate } from './navigation';

const REFRESH_MS = 10_000;
const STATUS_LABEL: Record<AdminTableSummary['status'], string> = { waiting: 'Waiting', running: 'Running', paused: 'Paused' };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Copy an absolute link; reports success or failure (clipboard access can be unavailable over plain http). */
function CopyLink({ id, label, url }: { id: string; label: string; url: string }) {
  const [result, setResult] = useState<'copied' | 'failed' | null>(null);
  const copy = async () => {
    try {
      if (!navigator.clipboard) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(url);
      setResult('copied');
    } catch {
      setResult('failed');
    }
  };
  return (
    <div className="admin-link">
      <label htmlFor={id}>{label}</label>
      <div className="raise-row">
        <input id={id} readOnly value={url} onFocus={(e) => e.target.select()} />
        <button type="button" className="btn small" onClick={copy} aria-label={`Copy ${label.toLowerCase()}`}>
          Copy
        </button>
      </div>
      <span className={`copy-result${result === 'failed' ? ' error' : ''}`} role="status">
        {result === 'copied' ? 'Copied.' : result === 'failed' ? 'Copy failed; select the link and copy it manually.' : ''}
      </span>
    </div>
  );
}

/**
 * Admin-only list of waiting, running and paused tables with links, live connection counts and
 * deletion. Refreshes on entry, on demand, and every 10 seconds while the page is visible.
 */
export function OpenTablesDashboard({ onSessionExpired }: { onSessionExpired: () => void }) {
  const [tables, setTables] = useState<AdminTableSummary[] | null>(null);
  const [refreshedAt, setRefreshedAt] = useState<Date | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const expired = useRef(onSessionExpired);
  expired.current = onSessionExpired;
  const active = useRef(true);
  const inFlight = useRef(false);
  const again = useRef(false);

  // One request at a time; a refresh asked for meanwhile runs once the current one finishes.
  const refresh = async (): Promise<void> => {
    if (inFlight.current) {
      again.current = true;
      return;
    }
    inFlight.current = true;
    setRefreshing(true);
    try {
      const { tables: latest } = await api.adminTables();
      if (!active.current) return;
      setTables(latest);
      setRefreshedAt(new Date());
      setRefreshError(null);
    } catch (err) {
      if (!active.current) return;
      if (err instanceof ApiError && err.status === 401) {
        active.current = false;
        expired.current();
        return;
      }
      setRefreshError((err as Error).message);
    } finally {
      inFlight.current = false;
      if (active.current) setRefreshing(false);
      if (again.current && active.current) {
        again.current = false;
        void refresh();
      }
    }
  };
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  useEffect(() => {
    active.current = true;
    void refreshRef.current();
    const timer = setInterval(() => {
      if (!document.hidden) void refreshRef.current();
    }, REFRESH_MS);
    const onVisible = () => {
      if (!document.hidden) void refreshRef.current();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active.current = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  const remove = async (table: AdminTableSummary) => {
    const ok = window.confirm(
      `Permanently delete table ${table.inviteId}? This removes its players, unfinished game, hand history, and saved results. ` +
        'Invite and observer links will stop working. This cannot be undone.',
    );
    if (!ok) return;
    setDeleting(table.inviteId);
    setNotice(null);
    try {
      await api.deleteTable(table.inviteId);
      setTables((prev) => prev?.filter((t) => t.inviteId !== table.inviteId) ?? prev);
      setNotice({ ok: true, text: `Table ${table.inviteId} was deleted.` });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return expired.current();
      const text =
        err instanceof ApiError && err.status === 404
          ? `Table ${table.inviteId} no longer exists.`
          : (err as Error).message;
      setNotice({ ok: false, text: `${text} The list has been refreshed.` });
      void refresh();
    } finally {
      setDeleting(null);
    }
  };

  const origin = window.location.origin;
  const stale = refreshError !== null;

  return (
    <section className="panel admin-tables" aria-labelledby="open-tables-title">
      <div className="admin-tables-head">
        <h2 id="open-tables-title">Open tables</h2>
        <button type="button" className="btn small" onClick={() => void refresh()} disabled={refreshing}>
          {refreshing ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      <p className="muted refresh-time" aria-live="polite">
        {refreshedAt ? `Last updated ${refreshedAt.toLocaleTimeString()}` : 'Loading…'} · updates every 10 seconds
      </p>
      {refreshError && (
        <p className="banner warn" role="alert">
          Could not refresh: {refreshError} Connection counts may be out of date, so deleting is disabled until a refresh succeeds.
        </p>
      )}
      {notice && (
        <p className={notice.ok ? 'banner' : 'banner error'} role={notice.ok ? 'status' : 'alert'}>
          {notice.text}
        </p>
      )}
      {tables && tables.length === 0 && <p className="muted">No open tables. Tables you create appear here.</p>}
      {tables && tables.length > 0 && (
        <ul className="admin-table-list">
          {tables.map((t) => {
            const connected = t.connectedPlayers + t.connectedObservers;
            const reason = stale
              ? 'Refresh to check who is connected.'
              : connected
                ? `Can't delete while ${plural(t.connectedPlayers, 'player')} and ${plural(t.connectedObservers, 'observer')} are connected.`
                : 'Nobody is connected, so this table can be deleted.';
            const view = () => navigate(t.observerPath);
            return (
              <li key={t.inviteId} className="admin-table">
                <div className="admin-table-title">
                  <a
                    href={t.observerPath}
                    className="admin-table-id"
                    aria-label={`Table ${t.inviteId}: view as observer`}
                    onClick={(e) => {
                      e.preventDefault();
                      view();
                    }}
                  >
                    {t.inviteId}
                  </a>
                  <span className={`status-pill ${t.status}`}>{STATUS_LABEL[t.status]}</span>
                </div>
                <dl className="admin-table-facts">
                  <div>
                    <dt>Created</dt>
                    <dd>{new Date(t.createdAt).toLocaleString()}</dd>
                  </div>
                  <div>
                    <dt>Seats</dt>
                    <dd>
                      {t.occupiedSeats} of {t.maxSeats}
                    </dd>
                  </div>
                  <div>
                    <dt>Players connected</dt>
                    <dd>{t.connectedPlayers}</dd>
                  </div>
                  <div>
                    <dt>Observers connected</dt>
                    <dd>{t.connectedObservers}</dd>
                  </div>
                </dl>
                <CopyLink id={`invite-${t.inviteId}`} label="Invite link" url={origin + t.playerPath} />
                <CopyLink id={`observe-${t.inviteId}`} label="Observer link" url={origin + t.observerPath} />
                <div className="admin-table-actions">
                  <button type="button" className="btn small" onClick={view}>
                    View table
                  </button>
                  <button
                    type="button"
                    className="btn small fold"
                    disabled={stale || !t.canDelete || deleting !== null}
                    aria-describedby={`delete-why-${t.inviteId}`}
                    onClick={() => void remove(t)}
                  >
                    {deleting === t.inviteId ? 'Deleting…' : 'Delete'}
                  </button>
                  <span id={`delete-why-${t.inviteId}`} className="hint">
                    {reason}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
