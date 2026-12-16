# Private Texas Hold'em

Private, play-money, no-limit Texas Hold'em for friends, played from phone and laptop browsers.
See [PRD.md](./PRD.md) for requirements and [PLAN.md](./PLAN.md) for the phased plan.

**Current scope: Phase 2 — full multiplayer table (complete, approved 2026-12-14).** 2–9 players, fixed blinds,
multiway betting with side pots and short all-ins, server-authoritative rules, private cards, SQLite persistence,
refresh/reconnect, and restart recovery into a host-resumed pause. Phase 1 (heads-up) was approved 2026-12-14.

## Screenshots

| Your turn (laptop) | Showdown and winner banner |
| --- | --- |
| ![A player's view on the turn: opponents' cards face-down, the player's own hole cards, and Check / All-in / Bet buttons](./docs/images/player-turn.png) | ![Showdown: revealed hands with hand names and a "Dev wins! +160 · Pair of Aces" banner over the board](./docs/images/winner.png) |

| Observer page | Waiting room (host) | Phone |
| --- | --- | --- |
| ![Observer page: oval table with all 9 seats (three Empty), face-down cards, the turn highlighted, and the Table activity log listing each action and street](./docs/images/observer.png) | ![Host view before the game starts: seated players, Start game button, session totals, and the invite and observer links](./docs/images/lobby.png) | ![Phone layout during the flop, waiting for another player to act](./docs/images/player-phone.png) |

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
never log in. Testing several players on one machine needs
separate cookie jars (e.g. one normal and one private window, or `localhost` vs `127.0.0.1`).

## Admin login

Only the single admin configured on the server can **create tables**. Everything else is unchanged:
players join and play through invite links, observers watch through observer links, and the host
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
| `tests/` | Vitest suites: `engine` (heads-up rules), `multiway` (2–9 players, side pots, raise rights, generated play), `server` (HTTP/sockets/SQLite, including a nine-client game), `soundCues` (which sounds each game event triggers). |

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

## Deploying the preview

Run one instance behind HTTPS (a reverse proxy such as Caddy or nginx terminating TLS and forwarding
WebSockets). The container image is provider-neutral:

```sh
docker build -t holdem-preview .
# admin.env holds ADMIN_USERNAME=... and ADMIN_PASSWORD=... (keep it out of git; chmod 600)
docker run -d --name holdem -p 3000:3000 -e TRUST_PROXY=true --env-file admin.env -v holdem-data:/data holdem-preview
```

The image contains no credentials; supply them at run time (an env file or your platform's secret
store). With Docker Compose, use `env_file: admin.env` rather than writing the values in the compose file.
The database lives on the `/data` volume. Never run two instances against the same database.

### Local Azure hosting scripts (not committed)

`azure-host.ps1`, `infra/azure-host.bicep`, and `infra/install-host.sh` provision the
budget single-VM host and install the app behind HTTPS.
These are local-only files: Git ignores all PowerShell scripts and these deployment files,
and Docker excludes them from its build context. A fresh clone will not include them.

Requires PowerShell 7+, Azure CLI (with Bicep support), `az login`, Docker Desktop
running Linux containers, OpenSSH `ssh`/`scp`, an existing SSH key pair, and permission
to deploy into the chosen subscription. If needed, run
`az bicep install` and generate a key with `ssh-keygen -t ed25519`. Keep the private key local.

```powershell
$subscription = '<subscription GUID>'
.\azure-host.ps1 deploy -SubscriptionId $subscription -SshSourceCidr '<your public IPv4>/32'
.\azure-host.ps1 stop -SubscriptionId $subscription
.\azure-host.ps1 start -SubscriptionId $subscription
.\azure-host.ps1 delete -SubscriptionId $subscription  # prompts; permanently deletes data too
```

Running `.\azure-host.ps1 deploy` without a saved or supplied subscription ID fails; without a CIDR it prompts for one.
Enter your current **public IPv4 address followed by `/32`** for the CIDR, not your
computer's local/LAN address or the Azure VM's address. Supplying `-SshSourceCidr`
skips that prompt; use explicit parameters for unattended execution. Blank or invalid
CIDRs and unrestricted `0.0.0.0/0` are rejected before contacting Azure.

Defaults: resource group `private-holdem-rg`, VM `private-holdem`, location `eastus`,
SSH user `azureuser`, and public key `$HOME\.ssh\id_ed25519.pub`. Override with
`-ResourceGroup`, `-VmName`, `-Location`, `-AdminUsername`, `-SshPublicKeyPath`, and
`-SshPrivateKeyPath` (default `$HOME\.ssh\id_ed25519`). The private key never leaves
your machine. SSH is non-interactive; load passphrase-protected keys into `ssh-agent`.
Use the same settings on subsequent deploys; start/stop/delete only need the subscription,
resource group, and VM name. All commands support `-WhatIf`.

**Saved settings:** to avoid retyping these, put them in `azure-host.parameters.psd1` next to the
script; it is git-ignored because it holds your subscription ID and IP. The script loads it
automatically, so `.\azure-host.ps1 deploy`, `stop`, `start` and `delete` need no other arguments.
Command-line values override the file (for example `-SshSourceCidr` after your IP changes), and
`-ParametersFile <path>` selects a different file. Allowed keys: `SubscriptionId`, `ResourceGroup`,
`VmName`, `Location`, `AdminUsername`, `SshPublicKeyPath`, `SshPrivateKeyPath`, `SshSourceCidr`, `DomainName`,
`AppAdminUsername`.

**App admin credentials:** the app's admin login is stored on the VM in
`/etc/private-holdem/admin.env` (root-only, mode 600) and passed to the container with `--env-file`;
it is never in the image, the parameters file, or command-line arguments. The first deploy (or any
deploy where that file is missing) prompts for the username (unless `-AppAdminUsername` or
`AppAdminUsername` is saved) and for the password twice, hidden, then sends them over SSH stdin.
Later deploys reuse them without prompting. To change them, run
`.\azure-host.ps1 deploy -SetAdminCredentials`. The installer refuses to replace the app if the file
is missing, so a deploy can never start an unauthenticated server.
(`AdminUsername` is the VM's SSH user, unrelated to the app admin.)

```powershell
@{
    SubscriptionId = '<subscription GUID>'
    SshSourceCidr  = '<your public IPv4>/32'
    DomainName     = 'poker.azureinsiders.com'   # optional
}
```

Deploy is re-entrant: an incremental ARM deployment reconciles named resources without
recreating the VM or formatting its existing disk. Rerun after an interrupted deployment.
It refuses to adopt a resource group without this script's ownership tag, starts the VM,
and prints its public IP, Azure DNS hostname, and verified HTTPS app URL.
Repeated start/stop calls are safe.
Changing an existing VM's location, username, or SSH key is not a supported migration.
There is no automatic switch to a more expensive SKU if B1s is unavailable.

Resources: one Ubuntu 22.04 `Standard_B1s` VM (1 vCPU / 1 GiB), a 32 GiB Standard SSD
OS disk, a Standard static public IPv4/DNS name, and a VNet/NIC/firewall. Only TCP 80/443
are public; SSH is limited to the supplied IPv4 CIDR. App ports 3000/3001 are not exposed.
There is no load balancer, paid container registry, Bastion, NAT gateway, or managed database.

Deploy builds the current working tree using the existing Dockerfile for `linux/amd64`
and downloads the official `caddy:2` image locally. It copies both images over SSH: no
registry account or uploading your code to a registry is required. Builds finish before
Azure resources are created/updated. Allow local disk space for the image archive.

On the VM, deploy installs Ubuntu's Docker package if missing, enables its service,
loads the images, and starts `holdem` and `holdem-proxy` with automatic restart policies
and bounded Docker logs. Caddy obtains and automatically renews a free Let's Encrypt
certificate for the selected hostname and proxies HTTPS/WebSockets to the app on a private Docker network.
`TRUST_PROXY=true` is set; only the proxy publishes host ports. The client must be able
to reach SSH from `-SshSourceCidr` and HTTPS on 443; the VM needs outbound package/ACME access.
SSH accepts new host keys on first connection but refuses changed keys; verify the VM
identity before removing a stale known-host entry after deleting/recreating the host.

#### Custom domain: poker.azureinsiders.com

If Namecheap hosts DNS for `azureinsiders.com`, open **Domain List > Manage > Advanced DNS**
and add an **A Record** with host **poker**, value **the VM's static public IPv4**, and
TTL **Automatic**. Remove conflicting records for `poker`; do not add an AAAA record unless
IPv6 is configured on the VM. If DNS is hosted elsewhere, create the record there instead.
No Namecheap API credentials, DNS plugin, or paid certificate are needed.

After DNS points to the VM, deploy with the hostname (no scheme or trailing slash):

```powershell
Resolve-DnsName poker.azureinsiders.com -Type A
.\azure-host.ps1 deploy -SubscriptionId $subscription -SshSourceCidr '<your public IPv4>/32' -DomainName poker.azureinsiders.com
```

Supply `-DomainName poker.azureinsiders.com` on **every deploy** to retain this configuration.
Without it, deploy uses the Azure DNS hostname as before. SSH always uses the Azure hostname;
HTTPS readiness checks use the custom domain. The VM's public IP is printed during deployment.
On a new host, set the DNS record when that IP is available; if issuance times out waiting for
DNS, fix the record, wait for propagation, and rerun the same deployment.

Caddy is configured explicitly for Let's Encrypt production ACME, with certificates retained
in `holdem-caddy-data` across redeploys. Ports 80/443 must remain publicly reachable and the VM
needs outbound HTTPS. If restrictive CAA records exist, allow `letsencrypt.org`. Keep the VM
running for certificate issuance/renewal; after a long deallocation, allow time for renewal.
Visit `https://poker.azureinsiders.com/`; for failures run `sudo docker logs --tail 100 holdem-proxy`
on the VM. This configures a single hostname, not a wildcard certificate.

SQLite stays in the `holdem-data` Docker volume on the persistent OS disk. Deploy never
deletes that volume; before replacing a running app it creates an integrity-checked
online backup under `/data/backups/`. Certificate volumes are also retained.
Redeploys interrupt active games; finish games first. Failed deployments are surfaced,
not silently rolled back; rerun deploy after fixing the reported error. Temporary image
archives are cleaned up. Old Docker images are not automatically pruned; monitor disk
usage and remove unused images when appropriate.

Deploy only succeeds after the app responds over HTTPS with the frontend HTML; it waits
for SSH, app startup, and certificate issuance, with bounded retries. Start verifies
the VM power state only; existing containers restart automatically unless manually stopped.

Stop waits for **deallocation**, stopping compute billing while retaining the disk,
database, and static IP. Disk and IP charges continue (roughly $6/month combined in East US;
about $14/month total when always running, before extras). Start resumes compute billing.
Stop games before stopping the VM; interrupted games require host resume after restart.
Off-host backups remain necessary; deleting the resource group deletes its disks.

Delete refuses resource groups without this script's ownership tag, asks for explicit
confirmation, waits for deletion, and verifies the group is gone. It removes **every
resource in the group**, including the database and on-VM backups, not only the named VM.
Do not add unrelated resources to this dedicated group. Repeating delete on an absent
group is safe. For unattended deletion only, `-Force` skips the irreversible-data-loss
prompt; it does not bypass ownership checks or `-WhatIf`. No resources are deleted merely
by editing or testing these scripts.

Local validation (the PowerShell tests mock Azure CLI and make no Azure changes):

```powershell
az bicep build --file .\infra\azure-host.bicep --stdout > $null
pwsh -NoProfile -File .\tests\azure-host.Tests.ps1
docker build --platform linux/amd64 -t holdem-host-validation:local .
docker run --rm --user 0 --entrypoint bash --mount "type=bind,source=$($PWD.Path),target=/validation,readonly" holdem-host-validation:local -c "sed 's/\r$//' /validation/tests/azure-host-installer.Tests.sh | bash"
```

The Linux installer test runs only in the disposable container and mocks Docker/system
commands; do not run the root installer directly on your workstation.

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
- **Button and blinds (decided):** simple moving button. The first hand's button is the lowest
  occupied seat (the host); afterwards it moves to the next seat with chips. With 3+ players the next two funded
  seats post the small and big blind; heads-up (including when a table shrinks to two), the button posts the small
  blind, acts first preflop and last postflop. There is no dead button, so a player may occasionally skip a blind
  when someone busts.
- **Turn order:** preflop starts left of the big blind, later streets left of the button; folded and all-in
  players are skipped.
- **Raises:** a raise is a total ("raise to"). The minimum raise repeats the last full raise increment (at least
  the big blind). An all-in for less than a full raise does not reopen betting for players who already acted, unless
  the total raised since their last action (short all-ins add up) reaches a full raise. Players yet to act may always
  raise.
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
- **Disconnects:** when a participant (anyone with chips or cards in the current hand) disconnects, the table
  pauses and shows who it is waiting for. Play resumes automatically as soon as every participant is connected
  again. Busted players can leave without pausing the game. There is no turn timer yet (phase 4), so a player who
  never returns leaves the table paused.
- **Restart:** unfinished games load into a "restored after restart" pause; the host resumes.
  Older engine snapshots are upgraded explicitly (phase 1 schema 1 → 2); unknown versions fail safely instead of
  being replaced. Phase 1 tables keep their two seats; new tables have nine.
- **Session end:** the host can end immediately between hands or after the current hand; the session also
  ends when a player has no chips. Final results (initial allocation, closing stack, net) must sum to zero.
- **Hand evaluator:** application-owned (`src/engine/evaluator.ts`) and covered by fixtures, rather than
  adopting `poker-utils` before its validation. It is isolated behind a small interface so it can be swapped.
- **Animation and sound:** cards slide from the centre of the table face-down and flip when they may be seen.
  Sound effects are synthesized in the browser (Web Audio API, no audio files): riffle shuffle, card deal and flip,
  coins dropping for blinds/calls/raises (more coins for bigger bets), a stack push for all-ins, a table knock for
  checks, a muck swish for folds, chips swept to the winner, a ding when it becomes
  your turn, and soft cues for a player joining, pause/resume, rejected actions, and the session ending. Header toggles
  (🔊 sound and ✨ motion) are remembered per browser. Browsers allow audio only after your first click or key press on the page,
  and nothing replays when the page loads or reconnects. When chips go into the pot, the turn passes to the next player
  (highlight, action buttons, and their ding) only after the chip sound plus a 0.5 s pause; checks and folds pass it
  immediately. This pacing is display-only: the server's state is unchanged.
- **Winner banner:** when a pot is awarded (after any runout and showdown flips), every player sees the winner's
  name in the middle of the screen for 5 seconds (split pots and side-pot winners are all named, with their winnings
  and the winning hand), with loud applause over a quieter synthesized crowd shouting "Yeah!" (about ten formant-shaped
  voices; no audio files or speech engine). It does not replay on page load or reconnect.
- **Observers:** at the bottom of the table page, below the session totals and the invite link, players see an **Observer link** (`/observe/<table id>`, the same id as the
  invite). Anyone with it can watch live without a seat: an oval table showing all 9 seats (unoccupied ones read
  "Empty") with each player's name, chips, last action and turn highlight, the community cards, the same deal/flip
  animations, sounds, turn pacing and winner banner. Below the table, a "Table activity" log groups each hand's full
  public history so a late or distracted observer can catch up: blinds, every bet/call/raise/check/fold, the flop,
  turn and river cards as they are dealt, uncalled bets returned, and the winner(s) with the amount and winning hand
  type. When a new hand starts, earlier hands collapse to a one-line summary (click to reopen). It keeps the last 30
  hands and follows the newest line unless you have scrolled up to read. Observers are read-only, never receive hole-card
  faces (not even at showdown; the server strips reveals and mucks), do not affect pausing, and are limited to 50 per
  table. Because the id is shared, anyone with the observer link could also join
  while the table is still waiting for players.
- **Table numbers:** each new table gets a random six-digit number (100000–999999, chosen with a secure random
  generator), so links look like `/t/483920` and `/observe/483920`. Numbers are unique among the tables the server
  still keeps; a clash with an existing table is retried, and if no free number is found after 25 tries creating the
  table fails with "No table numbers are available right now". Tables created before this change keep their long
  invite links, which still work. Internal ids and seat credentials are unchanged.
  Six-digit numbers are guessable: anyone who guesses one can watch that table or take a seat while it is still
  waiting for players. Cards, seats and results stay protected, and the per-address request limit slows guessing.
- **Completed-table cleanup:** a table that has **ended** is deleted, with all its players, commands, hands, awards
  and session results, 24 hours after it ended (purged at exactly 24 hours). The server checks at startup and then
  hourly. Waiting, running and paused tables are never purged, however old. After cleanup the table's links and results
  are gone; its number can be given to a new table, so an old link may then open a different table. Keep a backup
  (`npm run backup`) if you want results for longer.
- **Card artwork:** cards are rendered with CSS and Unicode suit symbols with accessible labels; the
  `letele/playing-cards` SVGs are not bundled pending license review.

### Intentional limits (see PLAN.md)

Everyone sits down before the host starts (no joining mid-session); no rebuys, sit-out, seat replacement, turn
timers, or detailed history browser. Disconnects still pause the table until the player returns.
