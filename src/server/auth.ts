import crypto from 'node:crypto';

/** 128-bit URL-safe random identifier (invite links, internal ids). */
export function randomId(bytes = 16): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

/** High-entropy seat credential. Only its hash is stored server-side. */
export function newCredential(): string {
  return crypto.randomBytes(32).toString('base64url');
}

// A fast hash is sufficient because credentials carry 256 bits of entropy.
export function hashCredential(credential: string): string {
  return crypto.createHash('sha256').update(credential).digest('hex');
}

export function seatCookieName(inviteId: string): string {
  return `th_${inviteId}`;
}

export const TABLE_NUMBER_MIN = 100_000;
export const TABLE_NUMBER_MAX = 999_999;

/** Random six-digit table number (no leading zero) used in invite and observer links. */
export function randomTableNumber(): string {
  return String(crypto.randomInt(TABLE_NUMBER_MIN, TABLE_NUMBER_MAX + 1));
}

/** A six-digit table number, or a legacy random invite id from before table numbers. */
export function isInviteId(value: unknown): value is string {
  return typeof value === 'string' && (/^[1-9]\d{5}$/.test(value) || /^[A-Za-z0-9_-]{16,64}$/.test(value));
}

/** Admin cookie; cannot collide with seat cookies (`th_<six digits>` or `th_<16+ chars>`). */
export const ADMIN_COOKIE = 'th_admin';
export const ADMIN_SESSION_MS = 12 * 60 * 60 * 1000;
const MAX_ADMIN_SESSIONS = 100;

function digest(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Sessions for the single configured admin, kept in memory only (a restart signs everyone out).
 * Only token hashes are stored. Each session expires a fixed time after login.
 */
export class AdminSessions {
  private sessions = new Map<string, number>();
  private usernameDigest: Buffer;
  private passwordDigest: Buffer;

  constructor(
    username: string,
    password: string,
    private options: { now?: () => number; sessionMs?: number } = {},
  ) {
    this.usernameDigest = digest(username);
    this.passwordDigest = digest(password);
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  /** Timing-safe: comparing fixed-length digests hides the length and content of both values. */
  verify(username: unknown, password: unknown): boolean {
    if (typeof username !== 'string' || typeof password !== 'string') return false;
    const userOk = crypto.timingSafeEqual(digest(username), this.usernameDigest);
    const passOk = crypto.timingSafeEqual(digest(password), this.passwordDigest);
    return userOk && passOk;
  }

  /** Returns a new session token, or null when the credentials are wrong. */
  login(username: unknown, password: unknown): { token: string; expiresAt: number } | null {
    if (!this.verify(username, password)) return null;
    this.sweep();
    if (this.sessions.size >= MAX_ADMIN_SESSIONS) {
      // Oldest first: Map keeps insertion order.
      this.sessions.delete(this.sessions.keys().next().value!);
    }
    const token = crypto.randomBytes(32).toString('base64url');
    const expiresAt = this.now() + (this.options.sessionMs ?? ADMIN_SESSION_MS);
    this.sessions.set(hashCredential(token), expiresAt);
    return { token, expiresAt };
  }

  /** Expiry time of a valid session, or null for missing, unknown, revoked or expired tokens. */
  validate(token: string | undefined): number | null {
    if (!token) return null;
    const key = hashCredential(token);
    const expiresAt = this.sessions.get(key);
    if (expiresAt === undefined) return null;
    if (expiresAt <= this.now()) {
      this.sessions.delete(key);
      return null;
    }
    return expiresAt;
  }

  revoke(token: string | undefined): void {
    if (token) this.sessions.delete(hashCredential(token));
  }

  /** Remove expired sessions so the store cannot grow without bound. */
  sweep(): void {
    const now = this.now();
    for (const [key, expiresAt] of this.sessions) if (expiresAt <= now) this.sessions.delete(key);
  }

  get size(): number {
    return this.sessions.size;
  }
}
