import { describe, expect, it } from 'vitest';
import { AdminSessions } from '../src/server/auth';
import { ConfigError, loadConfig } from '../src/server/config';

describe('admin configuration', () => {
  it('fails clearly when either credential is missing or empty, without revealing values', () => {
    const check = (env: Record<string, string>) => () => loadConfig(env);
    expect(check({})).toThrow(/ADMIN_USERNAME and ADMIN_PASSWORD/);
    expect(check({ ADMIN_USERNAME: 'boss' })).toThrow(/Missing required admin configuration: ADMIN_PASSWORD\./);
    expect(check({ ADMIN_USERNAME: ' ', ADMIN_PASSWORD: 'secret-pass' })).toThrow(ConfigError);
    try {
      loadConfig({ ADMIN_USERNAME: 'boss', ADMIN_PASSWORD: '' });
    } catch (err) {
      expect((err as Error).message).not.toContain('boss');
    }
    expect(loadConfig({ ADMIN_USERNAME: 'boss', ADMIN_PASSWORD: 'secret-pass' })).toMatchObject({
      adminUsername: 'boss',
      adminPassword: 'secret-pass',
    });
  });
});

describe('admin sessions', () => {
  it('expire at exactly their absolute lifetime and are swept from memory', () => {
    let now = 1_000;
    const sessions = new AdminSessions('boss', 'secret-pass', { now: () => now, sessionMs: 100 });
    expect(sessions.login('boss', 'wrong')).toBeNull();
    const a = sessions.login('boss', 'secret-pass')!;
    expect(a.expiresAt).toBe(1_100);
    now = 1_099;
    expect(sessions.validate(a.token)).toBe(1_100);
    now = 1_100;
    expect(sessions.validate(a.token)).toBeNull();

    sessions.login('boss', 'secret-pass');
    sessions.login('boss', 'secret-pass');
    expect(sessions.size).toBe(2);
    now = 5_000;
    sessions.sweep();
    expect(sessions.size).toBe(0);
  });

  it('revokes only the given session and caps how many are kept', () => {
    const sessions = new AdminSessions('boss', 'secret-pass');
    const a = sessions.login('boss', 'secret-pass')!;
    const b = sessions.login('boss', 'secret-pass')!;
    sessions.revoke(a.token);
    expect(sessions.validate(a.token)).toBeNull();
    expect(sessions.validate(b.token)).not.toBeNull();
    for (let i = 0; i < 150; i++) sessions.login('boss', 'secret-pass');
    expect(sessions.size).toBe(100);
    expect(sessions.validate(b.token)).toBeNull(); // the oldest are dropped first
  });
});
