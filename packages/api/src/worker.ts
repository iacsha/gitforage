// gitforage accounts API: GitHub sign-in, then per-account prefs and Keep/Skip marks in D1.
// Zero runtime dependencies: Web Crypto, fetch and the D1 binding only. The GitHub token is
// used for one GET /user call and then dropped: it is never stored and never logged.
//
// Threat-model references (T1..T13) point at the design note's table.

import { pkceChallenge, randomToken, safeEqual, sha256, TOKEN_RE } from "./crypto.ts";
import {
  CALLBACK_PATH, clearSessionCookie, clearStateCookie, empty, error, json, readCookie, readJson, redirect, SESSION_COOKIE,
  SESSION_MAX_AGE, sessionCookie, STATE_COOKIE, STATE_MAX_AGE, stateCookie, withCors,
} from "./http.ts";
import type { Env, ExecutionContext } from "./types.ts";
import { isMark, isSafeFullName, LIMITS, parseGitHubUser, parsePrefs, safeReturnTo, type GitHubUser } from "./validate.ts";

export type { Env } from "./types.ts";

export const GITHUB_AUTHORIZE = "https://github.com/login/oauth/authorize";
export const GITHUB_TOKEN = "https://github.com/login/oauth/access_token";
export const GITHUB_USER = "https://api.github.com/user";
const USER_AGENT = "gitforage-api";
const GITHUB_TIMEOUT_MS = 10_000;
/** Where a failed sign-in lands on the site. A fixed path: no request input is reflected. */
export const SIGNIN_FAILED_PATH = "/?signin=failed";
const CODE_RE = /^[A-Za-z0-9_-]{1,128}$/;
const WRITE_METHODS = new Set(["POST", "PUT", "DELETE"]);
const PREFLIGHT_METHODS = ["GET", "POST", "PUT", "DELETE"];
const PREFLIGHT_HEADERS = ["content-type", "x-gitforage"];

export interface Deps {
  /** Outbound fetch, injected so tests can stand in for GitHub. */
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  /** Clock in epoch milliseconds. */
  now: () => number;
}

interface Session {
  hash: string;
  github_id: number;
}

type Handler = (req: Request, env: Env, ctx: ExecutionContext) => Promise<Response>;

/** Build the Worker. The default export uses the global fetch and clock. */
export function createWorker(over: Partial<Deps> = {}): { fetch: Handler } {
  const deps: Deps = { fetch: over.fetch ?? ((url, init) => fetch(url, init)), now: over.now ?? Date.now };
  return {
    async fetch(req, env) {
      if (!configured(env)) return error(500, "misconfigured");
      const origin = req.headers.get("Origin");
      const fromSite = origin !== null && origin === env.SITE_ORIGIN;
      let res: Response;
      try {
        res = await route(req, env, deps, fromSite);
      } catch {
        // Never echo internals: the message could carry request data.
        res = error(500, "internal");
      }
      return fromSite ? withCors(res, env.SITE_ORIGIN) : res;
    },
  };
}

export default createWorker();

function configured(env: Env): boolean {
  const isOrigin = (s: unknown) => {
    if (typeof s !== "string") return false;
    try {
      const u = new URL(s);
      return u.protocol === "https:" && u.origin === s;
    } catch {
      return false;
    }
  };
  return !!env.DB && isOrigin(env.SITE_ORIGIN) && isOrigin(env.API_ORIGIN) && !!env.GITHUB_CLIENT_ID && !!env.GITHUB_CLIENT_SECRET;
}

async function route(req: Request, env: Env, deps: Deps, fromSite: boolean): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  const method = req.method.toUpperCase();

  if (method === "OPTIONS") return preflight(req, fromSite);

  // T4: anything that changes data needs the exact site Origin and the custom header,
  // which a cross-site form or a simple request cannot send without a preflight.
  if (WRITE_METHODS.has(method)) {
    if (!fromSite || req.headers.get("X-Gitforage") !== "1") return error(403, "forbidden");
    const limited = await rateLimit(env, `ip:${clientIp(req)}`);
    if (limited) return limited;
  }

  if (path === "/auth/login") return method === "GET" ? login(req, url, env, deps) : error(405, "method");
  if (path === CALLBACK_PATH) return method === "GET" ? callback(req, url, env, deps) : error(405, "method");
  if (path === "/auth/logout") return method === "POST" ? logout(req, env, deps, false) : error(405, "method");
  if (path === "/auth/logout-all") return method === "POST" ? logout(req, env, deps, true) : error(405, "method");

  if (path === "/me" || path.startsWith("/me/")) {
    if (method !== "GET" && !WRITE_METHODS.has(method)) return error(405, "method");
    const session = await currentSession(req, env, deps);
    // T10: every /me route reads only the session owner's rows.
    if (!session) return error(401, "unauthenticated", [clearSessionCookie()]);
    if (WRITE_METHODS.has(method)) {
      const limited = await rateLimit(env, `session:${session.hash}`);
      if (limited) return limited;
    }
    if (path === "/me") {
      if (method === "GET") return me(env, session);
      if (method === "DELETE") return deleteAccount(env, session);
      return error(405, "method");
    }
    if (path === "/me/prefs") return method === "PUT" ? putPrefs(req, env, deps, session) : error(405, "method");
    if (path === "/me/export") return method === "GET" ? exportAll(env, deps, session) : error(405, "method");
    if (path.startsWith("/me/marks/")) {
      const full = path.slice("/me/marks/".length);
      if (!isSafeFullName(full)) return error(400, "repo");
      if (method === "PUT") return putMark(req, env, deps, session, full);
      if (method === "DELETE") return deleteMark(env, session, full);
      return error(405, "method");
    }
  }
  return error(404, "not_found");
}

function preflight(req: Request, fromSite: boolean): Response {
  const want = (req.headers.get("Access-Control-Request-Method") ?? "").toUpperCase();
  const asked = (req.headers.get("Access-Control-Request-Headers") ?? "")
    .split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  if (!fromSite || !PREFLIGHT_METHODS.includes(want) || !asked.every((h) => PREFLIGHT_HEADERS.includes(h))) {
    return error(403, "forbidden");
  }
  return empty(204, {
    "Access-Control-Allow-Methods": PREFLIGHT_METHODS.join(", "),
    "Access-Control-Allow-Headers": "Content-Type, X-Gitforage",
    "Access-Control-Max-Age": "600",
  });
}

const clientIp = (req: Request) => req.headers.get("CF-Connecting-IP") ?? "unknown";

/** T7: per-IP and per-session write limits. Skipped when no binding is configured; fails closed if the binding errors. */
async function rateLimit(env: Env, key: string): Promise<Response | null> {
  if (!env.RATE_LIMITER) return null;
  try {
    const { success } = await env.RATE_LIMITER.limit({ key });
    return success ? null : error(429, "rate_limited");
  } catch {
    return error(503, "rate_limiter_unavailable");
  }
}

// ---------- auth ----------

const redirectUri = (env: Env) => env.API_ORIGIN + CALLBACK_PATH;

/** T1/T2: start the OAuth web flow with a random state (cookie + server row) and PKCE S256. */
async function login(req: Request, url: URL, env: Env, deps: Deps): Promise<Response> {
  const limited = await rateLimit(env, `ip:${clientIp(req)}`);
  if (limited) return limited;
  const now = deps.now();
  const state = randomToken();
  const verifier = randomToken();
  const returnTo = safeReturnTo(url.searchParams.get("return_to"), env.SITE_ORIGIN);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM oauth_states WHERE expires_at <= ?").bind(now),
    env.DB.prepare("INSERT INTO oauth_states (state_hash, verifier, return_to, expires_at) VALUES (?, ?, ?, ?)")
      .bind(await sha256(state), verifier, returnTo, now + STATE_MAX_AGE * 1000),
  ]);
  const gh = new URL(GITHUB_AUTHORIZE);
  gh.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
  gh.searchParams.set("redirect_uri", redirectUri(env));
  gh.searchParams.set("state", state);
  gh.searchParams.set("code_challenge", await pkceChallenge(verifier));
  gh.searchParams.set("code_challenge_method", "S256");
  // No `scope` parameter: GitHub then grants read-only access to public profile data (T9).
  return redirect(gh.href, [stateCookie(state)]);
}

/** T1/T3/T9: check state, exchange the code with the PKCE verifier, read the user once, drop the token. */
/** Why a sign-in failed. A fixed set, so a log line can never carry request input. */
export type SigninFail =
  | "no_state_cookie" | "state_mismatch" | "bad_code" | "state_unknown" | "state_expired"
  | "github_token_http" | "github_token_error" | "github_user_http" | "github_network";

/** One log line per failed sign-in: the reason plus a GitHub status or error name. Never a code, state or token. */
export function logSigninFail(why: SigninFail, detail?: number | string): void {
  console.log(JSON.stringify({ event: "signin_failed", why, ...(detail === undefined ? {} : { detail }) }));
}

/** GitHub's OAuth error names are short snake_case words; anything else is logged as "other". */
const githubErrorName = (v: unknown): string => (typeof v === "string" && /^[a-z_]{1,40}$/.test(v) ? v : "other");

async function callback(req: Request, url: URL, env: Env, deps: Deps): Promise<Response> {
  // Any failure sends the browser back to a fixed page on the site; nothing from the request is reflected.
  // The reason goes only to the Worker log (see logSigninFail).
  const fail = (why: SigninFail, detail?: number | string) => {
    logSigninFail(why, detail);
    return redirect(env.SITE_ORIGIN + SIGNIN_FAILED_PATH, [clearStateCookie()]);
  };
  const state = url.searchParams.get("state");
  const code = url.searchParams.get("code");
  const cookieState = readCookie(req, STATE_COOKIE);
  if (!cookieState) return fail("no_state_cookie");
  if (!state || !TOKEN_RE.test(state) || !(await safeEqual(state, cookieState))) return fail("state_mismatch");
  if (!code || !CODE_RE.test(code)) return fail("bad_code");

  // Single use: the row is deleted as it is read, so a replayed callback finds nothing.
  const row = await env.DB.prepare("DELETE FROM oauth_states WHERE state_hash = ? RETURNING verifier, return_to, expires_at")
    .bind(await sha256(state)).first<{ verifier: string; return_to: string; expires_at: number }>();
  const now = deps.now();
  if (!row) return fail("state_unknown");
  if (row.expires_at <= now) return fail("state_expired");

  const gh = await githubUser(env, deps, code, row.verifier);
  if ("fail" in gh) return fail(gh.fail, gh.detail);
  const user = gh.user;

  const token = randomToken();
  const hash = await sha256(token);
  const old = readCookie(req, SESSION_COOKIE);
  const statements = [
    env.DB.prepare(
      "INSERT INTO users (github_id, login, avatar_url, created_at) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT (github_id) DO UPDATE SET login = excluded.login, avatar_url = excluded.avatar_url",
    ).bind(user.id, user.login, user.avatar_url, now),
    env.DB.prepare("DELETE FROM sessions WHERE github_id = ? AND expires_at <= ?").bind(user.id, now),
    env.DB.prepare("INSERT INTO sessions (hash, github_id, expires_at) VALUES (?, ?, ?)").bind(hash, user.id, now + SESSION_MAX_AGE * 1000),
  ];
  // Rotate: a session id this browser held before sign-in stops working.
  if (old && TOKEN_RE.test(old)) statements.push(env.DB.prepare("DELETE FROM sessions WHERE hash = ?").bind(await sha256(old)));
  await env.DB.batch(statements);
  return redirect(env.SITE_ORIGIN + safeReturnTo(row.return_to, env.SITE_ORIGIN), [sessionCookie(token), clearStateCookie()]);
}

type GitHubResult = { user: GitHubUser } | { fail: SigninFail; detail?: number | string };

async function githubUser(env: Env, deps: Deps, code: string, verifier: string): Promise<GitHubResult> {
  // Which call was running when something threw: logged with the error's type name only.
  let stage = "token";
  try {
    const tokenRes = await deps.fetch(GITHUB_TOKEN, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded", "User-Agent": USER_AGENT },
      body: new URLSearchParams({
        client_id: env.GITHUB_CLIENT_ID,
        client_secret: env.GITHUB_CLIENT_SECRET,
        code,
        redirect_uri: redirectUri(env),
        code_verifier: verifier,
      }),
      redirect: "manual", // Workers reject "error"; a 3xx then fails the .ok check below
      signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
    });
    if (!tokenRes.ok) return { fail: "github_token_http", detail: tokenRes.status };
    stage = "token_json";
    const body: unknown = await tokenRes.json();
    const fields = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
    const accessToken = fields.access_token;
    // GitHub answers 200 with {"error": "bad_verification_code"} and similar when it refuses the exchange.
    if (typeof accessToken !== "string" || accessToken.length === 0 || accessToken.length > 512)
      return { fail: "github_token_error", detail: githubErrorName(fields.error) };
    stage = "user";
    try {
      const userRes = await deps.fetch(GITHUB_USER, {
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${accessToken}`,
          "User-Agent": USER_AGENT,
          "X-GitHub-Api-Version": "2022-11-28",
        },
        redirect: "manual", // Workers reject "error"; a 3xx then fails the .ok check below
        signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
      });
      if (!userRes.ok) return { fail: "github_user_http", detail: userRes.status };
      const user = parseGitHubUser(await userRes.json());
      return user ? { user } : { fail: "github_user_http", detail: "unparsed" };
    } finally {
      // T9: the token is dead after its one use, whether or not /user answered.
      await revokeToken(env, deps, accessToken);
    }
  } catch (e) {
    // Network or parse failure. Only the stage and the error's type name are logged (never its
    // message), so a token or code cannot reach a log.
    const name = e instanceof Error && /^[A-Za-z]{1,40}$/.test(e.name) ? e.name : "other";
    return { fail: "github_network", detail: `${stage}:${name}` };
  }
}

export const githubRevokeUrl = (clientId: string) => `https://api.github.com/applications/${encodeURIComponent(clientId)}/token`;

/** Best effort: revoke the OAuth token at GitHub. A failure never blocks sign-in and is never logged. */
async function revokeToken(env: Env, deps: Deps, accessToken: string): Promise<void> {
  try {
    await deps.fetch(githubRevokeUrl(env.GITHUB_CLIENT_ID), {
      method: "DELETE",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Basic ${btoa(`${env.GITHUB_CLIENT_ID}:${env.GITHUB_CLIENT_SECRET}`)}`,
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT,
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify({ access_token: accessToken }),
      redirect: "manual", // Workers reject "error"; revoke is best effort either way
      signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
    });
  } catch {
    // Ignored on purpose: the token was already discarded, and revoking is a second line of defence.
  }
}

async function currentSession(req: Request, env: Env, deps: Deps): Promise<Session | null> {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token || !TOKEN_RE.test(token)) return null;
  const hash = await sha256(token);
  const row = await env.DB.prepare("SELECT github_id, expires_at FROM sessions WHERE hash = ?").bind(hash)
    .first<{ github_id: number; expires_at: number }>();
  if (!row) return null;
  if (row.expires_at <= deps.now()) {
    await env.DB.prepare("DELETE FROM sessions WHERE hash = ?").bind(hash).run();
    return null;
  }
  return { hash, github_id: row.github_id };
}

/** T3: logout deletes this session's row; logout-all deletes every row for the account. */
async function logout(req: Request, env: Env, deps: Deps, everywhere: boolean): Promise<Response> {
  const session = await currentSession(req, env, deps);
  if (session) {
    const limited = await rateLimit(env, `session:${session.hash}`);
    if (limited) return limited;
    if (everywhere) await env.DB.prepare("DELETE FROM sessions WHERE github_id = ?").bind(session.github_id).run();
    else await env.DB.prepare("DELETE FROM sessions WHERE hash = ?").bind(session.hash).run();
  }
  return json(200, { ok: true }, [clearSessionCookie()]);
}

// ---------- account data ----------

async function readPrefs(env: Env, id: number): Promise<{ json: string; updated_at: number } | null> {
  return env.DB.prepare("SELECT json, updated_at FROM prefs WHERE github_id = ?").bind(id).first<{ json: string; updated_at: number }>();
}

function parseStored(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

async function me(env: Env, s: Session): Promise<Response> {
  const user = await env.DB.prepare("SELECT login, avatar_url FROM users WHERE github_id = ?").bind(s.github_id)
    .first<{ login: string; avatar_url: string }>();
  if (!user) return error(401, "unauthenticated", [clearSessionCookie()]);
  const prefs = await readPrefs(env, s.github_id);
  const { results } = await env.DB.prepare("SELECT full_name, mark, updated_at FROM marks WHERE github_id = ? ORDER BY full_name")
    .bind(s.github_id).all<{ full_name: string; mark: string; updated_at: number }>();
  const marks: Record<string, { mark: string; updated_at: string }> = {};
  for (const r of results) marks[r.full_name] = { mark: r.mark, updated_at: iso(r.updated_at) };
  return json(200, { login: user.login, avatar_url: user.avatar_url, prefs: prefs ? parseStored(prefs.json) : null, marks });
}

async function putPrefs(req: Request, env: Env, deps: Deps, s: Session): Promise<Response> {
  const body = await readJson(req, LIMITS.bodyBytes);
  if (!body.ok) return body.res;
  const parsed = parsePrefs(body.value);
  if (!parsed.ok) return error(422, parsed.error);
  await env.DB.prepare(
    "INSERT INTO prefs (github_id, json, updated_at) VALUES (?, ?, ?) " +
    "ON CONFLICT (github_id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at",
  ).bind(s.github_id, JSON.stringify(parsed.prefs), deps.now()).run();
  return json(200, { ok: true, prefs: parsed.prefs });
}

async function putMark(req: Request, env: Env, deps: Deps, s: Session, full: string): Promise<Response> {
  const body = await readJson(req, LIMITS.bodyBytes);
  if (!body.ok) return body.res;
  const v = body.value;
  if (typeof v !== "object" || v === null || Array.isArray(v) || Object.keys(v).length !== 1 || !isMark((v as { mark?: unknown }).mark)) {
    return error(422, "mark");
  }
  const mark = (v as { mark: string }).mark;
  const now = deps.now();
  // An existing mark (matched case-insensitively) is updated in place; `share` is left alone.
  const updated = await env.DB.prepare("UPDATE marks SET full_name = ?, mark = ?, updated_at = ? WHERE github_id = ? AND full_name = ?")
    .bind(full, mark, now, s.github_id, full).run();
  if (!updated.meta.changes) {
    // A new mark is inserted only while the account is under the cap, in one statement.
    const inserted = await env.DB.prepare(
      "INSERT INTO marks (github_id, full_name, mark, updated_at) " +
      "SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM marks WHERE github_id = ?) < ? " +
      "ON CONFLICT (github_id, full_name) DO NOTHING",
    ).bind(s.github_id, full, mark, now, s.github_id, LIMITS.marks).run();
    if (!inserted.meta.changes) return error(409, "mark_limit");
  }
  return json(200, { ok: true, full_name: full, mark });
}

async function deleteMark(env: Env, s: Session, full: string): Promise<Response> {
  await env.DB.prepare("DELETE FROM marks WHERE github_id = ? AND full_name = ?").bind(s.github_id, full).run();
  return json(200, { ok: true });
}

const iso = (ms: number) => new Date(ms).toISOString();

/** T12: everything stored for the account. Session hashes are left out; their expiry times are listed. */
async function exportAll(env: Env, deps: Deps, s: Session): Promise<Response> {
  const user = await env.DB.prepare("SELECT github_id, login, avatar_url, created_at FROM users WHERE github_id = ?")
    .bind(s.github_id).first<{ github_id: number; login: string; avatar_url: string; created_at: number }>();
  if (!user) return error(401, "unauthenticated", [clearSessionCookie()]);
  const prefs = await readPrefs(env, s.github_id);
  const marks = await env.DB.prepare("SELECT full_name, mark, share, updated_at FROM marks WHERE github_id = ? ORDER BY full_name")
    .bind(s.github_id).all<{ full_name: string; mark: string; share: number; updated_at: number }>();
  const sessions = await env.DB.prepare("SELECT expires_at FROM sessions WHERE github_id = ? ORDER BY expires_at")
    .bind(s.github_id).all<{ expires_at: number }>();
  return json(200, {
    kind: "gitforage-account-export",
    version: 1,
    exported_at: iso(deps.now()),
    user: { github_id: user.github_id, login: user.login, avatar_url: user.avatar_url, created_at: iso(user.created_at) },
    prefs: prefs ? { ...(parseStored(prefs.json) as object), updated_at: iso(prefs.updated_at) } : null,
    marks: marks.results.map((m) => ({ full_name: m.full_name, mark: m.mark, share: m.share, updated_at: iso(m.updated_at) })),
    sessions: sessions.results.map((r) => ({ expires_at: iso(r.expires_at) })),
  });
}

/** Deletes the account and every row it owns in one batch (one transaction). */
async function deleteAccount(env: Env, s: Session): Promise<Response> {
  const id = s.github_id;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM marks WHERE github_id = ?").bind(id),
    env.DB.prepare("DELETE FROM prefs WHERE github_id = ?").bind(id),
    env.DB.prepare("DELETE FROM sessions WHERE github_id = ?").bind(id),
    env.DB.prepare("DELETE FROM users WHERE github_id = ?").bind(id),
  ]);
  return json(200, { ok: true, deleted: true }, [clearSessionCookie()]);
}
