import path from 'node:path';

export interface ServerConfig {
  port: number;
  databasePath: string;
  /** Extra origins allowed in addition to same-origin requests (e.g. the Vite dev server). */
  allowedOrigins: string[];
  cookieSecure: boolean;
  trustProxy: boolean;
  /** Pause between a completed hand and the next deal so players can read the result. */
  nextHandDelayMs: number;
  /** Directory with the built client, or null to serve the API only. */
  clientDir: string | null;
  /** The single admin allowed to create tables. Required; there are no defaults. */
  adminUsername: string;
  adminPassword: string;
}

export class ConfigError extends Error {}

/** Throws ConfigError unless both admin credentials are non-empty. Never includes their values. */
export function requireAdminCredentials(username: unknown, password: unknown): { adminUsername: string; adminPassword: string } {
  const missing = [
    ['ADMIN_USERNAME', username],
    ['ADMIN_PASSWORD', password],
  ]
    .filter(([, value]) => typeof value !== 'string' || value.trim() === '')
    .map(([name]) => name);
  if (missing.length) {
    throw new ConfigError(
      `Missing required admin configuration: ${missing.join(' and ')}. Set them in the server environment; ` +
        'there are no default credentials.',
    );
  }
  return { adminUsername: username as string, adminPassword: password as string };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const production = env.NODE_ENV === 'production';
  return {
    ...requireAdminCredentials(env.ADMIN_USERNAME, env.ADMIN_PASSWORD),
    port: Number(env.PORT ?? 3001),
    databasePath: path.resolve(env.DATABASE_PATH ?? 'data/holdem.sqlite'),
    allowedOrigins: (env.ALLOWED_ORIGINS ?? (production ? '' : 'http://localhost:5173'))
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean),
    cookieSecure: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : production,
    trustProxy: env.TRUST_PROXY === 'true',
    nextHandDelayMs: Number(env.NEXT_HAND_DELAY_MS ?? 5000),
    clientDir: production ? path.resolve(env.CLIENT_DIR ?? 'dist/client') : null,
  };
}
