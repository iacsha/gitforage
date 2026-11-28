// Minimal hand-written shapes for the Cloudflare runtime pieces the Worker uses, so the
// package needs no @cloudflare/workers-types dependency. Only what is called is declared.

export interface D1Meta {
  changes?: number;
  [key: string]: unknown;
}

export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: D1Meta;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

export interface D1Database {
  prepare(sql: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<D1Result[]>;
}

/** The Workers rate-limit binding: `limit({ key })` resolves `{ success: false }` when over. */
export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

export interface Env {
  DB: D1Database;
  /** The site, e.g. https://gitforage.dev. The only origin allowed to call the API. */
  SITE_ORIGIN: string;
  /** This API's own origin, e.g. https://api.gitforage.dev. The OAuth callback lives here. */
  API_ORIGIN: string;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  /** Optional: when absent, rate limiting is skipped. */
  RATE_LIMITER?: RateLimiter;
}
