import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { HostActionType, PlayerView, ResultsResponse, SeatView, TableInfoResponse } from '../shared/types';
import { MAX_NAME_LENGTH } from '../shared/types';
import { ActionBar } from './ActionBar';
import { PokerIcon } from './PokerIcon';
import { api, ApiError } from './api';
import { animationsEnabled, setAnimationsEnabled } from './PlayingCard';
import { setSoundEnabled, soundEnabled } from './sound';
import { useTableSounds } from './useTableSounds';
import { useTurnHold } from './useTurnHold';
import { useWinBanner, WinBanner } from './WinBanner';
import { ObserverPage } from './ObserverPage';
import { HandSummaryView, ResultsPanel, SessionTotals } from './Results';
import { PlayingCard } from './PlayingCard';
import { TableView } from './TableView';
import { ActivityLog, OvalTable, useHandLogs } from './OvalTable';
import { CollapsiblePanel } from './CollapsiblePanel';
import { useWideLayout } from './useWideLayout';
import { useTurnNudge } from './useTurnNudge';
import { useTable } from './useTable';
import { useSecondsLeft } from './useCountdown';

import { navigate } from './navigation';
import { OpenTablesDashboard } from './AdminDashboard';
import { PublicOpenTables } from './PublicOpenTables';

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
  const history = path.match(/^\/t\/([A-Za-z0-9_-]+)\/history\/?$/);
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
        ) : history ? (
          <HistoryPage invite={history[1]} />
        ) : match ? (
          <TablePage invite={match[1]} />
        ) : (
          <HomePage />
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

type AdminState =
  | { kind: 'checking' }
  | { kind: 'unreachable'; message: string }
  | { kind: 'signedOut'; notice: string | null }
  | { kind: 'signedIn'; expiresAt: number };

const EXPIRED_NOTICE = 'Your admin session has expired. Log in again to create a table.';

/** Home page: only the configured admin can create tables. Player and observer links never need this. */
function HomePage() {
  const [state, setState] = useState<AdminState>({ kind: 'checking' });

  const check = () => {
    setState({ kind: 'checking' });
    api
      .session()
      .then((s) =>
        setState(s.authenticated && s.expiresAt ? { kind: 'signedIn', expiresAt: Date.parse(s.expiresAt) } : { kind: 'signedOut', notice: null }),
      )
      .catch((e: Error) => setState({ kind: 'unreachable', message: e.message }));
  };
  useEffect(check, []);

  // Sessions have a fixed lifetime: show the login form as soon as this one runs out.
  const expiresAt = state.kind === 'signedIn' ? state.expiresAt : null;
  useEffect(() => {
    if (expiresAt === null) return;
    const timer = setTimeout(() => setState({ kind: 'signedOut', notice: EXPIRED_NOTICE }), Math.max(0, expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [expiresAt]);

  if (state.kind === 'checking') return <p className="panel">Loading…</p>;
  if (state.kind === 'unreachable') {
    return (
      <div className="panel">
        <p className="error" role="alert">
          {state.message}
        </p>
        <button type="button" className="btn" onClick={check}>
          Try again
        </button>
      </div>
    );
  }
  if (state.kind === 'signedOut') {
    return (
      <>
        <AdminLogin
          notice={state.notice}
          onLogin={(at) => setState({ kind: 'signedIn', expiresAt: at })}
        />
        <PublicOpenTables />
      </>
    );
  }
  return (
    <>
      <AdminBar onLoggedOut={() => setState({ kind: 'signedOut', notice: 'You are logged out.' })} />
      <CreateTablePage onSessionExpired={() => setState({ kind: 'signedOut', notice: EXPIRED_NOTICE })} />
      <OpenTablesDashboard onSessionExpired={() => setState({ kind: 'signedOut', notice: EXPIRED_NOTICE })} />
    </>
  );
}

function AdminLogin({ notice, onLogin }: { notice: string | null; onLogin: (expiresAt: number) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const session = await api.login(username, password);
      setPassword('');
      onLogin(Date.parse(session.expiresAt!));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="panel" onSubmit={submit} aria-labelledby="admin-login-title">
      <h1 id="admin-login-title">Admin login</h1>
      <p className="muted">
        You must login to create tables
      </p>
      {notice && (
        <p className="banner" role="status">
          {notice}
        </p>
      )}
      <div className="field">
        <label htmlFor="admin-username">Username</label>
        <input id="admin-username" required autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="admin-password">Password</label>
        <input
          id="admin-password"
          type="password"
          required
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="btn primary" disabled={busy}>
        {busy ? 'Logging in…' : 'Log in'}
      </button>
    </form>
  );
}

function AdminBar({ onLoggedOut }: { onLoggedOut: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="admin-bar">
      <span className="muted">Signed in as admin</span>
      <button
        type="button"
        className="btn small"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await api.logout();
            onLoggedOut();
          } catch (err) {
            setError((err as Error).message);
            setBusy(false);
          }
        }}
      >
        Log out
      </button>
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

function CreateTablePage({ onSessionExpired }: { onSessionExpired: () => void }) {
  const [name, setName] = useState('');
  const [startingStack, setStartingStack] = useState(1000);
  const [smallBlind, setSmallBlind] = useState(5);
  const [bigBlind, setBigBlind] = useState(10);
  const [allowRebuys, setAllowRebuys] = useState(false);
  const [turnSeconds, setTurnSeconds] = useState(30);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!(smallBlind < bigBlind)) return setError('Small blind must be less than big blind.');
    if (!Number.isInteger(turnSeconds) || turnSeconds < 10 || turnSeconds > 300) {
      return setError('Turn time must be a whole number from 10 to 300 seconds.');
    }
    setBusy(true);
    setError(null);
    try {
      const { inviteId } = await api.createTable(name, { startingStack, smallBlind, bigBlind, allowRebuys, turnSeconds });
      navigate(`/t/${inviteId}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return onSessionExpired();
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="panel" onSubmit={submit}>
      <h1>Host a private table</h1>
      <p className="muted">Invite 1 to 8 friends (2–9 players), fixed blinds, no-limit Hold'em. Friends can take any open seat during the session.</p>
      <div className="field">
        <label htmlFor="host-name">Your display name</label>
        <input id="host-name" required maxLength={MAX_NAME_LENGTH} value={name} onChange={(e) => setName(e.target.value)} autoComplete="nickname" />
      </div>
      <NumberField id="stack" label="Starting stack" value={startingStack} onChange={setStartingStack} />
      <div className="field-row">
        <NumberField id="sb" label="Small blind" value={smallBlind} onChange={setSmallBlind} />
        <NumberField id="bb" label="Big blind" value={bigBlind} onChange={setBigBlind} />
      </div>
      <div className="field">
        <span className="tooltip-wrap setting-tip">
          <label htmlFor="turn-seconds">
            Time to act when disconnected (seconds) <span className="info-dot" aria-hidden="true">ⓘ</span>
          </label>
          <span id="turn-seconds-tip" role="tooltip" className="tooltip">
            Only applies when the player whose turn it is has lost their connection; connected players have no clock. When
            it runs out they're checked if that's free, otherwise folded, and sat out until they reconnect. Reconnecting
            stops the clock but doesn't reset it. 10 to 300 seconds; can't be changed later.
          </span>
        </span>
        <input
          id="turn-seconds"
          type="number"
          inputMode="numeric"
          min={10}
          max={300}
          step={1}
          required
          aria-describedby="turn-seconds-tip"
          value={Number.isNaN(turnSeconds) ? '' : turnSeconds}
          onChange={(e) => setTurnSeconds(e.target.valueAsNumber)}
        />
      </div>
      <div className="field checkbox-field">
        <span className="tooltip-wrap setting-tip">
          <label htmlFor="allow-rebuys">
            <input
              id="allow-rebuys"
              type="checkbox"
              checked={allowRebuys}
              aria-describedby="allow-rebuys-tip"
              onChange={(e) => setAllowRebuys(e.target.checked)}
            />{' '}
            Allow rebuys <span className="info-dot" aria-hidden="true">ⓘ</span>
          </label>
          <span id="allow-rebuys-tip" role="tooltip" className="tooltip">
            Lets players ask you for more chips during the session, for example after running out. You approve or decline
            each request, and approved chips are added between hands, never during one. Rebuys count toward each player's
            buy-in in the results. Off: a player who runs out of chips can't play again this session. This can't be
            changed after the table is created.
          </span>
        </span>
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
  if (info.left) return <LeftTable invite={invite} />;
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
        {info.settings.startingStack.toLocaleString()} play chips · {info.settings.allowRebuys ? 'rebuys allowed' : 'no rebuys'} · {info.settings.turnSeconds ?? 30}s to act if disconnected
      </p>
      {info.status !== 'waiting' && (
        <p className="banner" role="status">
          A game is in progress. You can sit down now and you'll be dealt in from the next hand.
        </p>
      )}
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

/** The join link (while players can still sit down) and, below it, the observer link, in a collapsible panel. */
function TableLinks({ invite, joinable }: { invite: string; joinable: boolean }) {
  const origin = window.location.origin;
  return (
    <CollapsiblePanel
      storageKey="links"
      title={joinable ? 'Invite and observer links' : 'Observer link'}
      label="Table links"
      className="table-links"
    >
      {joinable && <LinkField id="invite-url" label="Invite link" url={`${origin}/t/${invite}`} />}
      <LinkField
        id="observer-url"
        label="Observer link"
        url={`${origin}/observe/${invite}`}
        hint="Anyone with this link can watch the table; players' cards always stay face-down."
      />
    </CollapsiblePanel>
  );
}

function Game({ invite }: { invite: string }) {
  const { view: liveView, connection, synced, pending, error, send } = useTable(invite);
  useTableSounds(liveView);
  // What is shown: the live view, with the turn change paced after money enters the pot.
  const view = useTurnHold(liveView);
  const winBanner = useWinBanner(liveView);
  const [managingPlayers, setManagingPlayers] = useState(false);
  // Desktop and tablet: the oval table and activity log, as on the observer page. Phones: the stacked layout.
  const wide = useWideLayout();
  const hands = useHandLogs(liveView);
  // After 30 seconds of it being your turn, your own seat and buttons blink yellow (your screen only).
  const nudge = useTurnNudge(view);

  if (connection === 'rejected') return <p className="panel error">You no longer have a seat at this table.</p>;
  if (connection === 'left') return <LeftTable invite={invite} />;
  if (connection === 'superseded') {
    return <p className="panel">This seat was opened in another window or device. Reload to use it here instead.</p>;
  }
  if (!view) return <p className="panel">Connecting…</p>;

  const live = connection === 'connected' && synced;
  const you = view.seats[view.youSeat]!;
  const host = (action: HostActionType) => send({ kind: 'host', action });
  const occupied = view.seats.filter(Boolean).length;
  const disabled = !live || pending;

  return (
    <div className={`game${nudge ? ' turn-nudge' : ''}`}>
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

      {wide ? <OvalTable view={view} /> : <TableView view={view} />}
      <WinBanner banner={winBanner} />

      {view.youAreHost && view.status === 'waiting' && (
        <div className="start-game">
          <button type="button" className="btn start-btn" disabled={disabled || occupied < 2} onClick={() => host('start')}>
            <PokerIcon action="deal" />{' '}
            Start game
          </button>
          {occupied < 2 && <p className="hint">Waiting for at least one more player to sit down.</p>}
        </div>
      )}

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
        <WaitingFor view={view} />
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

      {view.youAreHost && view.settings.allowRebuys && view.rebuyRequests.length > 0 && view.status !== 'ended' && (
        <section className="panel rebuy-requests" aria-label="Rebuy requests">
          <h2>Rebuy requests</h2>
          <ul>
            {view.rebuyRequests.map((r) => (
              <li key={r.id}>
                <span>
                  <strong>{r.name}</strong> asks for {r.amount.toLocaleString()} chips
                </span>
                <span className="rebuy-buttons">
                  <button
                    type="button"
                    className="btn small primary"
                    disabled={disabled}
                    onClick={() => send({ kind: 'rebuyDecision', requestId: r.id, approve: true })}
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    className="btn small"
                    disabled={disabled}
                    onClick={() => send({ kind: 'rebuyDecision', requestId: r.id, approve: false })}
                  >
                    Decline
                  </button>
                </span>
              </li>
            ))}
          </ul>
          <p className="hint">Approved chips are added between hands, never to a hand in progress.</p>
        </section>
      )}

      {view.status !== 'ended' && (
        <SeatControls invite={invite} view={view} you={you} disabled={disabled} send={send} />
      )}

      {wide && <ActivityLog hands={hands} />}

      {view.lastHand && (
        <CollapsiblePanel
          storageKey="last-hand"
          title={`Hand #${view.lastHand.handNumber}`}
          label="Last hand"
          className="last-hand"
        >
          <HandSummaryView hand={view.lastHand} />
        </CollapsiblePanel>
      )}

      <ResultsPanel invite={invite} refreshKey={`${view.handsCompleted}-${view.status}-${occupied}`} />

      {view.status !== 'ended' && <TableLinks invite={invite} joinable={occupied < view.seats.length} />}

      {view.youAreHost && view.status !== 'ended' && (
        <>
          <div className="host-controls" role="group" aria-label="Host controls">
            {view.status === 'paused' && view.pauseReason !== 'disconnect' && (
              <button type="button" className="btn primary" disabled={disabled} onClick={() => host('resume')}>
                <PokerIcon action="deal" />{' '}
                Resume game
              </button>
            )}
            {view.status === 'running' && !view.endRequested &&
              (view.pauseRequested ? (
                <button type="button" className="btn" disabled={disabled} onClick={() => host('resume')}>
                  <PokerIcon action="deal" />{' '}
                  Cancel pause
                </button>
              ) : (
                <button type="button" className="btn" disabled={disabled} onClick={() => host('pauseAfterHand')}>
                  <PokerIcon action="sitOut" />{' '}
                  {view.hand ? 'Pause after this hand' : 'Pause'}
                </button>
              ))}
            {!view.endRequested && (
              <button type="button" className="btn" disabled={disabled} onClick={() => host('endAfterHand')}>
                <PokerIcon action="end" />{' '}
                {view.hand ? 'End after this hand' : 'End session'}
              </button>
            )}
            {occupied > 1 && (
              <button
                type="button"
                className="btn"
                aria-expanded={managingPlayers}
                aria-controls="manage-players"
                onClick={() => setManagingPlayers((open) => !open)}
              >
                <PokerIcon action="players" />{' '}
                Manage players
              </button>
            )}
          </div>
          {occupied > 1 && (
            <div id="manage-players" hidden={!managingPlayers}>
              {managingPlayers && <ManagePlayers view={view} disabled={disabled} send={send} />}
            </div>
          )}
        </>
      )}
    </div>
  );
}

type Send = ReturnType<typeof useTable>['send'];

/** Who the table is waiting for, with the automatic check/fold countdown if they are disconnected. */
function WaitingFor({ view }: { view: PlayerView }) {
  const name = view.seats[view.hand?.toActSeat ?? -1]?.name;
  const secondsLeft = useSecondsLeft(view.hand?.turnDeadline);
  return (
    <p className="waiting muted" role="status">
      {!name
        ? 'Waiting for the next deal…'
        : secondsLeft === null
          ? `Waiting for ${name}…`
          : `${name} is disconnected: checked or folded automatically in ${secondsLeft}s.`}
    </p>
  );
}

/** Host only: remove another player, by the same rules as leaving (after the hand if they're in it). */
function ManagePlayers({ view, disabled, send }: { view: PlayerView; disabled: boolean; send: Send }) {
  const others = view.seats.filter((s): s is SeatView => !!s && !s.isYou);
  if (others.length === 0) return null;
  const remove = (s: SeatView) => {
    const message = s.inHand
      ? `Remove ${s.name} from the table? They're in this hand: they'll be checked or folded on their turns and removed when it ends. Chips they've already bet stay in the pot. Their chip count is recorded in the results, and they can't play again from that browser.`
      : `Remove ${s.name} from the table now? Their ${s.stack.toLocaleString()} chips are recorded in the results, and they can't play again from that browser.`;
    if (window.confirm(message)) void send({ kind: 'removePlayer', playerId: s.playerId });
  };
  return (
    <section className="panel manage-players" aria-label="Manage players">
      <ul>
        {others.map((s) => (
          <li key={s.playerId}>
            <span>
              <strong>{s.name}</strong> <span className="muted">· {s.stack.toLocaleString()} chips{s.connected ? '' : ' · disconnected'}</span>
            </span>
            {s.leaving ? (
              <span className="muted">{s.removedByHost ? 'Removing after this hand' : 'Leaving after this hand'}</span>
            ) : (
              <button type="button" className="btn small fold" disabled={disabled} onClick={() => remove(s)} aria-label={`Remove ${s.name} from the table`}>
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>
      <p className="hint">
        Removing someone works like them leaving: they're never folded out of turn, and their chips stay theirs in the
        results. Removing a disconnected player also lets a paused hand continue.
      </p>
    </section>
  );
}

/** Your seat: sit out or back in, ask for a rebuy, or leave the table. */
function SeatControls({ invite, view, you, disabled, send }: { invite: string; view: PlayerView; you: SeatView; disabled: boolean; send: Send }) {
  const [amount, setAmount] = useState(view.settings.startingStack);
  const rebuy = you.rebuyPending;
  const request = view.rebuyRequests.find((r) => r.playerId === you.playerId);

  return (
    <section className="panel seat-controls" aria-label="Your seat">
      <div className="seat-actions">
        {you.leaving ? (
          <p className="muted">You're leaving after this hand. Your chips stay in the pot until it ends.</p>
        ) : you.sittingOut ? (
          <button type="button" className="btn" disabled={disabled} onClick={() => send({ kind: 'seat', action: 'return' })}>
            <PokerIcon action="deal" />{' '}
            I'm back: deal me in
          </button>
        ) : (
          <button type="button" className="btn" disabled={disabled} onClick={() => send({ kind: 'seat', action: 'sitOut' })}>
            <PokerIcon action="sitOut" />{' '}
            {you.inHand ? 'Sit out from next hand' : 'Sit out'}
          </button>
        )}
        {!you.isHost && !you.leaving && (
          <button
            type="button"
            className="btn"
            disabled={disabled}
            onClick={() => {
              const message = you.inHand
                ? 'Leave the table? You will be checked or folded for the rest of this hand and leave when it ends. Your chips are recorded in the results.'
                : 'Leave the table? Your chips are recorded in the results and your seat is freed.';
              if (window.confirm(message)) void send({ kind: 'seat', action: 'leave' });
            }}
          >
            <PokerIcon action="leave" />{' '}
            Leave table
          </button>
        )}
      </div>
      {view.settings.allowRebuys && !you.leaving &&
        (rebuy ? (
          <p className="rebuy-status" role="status">
            {rebuy.approved
              ? `Rebuy of ${rebuy.amount.toLocaleString()} approved: added ${view.hand ? 'after this hand' : 'now'}.`
              : `Rebuy of ${rebuy.amount.toLocaleString()} requested: waiting for the host.`}{' '}
            {!rebuy.approved && request && (
              <button type="button" className="btn small" disabled={disabled} onClick={() => send({ kind: 'rebuy', amount: null })}>
                Cancel request
              </button>
            )}
          </p>
        ) : (
          <form
            className="rebuy-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (Number.isSafeInteger(amount) && amount > 0) void send({ kind: 'rebuy', amount });
            }}
          >
            <label htmlFor="rebuy-amount">{you.stack === 0 && !you.inHand ? 'Out of chips? Rebuy' : 'Rebuy chips'}</label>
            <div className="raise-row">
              <input
                id="rebuy-amount"
                type="number"
                inputMode="numeric"
                min={1}
                step={1}
                required
                value={Number.isNaN(amount) ? '' : amount}
                onChange={(e) => setAmount(e.target.valueAsNumber)}
              />
              <button type="submit" className="btn small" disabled={disabled}>
                Ask the host
              </button>
            </div>
          </form>
        ))}
      <p className="hint">
        <a
          href={`/t/${invite}/history`}
          onClick={(e) => {
            e.preventDefault();
            navigate(`/t/${invite}/history`);
          }}
        >
          Hand history and session results
        </a>
      </p>
    </section>
  );
}

/** Shown to a player whose seat has left the table: their results and history remain available. */
function LeftTable({ invite }: { invite: string }) {
  const [removed, setRemoved] = useState(false);
  useEffect(() => {
    api.tableInfo(invite).then((info) => setRemoved(info.removed), () => {});
  }, [invite]);
  return (
    <div className="game">
      <p className="panel" role="status">
        {removed ? 'The host removed you from this table.' : 'You left this table.'} Your closing chips are part of the
        session results below.
      </p>
      <p>
        <a
          href={`/t/${invite}/history`}
          onClick={(e) => {
            e.preventDefault();
            navigate(`/t/${invite}/history`);
          }}
        >
          Open the hand history
        </a>
      </p>
      <ResultsPanel invite={invite} refreshKey="left" />
    </div>
  );
}

/** Every saved hand (with only the cards that were shown) and the session totals, for this table's players. */
function HistoryPage({ invite }: { invite: string }) {
  const [results, setResults] = useState<ResultsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.results(invite).then(setResults, (e: Error) => setError(e.message));
  }, [invite]);

  const back = (
    <a
      href={`/t/${invite}`}
      className="back-link"
      onClick={(e) => {
        e.preventDefault();
        navigate(`/t/${invite}`);
      }}
    >
      ← Back to the table
    </a>
  );
  if (error) {
    return (
      <div className="game">
        {back}
        <p className="panel error" role="alert">
          {error}
        </p>
      </div>
    );
  }
  if (!results) return <p className="panel">Loading…</p>;
  return (
    <div className="game history-page">
      {back}
      <SessionTotals results={results} />
      <section className="panel" aria-labelledby="history-title">
        <h2 id="history-title">Hand history ({results.hands.length})</h2>
        {results.hands.length === 0 && <p className="muted">No hands have been completed yet.</p>}
        {results.hands.map((h) => (
          <article key={h.handNumber} className="history-hand">
            <h3>
              Hand #{h.handNumber} <span className="muted">{new Date(h.completedAt).toLocaleTimeString()}</span>{' '}
              {h.board.map((c) => (
                <PlayingCard key={c} card={c} small />
              ))}
            </h3>
            <HandSummaryView hand={h} />
          </article>
        ))}
      </section>
    </div>
  );
}
