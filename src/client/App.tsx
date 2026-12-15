import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { HostActionType, TableInfoResponse } from '../shared/types';
import { MAX_NAME_LENGTH } from '../shared/types';
import { ActionBar } from './ActionBar';
import { api } from './api';
import { animationsEnabled, setAnimationsEnabled } from './PlayingCard';
import { setSoundEnabled, soundEnabled } from './sound';
import { useTableSounds } from './useTableSounds';
import { useTurnHold } from './useTurnHold';
import { useWinBanner, WinBanner } from './WinBanner';
import { ObserverPage } from './ObserverPage';
import { HandSummaryView, ResultsPanel } from './Results';
import { TableView } from './TableView';
import { useTable } from './useTable';

function navigate(path: string) {
  window.history.pushState(null, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

function usePath(): string {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  return path;
}

export function App() {
  const path = usePath();
  const match = path.match(/^\/t\/([A-Za-z0-9_-]+)\/?$/);
  const observe = path.match(/^\/observe\/([A-Za-z0-9_-]+)\/?$/);
  return (
    <div className="app">
      <header className="app-header">
        <div className="brand-block">
          <a href="/" className="brand">
            Private Hold'em
          </a>
          <span className="play-money">Play money only · no monetary value</span>
        </div>
        <div className="toggles">
          {/* Filled by the game screen with table-specific controls (show/hide hand). */}
          <span id="game-toggles" className="toggles" />
          <SoundToggle />
          <AnimationToggle />
        </div>
      </header>
      <main>
        {observe ? (
          <ObserverPage invite={observe[1]} />
        ) : match ? (
          <TablePage invite={match[1]} />
        ) : (
          <CreateTablePage />
        )}
      </main>
    </div>
  );
}

/** Renders children into the header's game-controls slot. */
function HeaderSlot({ children }: { children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => setSlot(document.getElementById('game-toggles')), []);
  return slot ? createPortal(children, slot) : null;
}

/** Show/hide your hand at showdown: two mini cards, greyed out while hidden. */
function ShowHandToggle({ showCards, disabled, onToggle }: { showCards: boolean; disabled: boolean; onToggle: () => void }) {
  return (
    <IconToggle
      id="show-hand"
      on={showCards}
      label="Show my hand at showdown"
      className="show-hand"
      disabled={disabled}
      tip={
        showCards
          ? 'Showing your hand at showdown. Click to hide it: your cards will only be shown if you win a pot.'
          : 'Hiding your hand at showdown: your cards are only shown if you win a pot. Click to always show them.'
      }
      onToggle={onToggle}
    >
      <span className="mini-cards" aria-hidden="true">
        <span className="mini-card">A</span>
        <span className="mini-card">K</span>
      </span>
    </IconToggle>
  );
}

function AnimationToggle() {
  const [enabled, setEnabled] = useState(animationsEnabled);
  useEffect(() => setAnimationsEnabled(enabled), [enabled]);
  return (
    <IconToggle
      id="motion"
      on={enabled}
      label="Motion"
      tip={
        enabled
          ? 'Card dealing and flip animations are on. Click to turn them off.'
          : 'Animations are off: cards appear instantly. Click to turn them on.'
      }
      onToggle={() => setEnabled((e) => !e)}
    >
      <span className="icon-glyph" aria-hidden="true">
        ✨
      </span>
    </IconToggle>
  );
}

/** A 44px icon toggle with a tooltip shown on hover or keyboard focus. */
function IconToggle(props: {
  id: string;
  on: boolean;
  label: string;
  tip: string;
  disabled?: boolean;
  className?: string;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <span className="tooltip-wrap">
      <button
        type="button"
        className={`btn small icon-toggle${props.on ? '' : ' off'}${props.className ? ` ${props.className}` : ''}`}
        aria-pressed={props.on}
        aria-label={`${props.label}: ${props.on ? 'on' : 'off'}`}
        aria-describedby={`${props.id}-tip`}
        disabled={props.disabled}
        onClick={props.onToggle}
      >
        {props.children}
      </button>
      <span id={`${props.id}-tip`} role="tooltip" className="tooltip">
        {props.tip}
      </span>
    </span>
  );
}

function SoundToggle() {
  const [enabled, setEnabled] = useState(soundEnabled);
  return (
    <IconToggle
      id="sound"
      on={enabled}
      label="Sound"
      tip={enabled ? 'Sound effects are on. Click to mute.' : 'Sound effects are off. Click to turn them on.'}
      onToggle={() => {
        setSoundEnabled(!enabled);
        setEnabled(!enabled);
      }}
    >
      <span aria-hidden="true">{enabled ? '🔊' : '🔇'}</span>
    </IconToggle>
  );
}

function NumberField(props: { id: string; label: string; value: number; onChange: (n: number) => void }) {
  return (
    <div className="field">
      <label htmlFor={props.id}>{props.label}</label>
      <input
        id={props.id}
        type="number"
        inputMode="numeric"
        min={1}
        step={1}
        required
        value={Number.isNaN(props.value) ? '' : props.value}
        onChange={(e) => props.onChange(e.target.valueAsNumber)}
      />
    </div>
  );
}

function CreateTablePage() {
  const [name, setName] = useState('');
  const [startingStack, setStartingStack] = useState(1000);
  const [smallBlind, setSmallBlind] = useState(5);
  const [bigBlind, setBigBlind] = useState(10);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!(smallBlind < bigBlind)) return setError('Small blind must be less than big blind.');
    setBusy(true);
    setError(null);
    try {
      const { inviteId } = await api.createTable(name, { startingStack, smallBlind, bigBlind });
      navigate(`/t/${inviteId}`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="panel" onSubmit={submit}>
      <h1>Host a private table</h1>
      <p className="muted">Invite 1 to 8 friends (2–9 players), fixed blinds, no-limit Hold'em. Everyone sits down before the host starts.</p>
      <div className="field">
        <label htmlFor="host-name">Your display name</label>
        <input id="host-name" required maxLength={MAX_NAME_LENGTH} value={name} onChange={(e) => setName(e.target.value)} autoComplete="nickname" />
      </div>
      <NumberField id="stack" label="Starting stack" value={startingStack} onChange={setStartingStack} />
      <div className="field-row">
        <NumberField id="sb" label="Small blind" value={smallBlind} onChange={setSmallBlind} />
        <NumberField id="bb" label="Big blind" value={bigBlind} onChange={setBigBlind} />
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <button type="submit" className="btn primary" disabled={busy}>
        Create table
      </button>
    </form>
  );
}

function TablePage({ invite }: { invite: string }) {
  const [info, setInfo] = useState<TableInfoResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  const load = () =>
    api
      .tableInfo(invite)
      .then(setInfo)
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    load();
  }, [invite]);

  if (error) return <p className="panel error" role="alert">{error}</p>;
  if (!info) return <p className="panel">Loading…</p>;
  if (info.seated) return <Game invite={invite} />;
  if (!info.joinable) return <p className="panel">{info.message}</p>;

  const join = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.join(invite, name);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="panel" onSubmit={join}>
      <h1>Join the table</h1>
      <p className="muted">
        Blinds {info.settings.smallBlind}/{info.settings.bigBlind} · starting stack{' '}
        {info.settings.startingStack.toLocaleString()} play chips
      </p>
      <div className="field">
        <label htmlFor="join-name">Your display name</label>
        <input id="join-name" required maxLength={MAX_NAME_LENGTH} value={name} onChange={(e) => setName(e.target.value)} autoComplete="nickname" />
      </div>
      <p className="hint">
        Your seat is remembered by this browser. If you clear its cookies or switch devices, you cannot reclaim the seat by name.
      </p>
      <button type="submit" className="btn primary" disabled={busy}>
        Take a seat
      </button>
    </form>
  );
}

function LinkField({ id, label, url, hint }: { id: string; label: string; url: string; hint?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="invite">
      <label htmlFor={id}>{label}</label>
      <div className="raise-row">
        <input id={id} readOnly value={url} onFocus={(e) => e.target.select()} />
        <button
          type="button"
          className="btn small"
          onClick={() => navigator.clipboard?.writeText(url).then(() => setCopied(true), () => {})}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      {hint && <p className="hint">{hint}</p>}
    </div>
  );
}

/** The join link (while players can still sit down) and, below it, the observer link. */
function TableLinks({ invite, joinable }: { invite: string; joinable: boolean }) {
  const origin = window.location.origin;
  return (
    <div className="table-links">
      {joinable && <LinkField id="invite-url" label="Invite link" url={`${origin}/t/${invite}`} />}
      <LinkField
        id="observer-url"
        label="Observer link"
        url={`${origin}/observe/${invite}`}
        hint="Anyone with this link can watch the table; players' cards always stay face-down."
      />
    </div>
  );
}

function Game({ invite }: { invite: string }) {
  const { view: liveView, connection, synced, pending, error, send } = useTable(invite);
  useTableSounds(liveView);
  // What is shown: the live view, with the turn change paced after money enters the pot.
  const view = useTurnHold(liveView);
  const winBanner = useWinBanner(liveView);

  if (connection === 'rejected') return <p className="panel error">You no longer have a seat at this table.</p>;
  if (connection === 'superseded') {
    return <p className="panel">This seat was opened in another window or device. Reload to use it here instead.</p>;
  }
  if (!view) return <p className="panel">Connecting…</p>;

  const live = connection === 'connected' && synced;
  const you = view.seats[view.youSeat]!;
  const host = (action: HostActionType) => send({ kind: 'host', action });
  // Only players with chips or cards in the current hand need to be connected.
  const everyoneConnected = view.seats.every((s) => !s || s.connected || (s.stack === 0 && !s.inHand));
  const occupied = view.seats.filter(Boolean).length;

  return (
    <div className="game">
      {!live && (
        <p className="banner warn" role="status">
          Connection lost — reconnecting. Actions are disabled until the table state is restored.
        </p>
      )}
      {view.notice && (
        <p className={`banner${view.status === 'paused' ? ' warn' : ''}`} role="status">
          {view.notice}
        </p>
      )}
      {error && (
        <p className="banner error" role="alert">
          {error}
        </p>
      )}

      <TableView view={view} />
      <WinBanner banner={winBanner} />

      {view.legalActions && view.hand && (
        <ActionBar
          legal={view.legalActions}
          hand={view.hand}
          streetBet={you.streetBet}
          disabled={!live || pending}
          onAction={(action) => send({ kind: 'player', action })}
        />
      )}
      {view.hand && !view.legalActions && view.status === 'running' && (
        <p className="waiting muted" role="status">
          Waiting for {view.seats[view.hand.toActSeat ?? -1]?.name ?? 'the next deal'}…
        </p>
      )}

      {view.status !== 'ended' && (
        <HeaderSlot>
          <ShowHandToggle
            showCards={view.youShowCards}
            disabled={!live || pending}
            onToggle={() => send({ kind: 'preference', showCards: !view.youShowCards })}
          />
        </HeaderSlot>
      )}

      {view.youAreHost && view.status !== 'ended' && (
        <div className="host-controls" role="group" aria-label="Host controls">
          {view.status === 'waiting' && (
            <button type="button" className="btn primary" disabled={!live || pending || occupied < 2 || !everyoneConnected} onClick={() => host('start')}>
              Start game
            </button>
          )}
          {view.status === 'paused' && view.pauseReason === 'restart' && (
            <button type="button" className="btn primary" disabled={!live || pending || !everyoneConnected} onClick={() => host('resume')}>
              Resume game
            </button>
          )}
          {!view.endRequested && (
            <button type="button" className="btn" disabled={!live || pending} onClick={() => host('endAfterHand')}>
              {view.hand ? 'End after this hand' : 'End session'}
            </button>
          )}
        </div>
      )}

      {view.lastHand && (
        <section className="panel last-hand" aria-label="Last hand">
          <h2>Hand #{view.lastHand.handNumber}</h2>
          <HandSummaryView hand={view.lastHand} />
        </section>
      )}

      <ResultsPanel invite={invite} refreshKey={`${view.handsCompleted}-${view.status}`} />

      {view.status !== 'ended' && <TableLinks invite={invite} joinable={view.status === 'waiting'} />}
    </div>
  );
}
