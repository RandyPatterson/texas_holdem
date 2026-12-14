import type { PlayerView, SeatView } from '../shared/types';
import { CardBack, CardSlot, PlayingCard } from './PlayingCard';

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
        {shownCards ? (
          shownCards.map((c) => <PlayingCard key={c} card={c} />)
        ) : seat.hasHiddenCards ? (
          <>
            <CardBack />
            <CardBack />
          </>
        ) : null}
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
  return (
    <div className="felt">
      {others.map((s, i) => (
        <Seat key={s?.seat ?? `empty-${i}`} seat={s} view={view} />
      ))}
      <div className="center" aria-label="Community cards and pot">
        <div className="board">
          {Array.from({ length: 5 }, (_, i) => (board[i] ? <PlayingCard key={board[i]} card={board[i]} /> : <CardSlot key={i} />))}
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
