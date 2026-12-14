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
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const production = env.NODE_ENV === 'production';
  return {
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
