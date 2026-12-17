import type { HandSummary, PlayerView, RebuyRequestView, SeatView } from '../shared/types';
import { buildPots, canDealNextHand, legalActionsFor, participantIds, rebuysAllowed, turnDeadline, type TableState } from './game';

/**
 * Project the authoritative state into what one player may see. This is the
 * only path by which game state leaves the server: the deck, burns, and
 * opponents' unrevealed hole cards are never copied into the result.
 *
 * With viewerId null the result is an observer's view: no hole card faces at all
 * (not even showdown reveals) and no controls; only the winners' hand descriptions.
 */
export function projectPlayerView(
  state: TableState,
  viewerId: string | null,
  connected: (playerId: string) => boolean,
): PlayerView {
  const viewerSeat = viewerId === null ? null : state.seats.find((s) => s?.playerId === viewerId);
  if (viewerId !== null && !viewerSeat) throw new Error('Viewer is not seated at this table');
  const hand = state.hand;

  const seats: (SeatView | null)[] = state.seats.map((s) => {
    if (!s) return null;
    const hp = hand?.players.find((p) => p.seat === s.seat);
    const isYou = s.playerId === viewerId;
    const rebuy = state.rebuys.find((r) => r.playerId === s.playerId && (r.status === 'requested' || r.status === 'approved'));
    return {
      seat: s.seat,
      playerId: s.playerId,
      name: s.name,
      isHost: s.isHost,
      isYou,
      connected: connected(s.playerId),
      stack: s.stack,
      totalBuyIn: s.totalBuyIn,
      streetBet: hp?.streetBet ?? 0,
      folded: hp?.folded ?? false,
      allIn: hp?.allIn ?? false,
      inHand: !!hp,
      holeCards: hp && isYou ? [...hp.holeCards] : null,
      hasHiddenCards: !!hp && !isYou && !hp.folded,
      sittingOut: s.sittingOut ?? null,
      leaving: !!s.leaving,
      removedByHost: !!s.removedByHost,
      joinsNextHand: !!hand && !hp && !s.sittingOut && s.stack > 0,
      rebuyPending: rebuy ? { amount: rebuy.amount, approved: rebuy.status === 'approved' } : null,
    };
  });

  const toRequest = (r: TableState['rebuys'][number]): RebuyRequestView => ({
    id: r.id,
    playerId: r.playerId,
    name: r.name,
    amount: r.amount,
    requestedAt: r.requestedAt,
  });
  const rebuyRequests =
    viewerId === null
      ? []
      : state.rebuys.filter((r) => r.status === 'requested' && (viewerSeat!.isHost || r.playerId === viewerId)).map(toRequest);
  const waitingForPlayers = state.status === 'running' && !hand && !canDealNextHand(state);

  let notice: string | null = null;
  const occupied = state.seats.filter(Boolean).length;
  if (state.status === 'waiting') {
    notice =
      occupied < 2
        ? 'Waiting for at least one more player to join.'
        : `${occupied} of ${state.seats.length} seats taken. Waiting for the host to start the game.`;
  } else if (state.status === 'paused') {
    const participants = participantIds(state);
    const missing = state.seats
      .filter((s) => s && participants.includes(s.playerId) && !connected(s.playerId))
      .map((s) => s!.name);
    if (state.pauseReason === 'host') {
      notice = 'The host paused the game. Play continues when the host resumes.';
    } else if (state.pauseReason === 'restart') {
      notice = missing.length
        ? `The server restarted; the game was restored. Waiting for ${missing.join(', ')} to reconnect.`
        : 'The server restarted; the game was restored. Everyone is connected; the host can resume.';
    } else {
      notice = missing.length
        ? `Paused: waiting for ${missing.join(', ')} to reconnect. Play resumes automatically.`
        : 'Everyone is back; resuming…';
    }
  } else if (state.status === 'ended') {
    notice = 'This session has ended.';
  } else if (state.endRequested) {
    notice = 'The host will end the session after this hand.';
  } else if (state.pauseRequested) {
    notice = 'The host will pause the game after this hand.';
  } else if (waitingForPlayers) {
    notice = rebuysAllowed(state)
      ? 'Waiting for at least two players who can play: with chips (rebuy) and sitting in, or a new player joining.'
      : 'Waiting for at least two players who can play: with chips and sitting in, or a new player joining.';
  }

  return {
    tableId: state.tableId,
    version: state.version,
    status: state.status,
    pauseReason: state.pauseReason,
    endRequested: state.endRequested,
    settings: { ...state.settings },
    youSeat: viewerSeat?.seat ?? -1,
    youAreHost: viewerSeat?.isHost ?? false,
    youShowCards: viewerSeat ? viewerSeat.showCards !== false : false,
    buttonSeat: state.buttonSeat,
    seats,
    hand: hand
      ? {
          handNumber: hand.handNumber,
          street: hand.street,
          board: [...hand.board],
          pot: hand.players.reduce((sum, p) => sum + p.contribution, 0),
          pots: buildPots(
            hand.players.map((p) => ({ seat: p.seat, contribution: p.contribution - p.streetBet, folded: p.folded })),
          ),
          currentBet: hand.currentBet,
          actions: hand.actions.map((a) => ({ ...a })),
          toActSeat: hand.toActSeat,
          smallBlindSeat: hand.smallBlindSeat,
          bigBlindSeat: hand.bigBlindSeat,
          ...clockView(state, connected),
        }
      : null,
    legalActions: viewerId === null ? null : legalActionsFor(state, viewerId),
    lastHand: viewerId === null ? observerSummary(state.lastHand) : state.lastHand,
    lastHandOwnCards: viewerId === null ? null : (state.lastHandHoleCards?.[viewerId] ?? null),
    handsCompleted: state.handsCompleted,
    notice,
    pauseRequested: state.pauseRequested,
    waitingForPlayers,
    rebuyRequests,
  };
}


/** The turn clock is shown only while it can run: the table is running and the player to act is away. */
function clockView(state: TableState, connected: (playerId: string) => boolean): { turnDeadline: string | null; turnGraceApplied: boolean } {
  const hand = state.hand!;
  const deadline = turnDeadline(state);
  const toAct = hand.toActSeat === null ? null : state.seats[hand.toActSeat];
  if (!deadline || state.status !== 'running' || !toAct || connected(toAct.playerId)) {
    return { turnDeadline: null, turnGraceApplied: false };
  }
  return { turnDeadline: deadline, turnGraceApplied: !!hand.turnClock?.graceApplied };
}

/** A completed hand as observers see it: who won what and with which hand type, but never hole cards. */
function observerSummary(hand: HandSummary | null): HandSummary | null {
  if (!hand) return null;
  return { ...hand, reveals: [], mucked: [] };
}
