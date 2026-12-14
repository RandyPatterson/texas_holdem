# Private Texas Hold'em

Private, play-money, no-limit Texas Hold'em for friends, played from phone and laptop browsers.
See [PRD.md](./PRD.md) for requirements and [PLAN.md](./PLAN.md) for the phased plan.

**Current scope: Phase 1 — basic heads-up game (complete, approved 2026-12-14).** Two players, fixed blinds, server-authoritative
rules, private cards, SQLite persistence, refresh/reconnect, and restart recovery into a host-resumed pause.

## Quick start

Requires Node.js 22+.

```sh
npm install
npm run dev        # API server on :3001 (auto-reload) + Vite client on http://localhost:5173
npm test           # engine scenarios + server/socket/SQLite integration tests
npm run build      # typecheck + production client build (dist/client)
NODE_ENV=production npm start   # serves API, sockets and the built client on $PORT
```

Open the app, create a table, and share the invite link. Testing two players on one machine needs
separate cookie jars (e.g. one normal and one private window, or `localhost` vs `127.0.0.1`).

## Layout

| Path | Responsibility |
| --- | --- |
| `src/shared/types.ts` | Serializable commands and player views shared by client and server. No private state. |
| `src/engine/` | Pure rules engine: cards/shuffle, hand evaluator, heads-up hand state machine, settlement, player-view projection. No I/O; deck and time are injected. |
| `src/server/tableService.ts` | Authoritative command pipeline: validate → dedupe → transition → one SQLite transaction → broadcast filtered views. |
| `src/server/app.ts` | Express HTTP API, Socket.IO, cookie auth, origin checks, rate limits, security headers. |
| `src/server/db.ts` | SQLite connection settings and explicit, append-only migrations. |
| `src/server/backup.ts` | Online backup, verification and restore. |
| `src/client/` | React UI (table, betting controls, host controls, hand summary, session results). |
| `tests/` | Vitest suites. |

## Configuration

| Variable | Default | Notes |
| --- | --- | --- |
| `PORT` | `3001` | HTTP/WebSocket port. |
| `DATABASE_PATH` | `data/holdem.sqlite` | Must be on a persistent **local** volume (not a network filesystem). |
| `NODE_ENV` | — | `production` serves `dist/client`, enables CSP and secure cookies. |
| `COOKIE_SECURE` | `true` in production | Set `false` only for plain-HTTP local testing. |
| `ALLOWED_ORIGINS` | `http://localhost:5173` in dev | Extra origins besides same-origin. |
| `TRUST_PROXY` | `false` | Set `true` behind a TLS-terminating reverse proxy so rate limits see client IPs. |
| `NEXT_HAND_DELAY_MS` | `5000` | Pause after a hand so players can read the result. |

## Deploying the preview

Run one instance behind HTTPS (a reverse proxy such as Caddy or nginx terminating TLS and forwarding
WebSockets). Hosting provider is still TBD; the container image is provider-neutral:

```sh
docker build -t holdem-preview .
docker run -d --name holdem -p 3000:3000 -e TRUST_PROXY=true -v holdem-data:/data holdem-preview
```

The database lives on the `/data` volume. Never run two instances against the same database.

### Backup and restore

```sh
npm run backup                     # online, WAL-aware backup to <db dir>/backups/, then integrity-checked
npm run backup -- path/to/file.sqlite
npm run restore -- path/to/file.sqlite   # server must be stopped; previous DB is kept as *.before-restore-*
```

In the container: `docker exec holdem node_modules/.bin/tsx scripts/backup.ts /data/backups/manual.sqlite`.
Do not copy only the `.sqlite` file of a running server: committed data may still be in the `-wal` file.
Backup retention is not yet defined; copy backups off the host.

**Durability:** WAL mode with `synchronous=FULL`, so every acknowledged action has been fsynced and
survives a process crash or power loss on a filesystem that honors fsync.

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
- **Button (proposed convention):** first hand's button is the host's seat, then it alternates.
  Heads-up, the button posts the small blind, acts first preflop and last postflop.
- **Short blinds / all-ins:** short stacks post what they have; uncalled excess is returned; when no
  further betting is possible, the board runs out automatically.
- **Reveals (proposed policy):** at showdown all live hands are revealed. Folded hands and the winner of an
  uncontested pot are never revealed. Each player can still see their own cards from the last hand.
- **Disconnects:** any disconnect during play pauses the table. The host resumes once everyone is back;
  there is no turn timer yet (phase 4). A paused game may stay paused indefinitely.
- **Restart:** unfinished games load into a "restored after restart" pause; the host resumes.
  Snapshots from a different engine schema version fail safely instead of being replaced.
- **Session end:** the host can end immediately between hands or after the current hand; the session also
  ends when a player has no chips. Final results (initial allocation, closing stack, net) must sum to zero.
- **Hand evaluator:** application-owned (`src/engine/evaluator.ts`) and covered by fixtures, rather than
  adopting `poker-utils` before its validation. It is isolated behind a small interface so it can be swapped.
- **Card artwork:** cards are rendered with CSS and Unicode suit symbols with accessible labels; the
  `letele/playing-cards` SVGs are not bundled pending license review.

### Intentional limits (see PLAN.md)

Exactly two players; no rebuys, sit-out, seat replacement, turn timers, or detailed history browser.
