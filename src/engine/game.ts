import type {
  Card,
  HandSummary,
  LegalActions,
  PauseReason,
  PlayerAction,
  PotAward,
  PublicActionRecord,
  ShowdownReveal,
  Street,
  TableSettings,
  TableStatus,
} from '../shared/types';
import { MAX_SEATS } from '../shared/types';
import { assertValidDeck } from './cards';
import { compareRanks, evaluateHand, type HandRank } from './evaluator';

/** Bump when the persisted TableState shape changes; add an upgrade step in upgradeState. */
export const ENGINE_SCHEMA_VERSION = 2;

export type EngineErrorCode = 'illegal' | 'forbidden' | 'invalid';

export class EngineError extends Error {
  constructor(public code: EngineErrorCode, message: string) {
    super(message);
  }
}

export interface SeatState {
  seat: number;
  playerId: string;
  name: string;
  isHost: boolean;
  /** Chips behind (not yet committed to the current hand). */
  stack: number;
  totalBuyIn: number;
  /** Show hole cards at showdown; when false they are shown only if this player wins a pot. Default true. */
  showCards?: boolean;
}

export interface HandPlayer {
  seat: number;
  playerId: string;
  holeCards: Card[];
  streetBet: number;
  contribution: number;
  folded: boolean;
  allIn: boolean;
  actedThisStreet: boolean;
  /** The street's bet level when this player last acted; decides whether betting reopened for them. */
  actedBetLevel: number;
}

export interface HandState {
  handNumber: number;
  deck: Card[];
  deckCursor: number;
  burns: Card[];
  board: Card[];
  street: Street;
  buttonSeat: number;
  smallBlindSeat: number;
  bigBlindSeat: number;
  /** Participants ordered by seat number. */
  players: HandPlayer[];
  currentBet: number;
  minRaiseIncrement: number;
  toActSeat: number | null;
  actions: PublicActionRecord[];
}

export interface TableState {
  engineSchemaVersion: number;
  tableId: string;
  version: number;
  settings: TableSettings;
  status: TableStatus;
  pauseReason: PauseReason | null;
  endRequested: boolean;
  seats: (SeatState | null)[];
  hostPlayerId: string;
  buttonSeat: number | null;
  handsCompleted: number;
  hand: HandState | null;
  lastHand: HandSummary | null;
  /** Each player's own cards from the last completed hand; cleared at the next deal. */
  lastHandHoleCards: Record<string, Card[]> | null;
}

export interface PlayerIdentity {
  playerId: string;
  name: string;
}

const clone = <T>(value: T): T => structuredClone(value);

/** Bring a saved state up to the current engine schema. Unknown versions fail safely. */
export function upgradeState(raw: unknown, fromVersion: number): TableState {
  const state = raw as TableState;
  if (fromVersion === 1) {
    // v2 adds per-player raise rights. v1 hands were heads-up, where a player who had
    // acted always stood at the current bet level.
    for (const p of state.hand?.players ?? []) p.actedBetLevel = p.actedThisStreet ? p.streetBet : 0;
    state.engineSchemaVersion = 2;
    fromVersion = 2;
  }
  if (fromVersion !== ENGINE_SCHEMA_VERSION) {
    throw new Error(`Saved game uses engine schema ${fromVersion}; this server supports ${ENGINE_SCHEMA_VERSION}`);
  }
  return state;
}

export function validateSettings(settings: TableSettings): void {
  const { startingStack, smallBlind, bigBlind } = settings;
  for (const [name, value] of Object.entries(settings)) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new EngineError('invalid', `${name} must be a positive integer`);
    }
  }
  if (smallBlind >= bigBlind) throw new EngineError('invalid', 'Small blind must be less than big blind');
  if (startingStack > 1_000_000_000) throw new EngineError('invalid', 'Starting stack is too large');
}

export function createTable(tableId: string, settings: TableSettings, host: PlayerIdentity): TableState {
  validateSettings(settings);
  const seats: (SeatState | null)[] = Array.from({ length: MAX_SEATS }, () => null);
  seats[0] = {
    seat: 0,
    playerId: host.playerId,
    name: host.name,
    isHost: true,
    stack: settings.startingStack,
    totalBuyIn: settings.startingStack,
  };
  return {
    engineSchemaVersion: ENGINE_SCHEMA_VERSION,
    tableId,
    version: 1,
    settings: { ...settings },
    status: 'waiting',
    pauseReason: null,
    endRequested: false,
    seats,
    hostPlayerId: host.playerId,
    buttonSeat: null,
    handsCompleted: 0,
    hand: null,
    lastHand: null,
    lastHandHoleCards: null,
  };
}

export function addPlayer(state: TableState, player: PlayerIdentity): { state: TableState; seat: number } {
  if (state.status === 'ended') throw new EngineError('illegal', 'This table has ended');
  if (state.status !== 'waiting') throw new EngineError('illegal', 'This game has already started');
  const next = clone(state);
  const seat = next.seats.findIndex((s) => s === null);
  if (seat < 0) throw new EngineError('illegal', 'This table is full');
  const key = player.name.toLocaleLowerCase();
  if (next.seats.some((s) => s && s.name.toLocaleLowerCase() === key)) {
    throw new EngineError('invalid', 'That display name is already taken at this table');
  }
  next.seats[seat] = {
    seat,
    playerId: player.playerId,
    name: player.name,
    isHost: false,
    stack: next.settings.startingStack,
    totalBuyIn: next.settings.startingStack,
  };
  return { state: next, seat };
}

function fundedSeats(state: TableState): SeatState[] {
  return state.seats.filter((s): s is SeatState => !!s && s.stack > 0);
}

function requireHost(state: TableState, actorId: string): void {
  if (actorId !== state.hostPlayerId) throw new EngineError('forbidden', 'Only the host can do that');
}

export function seatOf(state: TableState, playerId: string): SeatState | undefined {
  return state.seats.find((s): s is SeatState => !!s && s.playerId === playerId);
}

/** Host starts play. Requires two funded players. */
export function startSession(state: TableState, actorId: string, deck: Card[], now: string): TableState {
  requireHost(state, actorId);
  if (state.status !== 'waiting') throw new EngineError('illegal', 'The game has already started');
  if (fundedSeats(state).length < 2) throw new EngineError('illegal', 'Two players are needed to start');
  const next = clone(state);
  next.status = 'running';
  return dealHand(next, deck, now);
}

/** Deal the next hand between hands of a running session. */
export function startNextHand(state: TableState, deck: Card[], now: string): TableState {
  if (state.status !== 'running') throw new EngineError('illegal', 'The game is not running');
  if (state.hand) throw new EngineError('illegal', 'A hand is already in progress');
  return dealHand(clone(state), deck, now);
}

/** Next seat index clockwise from `from` that satisfies the predicate. */
function nextSeat(seatCount: number, from: number, predicate: (seat: number) => boolean): number | null {
  for (let step = 1; step <= seatCount; step++) {
    const seat = (from + step) % seatCount;
    if (predicate(seat)) return seat;
  }
  return null;
}

function drawCard(hand: HandState): Card {
  if (hand.deckCursor >= hand.deck.length) throw new Error('Deck exhausted');
  return hand.deck[hand.deckCursor++];
}

function handPlayer(hand: HandState, seat: number): HandPlayer {
  const player = hand.players.find((p) => p.seat === seat);
  if (!player) throw new Error(`No hand player at seat ${seat}`);
  return player;
}

function tableSeat(state: TableState, seat: number): SeatState {
  const s = state.seats[seat];
  if (!s) throw new Error(`Empty seat ${seat}`);
  return s;
}

function commitChips(state: TableState, hand: HandState, seat: number, amount: number): void {
  const seatState = tableSeat(state, seat);
  const player = handPlayer(hand, seat);
  if (amount < 0 || amount > seatState.stack) throw new Error('Invalid chip commitment');
  seatState.stack -= amount;
  player.streetBet += amount;
  player.contribution += amount;
  if (seatState.stack === 0) player.allIn = true;
}

function record(
  state: TableState,
  hand: HandState,
  seat: number,
  action: PublicActionRecord['action'],
  amount: number,
): void {
  const player = handPlayer(hand, seat);
  hand.actions.push({
    handNumber: hand.handNumber,
    seat,
    name: tableSeat(state, seat).name,
    street: hand.street,
    action,
    amount,
    streetBetAfter: player.streetBet,
    allIn: player.allIn,
  });
}

function dealHand(state: TableState, deck: Card[], now: string): TableState {
  assertValidDeck(deck);
  const funded = fundedSeats(state);
  if (funded.length < 2) throw new EngineError('illegal', 'Two funded players are needed');
  const seatCount = state.seats.length;
  const isFunded = (seat: number) => (state.seats[seat]?.stack ?? 0) > 0;

  // Moving button: the first hand uses the lowest funded seat; afterwards the
  // button moves clockwise to the next funded seat.
  const buttonSeat =
    state.buttonSeat === null ? funded[0].seat : (nextSeat(seatCount, state.buttonSeat, isFunded) as number);

  // Heads-up the button posts the small blind; otherwise the blinds are the next two funded seats.
  const smallBlindSeat = funded.length === 2 ? buttonSeat : (nextSeat(seatCount, buttonSeat, isFunded) as number);
  const bigBlindSeat = nextSeat(seatCount, smallBlindSeat, isFunded) as number;

  const hand: HandState = {
    handNumber: state.handsCompleted + 1,
    deck: [...deck],
    deckCursor: 0,
    burns: [],
    board: [],
    street: 'preflop',
    buttonSeat,
    smallBlindSeat,
    bigBlindSeat,
    players: funded.map((s) => ({
      seat: s.seat,
      playerId: s.playerId,
      holeCards: [],
      streetBet: 0,
      contribution: 0,
      folded: false,
      allIn: false,
      actedThisStreet: false,
      actedBetLevel: 0,
    })),
    currentBet: 0,
    minRaiseIncrement: state.settings.bigBlind,
    toActSeat: null,
    actions: [],
  };
  state.buttonSeat = buttonSeat;
  state.hand = hand;
  state.lastHandHoleCards = null;

  // Short stacks post what they have and are all-in.
  const sb = Math.min(state.settings.smallBlind, tableSeat(state, smallBlindSeat).stack);
  commitChips(state, hand, smallBlindSeat, sb);
  record(state, hand, smallBlindSeat, 'smallBlind', sb);
  const bb = Math.min(state.settings.bigBlind, tableSeat(state, bigBlindSeat).stack);
  commitChips(state, hand, bigBlindSeat, bb);
  record(state, hand, bigBlindSeat, 'bigBlind', bb);
  const posted = Math.max(...hand.players.map((p) => p.streetBet));
  // The price to play is always the full big blind, even when the big blind is short;
  // the short player can only win what they posted. If fewer than two players can still
  // bet, nobody could contest chips above what was posted, so the call stays at that level.
  hand.currentBet = canStillBet(hand).length >= 2 ? Math.max(posted, state.settings.bigBlind) : posted;

  // Deal one card at a time, starting left of the button.
  const dealOrder: number[] = [];
  let seat = buttonSeat;
  for (let i = 0; i < hand.players.length; i++) {
    seat = nextSeat(seatCount, seat, (s) => hand.players.some((p) => p.seat === s)) as number;
    dealOrder.push(seat);
  }
  for (let round = 0; round < 2; round++) {
    for (const s of dealOrder) handPlayer(hand, s).holeCards.push(drawCard(hand));
  }

  // Preflop action starts left of the big blind (the button when heads-up).
  hand.toActSeat = bigBlindSeat;
  return advance(state, now);
}

function nonFolded(hand: HandState): HandPlayer[] {
  return hand.players.filter((p) => !p.folded);
}

function canStillBet(hand: HandState): HandPlayer[] {
  return hand.players.filter((p) => !p.folded && !p.allIn);
}

function needsAction(hand: HandState, player: HandPlayer): boolean {
  if (player.folded || player.allIn) return false;
  const bettors = canStillBet(hand);
  // A lone player who has matched the bet has nobody left to bet against.
  if (bettors.length === 1 && player.streetBet >= hand.currentBet) return false;
  return !player.actedThisStreet || player.streetBet < hand.currentBet;
}

/**
 * Move play forward from the current position: pick the next actor, close the
 * street, run out the board, or settle the hand.
 */
function advance(state: TableState, now: string): TableState {
  const hand = state.hand!;
  const seatCount = state.seats.length;

  if (nonFolded(hand).length === 1) return settle(state, now);

  const from = hand.toActSeat ?? hand.buttonSeat;
  const next = nextSeat(seatCount, from, (s) => {
    const p = hand.players.find((pl) => pl.seat === s);
    return !!p && needsAction(hand, p);
  });
  if (next !== null) {
    hand.toActSeat = next;
    return state;
  }

  // Betting round closed.
  hand.toActSeat = null;
  if (hand.street === 'river') return settle(state, now);

  const bettingPossible = canStillBet(hand).length >= 2;
  dealNextStreet(hand);
  if (!bettingPossible) {
    // All-in runout: deal the remaining streets without further betting.
    while ((hand.street as Street) !== 'river') dealNextStreet(hand);
    return settle(state, now);
  }
  // Postflop action starts left of the button.
  hand.toActSeat = hand.buttonSeat;
  return advance(state, now);
}

function dealNextStreet(hand: HandState): void {
  for (const p of hand.players) {
    p.streetBet = 0;
    p.actedThisStreet = false;
    p.actedBetLevel = 0;
  }
  hand.currentBet = 0;
  hand.minRaiseIncrement = 0;
  hand.burns.push(drawCard(hand));
  if (hand.street === 'preflop') {
    hand.board.push(drawCard(hand), drawCard(hand), drawCard(hand));
    hand.street = 'flop';
  } else if (hand.street === 'flop') {
    hand.board.push(drawCard(hand));
    hand.street = 'turn';
  } else if (hand.street === 'turn') {
    hand.board.push(drawCard(hand));
    hand.street = 'river';
  } else {
    throw new Error('No street after the river');
  }
}

export function legalActionsFor(state: TableState, playerId: string): LegalActions | null {
  const hand = state.hand;
  if (state.status !== 'running' || !hand || hand.toActSeat === null) return null;
  const player = hand.players.find((p) => p.playerId === playerId);
  if (!player || player.seat !== hand.toActSeat) return null;
  const stack = tableSeat(state, player.seat).stack;
  const owed = hand.currentBet - player.streetBet;
  const callAmount = Math.min(Math.max(owed, 0), stack);
  const canCheck = owed <= 0;
  const opponentsCanRespond = canStillBet(hand).some((p) => p.seat !== player.seat);

  const increment = Math.max(hand.minRaiseIncrement, state.settings.bigBlind);
  // Betting is reopened for a player who already acted only by facing at least a full
  // raise since then; short all-ins count cumulatively.
  const hasRaiseRight = !player.actedThisStreet || hand.currentBet - player.actedBetLevel >= increment;

  let raise: LegalActions['raise'] = null;
  if (opponentsCanRespond && hasRaiseRight && stack > owed) {
    const maxTo = player.streetBet + stack;
    const minTo = Math.min(hand.currentBet + increment, maxTo);
    raise = { min: minTo, max: maxTo };
  }
  const allInTo = raise ? raise.max : stack <= owed ? player.streetBet + stack : null;
  return {
    canFold: !canCheck,
    canCheck,
    callAmount: canCheck ? 0 : callAmount,
    canCall: !canCheck,
    raise,
    allInTo,
  };
}

export function applyPlayerAction(
  state: TableState,
  playerId: string,
  action: PlayerAction,
  now: string,
): TableState {
  if (state.status !== 'running') {
    throw new EngineError('illegal', state.status === 'paused' ? 'The game is paused' : 'The game is not running');
  }
  if (!state.hand) throw new EngineError('illegal', 'No hand is in progress');
  const legal = legalActionsFor(state, playerId);
  if (!legal) throw new EngineError('illegal', 'It is not your turn');

  const next = clone(state);
  const hand = next.hand!;
  const player = hand.players.find((p) => p.playerId === playerId)!;
  const seat = player.seat;

  const doRaise = (raiseTo: number, type: 'raise' | 'allIn') => {
    const increment = raiseTo - hand.currentBet;
    const added = raiseTo - player.streetBet;
    commitChips(next, hand, seat, added);
    // Only a full raise sets the new minimum increment; a short all-in does not.
    if (increment >= Math.max(hand.minRaiseIncrement, next.settings.bigBlind)) hand.minRaiseIncrement = increment;
    hand.currentBet = Math.max(hand.currentBet, raiseTo);
    record(next, hand, seat, type, added);
  };

  switch (action.type) {
    case 'fold':
      if (!legal.canFold) throw new EngineError('illegal', 'You can check instead of folding');
      player.folded = true;
      record(next, hand, seat, 'fold', 0);
      break;
    case 'check':
      if (!legal.canCheck) throw new EngineError('illegal', 'You cannot check facing a bet');
      record(next, hand, seat, 'check', 0);
      break;
    case 'call':
      if (!legal.canCall) throw new EngineError('illegal', 'There is nothing to call');
      commitChips(next, hand, seat, legal.callAmount);
      record(next, hand, seat, 'call', legal.callAmount);
      break;
    case 'raise': {
      const amount = action.amount;
      if (!legal.raise) throw new EngineError('illegal', 'Raising is not allowed now');
      if (!Number.isSafeInteger(amount) || amount === undefined) {
        throw new EngineError('invalid', 'Raise amount must be a whole number');
      }
      if (amount < legal.raise.min || amount > legal.raise.max) {
        throw new EngineError('illegal', `Raise to between ${legal.raise.min} and ${legal.raise.max}`);
      }
      doRaise(amount, 'raise');
      break;
    }
    case 'allIn': {
      if (legal.allInTo === null) throw new EngineError('illegal', 'Going all-in is not allowed now');
      if (legal.allInTo <= hand.currentBet) {
        // All-in for no more than the call amount.
        const added = legal.allInTo - player.streetBet;
        commitChips(next, hand, seat, added);
        record(next, hand, seat, 'allIn', added);
      } else {
        doRaise(legal.allInTo, 'allIn');
      }
      break;
    }
    default:
      throw new EngineError('invalid', 'Unknown action');
  }
  player.actedThisStreet = true;
  player.actedBetLevel = hand.currentBet;
  return advance(next, now);
}

interface Pot {
  amount: number;
  eligibleSeats: number[];
}

/** Build pots from total contributions. Folded players' chips stay in the pots they reached. */
export function buildPots(players: { seat: number; contribution: number; folded: boolean }[]): Pot[] {
  const levels = [...new Set(players.filter((p) => !p.folded).map((p) => p.contribution))]
    .filter((l) => l > 0)
    .sort((a, b) => a - b);
  const pots: Pot[] = [];
  let previous = 0;
  for (const level of levels) {
    const amount = players.reduce(
      (sum, p) => sum + Math.min(p.contribution, level) - Math.min(p.contribution, previous),
      0,
    );
    const eligibleSeats = players.filter((p) => !p.folded && p.contribution >= level).map((p) => p.seat);
    const last = pots[pots.length - 1];
    if (last && last.eligibleSeats.join() === eligibleSeats.join()) last.amount += amount;
    else if (amount > 0) pots.push({ amount, eligibleSeats });
    previous = level;
  }
  // Chips above every live player's level (not reachable after refunds) go to the last pot.
  const leftover = players.reduce((sum, p) => sum + Math.max(p.contribution - previous, 0), 0);
  if (leftover > 0 && pots.length) pots[pots.length - 1].amount += leftover;
  return pots;
}

function settle(state: TableState, now: string): TableState {
  const hand = state.hand!;
  const seatCount = state.seats.length;
  const chipsBefore = totalChips(state);

  // Return any uncalled excess to the single largest contributor.
  const refunds: HandSummary['refunds'] = [];
  const sorted = [...hand.players].sort((a, b) => b.contribution - a.contribution);
  if (sorted.length >= 2 && sorted[0].contribution > sorted[1].contribution) {
    const amount = sorted[0].contribution - sorted[1].contribution;
    sorted[0].contribution -= amount;
    tableSeat(state, sorted[0].seat).stack += amount;
    refunds.push({ seat: sorted[0].seat, name: tableSeat(state, sorted[0].seat).name, amount });
  }

  const live = nonFolded(hand);
  const uncontested = live.length === 1;
  const pots = buildPots(hand.players);
  const ranks = new Map<number, HandRank>();
  if (!uncontested) for (const p of live) ranks.set(p.seat, evaluateHand([...p.holeCards, ...hand.board]));

  // Odd chips go clockwise from the button.
  const clockwiseFromButton = (seat: number) => (seat - hand.buttonSeat - 1 + seatCount) % seatCount;

  const awards: PotAward[] = pots.map((pot, potIndex) => {
    let winners: number[];
    if (uncontested) {
      winners = [live[0].seat];
    } else {
      let best: HandRank | null = null;
      winners = [];
      for (const seat of pot.eligibleSeats) {
        const rank = ranks.get(seat)!;
        const cmp = best ? compareRanks(rank, best) : 1;
        if (cmp > 0) {
          best = rank;
          winners = [seat];
        } else if (cmp === 0) {
          winners.push(seat);
        }
      }
    }
    winners.sort((a, b) => clockwiseFromButton(a) - clockwiseFromButton(b));
    const share = Math.floor(pot.amount / winners.length);
    let remainder = pot.amount - share * winners.length;
    const result = winners.map((seat) => {
      const amount = share + (remainder-- > 0 ? 1 : 0);
      const s = tableSeat(state, seat);
      s.stack += amount;
      return { seat, playerId: s.playerId, name: s.name, amount };
    });
    return {
      potIndex,
      amount: pot.amount,
      eligibleSeats: [...pot.eligibleSeats],
      winners: result,
      handDescription: uncontested ? undefined : ranks.get(winners[0])!.description,
    };
  });

  // Winners always show. Other players at showdown show unless they chose to muck losing hands.
  const winnerSeats = new Set(awards.flatMap((a) => a.winners.map((w) => w.seat)));
  const shows = (p: HandPlayer) => winnerSeats.has(p.seat) || tableSeat(state, p.seat).showCards !== false;
  const reveals: ShowdownReveal[] = uncontested
    ? []
    : live.filter(shows).map((p) => ({
        seat: p.seat,
        name: tableSeat(state, p.seat).name,
        holeCards: [...p.holeCards],
        handDescription: ranks.get(p.seat)!.description,
      }));
  const mucked = uncontested
    ? []
    : live.filter((p) => !shows(p)).map((p) => ({ seat: p.seat, name: tableSeat(state, p.seat).name }));

  const chipsAfter = state.seats.reduce((sum, s) => sum + (s?.stack ?? 0), 0);
  if (chipsAfter !== chipsBefore) throw new Error('Chip conservation violated during settlement');

  state.lastHand = {
    handNumber: hand.handNumber,
    buttonSeat: hand.buttonSeat,
    board: [...hand.board],
    awards,
    refunds,
    reveals,
    mucked,
    uncontested,
    actions: hand.actions,
    completedAt: now,
  };
  state.lastHandHoleCards = Object.fromEntries(hand.players.map((p) => [p.playerId, [...p.holeCards]]));
  state.handsCompleted = hand.handNumber;
  // Erase the private deck/hole-card snapshot from the active state.
  state.hand = null;

  if (state.endRequested || fundedSeats(state).length < 2) {
    state.status = 'ended';
    state.pauseReason = null;
  }
  return state;
}

function potTotal(hand: HandState): number {
  return hand.players.reduce((sum, p) => sum + p.contribution, 0);
}

/** Chips held by seats plus chips committed to the active hand. */
export function totalChips(state: TableState): number {
  const behind = state.seats.reduce((sum, s) => sum + (s?.stack ?? 0), 0);
  return behind + (state.hand ? potTotal(state.hand) : 0);
}

export function pauseTable(state: TableState, reason: PauseReason): TableState {
  if (state.status !== 'running') return state;
  const next = clone(state);
  next.status = 'paused';
  next.pauseReason = reason;
  return next;
}

export function resumeTable(state: TableState, actorId: string): TableState {
  requireHost(state, actorId);
  if (state.status !== 'paused') throw new EngineError('illegal', 'The game is not paused');
  const next = clone(state);
  next.status = 'running';
  next.pauseReason = null;
  return next;
}

/** Resume a disconnect pause once every participant is back. Restart pauses still need the host. */
export function resumeAfterReconnect(state: TableState): TableState {
  if (state.status !== 'paused' || state.pauseReason !== 'disconnect') return state;
  const next = clone(state);
  next.status = 'running';
  next.pauseReason = null;
  return next;
}

/** Players whose connection matters for play: anyone with chips or cards in the current hand. */
export function participantIds(state: TableState): string[] {
  return state.seats
    .filter((s): s is SeatState => !!s && (s.stack > 0 || !!state.hand?.players.some((p) => p.playerId === s.playerId)))
    .map((s) => s.playerId);
}

/** A player's showdown preference: show their cards, or show them only when they win a pot. */
export function setShowCards(state: TableState, playerId: string, showCards: boolean): TableState {
  if (state.status === 'ended') throw new EngineError('illegal', 'The session has ended');
  const seat = seatOf(state, playerId);
  if (!seat) throw new EngineError('forbidden', 'You are not seated at this table');
  if ((seat.showCards !== false) === showCards) return state;
  const next = clone(state);
  seatOf(next, playerId)!.showCards = showCards;
  return next;
}

/** Host ends the session now if no hand is active, otherwise after the current hand. */
export function requestEnd(state: TableState, actorId: string): TableState {
  requireHost(state, actorId);
  if (state.status === 'ended') throw new EngineError('illegal', 'The session has already ended');
  const next = clone(state);
  if (next.hand) {
    next.endRequested = true;
  } else {
    next.status = 'ended';
    next.pauseReason = null;
  }
  return next;
}
