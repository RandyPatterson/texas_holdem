import type { PlayerView, SeatView } from '../shared/types';
import { buildPots, legalActionsFor, type TableState } from './game';

/**
 * Project the authoritative state into what one player may see. This is the
 * only path by which game state leaves the server: the deck, burns, and
 * opponents' unrevealed hole cards are never copied into the result.
 */
export function projectPlayerView(
  state: TableState,
  viewerId: string,
  connected: (playerId: string) => boolean,
): PlayerView {
  const viewerSeat = state.seats.find((s) => s?.playerId === viewerId);
  if (!viewerSeat) throw new Error('Viewer is not seated at this table');
  const hand = state.hand;

  const seats: (SeatView | null)[] = state.seats.map((s) => {
    if (!s) return null;
    const hp = hand?.players.find((p) => p.seat === s.seat);
    const isYou = s.playerId === viewerId;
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
    };
  });

  let notice: string | null = null;
  const occupied = state.seats.filter(Boolean).length;
  if (state.status === 'waiting') {
    notice =
      occupied < 2
        ? 'Waiting for at least one more player to join.'
        : `${occupied} of ${state.seats.length} seats taken. Waiting for the host to start the game.`;
  } else if (state.status === 'paused') {
    const missing = state.seats.filter((s) => s && !connected(s.playerId)).map((s) => s!.name);
    const why =
      state.pauseReason === 'restart' ? 'The server restarted; the game was restored.' : 'A player disconnected.';
    notice = missing.length
      ? `${why} Waiting for ${missing.join(', ')} to reconnect.`
      : `${why} Everyone is connected; the host can resume.`;
  } else if (state.status === 'ended') {
    notice = 'This session has ended.';
  } else if (state.endRequested) {
    notice = 'The host will end the session after this hand.';
  }

  return {
    tableId: state.tableId,
    version: state.version,
    status: state.status,
    pauseReason: state.pauseReason,
    endRequested: state.endRequested,
    settings: { ...state.settings },
    youSeat: viewerSeat.seat,
    youAreHost: viewerSeat.isHost,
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
          toActSeat: hand.toActSeat,
          smallBlindSeat: hand.smallBlindSeat,
          bigBlindSeat: hand.bigBlindSeat,
        }
      : null,
    legalActions: legalActionsFor(state, viewerId),
    lastHand: state.lastHand,
    lastHandOwnCards: state.lastHandHoleCards?.[viewerId] ?? null,
    handsCompleted: state.handsCompleted,
    notice,
  };
}
