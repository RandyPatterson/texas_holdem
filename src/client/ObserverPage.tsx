import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { Card, HandSummary, PlayerView, PublicActionRecord, SeatView, Street } from '../shared/types';
import { api } from './api';
import { navigate } from './navigation';
import { PlayingCard } from './PlayingCard';
import { audioReady, soundEnabled, unlockAudio } from './sound';
import { CenterBoard, dealOrder, Seat } from './TableView';
import { useTable } from './useTable';
import { useTableSounds } from './useTableSounds';
import { useTurnHold } from './useTurnHold';
import { useWinBanner, WinBanner } from './WinBanner';

const MAX_LOG_HANDS = 30;

/** Winners of one completed hand, one line per pot. */
export interface WinnerEntry {
  id: string;
  handNumber: number;
  /** One line per pot, e.g. "Ivy wins 180 with two pair, aces and kings". */
  lines: string[];
  board: Card[];
}

/** Everything public about one hand, in progress or finished. */
export interface HandLog {
  handNumber: number;
  actions: PublicActionRecord[];
  board: Card[];
  street: Street;
  /** Present once the hand has finished. */
  summary: HandSummary | null;
}

export type ActivityItem =
  | { key: string; kind: 'street'; label: string; cards: Card[] }
  | { key: string; kind: 'action'; text: string; tone: 'fold' | 'allIn' | 'money' | 'plain' }
  | { key: string; kind: 'result'; text: string };

/** One line describing a public action, e.g. "Bob raises to 40" (used for the seat chips). */
export function describeAction(action: PublicActionRecord, earlier: PublicActionRecord[]): string {
  const amount = (n: number) => n.toLocaleString();
  switch (action.action) {
    case 'smallBlind':
      return `${action.name} posts the small blind (${amount(action.amount)})`;
    case 'bigBlind':
      return `${action.name} posts the big blind (${amount(action.amount)})`;
    case 'fold':
      return `${action.name} folds`;
    case 'check':
      return `${action.name} checks`;
    case 'call':
      return `${action.name} calls ${amount(action.amount)}${action.allIn ? ' and is all-in' : ''}`;
    case 'allIn':
      return `${action.name} goes all-in (${amount(action.streetBetAfter)})`;
    case 'raise': {
      const opened = earlier.some((a) => a.street === action.street && a.streetBetAfter > 0);
      return opened
        ? `${action.name} raises to ${amount(action.streetBetAfter)}`
        : `${action.name} bets ${amount(action.streetBetAfter)}`;
    }
  }
}

function joinNames(names: string[]): string {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Winners of a completed hand, per pot, with the winning hand type but never hole cards. */
export function winnerEntry(hand: HandSummary): WinnerEntry {
  const lines = hand.awards.map((pot) => {
    const label = hand.awards.length > 1 ? `${pot.potIndex === 0 ? 'Main pot' : `Side pot ${pot.potIndex}`}: ` : '';
    const names = pot.winners.map((w) => w.name);
    const who =
      names.length > 1
        ? `${joinNames(names)} split ${pot.amount.toLocaleString()}`
        : `${names[0]} wins ${pot.amount.toLocaleString()}`;
    const how = pot.handDescription
      ? ` with ${pot.handDescription.toLowerCase()}`
      : hand.uncontested
        ? ' (everyone else folded)'
        : '';
    return `${label}${who}${how}`;
  });
  return { id: `hand-${hand.handNumber}`, handNumber: hand.handNumber, lines, board: [...hand.board] };
}

const STREETS: { street: Street; label: string; from: number; to: number }[] = [
  { street: 'flop', label: 'Flop', from: 0, to: 3 },
  { street: 'turn', label: 'Turn', from: 3, to: 4 },
  { street: 'river', label: 'River', from: 4, to: 5 },
];

/** Every public event of a hand in order: actions, each street's new cards, returned bets and winners. */
export function handActivity(hand: HandLog): ActivityItem[] {
  const items: ActivityItem[] = [];
  const addActions = (street: Street) =>
    hand.actions.forEach((action, i) => {
      if (action.street !== street) return;
      const tone =
        action.action === 'fold' ? 'fold' : action.allIn ? 'allIn' : action.amount > 0 ? 'money' : 'plain';
      items.push({ key: `a${i}`, kind: 'action', text: describeAction(action, hand.actions.slice(0, i)), tone });
    });

  addActions('preflop');
  for (const s of STREETS) {
    if (hand.board.length < s.to) break;
    items.push({ key: `s-${s.street}`, kind: 'street', label: s.label, cards: hand.board.slice(s.from, s.to) });
    addActions(s.street);
  }
  if (hand.summary) {
    hand.summary.refunds.forEach((r, i) =>
      items.push({ key: `r${i}`, kind: 'result', text: `Uncalled ${r.amount.toLocaleString()} returned to ${r.name}` }),
    );
    winnerEntry(hand.summary).lines.forEach((text, i) => items.push({ key: `w${i}`, kind: 'result', text }));
  }
  return items;
}

/** Public history of the recent hands seen while the page is open, oldest first. */
function useHandLogs(view: PlayerView | null): HandLog[] {
  const [logs, setLogs] = useState<HandLog[]>([]);

  useEffect(() => {
    if (!view) return;
    const updates: HandLog[] = [];
    const done = view.lastHand;
    if (done) {
      updates.push({ handNumber: done.handNumber, actions: done.actions, board: done.board, street: 'river', summary: done });
    }
    const live = view.hand;
    if (live && live.handNumber !== done?.handNumber) {
      updates.push({ handNumber: live.handNumber, actions: live.actions, board: live.board, street: live.street, summary: null });
    }
    if (!updates.length) return;
    setLogs((prev) => {
      const next = [...prev];
      for (const u of updates) {
        const i = next.findIndex((l) => l.handNumber === u.handNumber);
        if (i < 0) next.push(u);
        else if (!next[i].summary || u.summary) next[i] = u;
      }
      return next.sort((a, b) => a.handNumber - b.handNumber).slice(-MAX_LOG_HANDS);
    });
  }, [view]);

  return logs;
}

/** Every seat of the table around an oval, seat 1 at the bottom centre and continuing clockwise. */
function OvalTable({ view }: { view: PlayerView }) {
  const seatCount = view.seats.length;
  const { dealIndex, dealCount } = dealOrder(view);
  const lastActions = useMemo(() => {
    const latest = new Map<number, string>();
    const actions = view.hand?.actions ?? [];
    actions.forEach((action, i) => {
      if (action.street === view.hand!.street || action.action === 'fold' || action.allIn) {
        latest.set(action.seat, describeAction(action, actions.slice(0, i)).replace(`${action.name} `, ''));
      }
    });
    return latest;
  }, [view.hand]);

  return (
    <div className="oval-table" aria-label="Card table">
      <div className="oval-felt" aria-hidden="true" />
      <div className="oval-center">
        <CenterBoard view={view} />
      </div>
      {view.seats.map((seat: SeatView | null, index) => {
        const angle = Math.PI / 2 + (index * 2 * Math.PI) / seatCount;
        const last = seat ? lastActions.get(seat.seat) : undefined;
        return (
          <div
            key={index}
            className="oval-seat"
            style={{ '--cos': Math.cos(angle).toFixed(4), '--sin': Math.sin(angle).toFixed(4) } as CSSProperties}
          >
            {seat ? (
              <Seat seat={seat} view={view} compact dealIndex={dealIndex(seat.seat)} dealCount={dealCount} />
            ) : (
              <section className="seat compact empty-seat" aria-label={`Seat ${index + 1}: empty`}>
                <span className="name">Empty</span>
              </section>
            )}
            {last && <span className="last-action">{last}</span>}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Every hand's public activity, oldest at the top. A new hand collapses the earlier ones (each can be reopened),
 * and the list follows the newest line unless the observer has scrolled up to read.
 */
function ActivityLog({ hands }: { hands: HandLog[] }) {
  const list = useRef<HTMLOListElement>(null);
  const atBottom = useRef(true);
  const seen = useRef<Set<string> | null>(null);
  const [opened, setOpened] = useState<Record<number, boolean>>({});
  const current = hands.at(-1)?.handNumber;

  useEffect(() => setOpened({}), [current]);

  const groups = hands.map((hand) => ({ hand, items: handActivity(hand) }));
  // Lines already present on the first render are history; anything after that flashes as it arrives.
  const isNew = (key: string) => seen.current !== null && !seen.current.has(key);

  useEffect(() => {
    const keys = groups.flatMap(({ hand, items }) => items.map((i) => `${hand.handNumber}-${i.key}`));
    seen.current = new Set(keys);
  });

  useEffect(() => {
    atBottom.current = true;
  }, [current]);

  useEffect(() => {
    const el = list.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [hands, opened]);

  return (
    <section className="action-log panel" aria-label="Table activity">
      <h2>Table activity</h2>
      {groups.length === 0 ? (
        <p className="muted">Each hand's bets, cards and winners will appear here.</p>
      ) : (
        <ol
          ref={list}
          aria-live="polite"
          onScroll={(e) => {
            const el = e.currentTarget;
            atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          }}
        >
          {groups.map(({ hand, items }) => {
            const open = opened[hand.handNumber] ?? hand.handNumber === current;
            const outcome = hand.summary ? winnerEntry(hand.summary).lines.join(' · ') : `in progress · ${hand.street}`;
            return (
              <li key={hand.handNumber} className="log-group">
                <details
                  open={open}
                  onToggle={(e) => {
                    const now = e.currentTarget.open;
                    if (now !== open) setOpened((o) => ({ ...o, [hand.handNumber]: now }));
                  }}
                >
                  <summary>
                    <span className="log-hand">Hand #{hand.handNumber}</span>
                    <span className={hand.summary ? 'log-outcome' : 'log-outcome muted'}>{outcome}</span>
                  </summary>
                  <ul className="log-lines">
                    {items.map((item) => {
                      const fresh = isNew(`${hand.handNumber}-${item.key}`) ? ' fresh' : '';
                      if (item.kind === 'street') {
                        return (
                          <li key={item.key} className={`log-street${fresh}`}>
                            <span>{item.label}</span>
                            <span className="log-board" aria-label={`${item.label} cards`}>
                              {item.cards.map((c) => (
                                <PlayingCard key={c} card={c} small />
                              ))}
                            </span>
                          </li>
                        );
                      }
                      const cls = item.kind === 'result' ? 'log-winner' : `log-action ${item.tone}`;
                      return (
                        <li key={item.key} className={`${cls}${fresh}`}>
                          {item.text}
                        </li>
                      );
                    })}
                  </ul>
                </details>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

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
