# Private Texas Hold'em

Private, play-money, no-limit Texas Hold'em for friends, played from phone and laptop browsers.
See [PRD.md](./PRD.md) for requirements and [PLAN.md](./PLAN.md) for the phased plan.

**Current scope: Phase 3 — complete friends session (complete, approved 2026-12-16).** Players join
mid-session, sit out and return, leave with their balance recorded, and rebuy with host approval; the host can pause
after a hand; hand history and session results stay available to the table's players. Phases 1 (heads-up) and 2
(2–9 player multiway play with side pots) were approved 2026-12-14. Phase 4 is in progress: disconnected players now have a turn clock instead of pausing the table.

## Screenshots

| Your turn (desktop) | Showdown and winner banner |
| --- | --- |
| ![Desktop player view on the flop facing a bet: an oval table with every player's box the same size, the player's own seat at the bottom centre with their hole cards and a gold "To act" highlight, each seat's last action and bet, a stack of gold coins before the pot, and the Call / Raise / All-in / Fold buttons](./docs/images/player-turn.png) | ![Showdown on the oval table: every revealed hand with its name, and a "Cara wins! +180 · Pair of Aces" banner over the board](./docs/images/winner.png) |

| Observer page | Waiting room (host) | Phone |
| --- | --- | --- |
| ![Observer page: oval table with all 9 seats (three Empty), face-down cards, folded players dimmed, the turn highlighted in gold, and the Table activity log listing each action and street](./docs/images/observer.png) | ![Host view before the game starts: seated players around the oval, a green Start game button, seat and rebuy controls, the Table activity log, session totals, the invite and observer links, and the End session / Manage players host buttons](./docs/images/lobby.png) | ![Phone layout on the flop: opponents in a grid above the board and pot, the player's own seat and cards below, and the Call / Raise / All-in / Fold buttons](./docs/images/player-phone.png) |

Screenshots use play money and bot players; observers never see hole cards.

## Quick start

Requires Node.js 22+.

```sh
npm install
cp .env.example .env   # then set your own ADMIN_USERNAME / ADMIN_PASSWORD (required; .env is git-ignored)
npm run dev        # API server on :3001 (auto-reload) + Vite client on http://localhost:5173
npm test           # engine scenarios + server/socket/SQLite integration tests
npm run build      # typecheck + production client build (dist/client)
NODE_ENV=production npm start   # serves API, sockets and the built client on $PORT
```

Open the app, log in as the admin, create a table, and share the invite link. Players and observers
never log in. The signed-out home page also lists open tables, with links to join or observe.
Anyone who can reach the app can discover and use those links. Testing several players on one machine needs
separate cookie jars (e.g. one normal and one private window, or `localhost` vs `127.0.0.1`).

## Admin login

Only the single admin configured on the server can **create tables**:
players join and play through invite links or the public table list, observers watch through observer links, and the host
controls a table through the host seat they got when creating it. None of those need an admin login.

- **Configuration:** set `ADMIN_USERNAME` and `ADMIN_PASSWORD` in the server environment. The server
  refuses to start if either is missing or empty; there are no defaults. Changing them requires a
  restart. For local development the server also reads a git-ignored `.env` file (see
  `.env.example`); real environment variables take precedence. Never commit real values.
- **Login:** the home page shows a login form when signed out and the create-table form plus a
  **Log out** button when signed in. Wrong credentials get a generic "Invalid username or password";
  each address may try 10 times per 15 minutes.
- **Sessions:** the admin cookie (`th_admin`, `HttpOnly`, `SameSite=Strict`, `Secure` over HTTPS) lasts
  exactly 12 hours from login, then the home page asks you to log in again. Sessions are kept in
  server memory only, so a server restart or redeploy logs the admin out. Only token hashes are stored.
- **Separate from seats:** logging out or expiring never clears seat cookies, disconnects anyone, or
  removes host controls. Logging in grants no access to other seats, private cards, host controls,
  or results.

## Admin dashboard: open tables

Below the create-table form, the signed-in admin sees **Open tables**: every waiting, running and
paused table saved on the server (including ones restored after a restart; ended tables are not
shown). The full admin dashboard and deletion need an admin session (`401` otherwise). The signed-out
home page separately lists open tables newest first, including occupied seats, connected players and
player/observer links. It refreshes every 10 seconds while visible.

- Each table shows its number (or legacy invite id), status, creation time, occupied seats, and how
  many players and observers are **connected right now**, plus its invite and observer links with
  Copy buttons. Newest tables come first.
- The list loads on entry, on **Refresh**, and every 10 seconds while the page is visible, showing
  the last update time. If a refresh fails, the counts may be stale, so deleting is disabled until a
  refresh succeeds.
- Clicking a table number or **View table** opens the normal anonymous observer page, never the
  player page, even if this browser also holds that table's host seat. A **Back to admin dashboard**
  link returns you.
- **Delete** permanently removes a table and everything about it (players, an unfinished game, hand
  history, saved results); its links stop working and its number may later be reused. It's allowed
  only when **nobody is connected**: no player (including the host or busted players) and no observer.
  Your own observer page counts too, including one left open in another tab, so leave it before
  deleting. Occupied seats with nobody connected don't block deletion. The server rechecks at the
  moment of deletion, so someone connecting after the list loaded makes it fail with a refreshed list.

> [!NOTE]
> "Connected" means a live table connection, not a seated player. A player whose network drops
> can keep counting as connected for about a minute, until the connection times out, and blocks
> deletion until then. After a server restart, counts start at zero even for tables that still have
> seated players or an unfinished hand, so zero connections doesn't mean a table is unused.
> This assumes a single app instance, as deployed.

## Layout

| Path | Responsibility |
| --- | --- |
| `src/shared/types.ts` | Serializable commands and player views shared by client and server. No private state. |
| `src/engine/` | Pure rules engine: cards/shuffle, hand evaluator, 2–9 player hand state machine (blinds, raise rights, side pots), settlement, player-view projection. No I/O; deck and time are injected. |
| `src/server/tableService.ts` | Authoritative command pipeline: validate → dedupe → transition → one SQLite transaction → broadcast filtered views. |
| `src/server/app.ts` | Express HTTP API, Socket.IO, cookie auth, origin checks, rate limits, security headers. |
| `src/server/db.ts` | SQLite connection settings and explicit, append-only migrations. |
| `src/server/backup.ts` | Online backup, verification and restore. |
| `src/client/` | React UI (table, betting controls, host controls, hand summary, session results). |
| `tests/` | Vitest suites: `engine` (heads-up rules), `multiway` (2–9 players, side pots, raise rights, generated play), `server` (HTTP/sockets/SQLite, including a nine-client game and a full friends session), `session` (joining, sitting out, leaving, rebuys, host pause), `soundCues` (which sounds each game event triggers). |

## Configuration

| Variable | Default | Notes |
| --- | --- | --- |
| `ADMIN_USERNAME` | — (**required**) | The admin who may create tables. Startup fails if missing or empty. |
| `ADMIN_PASSWORD` | — (**required**) | Keep it secret: never commit it or bake it into an image. |
| `PORT` | `3001` | HTTP/WebSocket port. |
| `DATABASE_PATH` | `data/holdem.sqlite` | Must be on a persistent **local** volume (not a network filesystem). |
| `NODE_ENV` | — | `production` serves `dist/client`, enables CSP and secure cookies. |
| `COOKIE_SECURE` | `true` in production | Set `false` only for plain-HTTP local testing. |
| `ALLOWED_ORIGINS` | `http://localhost:5173` in dev | Extra origins besides same-origin. |
| `TRUST_PROXY` | `false` | Set `true` behind a TLS-terminating reverse proxy so rate limits see client IPs. |
| `NEXT_HAND_DELAY_MS` | `5000` | Pause after a hand so players can read the result. |

## Session management (Phase 3)

Everything here is enforced by the server; the buttons only send requests.

- **Joining mid-session:** the invite link works for any open seat until the session ends. Someone who sits down
  during a hand is marked **Joins next hand**, gets no cards and no actions in that hand, and is dealt in from the
  next one, whatever their position (no waiting for the big blind).
- **Sitting out:** **Sit out** stops you being dealt in from the next hand; a hand you're already in plays out
  normally. **I'm back** deals you in again. The server also sits out anyone who is disconnected when a hand is
  dealt (shown as "Sitting out (disconnected)") and deals them back in automatically when they reconnect.
- **Leaving:** **Leave table** (with a confirmation) frees your seat at once between hands. During a hand your
  committed chips stay in the pot, you're checked when that is free and folded otherwise, and you leave when the
  hand ends (an all-in player can still win). Your closing chips are recorded and count in the results. You can
  still open the results and hand history afterwards, but not play again from that seat; a departed player's name
  can't be reused at that table. The host can't leave; they end the session instead.
- **Removing a player (host):** under **Manage players** the host can **Remove** any other player (with a
  confirmation). It follows the leaving rules exactly: between hands the seat is freed at once; during a hand the
  player's committed chips stay in the pot, they're checked when free and folded otherwise on their turns (never out
  of turn), and they're removed when the hand ends, so they can still win it. Their closing chips are recorded, open
  rebuy requests are cancelled, and the results mark them "(removed)". The removed player sees "The host removed you
  from this table" with their results and history; that browser can't take a new seat. (With no accounts, someone
  could still rejoin under a new name from another browser or after clearing cookies.)
- **Dealer and blinds:** the button moves clockwise from its last seat to the next seat being dealt in, skipping
  empty, sitting-out, leaving and zero-chip seats; the blinds follow the same rule (no dead button).
- **Rebuys (optional, off by default):** when creating a table the host chooses **Allow rebuys** (hover the ⓘ for
  an explanation); it can't be changed afterwards, and the join page shows "rebuys allowed" or "no rebuys". With
  rebuys off, no rebuy controls are shown, the server refuses requests, and a player who runs out of chips can't play
  again that session. With rebuys on, any player can ask for a positive whole number of chips (default: the starting stack). Only the host
  sees requests and can **Approve** or **Decline** each one, once: a repeated approval is rejected, and each applied
  rebuy is stored once under its request id. Approved chips are added immediately between hands, otherwise when the
  current hand ends, so they never change a hand in progress. A player with no chips needs a rebuy to play again.
  Unanswered or not-yet-applied rebuys lapse if the session ends.
- **Host controls:** Start, **Pause after this hand** (or Pause between hands; **Cancel pause** before the hand
  ends), Resume, and End after this hand / End session.
- **Too few players:** when fewer than two players can be dealt in (sitting in, with chips), the table waits and
  says so instead of ending; a return, a new player, or (if allowed) a rebuy restarts dealing. Only the host ends a session.
- **Results and history:** session totals list every player, including those who left (marked "left", with what
  they left with). Net = closing chips − initial allocation − rebuys, and the totals always sum to zero. Final results
  are recorded once when the session ends. **Hand history** (`/t/<table>/history`) shows every saved hand with its
  board, actions, pots and only the cards that were shown at showdown. It needs a seat cookie for that table (current
  or departed), not just the invite link, and survives restarts.

## Phase 1 behavior and decisions

- **Authority and privacy:** clients send intents only. Every payload is built by
  `projectPlayerView`, which never copies the deck, burns, or unrevealed opponent cards.
- **Commands:** each carries a client-generated `commandId` and the `expectedVersion` it was based on.
  Stale versions are rejected; a retried `commandId` returns its saved outcome without re-applying it.
  State, command outcome, hand results and session results are committed in one transaction before
  any acknowledgment or broadcast.
- **Seats:** joining sets an `HttpOnly`, `SameSite=Strict` cookie holding a 256-bit credential; only its
  SHA-256 hash is stored. Opening the seat elsewhere revokes the previous connection. Losing the cookie
  means the seat cannot be reclaimed (by design for the MVP).
- **Button and blinds (decided):** simple moving button. The first hand's button is the lowest
  seat dealt in (the host); afterwards it moves to the next seat being dealt in. With 3+ players the next two such
  seats post the small and big blind; heads-up (including when a table shrinks to two), the button posts the small
  blind, acts first preflop and last postflop. There is no dead button, so a player may occasionally skip a blind
  when someone busts, sits out or leaves.
- **Turn order:** preflop starts left of the big blind, later streets left of the button; folded and all-in
  players are skipped.
- **Raises:** a raise is a total ("raise to"). The minimum raise repeats the last full raise increment (at least
  the big blind). An all-in for less than a full raise does not reopen betting for players who already acted, unless
  the total raised since their last action (short all-ins add up) reaches a full raise. Players yet to act may always
  raise.
- **Action icons:** Fold shows discarded cards, Check a checked playing card, Call a poker chip, All-in chip stacks, and Bet/Raise chips
  with an upward arrow. Text labels and amounts remain visible; icons are decorative for screen readers.
  Buttons have translucent backgrounds; Fold is red, Check table-felt green, Call yellow, Bet/Raise blue, and All-in amber.
  Seat and host actions also use playing-card and poker-table icons. Host controls sit below the observer
    link (Start game is a full-width felt-green button directly under the table while waiting); the Manage players button opens and closes the player-management panel.
- **Short big blind (decided):** the price to play is always the full big blind. If the big blind player can't cover
  it, they are all-in for what they have and can only win that much from each caller; the rest goes to a side pot.
  Exception: if fewer than two players can still bet (e.g. heads-up against the short big blind), the call is only
  what was actually posted, since nobody could contest more.
- **Short blinds / all-ins / pots:** short stacks post what they have; uncalled excess is returned to the single
  largest bettor; when no further betting is possible, the board runs out automatically. Main and side pots are built
  from each player's total contribution; folded players' chips stay in the pots but they cannot win. Each pot is
  compared separately, ties split evenly, and odd chips go to tied winners clockwise from the button.
  Saved results record every pot, its eligible seats, and its awards.
- **Reveals:** at showdown, every player who wins or splits any pot (main or side) is always revealed. Other players
  still in the hand are revealed unless they turned off **Show my hand at showdown** (the card icon in the header, greyed
  out when hidden; hover for an explanation), in which case their losing hand is
  mucked: the server never sends those cards to anyone else, and the table and history just say they mucked. The setting
  is per player, private (others never see it), saved with the table, and can be changed at any time. Folded hands and
  the winner of an uncontested pot are never revealed. Each player can still see their own cards from the last hand.
- **Disconnects and the turn clock (phase 4):** a disconnect never pauses the table. Connected players have no time
  limit. When it's the turn of a player who is disconnected (or who drops during their turn), a clock starts: the
  table's **time to act when disconnected**, chosen by the host at creation (default 30 seconds, 10–300). Everyone sees
  "Ben is disconnected: checked or folded automatically in 23s" and a ⏱ badge on the seat. If the time runs out
  while they're still away, they're checked if that's free, otherwise folded, and sat out from the next hands (dealt
  back in automatically when they reconnect). There is no extra time. Reconnecting stops the clock but never resets
  it: dropping again in the same turn continues the same deadline, so time can't be renewed. The deadline is saved
  with the hand. Between hands nobody is waited for: a disconnected player is sat out at the next deal.
- **Restart:** unfinished games load into a "restored after restart" pause; deadlines that passed while the server
  was down are not applied. The host resumes (whoever is connected), and disconnected players then get a fresh
  deadline. Older engine snapshots are upgraded explicitly (schema 1 → 2 → 3 → 4); unknown versions fail safely instead of
  being replaced. Phase 1 tables keep their two seats; new tables have nine.
- **Session end:** the host can end immediately between hands or after the current hand. Final results (initial
  allocation, rebuys, closing stack, net) must sum to zero.
- **Hand evaluator:** application-owned (`src/engine/evaluator.ts`) and covered by fixtures, rather than
  adopting `poker-utils` before its validation. It is isolated behind a small interface so it can be swapped.
- **Animation and sound:** cards slide from the centre of the table face-down and flip when they may be seen.
  Most sound effects are synthesized in the browser (Web Audio API): riffle shuffle, card deal and flip,
  coins dropping for blinds/calls/raises (more coins for bigger bets), a single loud door knock for
  checks, chips swept to the winner, a ding when it becomes
  your turn (skipped when a check passes you the turn, so it doesn't clash with the knock), and soft cues for a player
  joining, pause/resume, rejected actions, and the session ending. Folds and all-ins play recorded files from
  `src/client/public/sounds/` (`player-folds.mp3`, `all-in.mp3`; replace a file to change the sound), loaded after
  your first click with any silent lead-in skipped; if a file is missing the synthesized swish/stack push plays instead. Header toggles
  (🔊 sound and ✨ motion) are remembered per browser. Browsers allow audio only after your first click or key press on the page,
  and nothing replays when the page loads or reconnects. When chips go into the pot, the turn passes to the next player
  (highlight, action buttons, and their ding) only after the chip sound plus a 0.5 s pause; checks and folds pass it
  immediately. This pacing is display-only: the server's state is unchanged.
- **Winner banner:** when a pot is awarded (after any runout and showdown flips), every player sees the winner's
  name in the middle of the screen for 5 seconds (split pots and side-pot winners are all named, with their winnings
  and the winning hand), with loud applause over a quieter synthesized crowd shouting "Yeah!" (about ten formant-shaped
  voices; no audio files or speech engine). It does not replay on page load or reconnect.
- **Turn reminder:** if it has been your turn for 30 seconds without an action, your own seat and the action
  buttons start blinking yellow on your screen only (a steady highlight if motion is turned off). It stops as soon
  as you act. This is only a reminder: connected players are never timed out.
- **Table layout by screen size:** on desktops, laptops and tablets (screens at least 720 px wide and 500 px tall,
  portrait or landscape) players see the same oval table as observers, rotated so their own seat is at the bottom
  centre at full size with their cards. Every seat shows its last action and current bet, and the observer's
  "Table activity" log (each hand's actions, street cards and winners) appears below the controls. On phones,
  including phones turned sideways, the stacked mobile layout is unchanged. The layout follows window resizes; there
  is no manual switch. On large desktop screens (at least 1260 × 820 px) every player's box is the same full size as
  your own, with the table widened up to 1300 px and kept within the window; smaller desktops and tablets use compact
  boxes for the other players so everything fits.
- **Collapsible panels:** the Table activity, last Hand, Session totals and Invite and observer links panels open
  and close by clicking their heading. They start open, and each panel's open/closed choice is remembered in that
  browser (including on the observer and history pages).
- **Observers:** at the bottom of the table page, below the session totals, the **Invite and observer links** panel holds the **Observer link** (`/observe/<table id>`, the same id as the
  invite). Anyone with it can watch live without a seat: an oval table showing all 9 seats (unoccupied ones read
  "Empty") with each player's name, chips, last action and turn highlight, the community cards, the same deal/flip
  animations, sounds, turn pacing and winner banner. Below the table, a "Table activity" log groups each hand's full
  public history so a late or distracted observer can catch up: blinds, every bet/call/raise/check/fold, the flop,
  turn and river cards as they are dealt, uncalled bets returned, and the winner(s) with the amount and winning hand
  type. When a new hand starts, earlier hands collapse to a one-line summary (click to reopen). It keeps the last 30
  hands and follows the newest line unless you have scrolled up to read. Observers are read-only, never receive hole-card
  faces (not even at showdown; the server strips reveals and mucks), do not affect pausing, and are limited to 50 per
  table. Because the id is shared, anyone with the observer link could also take an open seat while the session
  is running.
- **Table numbers:** each new table gets a random six-digit number (100000–999999, chosen with a secure random
  generator), so links look like `/t/483920` and `/observe/483920`. Numbers are unique among the tables the server
  still keeps; a clash with an existing table is retried, and if no free number is found after 25 tries creating the
  table fails with "No table numbers are available right now". Tables created before this change keep their long
  invite links, which still work. Internal ids and seat credentials are unchanged.
  Six-digit numbers are guessable: anyone who guesses one can watch that table or take an open seat while the
  session is running. Cards, seats and results stay protected, and the per-address request limit slows guessing.
- **Completed-table cleanup:** a table that has **ended** is deleted, with all its players, commands, hands, awards
  and session results, 24 hours after it ended (purged at exactly 24 hours). The server checks at startup and then
  hourly. Waiting, running and paused tables are never purged, however old. After cleanup the table's links and results
  are gone; its number can be given to a new table, so an old link may then open a different table. Keep a backup
  (`npm run backup`) if you want results for longer.
- **Card artwork:** cards are rendered with CSS and Unicode suit symbols with accessible labels; the
  `letele/playing-cards` SVGs are not bundled pending license review.

### Intentional limits (see PLAN.md)

Blinds stay fixed for the session; no host transfer, cross-device seat recovery, public history, or CSV export;
connected players have no turn clock.
