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
export const ENGINE_SCHEMA_VERSION = 3;

/** Largest stack any seat may hold, so rebuys cannot overflow safe integers. */
export const MAX_STACK = 1_000_000_000;

/** Seconds a disconnected player has to act, unless the host chose otherwise. */
export const DEFAULT_TURN_SECONDS = 30;
export const MIN_TURN_SECONDS = 10;
export const MAX_TURN_SECONDS = 300;
/** Default extra time, once per player per hand, if they are still disconnected when their time runs out. */
export const DISCONNECT_GRACE_SECONDS = 30;
export const MAX_GRACE_SECONDS = 300;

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
  /** Not dealt in. 'disconnected' was set by the server and is cleared when they reconnect. */
  sittingOut?: 'player' | 'disconnected' | null;
  /** Leaving once the current hand ends; their turns are checked or folded automatically. */
  leaving?: boolean;
  /** The leave was the host removing this player rather than their own choice. */
  removedByHost?: boolean;
}

export type RebuyStatus = 'requested' | 'approved' | 'applied' | 'declined' | 'cancelled';

/** Append-only rebuy ledger entry. Chips move only when an approved entry is applied between hands. */
export interface RebuyEntry {
  id: string;
  playerId: string;
  name: string;
  amount: number;
  status: RebuyStatus;
  requestedAt: string;
  decidedAt?: string;
  approvedBy?: string;
  appliedAt?: string;
}

/** A player who left; their closing stack stays part of the session results. */
export interface DepartedPlayer {
  playerId: string;
  name: string;
  seat: number;
  closingStack: number;
  totalBuyIn: number;
  leftAt: string;
  /** The host removed this player. */
  removed?: boolean;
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
  /** Deadline for a disconnected player to act (persisted; not enforced while they are connected). */
  turnClock?: TurnClock | null;
  /** Players who already used their one disconnect grace period in this hand. */
  graceUsedBy?: string[];
}

/** One turn's deadline. It belongs to that seat and turn only: any action makes it stale. */
export interface TurnClock {
  seat: number;
  /** hand.actions.length when the turn began. */
  actionCount: number;
  deadline: string;
  graceApplied: boolean;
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
  /** The host asked to pause once the current hand ends. */
  pauseRequested: boolean;
  rebuys: RebuyEntry[];
  departed: DepartedPlayer[];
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
  if (fromVersion === 2) {
    // v3 adds the seat lifecycle (sitting out, leaving), host pause requests, and rebuys.
    state.pauseRequested = false;
    state.rebuys = [];
    state.departed = [];
    state.engineSchemaVersion = 3;
    fromVersion = 3;
  }
  if (fromVersion !== ENGINE_SCHEMA_VERSION) {
    throw new Error(`Saved game uses engine schema ${fromVersion}; this server supports ${ENGINE_SCHEMA_VERSION}`);
  }
  return state;
}

export function validateSettings(settings: TableSettings): void {
  const { startingStack, smallBlind, bigBlind, allowRebuys } = settings;
  for (const [name, value] of Object.entries({ startingStack, smallBlind, bigBlind })) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new EngineError('invalid', `${name} must be a positive integer`);
    }
  }
  if (allowRebuys !== undefined && typeof allowRebuys !== 'boolean') {
    throw new EngineError('invalid', 'allowRebuys must be true or false');
  }
  const { turnSeconds } = settings;
  if (
    turnSeconds !== undefined &&
    (!Number.isSafeInteger(turnSeconds) || turnSeconds < MIN_TURN_SECONDS || turnSeconds > MAX_TURN_SECONDS)
  ) {
    throw new EngineError('invalid', `Turn time must be a whole number of seconds from ${MIN_TURN_SECONDS} to ${MAX_TURN_SECONDS}`);
  }
  const { graceSeconds } = settings;
  if (graceSeconds !== undefined && (!Number.isSafeInteger(graceSeconds) || graceSeconds < 0 || graceSeconds > MAX_GRACE_SECONDS)) {
    throw new EngineError('invalid', `Extra time must be a whole number of seconds from 0 to ${MAX_GRACE_SECONDS}`);
  }
  if (smallBlind >= bigBlind) throw new EngineError('invalid', 'Small blind must be less than big blind');
  if (startingStack > MAX_STACK) throw new EngineError('invalid', 'Starting stack is too large');
}

/** Rebuys are off unless the host turned them on when creating the table. */
export function rebuysAllowed(state: TableState): boolean {
  return state.settings.allowRebuys === true;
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
    pauseRequested: false,
    rebuys: [],
    departed: [],
  };
}

/** Seat a new player. Mid-session joiners wait for the next hand: they are not part of one in progress. */
export function addPlayer(state: TableState, player: PlayerIdentity): { state: TableState; seat: number } {
  if (state.status === 'ended') throw new EngineError('illegal', 'This table has ended');
  const next = clone(state);
  const seat = next.seats.findIndex((s) => s === null);
  if (seat < 0) throw new EngineError('illegal', 'This table is full');
  const key = player.name.toLocaleLowerCase();
  if (
    next.seats.some((s) => s && s.name.toLocaleLowerCase() === key) ||
    next.departed.some((d) => d.name.toLocaleLowerCase() === key)
  ) {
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

function isEligible(s: SeatState | null): s is SeatState {
  return !!s && s.stack > 0 && !s.sittingOut && !s.leaving;
}

/** Seats that will be dealt into the next hand: chips behind, sitting in, not leaving. */
function eligibleSeats(state: TableState): SeatState[] {
  return state.seats.filter(isEligible);
}

/** True when a running table has no hand and at least two players can be dealt in. */
export function canDealNextHand(state: TableState): boolean {
  return state.status === 'running' && !state.hand && eligibleSeats(state).length >= 2;
}

function requireHost(state: TableState, actorId: string): void {
  if (actorId !== state.hostPlayerId) throw new EngineError('forbidden', 'Only the host can do that');
}

export function seatOf(state: TableState, playerId: string): SeatState | undefined {
  return state.seats.find((s): s is SeatState => !!s && s.playerId === playerId);
}

/** Host starts play. Requires two players who can be dealt in. */
export function startSession(state: TableState, actorId: string, deck: Card[], now: string): TableState {
  requireHost(state, actorId);
  if (state.status !== 'waiting') throw new EngineError('illegal', 'The game has already started');
  if (eligibleSeats(state).length < 2) throw new EngineError('illegal', 'Two connected players with chips are needed to start');
  const next = clone(state);
  next.status = 'running';
  return dealHand(next, deck, now);
}

/** Deal the next hand between hands of a running session. */
export function startNextHand(state: TableState, deck: Card[], now: string): TableState {
  if (state.status !== 'running') throw new EngineError('illegal', 'The game is not running');
  if (state.hand) throw new EngineError('illegal', 'A hand is already in progress');
  if (eligibleSeats(state).length < 2) throw new EngineError('illegal', 'Waiting for two players who can play');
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
  const funded = eligibleSeats(state);
  if (funded.length < 2) throw new EngineError('illegal', 'Two players who can play are needed');
  const seatCount = state.seats.length;
  const isFunded = (seat: number) => isEligible(state.seats[seat]);

  // Moving button over the seats dealt in: the first hand uses the lowest such seat;
  // afterwards the button moves clockwise from its last seat (even if that seat has since
  // emptied or sat out) to the next seat dealt in. No dead button.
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
    if (tableSeat(state, next).leaving) {
      // A player who is leaving keeps their committed chips in the pot and acts by the
      // rules: check when that is free, otherwise fold.
      actForLeaver(state, hand, next);
      return advance(state, now);
    }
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

function actForLeaver(state: TableState, hand: HandState, seat: number): void {
  const player = handPlayer(hand, seat);
  if (player.streetBet >= hand.currentBet) {
    record(state, hand, seat, 'check', 0);
  } else {
    player.folded = true;
    record(state, hand, seat, 'fold', 0);
  }
  player.actedThisStreet = true;
  player.actedBetLevel = hand.currentBet;
}

/** If it is a leaving player's turn on a running table, act for them and move play on. */
function actForLeaverOnTurn(state: TableState, now: string): TableState {
  const hand = state.hand;
  if (state.status !== 'running' || !hand || hand.toActSeat === null) return state;
  if (!tableSeat(state, hand.toActSeat).leaving) return state;
  actForLeaver(state, hand, hand.toActSeat);
  return advance(state, now);
}

// ---- Turn clock for disconnected players ----------------------------------

export function turnSecondsFor(state: TableState): number {
  return state.settings.turnSeconds ?? DEFAULT_TURN_SECONDS;
}

export function graceSecondsFor(state: TableState): number {
  return state.settings.graceSeconds ?? DISCONNECT_GRACE_SECONDS;
}

/** The clock for the current turn, or null if none was started for it (an action makes it stale). */
function currentClock(hand: HandState): TurnClock | null {
  const clock = hand.turnClock;
  return clock && clock.seat === hand.toActSeat && clock.actionCount === hand.actions.length ? clock : null;
}

/** Deadline of the current turn's clock, if one has been started. */
export function turnDeadline(state: TableState): string | null {
  return state.hand ? (currentClock(state.hand)?.deadline ?? null) : null;
}

const addMs = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString();

/**
 * Start the clock when the player to act is disconnected and this turn has none yet. An existing
 * deadline is never reset, so reconnecting and disconnecting again cannot buy more time.
 * `secondMs` scales seconds (1000 in production; smaller in tests).
 */
export function armTurnClock(state: TableState, connected: (playerId: string) => boolean, now: string, secondMs = 1000): TableState {
  const hand = state.hand;
  if (state.status !== 'running' || !hand || hand.toActSeat === null) return state;
  const seat = tableSeat(state, hand.toActSeat);
  if (connected(seat.playerId) || currentClock(hand)) return state;
  const next = clone(state);
  next.hand!.turnClock = {
    seat: seat.seat,
    actionCount: hand.actions.length,
    deadline: addMs(now, turnSecondsFor(state) * secondMs),
    graceApplied: false,
  };
  return next;
}

/**
 * At the deadline, if the player is still disconnected: the first time in a hand they get one
 * grace period; otherwise they are checked when that is free, else folded, and sat out from
 * future hands (they are dealt in again when they reconnect). A connected player is never timed out.
 */
export function applyTurnTimeout(state: TableState, connected: (playerId: string) => boolean, now: string, secondMs = 1000): TableState {
  const hand = state.hand;
  if (state.status !== 'running' || !hand) return state;
  const clock = currentClock(hand);
  if (!clock || Date.parse(now) < Date.parse(clock.deadline)) return state;
  const seat = tableSeat(state, clock.seat);
  if (connected(seat.playerId)) return state;
  const next = clone(state);
  const h = next.hand!;
  const used = h.graceUsedBy ?? [];
  const grace = graceSecondsFor(state);
  if (grace > 0 && !used.includes(seat.playerId)) {
    h.graceUsedBy = [...used, seat.playerId];
    h.turnClock = { ...clock, deadline: addMs(clock.deadline, grace * secondMs), graceApplied: true };
    return next;
  }
  next.seats[clock.seat]!.sittingOut = 'disconnected';
  actForLeaver(next, h, clock.seat);
  h.turnClock = null;
  return advance(next, now);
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

  // Between hands: players who asked to leave go now, with whatever they finished with.
  for (const s of state.seats) if (s?.leaving) removeSeat(state, s, now);

  if (state.endRequested) {
    endSession(state, now);
  } else {
    applyApprovedRebuys(state, now);
    if (state.pauseRequested) {
      state.status = 'paused';
      state.pauseReason = 'host';
      state.pauseRequested = false;
    }
  }
  // With fewer than two players able to play the table stays running and simply waits
  // (rebuys, returns, or new joiners); only the host ends a session.
  return state;
}

/** Take a player off the table, keeping their closing stack for the session results. */
function removeSeat(state: TableState, seat: SeatState, now: string): void {
  state.departed.push({
    playerId: seat.playerId,
    name: seat.name,
    seat: seat.seat,
    closingStack: seat.stack,
    totalBuyIn: seat.totalBuyIn,
    leftAt: now,
    ...(seat.removedByHost ? { removed: true } : {}),
  });
  for (const r of state.rebuys) {
    if (r.playerId === seat.playerId && (r.status === 'requested' || r.status === 'approved')) {
      r.status = 'cancelled';
      r.decidedAt = now;
    }
  }
  state.seats[seat.seat] = null;
}

function endSession(state: TableState, now: string): void {
  state.status = 'ended';
  state.pauseReason = null;
  state.pauseRequested = false;
  // Chips never reached the table, so open rebuys simply lapse.
  for (const r of state.rebuys) {
    if (r.status === 'requested' || r.status === 'approved') {
      r.status = 'cancelled';
      r.decidedAt = now;
    }
  }
}

/** Approved rebuys become chips only between hands. */
function applyApprovedRebuys(state: TableState, now: string): void {
  if (state.hand || state.status === 'ended') return;
  for (const r of state.rebuys) {
    if (r.status !== 'approved') continue;
    const seat = seatOf(state, r.playerId);
    if (!seat) {
      r.status = 'cancelled';
      continue;
    }
    seat.stack += r.amount;
    seat.totalBuyIn += r.amount;
    r.status = 'applied';
    r.appliedAt = now;
  }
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

export function resumeTable(state: TableState, actorId: string, now: string): TableState {
  requireHost(state, actorId);
  if (state.status === 'running' && state.pauseRequested) {
    // Resuming before the hand ends simply cancels the requested pause.
    const next = clone(state);
    next.pauseRequested = false;
    return next;
  }
  if (state.status !== 'paused') throw new EngineError('illegal', 'The game is not paused');
  const next = clone(state);
  next.status = 'running';
  next.pauseReason = null;
  // Fresh deadlines after a pause (e.g. a restart): overdue clocks are never applied on resume.
  if (next.hand) next.hand.turnClock = null;
  applyApprovedRebuys(next, now);
  return actForLeaverOnTurn(next, now);
}

/** Resume a disconnect pause once every participant is back. Restart and host pauses still need the host. */
export function resumeAfterReconnect(state: TableState, now: string): TableState {
  if (state.status !== 'paused' || state.pauseReason !== 'disconnect') return state;
  const next = clone(state);
  next.status = 'running';
  next.pauseReason = null;
  if (next.hand) next.hand.turnClock = null;
  return actForLeaverOnTurn(next, now);
}

/**
 * Players whose connection matters for play: those still contesting the current hand.
 * Between hands nobody blocks play; disconnected players are sat out at the next deal.
 */
export function participantIds(state: TableState): string[] {
  const hand = state.hand;
  if (!hand) return [];
  return hand.players
    .filter((p) => !p.folded && !tableSeat(state, p.seat).leaving)
    .map((p) => p.playerId);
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
export function requestEnd(state: TableState, actorId: string, now: string): TableState {
  requireHost(state, actorId);
  if (state.status === 'ended') throw new EngineError('illegal', 'The session has already ended');
  const next = clone(state);
  if (next.hand) {
    next.endRequested = true;
  } else {
    endSession(next, now);
  }
  return next;
}

/** Host pauses now if no hand is active, otherwise once the current hand ends. */
export function requestPause(state: TableState, actorId: string): TableState {
  requireHost(state, actorId);
  if (state.status !== 'running') throw new EngineError('illegal', 'The game is not running');
  if (state.pauseRequested) return state;
  const next = clone(state);
  if (next.hand) {
    next.pauseRequested = true;
  } else {
    next.status = 'paused';
    next.pauseReason = 'host';
  }
  return next;
}

function requireSeat(state: TableState, playerId: string): SeatState {
  if (state.status === 'ended') throw new EngineError('illegal', 'The session has ended');
  const seat = seatOf(state, playerId);
  if (!seat) throw new EngineError('forbidden', 'You are not seated at this table');
  return seat;
}

/** Stop being dealt in from the next hand. A hand in progress is played normally. */
export function sitOut(state: TableState, playerId: string): TableState {
  const seat = requireSeat(state, playerId);
  if (seat.sittingOut === 'player') return state;
  const next = clone(state);
  seatOf(next, playerId)!.sittingOut = 'player';
  return next;
}

/** Be dealt in again from the next hand (a player with no chips also needs a rebuy). */
export function returnToPlay(state: TableState, playerId: string): TableState {
  const seat = requireSeat(state, playerId);
  if (!seat.sittingOut) return state;
  const next = clone(state);
  seatOf(next, playerId)!.sittingOut = null;
  return next;
}

/**
 * Leave the table. Between hands (or when not dealt in) the seat is freed at once. During a
 * hand the player's committed chips stay in the pot: they are checked or folded on their
 * turns and leave when the hand ends. The host cannot leave; they end the session instead.
 */
export function leaveTable(state: TableState, playerId: string, now: string): TableState {
  const seat = requireSeat(state, playerId);
  if (seat.isHost) throw new EngineError('illegal', 'The host cannot leave; end the session instead');
  if (seat.leaving) return state;
  return departOrMarkLeaving(clone(state), playerId, now, false);
}

/**
 * Host removes a player, by the same rules as leaving: at once between hands (or when they
 * are not dealt in); otherwise their committed chips stay in the pot, they are checked or
 * folded on their turns, and they are removed when the hand ends. Their closing stack is kept.
 */
export function removePlayer(state: TableState, actorId: string, playerId: string, now: string): TableState {
  requireHost(state, actorId);
  if (state.status === 'ended') throw new EngineError('illegal', 'The session has ended');
  const seat = seatOf(state, playerId);
  if (!seat) throw new EngineError('invalid', 'That player is not at this table');
  if (seat.isHost) throw new EngineError('illegal', 'The host cannot remove themselves; end the session instead');
  if (seat.leaving && seat.removedByHost) return state;
  return departOrMarkLeaving(clone(state), playerId, now, true);
}

function departOrMarkLeaving(next: TableState, playerId: string, now: string, byHost: boolean): TableState {
  const seat = seatOf(next, playerId)!;
  if (byHost) seat.removedByHost = true;
  if (next.hand?.players.some((p) => p.playerId === playerId)) {
    seat.leaving = true;
    return actForLeaverOnTurn(next, now);
  }
  removeSeat(next, seat, now);
  return next;
}

/** Sit out players the server cannot reach, so a deal never waits on someone who is not there. */
export function sitOutDisconnected(state: TableState, connected: (playerId: string) => boolean): TableState {
  const away = state.seats.filter((s): s is SeatState => isEligible(s) && !connected(s.playerId));
  if (!away.length) return state;
  const next = clone(state);
  for (const s of away) next.seats[s.seat]!.sittingOut = 'disconnected';
  return next;
}

/** A player the server sat out for being disconnected is dealt in again once they reconnect. */
export function returnAfterReconnect(state: TableState, playerId: string): TableState {
  const seat = seatOf(state, playerId);
  if (!seat || seat.sittingOut !== 'disconnected' || state.status === 'ended') return state;
  const next = clone(state);
  seatOf(next, playerId)!.sittingOut = null;
  return next;
}

function openRebuy(state: TableState, playerId: string): RebuyEntry | undefined {
  return state.rebuys.find((r) => r.playerId === playerId && (r.status === 'requested' || r.status === 'approved'));
}

/** Ask for more chips. A new request replaces an unanswered one; chips arrive only after approval, between hands. */
export function requestRebuy(state: TableState, playerId: string, amount: number, now: string): TableState {
  const seat = requireSeat(state, playerId);
  if (!rebuysAllowed(state)) throw new EngineError('illegal', 'Rebuys are not allowed at this table');
  if (seat.leaving) throw new EngineError('illegal', 'You are leaving this table');
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new EngineError('invalid', 'Rebuy amount must be a positive whole number');
  const committed = state.hand?.players.find((p) => p.playerId === playerId)?.contribution ?? 0;
  if (seat.stack + committed + amount > MAX_STACK) throw new EngineError('invalid', 'That rebuy is too large');
  const open = openRebuy(state, playerId);
  if (open?.status === 'approved') throw new EngineError('illegal', 'Your approved rebuy is added after this hand');
  const next = clone(state);
  const existing = openRebuy(next, playerId);
  if (existing) {
    existing.amount = amount;
    existing.requestedAt = now;
  } else {
    next.rebuys.push({
      id: `r${next.rebuys.length + 1}`,
      playerId,
      name: seat.name,
      amount,
      status: 'requested',
      requestedAt: now,
    });
  }
  return next;
}

/** Withdraw an unanswered rebuy request. */
export function cancelRebuy(state: TableState, playerId: string, now: string): TableState {
  requireSeat(state, playerId);
  const open = openRebuy(state, playerId);
  if (!open) return state;
  if (open.status !== 'requested') throw new EngineError('illegal', 'The host already approved it; it is added after this hand');
  const next = clone(state);
  const entry = openRebuy(next, playerId)!;
  entry.status = 'cancelled';
  entry.decidedAt = now;
  return next;
}

/**
 * Host approves or declines a request. Each request can be decided once, so a repeated
 * approval cannot add chips twice. Approved chips are added at once between hands, otherwise
 * when the current hand ends: they never change a hand in progress.
 */
export function decideRebuy(state: TableState, actorId: string, requestId: string, approve: boolean, now: string): TableState {
  requireHost(state, actorId);
  if (state.status === 'ended') throw new EngineError('illegal', 'The session has ended');
  if (!rebuysAllowed(state)) throw new EngineError('illegal', 'Rebuys are not allowed at this table');
  const entry = state.rebuys.find((r) => r.id === requestId);
  if (!entry) throw new EngineError('invalid', 'No such rebuy request');
  if (entry.status !== 'requested') throw new EngineError('illegal', `That rebuy request was already ${entry.status}`);
  const next = clone(state);
  const r = next.rebuys.find((x) => x.id === requestId)!;
  r.status = approve ? 'approved' : 'declined';
  r.decidedAt = now;
  if (approve) {
    r.approvedBy = actorId;
    applyApprovedRebuys(next, now);
  }
  return next;
}
