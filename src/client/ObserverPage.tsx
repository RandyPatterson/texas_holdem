import { useEffect, useState } from 'react';
import { api } from './api';
import { navigate } from './navigation';
import { ActivityLog, OvalTable, useHandLogs } from './OvalTable';
import { audioReady, soundEnabled, unlockAudio } from './sound';
import { useTable } from './useTable';
import { useTableSounds } from './useTableSounds';
import { useTurnHold } from './useTurnHold';
import { useWinBanner, WinBanner } from './WinBanner';

export function ObserverPage({ invite }: { invite: string }) {
  const { view: liveView, connection, synced } = useTable(invite, true);
  useTableSounds(liveView);
  const view = useTurnHold(liveView);
  const winBanner = useWinBanner(liveView);
  const hands = useHandLogs(liveView);
  const [soundReady, setSoundReady] = useState(audioReady);
  const [isAdmin, setIsAdmin] = useState(false);
  useEffect(() => {
    let cancelled = false;
    api
      .session()
      .then((s) => !cancelled && setIsAdmin(s.authenticated))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  // Leaving the page closes the observer socket, so the table can then be deleted from the dashboard.
  const back = isAdmin ? (
    <a
      href="/"
      className="back-link"
      onClick={(e) => {
        e.preventDefault();
        navigate('/');
      }}
    >
      ← Back to admin dashboard
    </a>
  ) : null;

  if (connection === 'rejected') {
    return (
      <>
        {back}
        <p className="panel error">This table link is not valid.</p>
      </>
    );
  }
  if (connection === 'full') return <p className="panel">Too many people are watching this table right now. Try again later.</p>;
  if (!view) return <p className="panel">Connecting…</p>;

  const players = view.seats.filter(Boolean).length;
  return (
    <div className="game observer">
      {back}
      <p className="observer-tag" role="note">
        <span aria-hidden="true">👁</span> Observing · {players} of {view.seats.length} seats taken · Blinds{' '}
        {view.settings.smallBlind}/{view.settings.bigBlind} · Cards stay face-down
      </p>
      {connection !== 'connected' || !synced ? (
        <p className="banner warn" role="status">
          Connection lost — reconnecting…
        </p>
      ) : null}
      {view.notice && (
        <p className={`banner${view.status === 'paused' ? ' warn' : ''}`} role="status">
          {view.notice}
        </p>
      )}
      {soundEnabled() && !soundReady && (
        <button
          type="button"
          className="btn small enable-sound"
          onClick={() => {
            unlockAudio();
            setSoundReady(true);
          }}
        >
          🔊 Tap to hear the table
        </button>
      )}

      <OvalTable view={view} />
      <WinBanner banner={winBanner} />
      <ActivityLog hands={hands} />
    </div>
  );
}
