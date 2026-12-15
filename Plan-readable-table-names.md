# Readable Table Names and Completed-Table Cleanup

## Goals

- Replace new invite IDs with random six-digit table numbers.
- Prevent duplicate numbers among retained tables.
- Purge completed tables after 24 hours.
- Preserve existing invite links until their tables expire.

## Behavior

- Example names: 483920, 105726 (links: `/t/483920`, `/observe/483920`).
- Always exactly six digits, 100000–999999 (no leading zero, so it can't be misread or lose a digit), giving 900,000 possible numbers.
- Keep internal table/player IDs and seat credentials unchanged.
- Choose each number with a cryptographically secure random generator (`crypto.randomInt`).
- Retry collisions using the database unique constraint.
- Bound retries and explicitly report number-pool exhaustion.
- Preserve waiting, running, and paused tables.
- Retain tables and for 24 hours.
- Expired numbers may be reused; old links can then reach a new table.

## Security note

Six-digit numbers are guessable, unlike the current 128-bit invite IDs. Anyone who guesses
or enumerates a number could watch that table through the observer page, or take a seat
while it is still waiting for players. Hole cards and seat credentials stay protected, and
results still require a seat cookie. The existing per-IP read limit (240 requests/minute)
slows enumeration, but does not prevent it. This trade-off is accepted for a private
play-money game among friends.

## Implementation

1. Add a six-digit table-number generator.
2. Integrate collision-safe allocation into table creation.
3. Accept six-digit numbers and legacy IDs in invite validation (server and client routes).
4. Add transactional cleanup for expired ended tables:
   - Delete dependent records in foreign-key-safe order.
   - Remove associated cached state, timers, and connections.
5. Run cleanup at startup and periodically.
6. Stop the cleanup timer during server shutdown.
7. Update documentation with retention and link-reuse behavior.

## Validation

- Test number generation (always six digits, within range) and collision retries.
- Test explicit exhaustion handling.
- Verify HTTP, WebSocket, and observer access with six-digit numbers.
- Verify legacy links remain valid.
- Test the exact 24-hour expiration boundary.
- Verify open tables survive cleanup.
- Verify dependent records are removed without foreign-key errors.
- Run relevant tests, typecheck, and production build.

## Non-goals

- Purging abandoned open tables.
- Changing game rules or seat authentication.
- Recovering purged session results from the application.
