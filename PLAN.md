# Private Texas Hold'em - Phased Implementation Plan

## Approach

Deliver four progressively more capable versions of the application. Phase 1 is a small but real end-to-end game, not a mockup. Each phase builds on the previous phase and has an explicit exit gate.

This is a proposed implementation sequence for `PRD.md`. Early phases are controlled previews; completing all four phases delivers the initial release described in the PRD. Budget, schedule, and hosting provider remain TBD.

### Phase Summary

| Phase | Status | Playable outcome | Main complexity introduced |
| --- | --- | --- | --- |
| 1. Basic heads-up game | **Complete** (approved 2026-12-14) | Two friends play complete hands and see saved results. | Server-authoritative play, private cards, core rules, SQLite. |
| 2. Full multiplayer table | **Complete** (approved 2026-12-14) | Three to nine friends play correctly with unequal stacks. | Multiway betting, side pots, short all-ins, nine-seat layout. |
| 3. Complete friends session | **Complete** (approved 2026-12-16) | Players join between hands, sit out, rebuy, and review the evening's results. | Seat lifecycle, host controls, accounting, history UI. |
| 4. Resilient hosted release | **In progress** (steps 1–4 implemented 2026-12-16) | Games tolerate unreliable connections, restarts, and duplicate actions. | Automated timeouts, failure recovery hardening, backups, operational readiness. |

### Foundations That Are Not Deferred

- The server controls cards, turns, legal actions, chip balances, and payouts.
- Clients receive only their authorized view; hidden cards never reach opponents.
- Shuffle with server-side cryptographic randomness.
- Save each accepted action and resulting state in SQLite before acknowledgment or broadcast.
- Use integer chips, per-table command serialization, state versions, persistent command deduplication, and atomic settlement from phase 1.
- Keep game rules separate from UI, transport, and persistence.
- Authenticate player seats and host permissions from the first networked version.
- Use HTTPS/WSS and persistent database storage for every hosted preview.
- Add focused automated checks as behavior is introduced, rather than deferring correctness to phase 4.

## Phase 1: Basic Heads-Up Game

**Status: Complete — approved 2026-12-14.** See [Phase 1 Completion Record](#phase-1-completion-record).

### Goal

Two people can open a link on separate devices, play complete no-limit Hold'em hands, and retain game state and results in SQLite.

### Implementation Steps

1. Scaffold React/TypeScript/Vite and a Node.js/TypeScript server with Socket.IO.
2. Define serializable cards, players, commands, private server state, and public/player views. Validate the evaluator and artwork candidates before adopting them.
3. Create a private two-seat table with display names, starting stacks, fixed blinds, a host identity, and persistent guest credentials.
4. Build the heads-up rules engine: blinds, deal/burn sequence, betting streets, fold/check/call/raise-to/all-in, showdown, and dealer alternation.
5. Handle unequal stacks, short blind postings, uncalled excess, tied hands, and chip conservation. These are possible even with only two players.
6. Connect a minimal responsive table showing private cards, board, pot, stacks, dealer, active player, and legal controls.
7. Add SQLite migrations and transactions for sessions, seats, complete hand snapshots, actions/command outcomes, and payouts.
8. Show a basic completed-hand summary and session totals. Persist the public action history even though a detailed history browser comes later.
9. Support refresh/reconnect to the same seat and restore unfinished games into a host-resumed pause after restart.
10. Deploy a controlled preview on one server with persistent storage; perform a basic backup/restore exercise.

### Intentional Limits

- Exactly two participating players; reject additional joins rather than exposing unfinished multiway rules.
- No rebuys, mid-session seat replacement, or sit-out controls.
- No turn timer or automatic disconnect folding. A disconnect pauses play until the player returns and the host resumes; the preview may remain paused indefinitely if someone does not return.
- Finish the current hand before a host-requested end. Stop dealing when fewer than two players have chips.
- Functional card rendering and layout take priority over animation.

### Exit Gate

- Two separate browser sessions complete hands through both showdown and uncontested wins.
- Heads-up action order, all-in runouts, unequal-stack refunds, short blinds, and tied payouts are covered by automated scenarios.
- Inspect player payloads to verify neither receives the opponent's unrevealed cards or deck.
- Refresh restores the same seat; a normal server restart restores the exact saved hand and balances into a pause.
- Repeating an accepted command does not repeat its bet or payout.
- Completed results survive restart and reconcile with initial chip allocations.
- The two-seat UI is usable at the PRD's phone and laptop viewport sizes.

### Phase 1 Completion Record

Approved 2026-12-14. Implementation and run instructions are in [README.md](./README.md).

Exit gate evidence:

- Automated: 33 Vitest scenarios (`npm test`) covering heads-up action order, minimum raises, all-in runouts, unequal-stack refunds, short small/big blinds, tied payouts, chip-conservation invariants over generated play, evaluator fixtures, payload privacy over live sockets, duplicate and stale commands, disconnect pause/resume, seat takeover, restart into a recovery pause, end-after-hand results, and backup/restore into a clean server.
- Browser: two independent sessions played showdown and uncontested hands at 360 x 640 and 1366 x 768 without horizontal scrolling; refresh restored the same seat and cards; a real server restart restored the exact hand, balances, and results into a host-resumed pause.
- Operations: online backup and restore scripts exercised against a live database; container image built and verified to persist data across restarts.

Decisions made during phase 1:

- Hand evaluation uses an application-owned evaluator behind a small interface instead of `poker-utils`.
- Cards are rendered with CSS and accessible labels; `letele/playing-cards` artwork is not bundled pending license review.
- Proposed button and reveal conventions were implemented as documented in README.md.
- Deal/flip card animations were added (beyond the functional-first limit) with a user-controlled on/off toggle.

Carried forward:

- Step 10's hosted preview awaits a hosting decision; the provider-neutral container and backup procedure are ready. HTTPS/WSS termination must be in place before the first hosted friend session.
- A disconnected player who never returns leaves the table paused indefinitely (accepted phase 1 limit; timed recovery is phase 4).

## Phase 2: Full Multiplayer Table and Poker Edge Cases

**Status: Complete — approved 2026-12-14.** See [Phase 2 Completion Record](#phase-2-completion-record).

Depends on: phase 1.

### Goal

Expand from heads-up play to a correct 2-9-player game, including the betting situations that arise with multiple unequal stacks.

### Implementation Steps

1. Generalize seating and turn selection to 2-9 players, skipping folded and all-in players.
2. Implement multiway blind positions and moving-button behavior, including the transition back to heads-up when only two funded players remain.
3. Track which players still owe action and their raise rights independently.
4. Implement full raises, short all-ins, cumulative short all-ins, and rules governing reopened betting.
5. Construct main and side pots from contributions; preserve folded contributions while excluding folded players from winning.
6. Handle different winners for different pots, tied side pots, uncalled excess, odd chips, and all-in board runouts.
7. Expand the responsive table to nine seats with readable chip counts, active-player indicators, and pot breakdowns.
8. Extend saved results to represent each pot and its awards.

### Intentional Limits

- Participants are seated before the session starts; mid-session arrivals, departures, and rebuys are introduced in phase 3.
- Retain phase 1's pause-on-disconnect policy until timed recovery is introduced in phase 4.
- Do not enable three or more players before side-pot and multiway betting behavior passes its exit checks.

### Exit Gate

- Three players with unequal stacks can produce a main pot and side pot with different winners.
- Cover multiple all-ins, folded contributors, a tied side pot, uncalled excess, and odd-chip allocation.
- Verify both permitted and prohibited re-raises after short all-ins.
- Generated legal action sequences preserve total chips, unique cards, nonnegative stacks, and eligible payouts.
- Complete a nine-player browser scenario without skipped turns, stuck betting rounds, or duplicate settlement.
- Nine-seat play remains usable on the specified phone and laptop viewports.

### Phase 2 Completion Record

Approved 2026-12-14. Rules and conventions are documented in [README.md](./README.md).

Exit gate evidence:

- Main and side pots with different winners (three unequal stacks), multiple all-ins with a folded contributor, a tied side pot, odd-chip allocation clockwise from the button, and multiway uncalled excess are covered by fixed scenarios in `tests/multiway.test.ts`.
- Re-raise rights: a short all-in does not reopen betting for players who already acted; players yet to act may raise; short all-ins that add up to a full raise do reopen betting.
- Generated play across every table size from 2 to 9 (60 sessions, 200+ hands, including 20+ side-pot hands and split pots) preserves total chips, unique cards, and nonnegative stacks, and pays only eligible, non-folded players with pot totals equal to contributions.
- Nine authenticated socket clients played 15 hands against the real server with exactly one legal actor at a time (always the seat the table reports), no private-card leaks to any of the eight opponents, conserved chips, and one saved settlement per hand.
- Browser: host plus eight scripted players completed four hands, including a nine-way all-in that produced a main pot and five side pots, two split. Every award was checked by hand, and the database held exactly one settlement per hand with final results summing to zero. With eight opponents, the player's own cards stay visible above the action bar at 360 x 640 and 1366 x 768 with no horizontal scrolling and 44 px touch targets.
- All 62 automated tests pass (`npm test`), including the unchanged phase 1 heads-up suite.

Changes beyond the plan's steps:

- Engine snapshot schema 2 (per-player raise rights) with an explicit upgrade from phase 1 snapshots; existing phase 1 tables (verified against a copy of the live database) load and keep their two seats.
- The per-player command rate limit is configurable for automated multi-client tests; the production default is unchanged.
- Sound effects (requested during review): synthesized deal, flip, chip, check, fold, all-in, win, turn-ding, join, pause/resume, error, and session-end sounds with an on/off toggle; after money enters the pot the turn passes only after the chip sound plus 0.5 s. A 5-second winner banner with loud applause and a quieter crowd "Yeah!" plays when a pot is awarded. The event-to-sound mapping and turn pacing are unit-tested.
- Showdown privacy option (requested during review): each player can turn off "Show my hand at showdown"; their losing hands are then mucked server-side, while any pot winner is always shown.
- Observer page (requested after approval; the PRD listed spectators as a non-goal, so this is a scope addition): `/observe/<table id>` shows a read-only oval table with all 9 seats ("Empty" when unoccupied), names, turn highlight, community cards, animations, sounds, and an auto-scrolling activity log (every action, street cards and winners per hand; earlier hands collapse when a new one starts); hole-card faces are never sent to observers.
- Bug fix (reported during review): after a disconnect pause, play now resumes automatically once every participant is back instead of waiting for the host, and busted players no longer pause or block the table. A pause after a server restart still requires the host to resume.
- Table numbers and cleanup (see [Plan-readable-table-names.md](./Plan-readable-table-names.md)): new tables use random six-digit numbers in their links (collision-retried, bounded, legacy links still accepted), and ended tables are purged with all their records 24 hours after ending, at startup and hourly.
- Admin authentication (see [authentication_feature.md](./authentication_feature.md), a milestone before phase 3): only the single admin configured through `ADMIN_USERNAME`/`ADMIN_PASSWORD` can create tables, using a 12-hour in-memory session; joining, observing, playing and host controls still need no login.
- Admin table management (see [admin_table_management_feature.md](./admin_table_management_feature.md)): an admin-only "Open tables" dashboard lists waiting, running and paused tables with live player/observer connection counts, copyable links and a view-as-observer action, and permanently deletes a table only when nobody is connected (rechecked server-side at deletion).

Conventions decided 2026-12-14: simple moving button with no dead button; the price to play is always the full big blind, with a short big blind all-in for what they have (the excess forms a side pot), except when fewer than two players can still bet.

## Phase 3: Session Management and Saved Results

**Status: Complete — approved 2026-12-16.** See [Phase 3 Completion Record](#phase-3-completion-record).

Depends on: phase 2.

### Goal

Support an evening of casual poker, not just a fixed group playing consecutive hands.

### Implementation Steps

1. Let new players join an available seat during a session and wait until the next hand to participate.
2. Add sit-out, return, and leave behavior that does not remove committed chips or alter an active hand illegally.
3. Update dealer/blind rotation across changing participating seats.
4. Add host controls for pause-after-hand, resume, and end-after-hand.
5. Add rebuy requests and host approvals, applying the chips only between hands.
6. Persist initial allocations, rebuys, departing players' closing balances, and session net results.
7. Build authorized hand-history and session-results screens using the records captured in earlier phases.
8. Clarify waiting, sitting-out, disconnected, zero-stack, and ended-session states in the UI.

### Intentional Limits

- Blinds remain fixed for the session.
- No host transfer, cross-device account recovery, public history, or CSV export.
- Seat changes and rebuys must not be shortcuts for changing an active hand.

### Exit Gate

- A mid-hand joiner receives no cards until the next hand.
- Leaving or sitting out preserves outstanding contributions and correctly changes future dealer/blind positions.
- Only the host can approve rebuys; retries and repeated approvals cannot add chips twice.
- A rebuy approved during a hand cannot change that hand's stack or betting eligibility.
- Ending a session after the current hand records final balances exactly once.
- Session net results sum to zero, accounting for all allocations, rebuys, and departures.
- History reveals only permitted showdown cards and remains accessible to authorized participants after restart.

### Phase 3 Completion Record

Approved 2026-12-16. Behavior is documented under "Session management (Phase 3)" in [README.md](./README.md).

Exit gate evidence:

- Mid-hand joiner: seated with no cards, no actions and no other player's cards in their view, then dealt in next hand (`tests/session.test.ts`, and over sockets in `tests/server.test.ts`).
- Leaving and sitting out: a player leaving mid-hand keeps their blind in the pot, is folded facing a bet and checked when free, and is removed with their closing stack when the hand ends; a seat sitting out plays the current hand, then the button and blinds skip it and return to it after "I'm back". Chips on the table plus departed balances always equal all buy-ins.
- Rebuys: a non-host approval is forbidden; a retried approval command returns its saved outcome; a second approval is rejected; the database holds exactly one rebuy row keyed by its request id.
- A rebuy approved mid-hand leaves that hand's stack and every legal action unchanged and is applied when the hand ends; a busted player's table waits, and an approved rebuy between hands lets dealing resume.
- Ending after the current hand writes one final result per player (including a departed player), summing to zero.
- After a restart, a departed player can still read the final results and hand history; their unrevealed hole cards are absent; the invite link alone is refused.
- Host pause after the hand: no hand is dealt until the host resumes.
- Database migration 2 rebuilds `players` (adds `left_at`, a seat is unique only among seated players) and adds a unique rebuy request id to `buy_ins`; a phase 2 database upgrades with rows and foreign keys intact.
- Browser (headless Edge, 390 px wide): a third player joined mid-hand ("Joins next hand", no cards); a rebuy request reached only the host, was approved, applied after the hand (1,400 buy-in); pause after the hand and resume worked; the departed player saw "(left)" in the results and opened the hand history; no horizontal scrolling.
- All 104 automated tests pass (`npm test`); the build is clean.

Conventions decided 2026-12-16 (recommended defaults):

- A mid-session joiner is dealt in from the next hand regardless of position (no waiting for the big blind).
- Sitting out takes effect from the next hand. Leaving mid-hand checks when free and folds otherwise on the player's turns, then removes them after the hand; the host cannot leave.
- Approved rebuys apply only between hands; open rebuys lapse when the session ends.
- Rebuys are a per-table choice made at creation (**Allow rebuys**, off by default, fixed for the session); with them off the rebuy controls are hidden and requests are refused.
- The host can remove another player (requested after implementation); removal follows the leaving rules (checked or folded on their turns, removed after the hand, closing stack kept), and the removed browser cannot take a new seat.
- With fewer than two players able to play, the table waits instead of ending; only the host ends a session.
- Disconnects pause only while the player is contesting a hand; between hands, disconnected players are sat out at the next deal and returned automatically on reconnect.
- Commands other than turn actions and start/resume are not rejected as stale; they are validated against the current state and deduplicated by command id.

## Phase 4: Resilience and Hosted Release

Depends on: phase 3.

### Goal

Replace preview limitations with predictable behavior during connection failures and establish confidence in the full hosted application.

### Implementation Steps

1. Replace pause-on-every-disconnect with persisted turn deadlines and bounded grace periods. Decided 2026-12-16: the clock runs only while the player to act is disconnected; defaults are 30 seconds per turn plus one 30-second disconnect extension per player per hand, both configurable when creating the table.
2. Automatically check when legal or otherwise fold on timeout; sit out players who remain disconnected for future hands.
3. Ensure reconnects neither reset deadlines nor create multiple active controllers for one seat.
4. Extend restart recovery to persisted timers: restore into a recovery pause and issue fresh deadlines only when the host resumes.
5. Exercise crashes before commit, after commit but before delivery, and during settlement; fix any replay or recovery gaps.
6. Exercise simultaneous player/timeout commands, stale clients, delayed messages, and repeated reconnections.
7. Establish consistent SQLite backups, a documented restore procedure, migrations, and safe handling of incompatible snapshots.
8. Add operational visibility for server availability, rejected actions, database failures, disk space, and backup outcomes without logging secrets.
9. Validate three simultaneous nine-player tables against the proposed latency target and verify table/credential isolation.
10. Finish accessibility and mixed-device usability fixes, then run a supervised friend-session pilot.


### Exit Gate

- Pass the PRD's complete verification and release gates.
- Restore every committed action across injected failures without duplicate chips, payouts, or rebuys.
- A player reconnects to the current authorized view within five seconds of successful connection on a stable network.
- Disconnected players time out correctly, and grace cannot be renewed indefinitely.
- A server restart does not immediately apply expired turn timers before host-controlled resume.
- Restore a backed-up database into a clean server instance and recover saved results and the backed-up game state.
- Meet the proposed 500 ms p95 action-delivery target at three nine-player tables under the PRD's network conditions, or explicitly revise the target before release.
- Complete a 50-hand session with 2-9 friends on mixed phone/laptop browsers, including rebuys and a controlled reconnect.

### Phase 4 Progress Record

Steps 1–4 (turn clock and recovery) implemented 2026-12-16; steps 5–10 not started. Behavior is documented under "Disconnects and the turn clock" in [README.md](./README.md).

Evidence so far (exit-gate items 4 and 5):

- The clock starts only when the player to act is disconnected, is persisted with the hand, and is never reset by reconnecting or dropping again in the same turn; any action ends that turn's clock (`tests/turnClock.test.ts`).
- At the deadline a still-disconnected player gets the table's extra time once per hand (none when it is 0), then is checked when free or folded and sat out; a connected player is never timed out; a second turn in the same hand gets no second grace.
- Over sockets, with time scaled down: a disconnect no longer pauses play; the disconnected player was checked after the turn time plus grace, sat out, and dealt back in on reconnect.
- Restart: a deadline that passed while the server was down was not applied (only the recovery pause was committed); the host's resume issued a fresh deadline.
- Browser (headless Edge, real time, 10-second turn): the countdown, seat badge and "extra time included" message appeared; the player was checked after 10 + 30 seconds, then after a fresh 10 seconds on the flop without a second grace, and shown as sitting out.
- All 115 automated tests pass; the build is clean.

Conventions decided 2026-12-16: connected players have no turn clock; disconnect pauses are removed (a legacy disconnect-paused table still resumes when everyone is back); the host can resume a restart pause without waiting for anyone to reconnect.

## Delivery Sequence and Scope Control

1. Complete each phase's exit gate before enabling the additional behaviors of the next phase.
2. Introduce schema migrations alongside each data-model change; preserve earlier saved results.
3. Keep automated checks from previous phases running as regression coverage.
4. Review proposed policies before their implementing phase: button/reveal behavior in phases 1-2, and timeout/grace behavior in phase 4.
5. Select hosting and budget before the first hosted preview; set delivery dates after the phase 1 implementation effort is understood.

No phase introduces real-money play, tournaments, AI opponents, chat, native apps, or horizontally scaled infrastructure. Any such feature requires a separate scope decision.
