// Serializable types shared by the client and server. Nothing in this file may
// describe private server state (deck order, opponents' hole cards).

/** Two-character card code: rank (2-9, T, J, Q, K, A) followed by suit (c, d, h, s). */
export type Card = string;

export type Street = 'preflop' | 'flop' | 'turn' | 'river';

export type TableStatus = 'waiting' | 'running' | 'paused' | 'ended';

export type PauseReason = 'disconnect' | 'restart';

export type PlayerActionType = 'fold' | 'check' | 'call' | 'raise' | 'allIn';

export interface PlayerAction {
  type: PlayerActionType;
  /** Raise-to total for the current street. Required only for `raise`. */
  amount?: number;
}

export type HostActionType = 'start' | 'resume' | 'endAfterHand';

export type CommandPayload =
  | { kind: 'player'; action: PlayerAction }
  | { kind: 'host'; action: HostActionType }
  /** Show your hole cards at showdown (true), or only when you win a pot (false). */
  | { kind: 'preference'; showCards: boolean };

export interface CommandRequest {
  commandId: string;
  expectedVersion: number;
  payload: CommandPayload;
}

export type CommandResult =
  | { ok: true; version: number; duplicate?: boolean }
  | {
      ok: false;
      error: string;
      code: 'stale' | 'illegal' | 'forbidden' | 'invalid' | 'unavailable';
      duplicate?: boolean;
    };

export interface TableSettings {
  startingStack: number;
  smallBlind: number;
  bigBlind: number;
}

export interface PublicActionRecord {
  handNumber: number;
  seat: number;
  name: string;
  street: Street;
  action: PlayerActionType | 'smallBlind' | 'bigBlind';
  /** Chips added to the pot by this action. */
  amount: number;
  /** Street bet total after this action. */
  streetBetAfter: number;
  allIn: boolean;
}

export interface PotAward {
  potIndex: number;
  amount: number;
  eligibleSeats: number[];
  winners: { seat: number; playerId: string; name: string; amount: number }[];
  /** Hand description when decided by showdown. */
  handDescription?: string;
}

export interface ShowdownReveal {
  seat: number;
  name: string;
  holeCards: Card[];
  handDescription: string;
}

export interface HandSummary {
  handNumber: number;
  buttonSeat: number;
  board: Card[];
  awards: PotAward[];
  refunds: { seat: number; name: string; amount: number }[];
  reveals: ShowdownReveal[];
  /** Players who reached showdown, lost, and chose not to show (absent in older saved hands). */
  mucked?: { seat: number; name: string }[];
  /** True when the hand ended because every opponent folded. */
  uncontested: boolean;
  actions: PublicActionRecord[];
  completedAt: string;
}

export interface LegalActions {
  canFold: boolean;
  canCheck: boolean;
  /** Chips needed to call; 0 when checking is possible. */
  callAmount: number;
  canCall: boolean;
  /** Inclusive raise-to bounds, or null when raising is not permitted. */
  raise: { min: number; max: number } | null;
  /** Street bet total after going all-in, or null when going all-in is not allowed. */
  allInTo: number | null;
}

export interface SeatView {
  seat: number;
  playerId: string;
  name: string;
  isHost: boolean;
  isYou: boolean;
  connected: boolean;
  stack: number;
  totalBuyIn: number;
  streetBet: number;
  folded: boolean;
  allIn: boolean;
  inHand: boolean;
  /** Own cards always; opponent cards only when revealed. */
  holeCards: Card[] | null;
  /** True when the seat holds cards that are hidden from this viewer. */
  hasHiddenCards: boolean;
}

export interface HandView {
  handNumber: number;
  street: Street;
  board: Card[];
  pot: number;
  /** Main pot then side pots, from chips collected on earlier streets. Current bets sit in front of seats. */
  pots: { amount: number; eligibleSeats: number[] }[];
  currentBet: number;
  /** Public actions so far this hand (blinds, bets, checks, folds); never includes cards. */
  actions: PublicActionRecord[];
  toActSeat: number | null;
  smallBlindSeat: number;
  bigBlindSeat: number;
}

export interface PlayerView {
  tableId: string;
  version: number;
  status: TableStatus;
  pauseReason: PauseReason | null;
  endRequested: boolean;
  settings: TableSettings;
  youSeat: number;
  youAreHost: boolean;
  /** Your showdown preference; other players' preferences are never sent. */
  youShowCards: boolean;
  buttonSeat: number | null;
  seats: (SeatView | null)[];
  hand: HandView | null;
  legalActions: LegalActions | null;
  lastHand: HandSummary | null;
  /** The viewer's own hole cards from the last completed hand. */
  lastHandOwnCards: Card[] | null;
  handsCompleted: number;
  notice: string | null;
}

export interface SessionResultRow {
  playerId: string;
  name: string;
  seat: number;
  initialAllocation: number;
  rebuys: number;
  closingStack: number;
  netResult: number;
}

export interface ResultsResponse {
  status: TableStatus;
  hands: HandSummary[];
  totals: SessionResultRow[];
  /** True when the totals are final session results rather than live balances. */
  final: boolean;
}

/** Whether this browser has an active admin session (never includes credentials or tokens). */
export interface AdminSession {
  authenticated: boolean;
  expiresAt?: string;
}

/** One open table on the admin dashboard: metadata only, never credentials, cards or engine state. */
export interface AdminTableSummary {
  inviteId: string;
  status: 'waiting' | 'running' | 'paused';
  createdAt: string;
  occupiedSeats: number;
  maxSeats: number;
  connectedPlayers: number;
  connectedObservers: number;
  playerPath: string;
  observerPath: string;
  /** Advisory only: the delete operation always rechecks. */
  canDelete: boolean;
}

export interface AdminTablesResponse {
  tables: AdminTableSummary[];
}

export interface TableInfoResponse {
  status: TableStatus;
  settings: TableSettings;
  seatsTaken: number;
  maxSeats: number;
  joinable: boolean;
  seated: boolean;
  message: string | null;
}

export const MAX_SEATS = 9;
export const MAX_NAME_LENGTH = 20;
