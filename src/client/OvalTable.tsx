import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { Card, HandSummary, PlayerView, PublicActionRecord, SeatView, Street } from '../shared/types';
import { CollapsiblePanel } from './CollapsiblePanel';
import { PlayingCard } from './PlayingCard';
import { CenterBoard, dealOrder, Seat } from './TableView';
import { FULL_SEATS_QUERY, useMediaQuery } from './useWideLayout';

/* The oval table and per-hand activity log, shared by the observer page and the desktop/tablet player view. */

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
export function useHandLogs(view: PlayerView | null): HandLog[] {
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

/**
 * Every seat of the table around an oval, continuing clockwise from the bottom centre. Observers see seat 1 at the
 * bottom; a seated player sees their own seat there, full size, with everyone's current bet beside their seat.
 */
export function OvalTable({ view }: { view: PlayerView }) {
  const seatCount = view.seats.length;
  const player = view.youSeat >= 0;
  // On desktop every player's box is full size, like your own; on tablets the others stay compact to fit.
  const fullSeats = useMediaQuery(FULL_SEATS_QUERY) && player;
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
    <div className={`oval-table${player ? ' player-oval' : ''}${fullSeats ? ' full-seats' : ''}`} aria-label="Card table">
      <div className="oval-felt" aria-hidden="true" />
      <div className="oval-center">
        <CenterBoard view={view} />
      </div>
      {view.seats.map((seat: SeatView | null, index) => {
        const position = player ? (index - view.youSeat + seatCount) % seatCount : index;
        const angle = Math.PI / 2 + (position * 2 * Math.PI) / seatCount;
        const last = seat ? lastActions.get(seat.seat) : undefined;
        const mine = !!seat?.isYou;
        // With full-size boxes, the side seats hang their pills toward the centre so they can't cover a lower seat.
        const cos = Math.cos(angle);
        const pills = fullSeats ? (cos < -0.8 ? ' pills-right' : cos > 0.8 ? ' pills-left' : '') : '';
        return (
          <div
            key={index}
            className={`oval-seat${mine ? ' mine' : ''}${pills}`}
            style={{ '--cos': cos.toFixed(4), '--sin': Math.sin(angle).toFixed(4) } as CSSProperties}
          >
            {seat ? (
              <Seat seat={seat} view={view} compact={!(mine || fullSeats)} dealIndex={dealIndex(seat.seat)} dealCount={dealCount} />
            ) : (
              <section className="seat compact empty-seat" aria-label={`Seat ${index + 1}: empty`}>
                <span className="name">Empty</span>
              </section>
            )}
            {(last || (player && seat && seat.streetBet > 0)) && (
              <span className="seat-chips">
                {last && <span className="last-action">{last}</span>}
                {player && seat && seat.streetBet > 0 && (
                  <span className="seat-bet" aria-hidden="true">
                    Bet {seat.streetBet.toLocaleString()}
                  </span>
                )}
              </span>
            )}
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
export function ActivityLog({ hands }: { hands: HandLog[] }) {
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
    <CollapsiblePanel storageKey="activity" title="Table activity" label="Table activity" className="action-log">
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
    </CollapsiblePanel>
  );
}

