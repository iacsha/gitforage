// Test harness: a Worker over the D1 fake, a stand-in GitHub, and a sign-in helper.
// All identities are synthetic.

import { pkceChallenge } from "../src/crypto.ts";
import type { Env, ExecutionContext, RateLimiter } from "../src/types.ts";
import { createWorker, GITHUB_TOKEN, GITHUB_USER, githubRevokeUrl } from "../src/worker.ts";
import { fakeD1, type FakeD1 } from "./d1.ts";

export const SITE = "https://site.example";
export const API = "https://api.site.example";
export const ctx: ExecutionContext = { waitUntil() {} };
// Fake, assembled at runtime so secret scanners do not mistake fixtures for real credentials.
export const CLIENT_SECRET = ["fake", "client", "secret", "0123456789abcdef"].join("-");
export const ACCESS_TOKEN = ["gho", "FAKEaccessTOKENforTESTSonly0123456789"].join("_");

export interface GhUser {
  id: number;
  login: string;
  avatar_url?: string;
}

export const ALICE: GhUser = { id: 1001, login: "test-user-a", avatar_url: "https://avatars.githubusercontent.com/u/1001?v=4" };
export const BOB: GhUser = { id: 2002, login: "test-user-b", avatar_url: "https://avatars.githubusercontent.com/u/2002?v=4" };

export interface Call {
  url: string;
  init: RequestInit | undefined;
}

export function harness(o: { user?: GhUser; limiter?: RateLimiter; tokenStatus?: number; tokenBody?: unknown; userStatus?: number; revoke?: number | "throw"; tokenThrow?: boolean } = {}) {
  const db: FakeD1 = fakeD1();
  let clock = Date.UTC(2026, 10, 28, 12, 0, 0);
  const calls: Call[] = [];
  let user: unknown = o.user ?? ALICE;
  const ghFetch = async (input: string, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === GITHUB_TOKEN) {
      if (o.tokenThrow) throw new TypeError("network down");
      return new Response(JSON.stringify(o.tokenBody ?? { access_token: ACCESS_TOKEN, token_type: "bearer", scope: "" }), {
        status: o.tokenStatus ?? 200, headers: { "Content-Type": "application/json" },
      });
    }
    if (url === GITHUB_USER) return new Response(JSON.stringify(user), { status: o.userStatus ?? 200, headers: { "Content-Type": "application/json" } });
    if (url === githubRevokeUrl("Iv1.fakeclientid")) {
      if (o.revoke === "throw") throw new Error("network down");
      return new Response(null, { status: o.revoke ?? 204 });
    }
    return new Response("unexpected", { status: 599 });
  };
  const worker = createWorker({ fetch: ghFetch, now: () => clock });
  const env: Env = {
    DB: db, SITE_ORIGIN: SITE, API_ORIGIN: API, GITHUB_CLIENT_ID: "Iv1.fakeclientid", GITHUB_CLIENT_SECRET: CLIENT_SECRET,
    ...(o.limiter ? { RATE_LIMITER: o.limiter } : {}),
  };
  const call = (path: string, init: RequestInit = {}) => worker.fetch(new Request(API + path, init), env, ctx);

  /** A same-site write with the CSRF header and the session cookie. */
  const write = (path: string, method: string, session: string | null, body?: unknown, extra: Record<string, string> = {}) =>
    call(path, {
      method,
      headers: {
        Origin: SITE, "X-Gitforage": "1",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(session ? { Cookie: `gf_session=${session}` } : {}),
        ...extra,
      },
      ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
    });

  const get = (path: string, session: string | null, extra: Record<string, string> = {}) =>
    call(path, { headers: { ...(session ? { Cookie: `gf_session=${session}` } : {}), ...extra } });

  /** Start a sign-in: returns the GitHub authorize URL and the state cookie value. */
  async function start(returnTo?: string) {
    const q = returnTo === undefined ? "" : `?return_to=${encodeURIComponent(returnTo)}`;
    const res = await call(`/auth/login${q}`);
    const location = new URL(res.headers.get("Location") ?? "");
    return { res, location, state: location.searchParams.get("state") ?? "" };
  }

  /** The full flow. Returns the new session token and the callback response. */
  async function signIn(opts: { as?: GhUser; returnTo?: string; cookie?: string } = {}) {
    if (opts.as) user = opts.as;
    const { state } = await start(opts.returnTo);
    const cookie = `gf_oauth=${state}` + (opts.cookie ? `; ${opts.cookie}` : "");
    const res = await call(`/auth/callback?code=fakecode123&state=${state}`, { headers: { Cookie: cookie } });
    const session = cookieValue(res, "gf_session");
    return { res, session: session ?? "", state };
  }

  return {
    db, env, worker, calls, call, write, get, start, signIn,
    tick: (ms: number) => { clock += ms; },
    now: () => clock,
    setUser: (u: unknown) => { user = u; },
  };
}

export function setCookies(res: Response): string[] {
  return res.headers.getSetCookie();
}

export function cookieValue(res: Response, name: string): string | null {
  for (const c of setCookies(res)) {
    const [pair] = c.split(";");
    const i = pair.indexOf("=");
    if (pair.slice(0, i) === name) return pair.slice(i + 1);
  }
  return null;
}

export const challengeOf = pkceChallenge;
