import express, { type NextFunction, type Request, type Response } from 'express';
import { parseCookie, stringifySetCookie } from 'cookie';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Server as SocketServer, type Socket } from 'socket.io';
import { ADMIN_COOKIE, ADMIN_SESSION_MS, AdminSessions, isInviteId, seatCookieName } from './auth';
import { requireAdminCredentials, type ServerConfig } from './config';
import { openDatabase, type DB } from './db';
import { RequestError, TableService } from './tableService';
import type { AdminTablesResponse, OpenTablesResponse } from '../shared/types';

export interface AppServer {
  httpServer: http.Server;
  service: TableService;
  db: DB;
  listen(port?: number): Promise<number>;
  close(): Promise<void>;
}

type Options = Pick<
  ServerConfig,
  'databasePath' | 'allowedOrigins' | 'cookieSecure' | 'trustProxy' | 'nextHandDelayMs' | 'clientDir' | 'adminUsername' | 'adminPassword'
> & {
  log?: (message: string) => void;
  /** Player commands allowed per 5-second window (abuse protection; humans act far slower). */
  commandsPer5s?: number;
  /** How often expired ended tables are purged. Defaults to hourly. */
  cleanupIntervalMs?: number;
  /** Admin login attempts allowed per client address every 15 minutes. Defaults to 10. */
  loginAttemptsPer15Min?: number;
  /** Absolute admin session lifetime. Defaults to 12 hours (overridable for tests). */
  adminSessionMs?: number;
  /** Milliseconds per second of turn time; tests shrink it. Defaults to 1000. */
  secondMs?: number;
};

/** Simple fixed-window limiter keyed by client address. */
function rateLimiter(limit: number, windowMs: number) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (key: string): boolean => {
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      if (hits.size > 10_000) hits.clear();
      hits.set(key, { count: 1, resetAt: now + windowMs });
      return true;
    }
    entry.count++;
    return entry.count <= limit;
  };
}

export function createAppServer(options: Options): AppServer {
  const log = options.log ?? ((m: string) => console.log(m));
  const { adminUsername, adminPassword } = requireAdminCredentials(options.adminUsername, options.adminPassword);
  const adminSessionMs = options.adminSessionMs ?? ADMIN_SESSION_MS;
  const admins = new AdminSessions(adminUsername, adminPassword, { sessionMs: adminSessionMs });
  const sweepAdmins = setInterval(() => admins.sweep(), 10 * 60 * 1000);
  sweepAdmins.unref();
  const db = openDatabase(options.databasePath);
  const service = new TableService(db, { nextHandDelayMs: options.nextHandDelayMs, secondMs: options.secondMs, log });
  service.recoverAfterRestart();
  // Purges ended tables older than 24 hours at startup, then hourly; stopped by service.close().
  service.startCleanup(options.cleanupIntervalMs ?? 60 * 60 * 1000);

  const isAllowedOrigin = (origin: string | undefined, host: string | undefined): boolean => {
    if (!origin) return true; // Non-browser clients; browsers always send Origin on cross-site requests.
    if (options.allowedOrigins.includes(origin)) return true;
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  };

  const app = express();
  app.disable('x-powered-by');
  if (options.trustProxy) app.set('trust proxy', 1);

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    if (options.clientDir) {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
      );
    }
    next();
  });

  const writeLimit = rateLimiter(30, 60_000);
  const readLimit = rateLimiter(240, 60_000);

  const api = express.Router();
  api.use(express.json({ limit: '4kb' }));
  api.use((req, res, next) => {
    const limited = req.method === 'GET' ? readLimit : writeLimit;
    if (!limited(req.ip ?? 'unknown')) return void res.status(429).json({ error: 'Too many requests' });
    if (req.method !== 'GET') {
      if (!isAllowedOrigin(req.headers.origin, req.headers.host)) {
        return void res.status(403).json({ error: 'Origin not allowed' });
      }
      // Requiring JSON blocks simple cross-site form submissions.
      if (!req.is('application/json')) return void res.status(415).json({ error: 'Expected JSON' });
    }
    next();
  });

  const credentialFor = (req: Request, inviteId: string): string | undefined =>
    parseCookie(req.headers.cookie ?? '')[seatCookieName(inviteId)];

  const setSeatCookie = (res: Response, inviteId: string, credential: string) => {
    res.append(
      'Set-Cookie',
      stringifySetCookie({
        name: seatCookieName(inviteId),
        value: credential,
        httpOnly: true,
        secure: options.cookieSecure,
        sameSite: 'strict',
        path: '/',
        maxAge: 60 * 60 * 24 * 90,
      }),
    );
  };

  const inviteParam = (req: Request): string => {
    const invite = req.params.invite;
    if (!isInviteId(invite)) throw new RequestError(404, 'This invite link is not valid');
    return invite;
  };

  // ---- Admin authentication (only table creation requires it) --------------

  const loginLimit = rateLimiter(options.loginAttemptsPer15Min ?? 10, 15 * 60_000);
  const adminToken = (req: Request): string | undefined => parseCookie(req.headers.cookie ?? '')[ADMIN_COOKIE];
  const setAdminCookie = (res: Response, value: string, maxAgeSeconds: number) => {
    res.append(
      'Set-Cookie',
      stringifySetCookie({
        name: ADMIN_COOKIE,
        value,
        httpOnly: true,
        secure: options.cookieSecure,
        sameSite: 'strict',
        path: '/',
        maxAge: maxAgeSeconds,
      }),
    );
  };

  api.use('/auth', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  api.post('/auth/login', (req, res) => {
    if (!loginLimit(req.ip ?? 'unknown')) {
      return void res.status(429).json({ error: 'Too many login attempts. Wait a few minutes and try again.' });
    }
    const session = admins.login(req.body?.username, req.body?.password);
    if (!session) {
      log('Admin login failed');
      throw new RequestError(401, 'Invalid username or password');
    }
    log('Admin logged in');
    setAdminCookie(res, session.token, Math.floor(adminSessionMs / 1000));
    res.json({ authenticated: true, expiresAt: new Date(session.expiresAt).toISOString() });
  });

  api.get('/auth/session', (req, res) => {
    const expiresAt = admins.validate(adminToken(req));
    res.json(expiresAt ? { authenticated: true, expiresAt: new Date(expiresAt).toISOString() } : { authenticated: false });
  });

  api.post('/auth/logout', (req, res) => {
    // Seat cookies and live connections are deliberately left alone.
    admins.revoke(adminToken(req));
    setAdminCookie(res, '', 0);
    res.json({ authenticated: false });
  });

  // ---- Admin table management (admin session required, checked before any lookup) ----

  api.use('/admin', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!admins.validate(adminToken(req))) {
      return void res.status(401).json({ error: 'Admin login required. Your session may have expired; please log in again.' });
    }
    next();
  });

  api.get('/admin/tables', (_req, res) => {
    const body: AdminTablesResponse = { tables: service.listOpenTables() };
    res.json(body);
  });

  api.delete('/admin/tables/:invite', (req, res) => {
    service.deleteOpenTable(inviteParam(req));
    res.status(204).end();
  });

  api.get('/tables', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const tables = service.listOpenTables().map(({ createdAt, occupiedSeats, maxSeats, connectedPlayers, playerPath, observerPath }) => ({
      createdAt, occupiedSeats, maxSeats, connectedPlayers, playerPath, observerPath,
    }));
    const body: OpenTablesResponse = { tables };
    res.json(body);
  });

  api.post('/tables', (req, res) => {
    // Checked before anything is validated or written, so a rejected request leaves no table or seat behind.
    if (!admins.validate(adminToken(req))) {
      throw new RequestError(401, 'Admin login required to create a table. Your session may have expired; please log in again.');
    }
    const { hostName, startingStack, smallBlind, bigBlind, allowRebuys, turnSeconds } = req.body ?? {};
    const { inviteId, credential } = service.createTable(hostName, { startingStack, smallBlind, bigBlind, allowRebuys, turnSeconds });
    setSeatCookie(res, inviteId, credential);
    res.status(201).json({ inviteId });
  });

  api.get('/tables/:invite', (req, res) => {
    const invite = inviteParam(req);
    res.json(service.tableInfo(invite, credentialFor(req, invite)));
  });

  api.post('/tables/:invite/join', (req, res) => {
    const invite = inviteParam(req);
    const { credential } = service.joinTable(invite, req.body?.name, credentialFor(req, invite));
    setSeatCookie(res, invite, credential);
    res.status(201).json({ ok: true });
  });

  api.get('/tables/:invite/results', (req, res) => {
    const invite = inviteParam(req);
    if (!service.tableIdFor(invite)) throw new RequestError(404, 'Table not found');
    const credential = credentialFor(req, invite);
    const seated = credential ? service.authenticate(invite, credential) : null;
    // An invite link alone does not grant access to results.
    if (!seated) throw new RequestError(403, 'Only players at this table can view its results');
    res.json(service.results(seated.tableId));
  });

  api.use((req, res) => void res.status(404).json({ error: 'Not found' }));
  api.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof RequestError) return void res.status(err.status).json({ error: err.message });
    const status = (err as { status?: number }).status;
    if (status && status >= 400 && status < 500) return void res.status(status).json({ error: 'Bad request' });
    log(`Request failed: ${(err as Error).message}`);
    res.status(500).json({ error: 'Something went wrong' });
  });
  app.use('/api', api);

  if (options.clientDir && fs.existsSync(options.clientDir)) {
    const clientDir = options.clientDir;
    app.use(express.static(clientDir, { index: false }));
    app.get(['/', '/t/:invite', '/t/:invite/history', '/observe/:invite'], (_req, res) => res.sendFile(path.join(clientDir, 'index.html')));
  }

  const httpServer = http.createServer(app);
  const io = new SocketServer(httpServer, {
    maxHttpBufferSize: 4096,
    serveClient: false,
    allowRequest: (req, callback) => callback(null, isAllowedOrigin(req.headers.origin, req.headers.host)),
  });

  io.use((socket, next) => {
    const invite = socket.handshake.auth?.invite;
    if (!isInviteId(invite)) return next(new Error('invalid-table'));
    if (socket.handshake.auth?.observer === true) {
      // Observers need only the table link; they get a read-only view without hole cards.
      const tableId = service.tableIdFor(invite);
      if (!tableId) return next(new Error('invalid-table'));
      socket.data.tableId = tableId;
      socket.data.observer = true;
      return next();
    }
    const credential = parseCookie(socket.request.headers.cookie ?? '')[seatCookieName(invite)];
    const seated = credential ? service.authenticate(invite, credential) : null;
    if (!seated) return next(new Error(service.tableIdFor(invite) ? 'not-seated' : 'invalid-table'));
    if (seated.left) return next(new Error('left-table'));
    socket.data.tableId = seated.tableId;
    socket.data.playerId = seated.playerId;
    next();
  });

  io.on('connection', (socket: Socket) => {
    const conn = {
      emit: (event: string, payload?: unknown) => void socket.emit(event, payload),
      disconnect: () => void socket.disconnect(true),
    };

    if (socket.data.observer) {
      const tableId = socket.data.tableId as string;
      try {
        const joined = service.connectObserver(tableId, conn);
        if (joined !== 'ok') {
          // 'missing': the table was deleted after the handshake; the client's reconnect then gets invalid-table.
          if (joined === 'full') socket.emit('observer-full');
          socket.disconnect(true);
          return;
        }
      } catch (err) {
        log(`Observer connect failed: ${(err as Error).message}`);
        socket.disconnect(true);
        return;
      }
      socket.on('command', (_raw: unknown, ack?: unknown) => {
        if (typeof ack === 'function') ack({ ok: false, code: 'forbidden', error: 'Observers cannot act' });
      });
      socket.on('sync', (ack?: unknown) => {
        if (typeof ack === 'function') ack(service.observerView(tableId));
      });
      socket.on('disconnect', () => service.disconnectObserver(tableId, conn));
      return;
    }

    const { tableId, playerId } = socket.data as { tableId: string; playerId: string };
    const commandLimit = rateLimiter(options.commandsPer5s ?? 20, 5_000);
    if (!service.connect(tableId, playerId, conn)) {
      socket.disconnect(true);
      return;
    }

    socket.on('command', (raw: unknown, ack?: unknown) => {
      if (typeof ack !== 'function') return;
      if (!service.isCurrentConnection(tableId, playerId, conn)) {
        return ack({ ok: false, code: 'forbidden', error: 'This seat is active in another window' });
      }
      if (!commandLimit(playerId)) return ack({ ok: false, code: 'unavailable', error: 'Slow down' });
      try {
        ack(service.handleCommand(tableId, playerId, raw));
      } catch (err) {
        log(`Command failed: ${(err as Error).message}`);
        ack({ ok: false, code: 'unavailable', error: 'Something went wrong' });
      }
    });

    socket.on('sync', (ack?: unknown) => {
      if (typeof ack !== 'function' || !service.isCurrentConnection(tableId, playerId, conn)) return;
      ack(service.viewFor(tableId, playerId));
    });

    socket.on('disconnect', () => service.disconnect(tableId, playerId, conn));
  });

  return {
    httpServer,
    service,
    db,
    listen: (port = 0) =>
      new Promise((resolve) => {
        httpServer.listen(port, () => {
          const address = httpServer.address();
          resolve(typeof address === 'object' && address ? address.port : port);
        });
      }),
    close: async () => {
      clearInterval(sweepAdmins);
      service.close();
      await new Promise<void>((resolve) => io.close(() => resolve()));
      if (httpServer.listening) await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      db.close();
    },
  };
}
