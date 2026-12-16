# Admin Table Management Feature Specification

Status: Proposed 2026-12-16. Implemented 2026-12-16.

Depends on the single-admin authentication described in
[authentication_feature.md](./authentication_feature.md).

## Goal

Let the authenticated admin find open tables, retrieve player invite and observer
links, open a table in the observer view, and permanently delete a table only
when no players or observers are connected.

## Scope and Access

- Require an active admin session to list tables or delete a table.
- Do not expose a public table directory.
- Keep player joining and observation anonymous through their existing links.
- Admin access does not grant a player seat, host controls, or private cards.
- This feature adds admin-only management operations; it does not change the
  authentication plan's decision that existing host-seat controls continue
  working after admin logout.

## 1. Open Tables Dashboard

Provide an "Open tables" section on the authenticated admin home page alongside
the create-table action.

An open table has status `waiting`, `running`, or `paused`. Include tables
restored from SQLite after a restart, not just tables already loaded into memory.
Exclude ended tables; their existing retention and cleanup policy is unchanged.

Display each table with:

- Table number, or its legacy invite identifier for older tables.
- Status: Waiting, Running, or Paused.
- Creation time.
- Occupied seats and maximum seats.
- Connected player count.
- Connected observer count.
- Player invite link and a copy action.
- Observer link and a copy action.
- A delete action with its availability explained.

Order newest tables first, with a stable identifier tie-breaker. Show an explicit empty state when no open tables exist.

Fetch the list on dashboard entry, provide a Refresh button, and refresh every
10 seconds while the dashboard is visible. Stop refreshing when the dashboard
unmounts or admin authentication expires. Prevent overlapping refresh requests.
Display the last successful refresh time and surface refresh failures; stale
counts must not be presented as a guarantee that deletion is safe.

## 2. Links and Table Selection

- The player invite path is `/t/<invite identifier>`.
- The observer path is `/observe/<invite identifier>`.
- Clicking a table's identifier or its "View table" action navigates to the
  existing observer page, never the player page.
- Provide separate link-copy buttons that do not trigger row navigation.
- Build absolute copyable URLs using the browser's current application origin
  and server-provided relative paths.
- Show copy success or failure explicitly.
- Opening the observer view must use observer mode even when the browser also
  holds a player or host-seat cookie for that table.
- Reuse the existing observer presentation and server-side privacy filtering:
  no hole-card faces, including at showdown, and no player or host commands.
- Provide a way back to the admin dashboard without changing the table.

Viewing a table connects the admin as an observer. That connection counts toward
the observer limit and blocks deletion just like any other observer. To delete,
the admin must leave the observer page and return to the dashboard. An observer
page still open in another tab also blocks deletion.

## 3. Meaning of Connected Users

Connection counts can be determined in the current single-server architecture:
[src/server/tableService.ts](./src/server/tableService.ts) already tracks active
player connections and observer connections separately.

- Count every tracked player connection, including hosts and busted players.
- Count every tracked observer connection, including the admin.
- Do not equate occupied seats, saved credentials, or admin sessions with live
  table connections.
- Count active server-tracked connections, not unique human identities.
- A browser with only an invite/join page open and no table socket is not a
  connected table user.
- Network loss may not be detected until the socket heartbeat times out.
  Until then, the connection continues to block deletion.
- After a server restart, connection counts begin at zero and increase as
  clients reconnect. Zero connections does not mean a game has no saved players
  or unfinished hand.

This design assumes the existing single app instance. Multiple app instances
would require coordinated connection tracking before this deletion rule could
be considered safe.

## 4. Delete Table

### Eligibility

Allow explicit admin deletion of any open table, including a paused table with
an unfinished hand, only when both connected counts are zero.

The dashboard disables deletion while any player or observer is connected and
explains why. The server independently checks eligibility at deletion time;
the dashboard's snapshot is not authorization.

If connection state cannot be established reliably, reject deletion and return
an explicit error. Never assume an unknown count is zero.

### Confirmation

Require confirmation identifying the table before sending a deletion request:

> Permanently delete table <identifier>? This removes its players, unfinished
> game, hand history, and saved results. Invite and observer links will stop
> working. This cannot be undone.

Disable repeat submissions while deletion is pending. Cancelling confirmation
has no effect.

### Server Behavior

- Authenticate the admin before looking up or modifying the table.
- Recheck existence, open status, and both connection counts immediately before
  deleting.
- Perform the eligibility check and deletion without an asynchronous gap in the
  existing serialized, synchronous table-service operation.
- Coordinate connection registration with deletion: a socket whose handshake
  began before deletion must revalidate table existence before registering or
  emitting state. It must not recreate cached state or connection entries for a
  deleted table.
- Delete the table and all dependent records in one SQLite transaction, using
  the existing cleanup operation's foreign-key-safe deletion order.
- Reuse or extract the shared record-removal logic rather than duplicating the
  automatic cleanup implementation.
- After commit, remove cached state and cancel next-hand timers for the table.
  Timer callbacks must not resurrect or act on a deleted table.
- If persistence fails, roll back and report failure; do not report success or
  remove the live cached state as though deletion succeeded.
- Log the operation and table identifier without credentials or session tokens.
- Do not finalize or settle an unfinished hand as part of deletion. This is
  destructive removal, not the existing end-after-hand command.

On success, remove the row and display confirmation. If the table gains a
connection before deletion, reject the request and refresh the displayed counts.
If another request already removed or ended it, refresh the dashboard and report
the changed state.

Existing player, observer, join, and results requests for a removed table must
fail clearly using the application's missing-table behavior.

Manual deletion does not change the existing automatic 24-hour cleanup policy
for ended tables. Table identifiers remain subject to the existing reuse policy;
this feature does not reserve deleted numbers permanently.

## 5. Proposed API

Use the admin-session validation introduced by the authentication feature.

### `GET /api/admin/tables`

Return `200` with:

```json
{
  "tables": [
    {
      "inviteId": "123456",
      "status": "waiting",
      "createdAt": "2026-12-16T18:00:00.000Z",
      "occupiedSeats": 2,
      "maxSeats": 9,
      "connectedPlayers": 0,
      "connectedObservers": 0,
      "playerPath": "/t/123456",
      "observerPath": "/observe/123456",
      "canDelete": true
    }
  ]
}
```

Return only dashboard metadata. Do not include seat credentials, admin session
tokens, private engine snapshots, cards, or decks. `canDelete` is advisory and
must always be recomputed by the delete operation.

### `DELETE /api/admin/tables/:invite`

- `204`: Deletion committed successfully, with no response body.
- `401`: Admin authentication missing, invalid, or expired.
- `404`: Table does not exist.
- `409`: Table has connected users or is no longer open.
- `500`: Deletion could not be completed.

Use the existing JSON error response shape. Preserve origin checks, request
limits, and JSON requirements for mutation requests; the client should send
`Content-Type: application/json` with `{}` for this delete request.

Set `Cache-Control: no-store` on admin API responses. The client must handle a
successful `204` without attempting to parse a JSON body.

## 6. Implementation Areas

- [src/server/app.ts](./src/server/app.ts): admin-protected list/delete routes.
- [src/server/tableService.ts](./src/server/tableService.ts): database-backed open
  table listing, live counts, serialized deletion, shared cleanup, and
  connection-registration safeguards.
- [src/shared/types.ts](./src/shared/types.ts): typed dashboard response.
- [src/client/api.ts](./src/client/api.ts): typed admin requests and empty-success
  response handling.
- [src/client/App.tsx](./src/client/App.tsx) and
  [src/client/ObserverPage.tsx](./src/client/ObserverPage.tsx): dashboard,
  confirmation, observer navigation, and return navigation.
- [README.md](./README.md): dashboard usage, connection semantics, and destructive
  deletion warning.

No schema migration is expected: table metadata and dependent records already
exist, and live connection counts remain runtime state.

## 7. Acceptance Criteria

1. Anonymous and expired-session requests cannot list or delete tables.
2. The dashboard lists waiting, running, and paused tables, including persisted
   tables after restart, but excludes ended tables.
3. Invite and observer links work for new six-digit numbers and legacy invite
   identifiers.
4. Selecting a table opens the existing anonymous observer view, even when the
   admin browser holds that table's host-seat cookie.
5. Link copying, refresh, empty state, errors, and confirmation work on phone and
   desktop layouts with accessible controls.
6. A connected player alone, observer alone, or both prevent deletion.
7. An admin observing in another tab also prevents deletion.
8. Occupied seats without live connections do not prevent confirmed deletion.
9. A connection established after listing but before deletion causes rejection.
   A pending connection completing after deletion is rejected without leaking
   state or recreating cached entries.
10. Successful deletion removes all dependent database records and cancels
    timers; stale links and reconnects fail clearly.
11. A simulated database failure preserves the table and its records without
    displaying success.
12. Existing automatic cleanup, anonymous joining/observation, host-seat
    permissions, private-card filtering, and gameplay remain unchanged.

Add focused coverage to the existing server, observer, and table-cleanup test
suites where appropriate. Run targeted tests, then `npm test` and
`npm run build`, followed by a browser check of the admin workflow.

## Out of Scope

- Public table browsing or searching.
- Ended-table administration or retention changes.
- Force deletion or kicking connected users.
- Admin takeover, remote player control, or private-card visibility.
- Bulk deletion, recovery/undo, or archival exports.
- Multi-instance presence tracking.
