// Serializable types shared by the client and server. Nothing in this file may
// describe private server state (deck order, opponents' hole cards).

/** Two-character card code: rank (2-9, T, J, Q, K, A) followed by suit (c, d, h, s). */
export type Card = string;

export type Street = 'preflop' | 'flop' | 'turn' | 'river';

export type TableStatus = 'waiting' | 'running' | 'paused' | 'ended';

export type PauseReason = 'disconnect' | 'restart' | 'host';

export type PlayerActionType = 'fold' | 'check' | 'call' | 'raise' | 'allIn';

export interface PlayerAction {
  type: PlayerActionType;
  /** Raise-to total for the current street. Required only for `raise`. */
  amount?: number;
}

export type HostActionType = 'start' | 'resume' | 'endAfterHand' | 'pauseAfterHand';

/** Seat lifecycle: sit out from the next hand, come back, or leave the table for good. */
export type SeatActionType = 'sitOut' | 'return' | 'leave';

export type CommandPayload =
  | { kind: 'player'; action: PlayerAction }
  | { kind: 'host'; action: HostActionType }
  /** Show your hole cards at showdown (true), or only when you win a pot (false). */
  | { kind: 'preference'; showCards: boolean }
  | { kind: 'seat'; action: SeatActionType }
  /** Ask the host for more chips; `amount: null` withdraws an unanswered request. */
  | { kind: 'rebuy'; amount: number | null }
  /** Host only: approve or decline a rebuy request. */
  | { kind: 'rebuyDecision'; requestId: string; approve: boolean }
  /** Host only: remove another player from the table (after the current hand if they are in it). */
  | { kind: 'removePlayer'; playerId: string };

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
  /** Players may request rebuys for the host to approve. Chosen at creation; absent or false = no rebuys. */
  allowRebuys?: boolean;
  /** Seconds a disconnected player has to act before being checked or folded (default 30). */
  turnSeconds?: number;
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
  /** Not dealt in until they return; `disconnected` means the server sat them out and returns them on reconnect. */
  sittingOut: 'player' | 'disconnected' | null;
  /** Leaving after the current hand (their turns are checked or folded automatically). */
  leaving: boolean;
  /** The host is removing this player (as opposed to them choosing to leave). */
  removedByHost: boolean;
  /** Seated during a hand they were not dealt into; plays from the next hand. */
  joinsNextHand: boolean;
  /** Chips of an unanswered or approved-but-not-yet-applied rebuy. */
  rebuyPending: { amount: number; approved: boolean } | null;
}

/** A rebuy request awaiting the host's decision. */
export interface RebuyRequestView {
  id: string;
  playerId: string;
  name: string;
  amount: number;
  requestedAt: string;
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
  /** When the disconnected player to act will be checked or folded; null while they are connected. */
  turnDeadline: string | null;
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
  /** The host asked to pause once the current hand ends. */
  pauseRequested: boolean;
  /** Running, but fewer than two players can be dealt in (sitting in with chips). */
  waitingForPlayers: boolean;
  /** For the host: every unanswered rebuy request. For others: only their own. Empty for observers. */
  rebuyRequests: RebuyRequestView[];
}

export interface SessionResultRow {
  playerId: string;
  name: string;
  seat: number;
  initialAllocation: number;
  rebuys: number;
  closingStack: number;
  netResult: number;
  /** The player left before the session ended; closingStack is what they left with. */
  left: boolean;
  /** The host removed the player (implies `left`). */
  removed: boolean;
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

/** Public table discovery exposes join links, but no player or admin credentials. */
export type OpenTableSummary = Pick<
  AdminTableSummary,
  'createdAt' | 'occupiedSeats' | 'maxSeats' | 'connectedPlayers' | 'playerPath' | 'observerPath'
>;

export interface OpenTablesResponse {
  tables: OpenTableSummary[];
}

export interface TableInfoResponse {
  status: TableStatus;
  settings: TableSettings;
  seatsTaken: number;
  maxSeats: number;
  joinable: boolean;
  seated: boolean;
  /** This browser's seat left the table; its holder may still view results and history. */
  left: boolean;
  /** That seat was removed by the host. */
  removed: boolean;
  message: string | null;
}

export const MAX_SEATS = 9;
export const MAX_NAME_LENGTH = 20;
