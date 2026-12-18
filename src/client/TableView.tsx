import { useEffect, useRef } from 'react';
import type { Card, PlayerView, SeatView } from '../shared/types';
import { CardSlot, DEAL_STAGGER_MS, DealtCard } from './PlayingCard';
import { useSecondsLeft } from './useCountdown';

/** Keep a full deal around two seconds regardless of how many players are dealt in. */
const MAX_DEAL_MS = 2000;
/** Hole cards start sliding after the shuffle and blinds sounds (see useTableSounds). */
const SHUFFLE_LEAD_MS = 650;

interface SeatProps {
  seat: SeatView;
  view: PlayerView;
  compact: boolean;
  /** Position in the deal order (0 = first card dealt) and how many players were dealt in. */
  dealIndex: number;
  dealCount: number;
}

export function Seat({ seat, view, compact, dealIndex, dealCount }: SeatProps) {
  const hand = view.hand;
  const toAct = hand?.toActSeat === seat.seat && view.status === 'running';
  // Only a disconnected player to act has a clock; the server checks or folds for them at zero.
  const secondsLeft = useSecondsLeft(toAct ? hand?.turnDeadline : null);
  const badges: { label: string; short: string; kind: string }[] = [];
  if (view.buttonSeat === seat.seat) badges.push({ label: 'Dealer', short: 'D', kind: 'dealer' });
  if (hand?.smallBlindSeat === seat.seat) badges.push({ label: 'Small blind', short: 'SB', kind: 'sb' });
  if (hand?.bigBlindSeat === seat.seat) badges.push({ label: 'Big blind', short: 'BB', kind: 'bb' });
  if (seat.isHost) badges.push({ label: 'Host', short: 'Host', kind: 'host' });
  if (seat.folded) badges.push({ label: 'Folded', short: 'Folded', kind: 'folded' });
  if (seat.allIn) badges.push({ label: 'All-in', short: 'All-in', kind: 'allin' });
  if (!seat.connected) badges.push({ label: 'Disconnected', short: 'Away', kind: 'disconnected' });
  if (seat.sittingOut) {
    badges.push({
      label: seat.sittingOut === 'disconnected' ? 'Sitting out (disconnected)' : 'Sitting out',
      short: 'Sitting out',
      kind: 'sitout',
    });
  }
  if (seat.leaving) {
    badges.push(
      seat.removedByHost
        ? { label: 'Removed by the host after this hand', short: 'Removing', kind: 'leaving' }
        : { label: 'Leaving after this hand', short: 'Leaving', kind: 'leaving' },
    );
  }
  if (seat.joinsNextHand) badges.push({ label: 'Joins next hand', short: 'Next hand', kind: 'next' });
  if (seat.stack === 0 && !seat.inHand && view.status !== 'waiting') {
    badges.push({ label: view.settings.allowRebuys ? 'Out of chips (needs a rebuy)' : 'Out of chips', short: 'Out', kind: 'out' });
  }
  if (seat.rebuyPending) {
    badges.push({
      label: seat.rebuyPending.approved
        ? `Rebuy of ${seat.rebuyPending.amount.toLocaleString()} approved: added after this hand`
        : `Rebuy of ${seat.rebuyPending.amount.toLocaleString()} requested`,
      short: 'Rebuy',
      kind: 'rebuy',
    });
  }
  if (!hand && view.lastHand?.mucked?.some((m) => m.seat === seat.seat)) {
    badges.push({ label: 'Mucked (cards not shown)', short: 'Mucked', kind: 'mucked' });
  }

  const revealed = !hand ? view.lastHand?.reveals.find((r) => r.seat === seat.seat) : undefined;
  const ownLast = !hand && seat.isYou ? view.lastHandOwnCards : null;
  const shownCards = seat.holeCards ?? revealed?.holeCards ?? ownLast;
  const handNumber = hand?.handNumber ?? view.lastHand?.handNumber ?? 0;
  const stagger = Math.min(DEAL_STAGGER_MS, MAX_DEAL_MS / (2 * Math.max(dealCount, 1)));

  const status = [
    `${seat.stack.toLocaleString()} chips`,
    ...badges.map((b) => b.label),
    toAct ? 'to act' : '',
    secondsLeft !== null ? `disconnected, ${secondsLeft} seconds to act` : '',
    seat.streetBet > 0 ? `bet ${seat.streetBet.toLocaleString()}` : '',
  ].filter(Boolean);

  return (
    <section
      className={`seat${compact ? ' compact' : ''}${toAct ? ' to-act' : ''}${seat.folded ? ' folded' : ''}${seat.isYou ? ' you' : ''}${seat.sittingOut ? ' sitting-out' : ''}`}
      aria-label={`${seat.name}${seat.isYou ? ' (you)' : ''}: ${status.join(', ')}`}
    >
      <div className="seat-head">
        <span className="name" title={seat.name}>
          {seat.name}
          {seat.isYou && <span className="you-tag"> (you)</span>}
        </span>
        <span className="stack">{seat.stack.toLocaleString()}</span>
      </div>
      <div className="badges" aria-hidden="true">
        {toAct && <span className="badge turn">{compact ? '▶ Turn' : '▶ To act'}</span>}
        {secondsLeft !== null && (
          <span className="badge badge-clock" title="Disconnected: checked or folded automatically when this reaches zero">
            ⏱ {secondsLeft}s
          </span>
        )}
        {badges.map((b) => (
          <span key={b.kind} className={`badge badge-${b.kind}`} title={b.label}>
            {compact ? b.short : b.label}
          </span>
        ))}
      </div>
      <div className="hole-cards">
        {shownCards || seat.hasHiddenCards
          ? [0, 1].map((i) => (
              <DealtCard
                key={`${handNumber}-${i}`}
                card={shownCards?.[i] ?? null}
                small={compact}
                delay={SHUFFLE_LEAD_MS + (i * dealCount + dealIndex) * stagger}
              />
            ))
          : null}
      </div>
      {revealed && <p className="hand-desc">{revealed.handDescription}</p>}
      {seat.streetBet > 0 && (
        <p className="street-bet" aria-hidden="true">
          Bet {seat.streetBet.toLocaleString()}
        </p>
      )}
    </section>
  );
}

/** Cards are dealt one at a time, starting left of the button. */
export function dealOrder(view: PlayerView): { dealIndex: (seat: number) => number; dealCount: number } {
  const seatCount = view.seats.length;
  const button = view.hand ? (view.buttonSeat ?? 0) : (view.lastHand?.buttonSeat ?? 0);
  const dealtIn = view.seats
    .filter((s): s is SeatView => !!s && (s.inHand || s.hasHiddenCards || !!s.holeCards))
    .map((s) => s.seat)
    .sort((a, b) => ((a - button - 1 + seatCount) % seatCount) - ((b - button - 1 + seatCount) % seatCount));
  return { dealIndex: (seat) => Math.max(0, dealtIn.indexOf(seat)), dealCount: dealtIn.length };
}

/** A small decorative stack of gold coins shown before the pot amount. */
function CoinStack() {
  const coin = (y: number) => (
    <g key={y}>
      <ellipse cx="12" cy={y + 2.2} rx="9" ry="3.4" fill="#a8761c" />
      <rect x="3" y={y} width="18" height="2.2" fill="#c8922a" />
      <ellipse cx="12" cy={y} rx="9" ry="3.4" fill="#f5c542" stroke="#b8861f" strokeWidth="0.8" />
      <ellipse cx="12" cy={y} rx="5.2" ry="1.8" fill="none" stroke="#d9a531" strokeWidth="0.8" />
    </g>
  );
  return (
    <svg className="coin-stack" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">
      {[17, 12.5, 8].map(coin)}
    </svg>
  );
}

/** Community cards plus the pot and its main/side breakdown. */
export function CenterBoard({ view }: { view: PlayerView }) {
  const board = view.hand?.board ?? view.lastHand?.board ?? [];
  // Stagger only cards that are new since the last render (a flop, or an all-in runout).
  const shownBoard = useRef<Card[]>([]);
  const alreadyShown = board.filter((c) => shownBoard.current.includes(c)).length;
  useEffect(() => {
    shownBoard.current = board;
  });

  const pots = view.hand?.pots ?? [];
  const seatName = (seat: number) => view.seats[seat]?.name ?? `Seat ${seat + 1}`;

  return (
    <div className="center" aria-label="Community cards and pot">
      <div className="board">
        {Array.from({ length: 5 }, (_, i) =>
          board[i] ? (
            <DealtCard key={board[i]} card={board[i]} delay={Math.max(0, i - alreadyShown) * DEAL_STAGGER_MS} />
          ) : (
            <CardSlot key={`slot-${i}`} />
          ),
        )}
      </div>
      <div className="pot">
        {view.hand ? (
          <>
            <p>
              <CoinStack /> Pot: <strong>{view.hand.pot.toLocaleString()}</strong>
              <span className="street"> · {view.hand.street}</span>
            </p>
            {pots.length > 1 && (
              <ul className="pot-breakdown" aria-label="Pots">
                {pots.map((p, i) => (
                  <li key={i} title={`Eligible: ${p.eligibleSeats.map(seatName).join(', ')}`}>
                    {i === 0 ? 'Main' : `Side ${i}`}: {p.amount.toLocaleString()}
                    <span className="muted"> ({p.eligibleSeats.length} players)</span>
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : (
          <p>{view.lastHand ? `Hand #${view.lastHand.handNumber} complete` : 'No hand in progress'}</p>
        )}
      </div>
    </div>
  );
}

export function TableView({ view }: { view: PlayerView }) {
  const seatCount = view.seats.length;
  const you = view.seats[view.youSeat]!;
  // Opponents in clockwise order, starting from the seat to your left.
  const opponents = Array.from({ length: seatCount - 1 }, (_, i) => view.seats[(view.youSeat + 1 + i) % seatCount]).filter(
    (s): s is SeatView => !!s,
  );
  const compact = opponents.length > 2;
  const { dealIndex, dealCount } = dealOrder(view);

  return (
    <div className="felt">
      <div className={`opponents${compact ? ' compact' : ''}`}>
        {opponents.length === 0 && <p className="muted waiting-seat">Waiting for players to join…</p>}
        {opponents.map((s) => (
          <Seat key={s.seat} seat={s} view={view} compact={compact} dealIndex={dealIndex(s.seat)} dealCount={dealCount} />
        ))}
      </div>
      <CenterBoard view={view} />
      <Seat seat={you} view={view} compact={false} dealIndex={dealIndex(you.seat)} dealCount={dealCount} />
    </div>
  );
}