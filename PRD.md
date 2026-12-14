# Private Texas Hold'em - Product Requirements Document

Status: Draft for review

## 1. Executive Summary

### Problem Statement

Friends need a private way to play Texas Hold'em from separate phones or laptops, with each player seeing only their own hole cards and the shared table. Interrupted connections or server restarts must not erase the game or its results.

### Proposed Solution

Build a responsive browser application for private, play-money, no-limit Texas Hold'em. A single hosted server controls the game, delivers player-specific views, and uses SQLite to persist recoverable game state, hand history, and session results.

The initial release supports 2-9 players per table, fixed blinds, and host-approved rebuys between hands. Players join through an invite link and display name, without creating accounts.

### Confirmed Constraints

- Play money only, for friends; no financial value, payments, or wagering.
- One hosted server, reachable over the internet.
- Phone and laptop browser clients; no native application installation.
- SQLite for game state and saved results.
- Fixed blinds and host-approved rebuys between hands.
- Budget and deadline: TBD.
- Technical stack below is the recommended design, not an already validated implementation.

### Success Criteria

1. A host and up to eight friends can join a private table and complete a 50-hand session using a mix of phone and laptop browsers.
2. No client receives another player's unrevealed hole cards or the remaining deck, including through reconnect responses, errors, or hand-history endpoints.
3. Refreshing or briefly disconnecting preserves the player's seat and committed chip balance; the current authorized view is restored within five seconds of a successful reconnect on a stable connection.
4. Restarting the server preserves every committed action, chip balance, unfinished hand, and completed result, without duplicate bets or payouts.
5. Proposed performance target: at three simultaneous nine-player tables, 95% of accepted actions reach connected clients within 500 ms in a controlled test with client/server network RTT at or below 100 ms.

The concurrency and latency targets are planning targets subject to hosting selection, not commitments to a specific infrastructure budget.

## 2. User Experience & Functionality

### User Personas

| Persona | Needs |
| --- | --- |
| Host | Create a private table, configure chips and blinds, invite friends, approve rebuys, and manage the session. |
| Player | Join without an account, see private cards, understand whose turn it is, and make legal bets on a phone or laptop. |
| Returning player | Recover a seat after refresh or connection loss without losing chips or exposing private information. |

### Primary User Flow

1. The host creates a table with a display name, starting stack, small blind, and big blind.
2. The application creates a private invite link and a host session.
3. Friends open the link, choose display names, and claim available seats.
4. The host starts play when at least two funded players are ready.
5. Players act in turn through preflop, flop, turn, river, and showdown.
6. The server settles pots, records the hand, and advances the dealer.
7. Between hands, the host can approve rebuys, pause, or end the session.
8. Players view saved session results; reconnecting players recover their existing seats.

### User Stories and Acceptance Criteria

#### US-1: Create and join a private table

As a host, I want to share a private table link so that my friends can join without registering.

- Table creation accepts positive integer chip values, starting stacks, and blinds, with small blind less than big blind.
- The table supports at most nine occupied seats and requires at least two funded, participating players to start a hand.
- Invite identifiers are unguessable; no public table listing is provided.
- Display names are bounded in length, rendered as text, and distinguishable within the table.
- Each seat receives a private reconnect credential distinct from its display name and invite link.
- A player joining during a hand waits until the next hand to participate.
- Full, ended, and invalid tables return clear messages without exposing private state.

#### US-2: See the table and private cards

As a player, I want a clear table view so that I can follow the game while keeping my cards private.

- Display seats, names, chip balances, current bets, community cards, pot totals, dealer/blind indicators, and the active player.
- Display the player's own hole cards; opponents appear with card backs until a permitted reveal.
- Clearly distinguish folded, all-in, disconnected, waiting, and sitting-out players.
- Identify connection loss and disable actions until an authoritative state has been restored.
- Core gameplay works at viewport sizes of 360 x 640 and 1366 x 768 without horizontal page scrolling.
- Betting controls have accessible labels, keyboard support, and touch targets of at least 44 x 44 CSS pixels.
- Card suits and action states are not communicated by color alone.

#### US-3: Play a correct no-limit Hold'em hand

As a player, I want legal betting and correct settlement so that the game is fair and understandable.

- Support fold, check, call, raise-to, and all-in where legal.
- Display the call amount and legal raise range; label raises as the total bet for that street.
- The server rejects out-of-turn, unaffordable, malformed, stale, and otherwise illegal actions.
- Use one 52-card deck, with no repeated cards, two hole cards per participating player, and standard burn/deal sequencing.
- Implement preflop, flop, turn, river, and showdown, including early completion when only one player remains.
- Correctly implement minimum raises and whether short all-ins, including cumulative short all-ins, reopen betting.
- Correctly handle short blind postings, all-in players, heads-up blind/action order, and dealer advancement as seats leave or sit out.
- Use a documented moving-button convention across participating seats; in heads-up play, the button posts the small blind, acts first preflop, and last postflop.
- Return uncalled excess bets; build main and side pots from contributions, including folded players' chips, with only eligible non-folded players able to win.
- Compare the best five-card hand from seven available cards, including board-playing ties and ace-low straights.
- Split tied pots using integer chips; allocate odd chips clockwise from the button among eligible tied winners.
- At showdown, reveal all non-folded hands. When further betting is impossible with multiple players remaining, reveal their hands and run out the board.
- Do not automatically reveal folded hands or a winner's hole cards when all opponents fold.
- Record payouts atomically and ensure each hand settles only once.

#### US-4: Recover from disconnections and restarts

As a player, I want to reclaim my seat so that a refresh or temporary outage does not end my game.

- A valid reconnect credential restores the same player identity and seat, not a new entry.
- A display name, invite link, or socket identifier alone cannot reclaim an occupied seat.
- If a seat reconnects from another connection, revoke the previous connection's ability to act for that seat.
- Proposed timing policy: a 30-second turn deadline with one additional 30-second disconnect grace period per player per hand.
- Reconnecting does not reset an existing deadline or repeatedly grant grace periods.
- On timeout, check if legal; otherwise fold. Mark a still-disconnected player as sitting out for future hands.
- Persist deadlines and grace usage alongside the hand state.
- After a server restart, restore unfinished tables into a recovery pause rather than immediately applying overdue timeouts.
- The host explicitly resumes a recovered table; issue fresh turn deadlines on resume without replaying completed actions.
- Provide a clear recovery limitation: losing the browser credential does not allow automatic seat recovery by display name.
- Manual credential recovery or cross-device seat transfer is outside the initial release.

The exact timeout values are proposed defaults for review.

#### US-5: Manage a friendly session

As a host, I want session controls so that I can manage a casual game without changing a hand in progress.

- The host can start play, request a pause after the current hand, resume, and end after the current hand.
- A player may request a rebuy; only the host can approve it, and it applies between hands.
- Rebuys use positive integer amounts and are recorded as additions to that player's total buy-in.
- Starting stacks and blinds are set before the first hand; changing blinds during a session is outside the initial release.
- A player with no chips must receive an approved rebuy before participating again.
- Leaving or sitting out does not remove committed bets or rewrite an active hand; terminal actions still follow the game rules.
- A host disconnect does not terminate the server or erase the table; host privileges return with the host credential.
- Host reassignment and forced administration of another player's cards are outside the initial release.

#### US-6: View saved results

As a player, I want saved hand and session results so that I can review how the game ended.

- Save completed hands with their public action history, community cards, showdown reveals, pot awards, and winners.
- Save each player's initial allocation, approved rebuys, closing stack, and final net result.
- Calculate net result as closing stack minus initial allocation and rebuys; preserve departing players' closing balances.
- Session totals reconcile: total net results equal zero, with no rake or chip creation beyond recorded allocations/rebuys.
- Results remain available after a server restart to authorized session participants.
- Public history omits unrevealed private cards and remaining deck information.
- An invite link alone does not grant access to private player history or credentials.

### Non-Goals

- Real-money wagering, payments, deposits, withdrawals, prizes with monetary value, or rake.
- Public matchmaking, ranked play, tournaments, escalating blinds, or tournament elimination rules.
- Native mobile applications, AI opponents, coaching, or equity/range displays.
- Chat, voice/video, spectators, and user-uploaded avatars.
- Multiple poker variants, straddles, antes, run-it-twice, and custom house-rule editors.
- Cross-device identity recovery, full user accounts, and a global friends system.
- Multi-region deployment, horizontal server scaling, Redis, and microservices.
- Preventing friends from colluding through communication outside the application.

## 3. AI System Requirements (If Applicable)

Not applicable. The application does not require generative AI, model APIs, autonomous agents, or AI-based decisions. Hand evaluation and game rules must be deterministic.

## 4. Technical Specifications

### Architecture Overview

| Component | Recommended technology | Responsibility |
| --- | --- | --- |
| Browser client | React, TypeScript, Vite | Lobby, responsive table, betting controls, reconnect feedback, results. |
| Presentation | HTML/CSS; Tailwind optional | Table layout and accessible controls without a game engine. |
| Application server | Node.js, TypeScript | Authoritative sessions, game commands, timers, privacy filtering. |
| Live transport | Socket.IO | Authenticated table connections, commands, acknowledgments, updates. |
| Game engine | Separate TypeScript module | Deterministic state transitions, legal actions, pot construction, settlement. |
| Hand evaluation | poker-utils, pending validation | Rank Hold'em hands; not betting rules or table management. |
| Card artwork | letele/playing-cards SVG assets, pending license/package review | Card faces and backs. |
| Persistence | SQLite with better-sqlite3 | Transactional game snapshots, actions, sessions, and results. |
| Deployment | One server/container with persistent local storage | HTTPS, secure WebSockets, database durability, backups. |

The game engine must not depend on React, Socket.IO, or database APIs. Inject the server-generated deck and explicit time inputs so transitions can be reproduced in tests.

#### Authoritative Action Flow

1. Authenticate the connection and resolve the player's authorized seat.
2. Accept a command with a unique command ID and expected game-state version.
3. Serialize processing per table, including player actions, timeouts, and host commands.
4. Validate the command against the current committed state and produce the next state.
5. In one SQLite transaction, persist the state, action record, command outcome, and any settlement/results.
6. Only after commit, acknowledge success and distribute separately filtered player views.
7. If persistence fails, do not announce success or expose an uncommitted state.

Command IDs must be scoped to their authenticated actor/table and persisted for deduplication. Retries of an already committed command return its prior outcome without applying it again. Reconnects fetch the latest authorized snapshot, covering crashes after commit but before delivery.

Every client view includes a monotonic state version. Clients ignore older updates and request resynchronization when necessary.

### Integration Points

#### HTTP and Live Interfaces

- HTTP endpoints for table creation, invite validation/joining, and authorized results retrieval.
- Socket.IO commands for player actions, host controls, rebuy requests, and reconnection.
- Validate inputs on the server; never accept client-provided balances, deck contents, winners, or arbitrary seat ownership.
- Share serializable command/view types between client and server without bundling private server state into client payloads.
- No external identity provider or paid API is required for MVP.

#### SQLite Data Model

| Logical record | Required content |
| --- | --- |
| Tables/sessions | Invite identifier, settings, lifecycle state, host identity, timestamps, state version. |
| Players/seats | Internal identity, display name, seat, stack, participation status, credential verifier. |
| Recoverable hand snapshot | Engine schema version, deck order/cursor, burns, hole cards, board, dealer/blinds, bets, contributions, pending actors, raise rights, deadlines, grace usage. |
| Actions/command outcomes | Actor, command ID, hand, action amount, resulting version, timestamp, committed outcome. |
| Hand results | Pot eligibility, winners, awards, public showdown information, completion timestamp. |
| Buy-ins/rebuys | Player, amount, approval, timestamp, session. |
| Session results | Player allocations/rebuys, closing stack, net result, session completion state. |

- Use structured relational records for results and accounting; a versioned JSON snapshot is acceptable for the recoverable game state.
- Persist enough betting context to restore the exact legal next actions, not just cards and balances.
- Apply schema migrations explicitly; incompatible snapshots must fail safely rather than silently start a replacement hand.
- Use foreign keys, integer chips, unique command constraints, and unique settlement identifiers.
- Enable WAL on a supported local filesystem; select durable synchronization settings and document their guarantees.
- Use one application writer initially, short transactions, and bounded busy handling.
- Store the database on a persistent volume, not a disposable container filesystem or shared network filesystem.
- Use SQLite-aware consistent backups; do not copy only the main database file while ignoring active WAL data.
- Retain saved results until deliberate operator deletion for MVP; document backup retention before deployment.
- After a hand completes, retain only the private data needed by the defined history policy; erase its unrevealed deck/hole-card snapshot from active records.

#### Library Decisions and Alternatives

| Candidate | Decision |
| --- | --- |
| boardgame.io | Not selected for the baseline. Its player views, phases, and multiplayer features are relevant, but poker rules and SQLite adapter integration remain application work. |
| Colyseus | Not selected for the baseline. A viable replacement for Socket.IO if room/state synchronization needs grow; do not add a second multiplayer framework without replacing overlapping responsibilities. |
| TypeDeck | Not selected initially. Card/deck and scoring abstractions overlap with simple card types and a dedicated evaluator. |
| poker-utils | Evaluate for server-side showdown ranking behind a small application-owned adapter. Verify ties, best-five selection, card encoding, and supported runtime before adoption. |
| letele/playing-cards | Preferred artwork candidate; verify the exact assets' CC0 license and retain required license documentation. |
| CardMeister / react-ts-svg-playing-cards | Alternative rendering options only; choose one card asset/component approach. |
| Example card-game repositories | Architectural references, not an assumed implementation of Hold'em betting rules. |

Dependency documentation has been reviewed at a capability level, not validated through installation or execution. Check maintenance, dependency compatibility, licenses, and evaluator correctness before locking versions.

Reference documentation:

- boardgame.io private views: https://boardgame.io/documentation/secret-state.html
- boardgame.io persistence: https://boardgame.io/documentation/storage.html
- Colyseus per-client visibility: https://docs.colyseus.io/state/view
- TypeDeck: https://github.com/mitch-b/typedeck
- poker-utils: https://github.com/conradbkay/poker-utils
- Card artwork: https://github.com/letele/playing-cards

### Security & Privacy

- Generate deck permutations server-side using a cryptographically secure random source and an unbiased shuffle.
- Keep the full deck and all hole cards exclusively on the server except for authorized per-player/reveal projections.
- Apply the same privacy rules to snapshots, broadcasts, action acknowledgments, errors, logs, and results.
- Do not rely on card backs, hidden DOM elements, or client-side filtering to protect secrets.
- Authenticate seat ownership and host permissions on every command.
- Use high-entropy reconnect credentials; store only verifiers server-side and avoid credentials in URLs or logs.
- Prefer same-origin Secure, HttpOnly, SameSite cookies for browser sessions, with origin checks and appropriate CSRF protection.
- Serve HTTPS/WSS, restrict accepted origins, rate-limit join/action attempts, and bound request sizes.
- Keep SQLite files, backups, and secrets outside publicly served paths and restrict operating-system access.
- Do not log raw credentials, private cards, or full recoverable snapshots.
- Clearly label all balances as play money with no monetary value.

### Verification and Release Gates

- Unit-test legal transitions, minimum raises, short all-ins, side pots, uncalled bets, heads-up play, ties, odd chips, and incomplete blind postings.
- Verify evaluator outputs against known Hold'em fixtures, including board-playing ties and ace-low straights.
- Exercise invariants across generated legal action sequences: unique cards, nonnegative stacks, chip conservation, eligible pot awards, and no duplicate settlement.
- Integration-test SQLite atomicity, duplicate commands, stale versions, and simultaneous action/timeout races.
- Inject failures before commit, after commit but before broadcast, during settlement, and during recovery.
- Verify that reconnect and history payloads never expose other players' unrevealed cards or deck contents.
- Run browser scenarios with independent authenticated clients for joining, betting, refresh/reconnect, rebuy approval, and saved results.
- Validate the specified mobile/desktop layouts, keyboard operation, and proposed concurrency/latency target.
- Complete a backup-and-restore exercise before the first hosted friend session.

## 5. Risks & Roadmap

### Phased Rollout

The initial release is delivered through four implementation phases. See `PLAN.md` for implementation steps, explicit preview limitations, dependencies, and exit gates. Phases 1-3 are controlled previews; the complete initial-release requirements above apply at the end of phase 4.

| Phase | Scope | Completion milestone |
| --- | --- | --- |
| 1. Basic heads-up game | Two-player poker, private cards, authenticated seats, SQLite state/results, basic reconnect and paused restart recovery. | Two friends complete hands and recover persisted state without incorrect payouts or private-card disclosure. |
| 2. Full multiplayer table | 2-9 players, multiway betting, side pots, short all-ins, split pots, and nine-seat layout. | Unequal-stack multiway hands settle correctly, including complex all-in situations. |
| 3. Complete friends session | Mid-session joining, sitting out/leaving, host controls, rebuys, and history/results screens. | A changing group can manage an evening's game with correct accounting and private history. |
| 4. Resilient hosted release | Turn/grace deadlines, automatic timeout actions, failure-injection coverage, backups, operational visibility, and load/accessibility validation. | All PRD release gates and a mixed-device friend-session pilot pass. |

Privacy, authoritative rules, transactional persistence, command deduplication, and correct settlement are phase 1 foundations, not phase 4 additions.

After the initial release, consider optional history export, host transfer, accounts, or additional table features only through separate scope decisions. Tournaments, other variants, spectators, and horizontal scaling are not part of this plan. Real-money play remains excluded.

No delivery dates are committed; budget, hosting provider, and schedule remain TBD.

### Technical Risks

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Incorrect betting or settlement | Chip discrepancies and unfair outcomes. | Isolated rules engine, rule fixtures, conservation invariants, atomic settlement. |
| Private-state disclosure | Players can see opponents' cards. | Explicit projections and payload inspection across every delivery path. |
| Duplicate or concurrent commands | Repeated bets/payouts or invalid turn progression. | Per-table serialization, state versions, persistent deduplication, database constraints. |
| Server interruption | Lost actions or unrecoverable hands. | Commit-before-broadcast, complete snapshots, recovery pause, failure-injection testing. |
| Host or credential loss | Session cannot be managed or a seat cannot be reclaimed. | Explain MVP limitations; preserve data without granting ownership by name. |
| SQLite or disk failure | Unavailable games or lost history. | Durable local volume, consistent backups, restore exercise, disk/backup monitoring. |
| Blocking database work | Delayed action processing. | Short transactions, bounded result queries, measured event-loop latency. |
| Third-party package mismatch | Build failures or incorrect hand ranking. | Validate candidates, pin dependencies, isolate evaluators behind adapters. |
| Small-screen crowding | Hard-to-use betting controls at full tables. | Mobile-first layout and explicit nine-seat viewport checks. |

### Review Decisions

Confirmed: private play-money game, internet hosting, 2-9 players, fixed blinds, host-approved rebuys, and SQLite persistence.

Proposed defaults requiring review before implementation: timeout/grace durations, moving-button convention, showdown reveal policy, recovery-pause behavior, performance target, and result retention.

Still TBD: hosting provider, operating budget, delivery schedule, and final dependency versions.
