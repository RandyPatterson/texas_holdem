import { useEffect, useRef } from 'react';
import type { Card, PlayerView, SeatView } from '../shared/types';
import { CardSlot, DEAL_STAGGER_MS, DealtCard } from './PlayingCard';

function Seat({ seat, view }: { seat: SeatView | null; view: PlayerView }) {
  if (!seat) {
    return (
      <section className="seat empty" aria-label="Empty seat">
        <p>Waiting for a player…</p>
      </section>
    );
  }
  const hand = view.hand;
  const toAct = hand?.toActSeat === seat.seat && view.status === 'running';
  const badges: string[] = [];
  if (view.buttonSeat === seat.seat) badges.push('Dealer');
  if (hand?.smallBlindSeat === seat.seat) badges.push('SB');
  if (hand?.bigBlindSeat === seat.seat) badges.push('BB');
  if (seat.isHost) badges.push('Host');
  if (seat.folded) badges.push('Folded');
  if (seat.allIn) badges.push('All-in');
  if (!seat.connected) badges.push('Disconnected');

  const revealed = !hand ? view.lastHand?.reveals.find((r) => r.seat === seat.seat) : undefined;
  const ownLast = !hand && seat.isYou ? view.lastHandOwnCards : null;
  const shownCards = seat.holeCards ?? revealed?.holeCards ?? ownLast;
  const handNumber = hand?.handNumber ?? view.lastHand?.handNumber ?? 0;
  // Cards are dealt one at a time starting left of the button (heads-up: the non-button seat).
  const dealPosition = view.buttonSeat === seat.seat ? 1 : 0;

  return (
    <section
      className={`seat${toAct ? ' to-act' : ''}${seat.folded ? ' folded' : ''}${seat.isYou ? ' you' : ''}`}
      aria-label={`${seat.name}${seat.isYou ? ' (you)' : ''}`}
    >
      <div className="seat-head">
        <span className="name">
          {seat.name}
          {seat.isYou && <span className="you-tag"> (you)</span>}
        </span>
        <span className="stack" aria-label={`Stack ${seat.stack} chips`}>
          {seat.stack.toLocaleString()}
        </span>
      </div>
      <div className="badges">
        {toAct && <span className="badge turn">▶ To act</span>}
        {badges.map((b) => (
          <span key={b} className={`badge badge-${b.toLowerCase().replace(/[^a-z]/g, '')}`}>
            {b}
          </span>
        ))}
      </div>
      <div className="hole-cards">
        {shownCards || seat.hasHiddenCards
          ? [0, 1].map((i) => (
              <DealtCard
                key={`${handNumber}-${i}`}
                card={shownCards?.[i] ?? null}
                delay={(i * 2 + dealPosition) * DEAL_STAGGER_MS}
              />
            ))
          : null}
      </div>
      {revealed && <p className="hand-desc">{revealed.handDescription}</p>}
      {seat.streetBet > 0 && <p className="street-bet">Bet: {seat.streetBet.toLocaleString()}</p>}
    </section>
  );
}

export function TableView({ view }: { view: PlayerView }) {
  const you = view.seats[view.youSeat];
  const others = view.seats.filter((s, i) => i !== view.youSeat);
  const board = view.hand?.board ?? view.lastHand?.board ?? [];
  // Stagger only cards that are new since the last render (a flop, or an all-in runout).
  const shownBoard = useRef<Card[]>([]);
  const alreadyShown = board.filter((c) => shownBoard.current.includes(c)).length;
  useEffect(() => {
    shownBoard.current = board;
  });
  return (
    <div className="felt">
      {others.map((s, i) => (
        <Seat key={s?.seat ?? `empty-${i}`} seat={s} view={view} />
      ))}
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
        <p className="pot">
          {view.hand ? (
            <>
              Pot: <strong>{view.hand.pot.toLocaleString()}</strong>
              <span className="street"> · {view.hand.street}</span>
            </>
          ) : view.lastHand ? (
            `Hand #${view.lastHand.handNumber} complete`
          ) : (
            'No hand in progress'
          )}
        </p>
      </div>
      <Seat seat={you} view={view} />
    </div>
  );
}
