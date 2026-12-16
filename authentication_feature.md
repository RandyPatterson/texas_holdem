# Authentication Feature Plan

Status: Approved 2026-12-16. Implementation not started.

This is a standalone milestone before Phase 3 of [PLAN.md](./PLAN.md).

## Goal

Add simple authentication for one admin whose username and password come from
server configuration. Only the authenticated admin can create tables. Players
and observers do not need admin accounts or login.

## Access Rules

Admin login protects table creation only, as confirmed during planning.

| Action | Required access |
| --- | --- |
| Create a table | Active admin session. |
| Join an available seat | No admin login; retain existing join rules. |
| Observe a table | No login. |
| Play or reconnect | Existing player-seat cookie. |
| Use host controls | Existing host-seat cookie, even after admin logout or expiry. |
| View saved results | Existing participant authorization. |

Admin login does not grant access to other players' cards, seats, or table
controls. Creating a table still seats its creator as the host using the existing
seat-credential mechanism.

## 1. Configuration

Extend [src/server/config.ts](./src/server/config.ts):

- Require `ADMIN_USERNAME` and `ADMIN_PASSWORD` through server environment
  configuration.
- Fail startup clearly if either value is missing or empty. Do not supply default
  credentials or fall back to unauthenticated creation.
- Never expose credentials in client bundles, API responses, logs, or committed
  configuration.
- Require a server restart to apply credential changes.

There is no registration, account database, password-reset flow, or additional
role system.

## 2. Admin Sessions and API Protection

Extend [src/server/auth.ts](./src/server/auth.ts) and
[src/server/app.ts](./src/server/app.ts):

- Add `POST /api/auth/login` to validate the configured credentials and issue an
  admin session.
- Add `GET /api/auth/session` to report whether the current browser has an active
  admin session, without exposing credentials or tokens.
- Add `POST /api/auth/logout` to revoke the current session server-side and clear
  its cookie.
- Generate cryptographically random session tokens and store only token hashes
  in server memory.
- Use a separate admin cookie with `HttpOnly`, `SameSite=Strict`, and `Secure`
  over HTTPS, following the existing local-development cookie configuration.
- Use a fixed 12-hour absolute session expiry. Server restart invalidates all
  admin sessions.
- Expire and clean up session records so the in-memory store does not grow
  indefinitely.
- Use timing-safe credential verification, generic invalid-login errors, and a
  dedicated login rate limit.
- Apply existing JSON and origin protections to authentication writes and
  disable caching of authentication responses.
- Require a valid admin session before `POST /api/tables` creates any database
  records or seat credentials. Return `401` when authentication is missing or
  invalid.

Keep admin sessions separate from player-seat credentials. Admin logout or
expiry must not clear seat cookies, disconnect players, or revoke host-seat
permissions.

No database migration or poker-engine changes are required.

## 3. User Interface

Update [src/client/App.tsx](./src/client/App.tsx) and
[src/client/api.ts](./src/client/api.ts):

- Check admin session status when displaying the home page.
- Show an admin login form when signed out.
- Show the existing create-table form and a logout button when signed in.
- Handle session expiry with a clear login-required message.
- Surface invalid-login, rate-limit, and network errors explicitly.
- Keep player and observer links accessible without admin login.
- Never store the admin password or session token in browser storage.
- Never clear player-seat cookies during admin logout.

Hiding the create-table form is a convenience; the server-side authorization
check is mandatory.

## 4. Verification

Add focused authentication tests and update existing integration-test fixtures
that create tables to authenticate first.

Cover:

- Startup rejects missing or empty admin configuration.
- Correct credentials establish an admin session; incorrect credentials do not.
- Missing, forged, expired, logged-out, and pre-restart sessions cannot create
  tables.
- Rejected table creation leaves no table, host seat, or seat cookie behind.
- Authenticated table creation retains the existing host-seat behavior.
- Anonymous joining and observation still work within existing table rules.
- Host controls and player reconnect still work after admin logout or expiry.
- Admin login alone does not grant access to another seat, its private cards,
  host controls, or participant-only results.
- Cookie flags, login throttling, and cross-origin rejection behave correctly.

Run targeted integration tests first, then `npm test` and `npm run build`.
Manually verify login, table creation, logout, and continued play, including
anonymous player and observer access.

## 5. Documentation and Deployment

Update [README.md](./README.md) with:

- Required admin configuration and secure local/deployment setup.
- Login, logout, session expiry, and restart behavior.
- The distinction between admin login and persistent player/host seats.
- Updated quick-start and container examples that supply required configuration
  without embedding real secrets.

Update the existing deployment configuration path to inject both credentials
securely. Do not bake credentials into images, print them in deployment output,
or commit secret values. Never deploy with an unauthenticated fallback.

## Exit Gate

- Only the configured admin with a valid session can create tables.
- Anonymous player and observer access remains available.
- Existing seat-based permissions, private-card filtering, and host controls are
  unchanged.
- Existing games and saved results require no migration.
- Authentication tests, the regression suite, and the production build pass.
- Setup and deployment documentation explains the required credentials and
  session lifecycle.

## Out of Scope

- Multiple admin accounts, registration, password reset, and account management.
- OAuth, external identity providers, and multi-factor authentication.
- Requiring admin login for gameplay, observation, or existing host controls.
- Admin takeover of existing tables or player seats.
- Changes to seating rules, game rules, saved-result access, or Phase 3 features.
