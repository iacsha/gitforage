// Sign-in, sessions and sign-out: threat-model rows T1, T2, T3, T9 and T12.
// No network: GitHub is a stub injected into the Worker.

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { sha256 } from "../src/crypto.ts";
import { GITHUB_AUTHORIZE, GITHUB_TOKEN, GITHUB_USER, githubRevokeUrl } from "../src/worker.ts";
import { safeReturnTo } from "../src/validate.ts";
import { ACCESS_TOKEN, ALICE, API, BOB, challengeOf, CLIENT_SECRET, cookieValue, harness, setCookies, SITE } from "./helpers.ts";

/** A failed callback: a redirect to the fixed failure page, nothing reflected, no session. */
function expectFailed(res: Response) {
  expect(res.status).toBe(302);
  expect(res.headers.get("Location")).toBe(`${SITE}/?signin=failed`);
  expect(cookieValue(res, "gf_session")).toBeNull();
}

describe("login (T1, T9)", () => {
  test("redirects to GitHub with state, PKCE S256, the exact callback and no scope", async () => {
    const h = harness();
    const { res, location, state } = await h.start();
    expect(res.status).toBe(302);
    expect(location.origin + location.pathname).toBe(GITHUB_AUTHORIZE);
    expect(location.searchParams.get("client_id")).toBe("Iv1.fakeclientid");
    expect(location.searchParams.get("redirect_uri")).toBe(`${API}/auth/callback`);
    expect(location.searchParams.get("code_challenge_method")).toBe("S256");
    expect(location.searchParams.has("scope")).toBe(false);
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // The state cookie is HttpOnly, scoped to the callback and short-lived.
    const c = setCookies(res).find((x) => x.startsWith("gf_oauth="))!;
    expect(c).toBe(`gf_oauth=${state}; HttpOnly; Secure; SameSite=Lax; Path=/auth/callback; Max-Age=600`);
  });

  test("the PKCE verifier stays server-side, keyed by the state hash, and matches the challenge", async () => {
    const h = harness();
    const { location, state, res } = await h.start();
    const row = h.db.sqlite.query("SELECT * FROM oauth_states").get() as { state_hash: string; verifier: string };
    expect(row.state_hash).toBe(await sha256(state));
    expect(h.db.dump()).not.toContain(state); // only the hash is at rest
    expect(await challengeOf(row.verifier)).toBe(location.searchParams.get("code_challenge")!);
    expect(location.href).not.toContain(row.verifier);
    expect(setCookies(res).join("\n")).not.toContain(row.verifier);
  });

  test("each login gets a fresh state and verifier", async () => {
    const h = harness();
    const a = await h.start();
    const b = await h.start();
    expect(a.state).not.toBe(b.state);
    expect(a.location.searchParams.get("code_challenge")).not.toBe(b.location.searchParams.get("code_challenge"));
  });

  test("the token exchange sends the verifier, the exact redirect_uri and the code", async () => {
    const h = harness();
    const { location } = await h.start();
    const verifier = (h.db.sqlite.query("SELECT verifier FROM oauth_states").get() as { verifier: string }).verifier;
    const state = location.searchParams.get("state")!;
    await h.call(`/auth/callback?code=fakecode123&state=${state}`, { headers: { Cookie: `gf_oauth=${state}` } });
    const tokenCall = h.calls.find((c) => c.url === GITHUB_TOKEN)!;
    const body = new URLSearchParams(String(tokenCall.init?.body));
    expect(body.get("code_verifier")).toBe(verifier);
    expect(body.get("redirect_uri")).toBe(`${API}/auth/callback`);
    expect(body.get("code")).toBe("fakecode123");
    expect(body.get("client_secret")).toBe(CLIENT_SECRET);
    expect(tokenCall.init?.method).toBe("POST");
    // The verifier is single use: the row is gone.
    expect(h.db.count("oauth_states")).toBe(0);
  });
});

describe("callback state checks (T1)", () => {
  const noSession = (res: Response) => {
    expectFailed(res);
    expect(cookieValue(res, "gf_session")).toBeNull();
    expect(setCookies(res).some((c) => c.startsWith("gf_oauth=;") && c.includes("Max-Age=0"))).toBe(true);
  };

  test("missing state, missing cookie, or a mismatch is refused before GitHub is called", async () => {
    const h = harness();
    const { state } = await h.start();
    const other = (await h.start()).state;
    noSession(await h.call(`/auth/callback?code=c1`, { headers: { Cookie: `gf_oauth=${state}` } }));
    noSession(await h.call(`/auth/callback?code=c1&state=${state}`));
    noSession(await h.call(`/auth/callback?code=c1&state=${state}`, { headers: { Cookie: `gf_oauth=${other}` } }));
    noSession(await h.call(`/auth/callback?code=c1&state=${state.slice(0, 42)}x`, { headers: { Cookie: `gf_oauth=${state}` } }));
    noSession(await h.call(`/auth/callback?code=c1&state=short`, { headers: { Cookie: `gf_oauth=short` } }));
    // Two gf_oauth cookies (cookie tossing) are refused outright.
    noSession(await h.call(`/auth/callback?code=c1&state=${state}`, { headers: { Cookie: `gf_oauth=${other}; gf_oauth=${state}` } }));
    expect(h.calls).toHaveLength(0);
    expect(h.db.count("sessions")).toBe(0);
  });

  test("a state the server never issued is refused even when cookie and query agree", async () => {
    const h = harness();
    const forged = "A".repeat(43);
    noSession(await h.call(`/auth/callback?code=c1&state=${forged}`, { headers: { Cookie: `gf_oauth=${forged}` } }));
    expect(h.calls).toHaveLength(0);
  });

  test("a replayed callback fails: the state is single use", async () => {
    const h = harness();
    const { state } = await h.start();
    const first = await h.call(`/auth/callback?code=c1&state=${state}`, { headers: { Cookie: `gf_oauth=${state}` } });
    expect(first.status).toBe(302);
    noSession(await h.call(`/auth/callback?code=c1&state=${state}`, { headers: { Cookie: `gf_oauth=${state}` } }));
    expect(h.db.count("sessions")).toBe(1);
  });

  test("an expired state is refused", async () => {
    const h = harness();
    const { state } = await h.start();
    h.tick(10 * 60 * 1000 + 1);
    noSession(await h.call(`/auth/callback?code=c1&state=${state}`, { headers: { Cookie: `gf_oauth=${state}` } }));
    expect(h.calls).toHaveLength(0);
  });

  test("a malformed code is refused", async () => {
    const h = harness();
    const { state } = await h.start();
    noSession(await h.call(`/auth/callback?code=${encodeURIComponent("a b<")}&state=${state}`, { headers: { Cookie: `gf_oauth=${state}` } }));
  });

  test("GitHub refusing the code, or returning no token, signs nobody in", async () => {
    for (const o of [{ tokenStatus: 401 }, { tokenBody: { error: "bad_verification_code" } }]) {
      const h = harness(o);
      const r = await h.signIn();
      expectFailed(r.res);
      expect(h.db.count("users")).toBe(0);
      expect(h.db.count("sessions")).toBe(0);
    }
  });

  test("a malformed GitHub user is refused; a foreign avatar host is dropped", async () => {
    const h = harness();
    h.setUser({ id: "1001", login: "x" });
    expectFailed((await h.signIn()).res);
    h.setUser({ id: 7, login: "bad login" });
    expectFailed((await h.signIn()).res);
    h.setUser({ id: 7, login: "test-user-c", avatar_url: "https://evil.example/a.png" });
    expect((await h.signIn()).res.status).toBe(302);
    expect(h.db.sqlite.query("SELECT avatar_url FROM users WHERE github_id = 7").get()).toEqual({ avatar_url: "" });
  });
});

describe("return_to (T2)", () => {
  const attempts = [
    "https://evil.example/", "//evil.example/", "/\\evil.example", "\\\\evil.example", "/%2F%2Fevil.example", "javascript:alert(1)",
    "http://site.example/", "https://site.example.evil.example/", "/foo/../../evil", "/..", "/%2e%2e/", "/a b", "/a\tb", "/\n/evil.example",
    "@evil.example", "/x@evil.example", "evil", "", "/" + "a/".repeat(300), "data:text/html,x", "/.hidden",
  ];

  test.each(attempts)("refuses %p", (raw) => {
    expect(safeReturnTo(raw, SITE)).toBe("/");
  });

  test("keeps plain site paths", () => {
    expect(safeReturnTo("/", SITE)).toBe("/");
    expect(safeReturnTo("/topics/rust", SITE)).toBe("/topics/rust");
    expect(safeReturnTo("/haul/index.html", SITE)).toBe("/haul/index.html");
    expect(safeReturnTo("/contribute.html?sort=stars#top", SITE)).toBe("/contribute.html?sort=stars#top");
    expect(safeReturnTo("/x?<script>", SITE)).toBe("/x");
  });

  test("the callback redirects onto the site only", async () => {
    const h = harness();
    for (const raw of ["https://evil.example/", "//evil.example", "/topics/rust"]) {
      const r = await h.signIn({ returnTo: raw });
      const loc = r.res.headers.get("Location")!;
      expect(new URL(loc).origin).toBe(SITE);
      expect(loc).toBe(raw === "/topics/rust" ? `${SITE}/topics/rust` : `${SITE}/`);
    }
  });
});

describe("sessions (T3, T9)", () => {
  let spies: { mockRestore(): void }[] = [];
  beforeEach(() => {
    spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => spyOn(console, m));
  });
  afterEach(() => spies.forEach((s) => s.mockRestore()));

  test("the session cookie carries the hardening flags and a 30-day life", async () => {
    const h = harness();
    const { res, session } = await h.signIn();
    expect(res.status).toBe(302);
    expect(session).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const c = setCookies(res).find((x) => x.startsWith("gf_session="))!;
    expect(c).toBe(`gf_session=${session}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000`);
  });

  test("only the SHA-256 of the session id is at rest, with a 30-day expiry", async () => {
    const h = harness();
    const { session } = await h.signIn();
    const row = h.db.sqlite.query("SELECT * FROM sessions").get() as { hash: string; github_id: number; expires_at: number };
    expect(row.hash).toBe(await sha256(session));
    expect(row.github_id).toBe(ALICE.id);
    expect(row.expires_at).toBe(h.now() + 30 * 24 * 3600 * 1000);
    expect(h.db.dump()).not.toContain(session);
  });

  test("the GitHub token is used once for GET /user and is never stored, returned or logged", async () => {
    const h = harness();
    const { res, session } = await h.signIn();
    const userCalls = h.calls.filter((c) => c.url === GITHUB_USER);
    expect(userCalls).toHaveLength(1);
    expect(new Headers(userCalls[0].init?.headers).get("Authorization")).toBe(`Bearer ${ACCESS_TOKEN}`);
    expect(h.calls).toHaveLength(3);
    expect(h.db.dump()).not.toContain(ACCESS_TOKEN);
    expect(h.db.dump()).not.toContain(CLIENT_SECRET);
    const seen = [await res.text(), ...res.headers.values()].join("\n");
    expect(seen).not.toContain(ACCESS_TOKEN);
    const exported = await (await h.get("/me/export", session)).text();
    expect(exported).not.toContain(ACCESS_TOKEN);
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });

  test("only the id, login and avatar are kept from GitHub", async () => {
    const h = harness();
    h.setUser({ ...ALICE, email: "someone@example.invalid", name: "Test Person", company: "x" });
    await h.signIn();
    expect(h.db.sqlite.query("SELECT * FROM users").all()).toEqual([
      { github_id: ALICE.id, login: ALICE.login, avatar_url: ALICE.avatar_url!, created_at: h.now() },
    ]);
    expect(h.db.dump()).not.toContain("example.invalid");
  });

  test("a new sign-in rotates: the old session id in this browser stops working", async () => {
    const h = harness();
    const first = await h.signIn();
    const second = await h.signIn({ cookie: `gf_session=${first.session}` });
    expect(second.session).not.toBe(first.session);
    expect((await h.get("/me", first.session)).status).toBe(401);
    expect((await h.get("/me", second.session)).status).toBe(200);
  });

  test("an expired session is refused and its row removed", async () => {
    const h = harness();
    const { session } = await h.signIn();
    h.tick(30 * 24 * 3600 * 1000);
    const res = await h.get("/me", session);
    expect(res.status).toBe(401);
    expect(h.db.count("sessions")).toBe(0);
  });

  test("garbage and unknown session cookies are refused", async () => {
    const h = harness();
    await h.signIn();
    for (const v of ["", "x", "A".repeat(43), "'; DROP TABLE sessions; --"]) {
      expect((await h.get("/me", v)).status).toBe(401);
    }
    expect((await h.get("/me", null)).status).toBe(401);
    expect(h.db.count("sessions")).toBe(1);
  });

  test("the login and avatar refresh on a later sign-in; created_at does not", async () => {
    const h = harness();
    await h.signIn();
    const created = h.now();
    h.tick(1000);
    await h.signIn({ as: { ...ALICE, login: "test-user-a2" } });
    expect(h.db.sqlite.query("SELECT login, created_at FROM users").get()).toEqual({ login: "test-user-a2", created_at: created });
  });
});

describe("logout (T3)", () => {
  test("logout deletes this session only", async () => {
    const h = harness();
    const a = await h.signIn();
    const b = await h.signIn();
    const res = await h.write("/auth/logout", "POST", a.session);
    expect(res.status).toBe(200);
    expect(setCookies(res)).toContain("gf_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0");
    expect((await h.get("/me", a.session)).status).toBe(401);
    expect((await h.get("/me", b.session)).status).toBe(200);
  });

  test("logout-all deletes every session of the account and no one else's", async () => {
    const h = harness();
    const a1 = await h.signIn({ as: ALICE });
    const a2 = await h.signIn({ as: ALICE });
    const b = await h.signIn({ as: BOB });
    expect((await h.write("/auth/logout-all", "POST", a1.session)).status).toBe(200);
    expect((await h.get("/me", a1.session)).status).toBe(401);
    expect((await h.get("/me", a2.session)).status).toBe(401);
    expect((await h.get("/me", b.session)).status).toBe(200);
  });

  test("logout without a session just clears the cookie", async () => {
    const h = harness();
    const res = await h.write("/auth/logout", "POST", null);
    expect(res.status).toBe(200);
    expect(cookieValue(res, "gf_session")).toBe("");
  });

  test("logout is a write: a cross-site POST is refused and the session survives", async () => {
    const h = harness();
    const { session } = await h.signIn();
    const res = await h.call("/auth/logout", { method: "POST", headers: { Cookie: `gf_session=${session}`, Origin: "https://evil.example" } });
    expect(res.status).toBe(403);
    expect((await h.get("/me", session)).status).toBe(200);
  });
});

describe("token revocation (T9)", () => {
  const REVOKE = githubRevokeUrl("Iv1.fakeclientid");
  const revokes = (h: ReturnType<typeof harness>) => h.calls.filter((c) => c.url === REVOKE);

  test("after GET /user the token is revoked once, with Basic client auth and a JSON body", async () => {
    const h = harness();
    const { res } = await h.signIn();
    expect(res.status).toBe(302);
    const r = revokes(h);
    expect(r).toHaveLength(1);
    expect(h.calls.map((c) => c.url)).toEqual([GITHUB_TOKEN, GITHUB_USER, REVOKE]);
    expect(REVOKE).toBe("https://api.github.com/applications/Iv1.fakeclientid/token");
    const init = r[0].init!;
    expect(init.method).toBe("DELETE");
    expect(init.redirect).toBe("manual");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const hd = new Headers(init.headers);
    expect(hd.get("Authorization")).toBe(`Basic ${btoa(`Iv1.fakeclientid:${CLIENT_SECRET}`)}`);
    expect(hd.get("Accept")).toBe("application/vnd.github+json");
    expect(hd.get("X-GitHub-Api-Version")).toBe("2022-11-28");
    expect(hd.get("User-Agent")).toBe("gitforage-api");
    expect(JSON.parse(String(init.body))).toEqual({ access_token: ACCESS_TOKEN });
  });

  test("the client id is URL-encoded in the revoke path", () => {
    expect(githubRevokeUrl("a/b?c#d")).toBe("https://api.github.com/applications/a%2Fb%3Fc%23d/token");
  });

  test("the token is revoked even when GET /user fails", async () => {
    const h = harness({ userStatus: 502 });
    const { res } = await h.signIn();
    expectFailed(res);
    expect(revokes(h)).toHaveLength(1);
    expect(h.db.count("sessions")).toBe(0);
  });

  test("no token, no revoke call", async () => {
    const h = harness({ tokenStatus: 401 });
    await h.signIn();
    expect(revokes(h)).toHaveLength(0);
  });

  for (const revoke of [500, "throw"] as const) {
    test(`sign-in still succeeds when revoke ${revoke === "throw" ? "throws" : "returns 500"}, and nothing is logged`, async () => {
      const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => spyOn(console, m));
      try {
        const h = harness({ revoke });
        const { res, session } = await h.signIn();
        expect(res.status).toBe(302);
        expect(session).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(revokes(h)).toHaveLength(1);
        expect((await h.get("/me", session)).status).toBe(200);
        expect(h.db.dump()).not.toContain(ACCESS_TOKEN);
        expect(await res.text()).not.toContain(ACCESS_TOKEN);
        for (const s of spies) expect(s).not.toHaveBeenCalled();
      } finally {
        spies.forEach((s) => s.mockRestore());
      }
    });
  }
});

describe("failed sign-in lands on a fixed page (T2)", () => {
  test("hostile query values are never reflected into the redirect", async () => {
    const h = harness();
    const { state } = await h.start("https://evil.example/");
    const res = await h.call(`/auth/callback?code=${encodeURIComponent("<x>")}&state=${state}&error=${encodeURIComponent("https://evil.example")}`, { headers: { Cookie: `gf_oauth=${state}` } });
    expectFailed(res);
    expect(await res.text()).not.toContain("evil.example");
    expect(setCookies(res).some((c) => c.startsWith("gf_oauth=;"))).toBe(true);
  });
});

describe("a failed sign-in logs one fixed reason and no secrets", () => {
  async function reasons(run: () => Promise<unknown>): Promise<{ lines: string[]; parsed: Array<Record<string, unknown>> }> {
    const spy = spyOn(console, "log").mockImplementation(() => {});
    try {
      await run();
      const lines = spy.mock.calls.map((c) => String(c[0]));
      return { lines, parsed: lines.map((l) => JSON.parse(l)) };
    } finally {
      spy.mockRestore();
    }
  }

  test("state problems name the step", async () => {
    const h = harness();
    const { state } = await h.start();
    const other = (await h.start()).state;
    const cases: Array<[string, RequestInit | undefined, string]> = [
      [`/auth/callback?code=c1&state=${state}`, undefined, "no_state_cookie"],
      [`/auth/callback?code=c1&state=${state}`, { headers: { Cookie: `gf_oauth=${other}` } }, "state_mismatch"],
      [`/auth/callback?code=${encodeURIComponent("a b<")}&state=${state}`, { headers: { Cookie: `gf_oauth=${state}` } }, "bad_code"],
      [`/auth/callback?code=c1&state=${"A".repeat(43)}`, { headers: { Cookie: `gf_oauth=${"A".repeat(43)}` } }, "state_unknown"],
    ];
    for (const [path, init, why] of cases) {
      const { parsed } = await reasons(() => h.call(path, init));
      expect(parsed).toEqual([{ event: "signin_failed", why }]);
    }
  });

  test("an expired state is logged as state_expired", async () => {
    const h = harness();
    const { state } = await h.start();
    h.tick(10 * 60 * 1000 + 1);
    const { parsed } = await reasons(() => h.call(`/auth/callback?code=c1&state=${state}`, { headers: { Cookie: `gf_oauth=${state}` } }));
    expect(parsed).toEqual([{ event: "signin_failed", why: "state_expired" }]);
  });

  test("GitHub refusals carry the HTTP status or GitHub's error name", async () => {
    const cases: Array<[Parameters<typeof harness>[0], Record<string, unknown>]> = [
      [{ tokenStatus: 401 }, { why: "github_token_http", detail: 401 }],
      [{ tokenBody: { error: "bad_verification_code" } }, { why: "github_token_error", detail: "bad_verification_code" }],
      [{ tokenBody: { error: "incorrect_client_credentials" } }, { why: "github_token_error", detail: "incorrect_client_credentials" }],
      [{ tokenBody: { error: "<script>x" } }, { why: "github_token_error", detail: "other" }],
    ];
    for (const [o, want] of cases) {
      const h = harness(o);
      const { lines, parsed } = await reasons(() => h.signIn());
      expect(parsed).toEqual([{ event: "signin_failed", ...want }]);
      const all = lines.join("\n");
      expect(all).not.toContain(CLIENT_SECRET);
      expect(all).not.toContain(ACCESS_TOKEN);
      expect(all).not.toContain("c1");
    }
  });

  test("a successful sign-in logs nothing", async () => {
    const h = harness();
    const { lines } = await reasons(() => h.signIn());
    expect(lines).toEqual([]);
  });
});

describe("a thrown GitHub call logs the stage and the error type only", () => {
  test("a network error on the token call", async () => {
    const spy = spyOn(console, "log").mockImplementation(() => {});
    try {
      const h = harness({ tokenThrow: true });
      await h.signIn();
      const lines = spy.mock.calls.map((c) => String(c[0]));
      expect(lines.length).toBe(1);
      const p = JSON.parse(lines[0]);
      expect(p.why).toBe("github_network");
      expect(p.detail).toMatch(/^token:[A-Za-z]+$/);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("outbound GitHub calls work on Workers", () => {
  test("every call uses redirect: manual (Workers throw a TypeError on \"error\")", async () => {
    const h = harness();
    await h.signIn();
    expect(h.calls.length).toBe(3);
    for (const c of h.calls) expect(c.init?.redirect).toBe("manual");
  });

  test("a redirect from the token endpoint fails the sign-in", async () => {
    const spy = spyOn(console, "log").mockImplementation(() => {});
    try {
      const h = harness({ tokenStatus: 302 });
      const r = await h.signIn();
      expectFailed(r.res);
      expect(JSON.parse(String(spy.mock.calls[0][0]))).toEqual({ event: "signin_failed", why: "github_token_http", detail: 302 });
    } finally {
      spy.mockRestore();
    }
  });
});
