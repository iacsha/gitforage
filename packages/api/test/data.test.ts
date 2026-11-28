// Account data and request hardening: threat-model rows T4, T5, T6, T7, T10 and T12,
// plus the reserved `share` flag.

import { describe, expect, test } from "bun:test";
import { isSafeFullName as coreIsSafeFullName } from "../../core/src/sanitize.ts";
import { isSafeFullName, LIMITS } from "../src/validate.ts";
import { createWorker } from "../src/worker.ts";
import { ALICE, API, BOB, ctx, harness, setCookies, SITE } from "./helpers.ts";

async function signedIn(o: Parameters<typeof harness>[0] = {}) {
  const h = harness(o);
  const { session } = await h.signIn();
  return { h, session };
}

describe("response headers (T5)", () => {
  test("every response is JSON with nosniff and no-store", async () => {
    const { h, session } = await signedIn();
    const responses = [
      await h.get("/me", session), await h.get("/nope", null), await h.call("/auth/login"),
      await h.write("/me/prefs", "PUT", session, { topics: [] }), await h.get("/me", null),
      await h.call("/me/prefs", { method: "PATCH", headers: { Origin: SITE, "X-Gitforage": "1" } }),
    ];
    for (const r of responses) {
      expect(r.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
      expect(r.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(r.headers.get("Cache-Control")).toBe("no-store");
      JSON.parse(await r.text());
    }
  });

  test("a misconfigured Worker refuses to run", async () => {
    const w = createWorker({ fetch: async () => new Response("") });
    const { env } = harness();
    for (const bad of [{ SITE_ORIGIN: "http://site.example" }, { SITE_ORIGIN: "https://site.example/" }, { GITHUB_CLIENT_SECRET: "" }]) {
      const r = await w.fetch(new Request(API + "/me"), { ...env, ...bad }, ctx);
      expect(r.status).toBe(500);
      expect(await r.json()).toEqual({ error: "misconfigured" });
    }
  });

  test("an internal error does not leak its message", async () => {
    const { h, session } = await signedIn();
    h.db.sqlite.exec("DROP TABLE marks");
    const r = await h.get("/me", session);
    expect(r.status).toBe(500);
    expect(await r.json()).toEqual({ error: "internal" });
  });
});

describe("CSRF on writes (T4)", () => {
  const writes: [string, string, unknown][] = [
    ["/me/prefs", "PUT", { topics: ["rust"] }],
    ["/me/marks/octo-org/demo-repo", "PUT", { mark: "keep" }],
    ["/me/marks/octo-org/demo-repo", "DELETE", undefined],
    ["/me", "DELETE", undefined],
    ["/auth/logout", "POST", undefined],
    ["/auth/logout-all", "POST", undefined],
  ];
  const badHeaders: [string, Record<string, string>][] = [
    ["no Origin", { Origin: "" }],
    ["a foreign Origin", { Origin: "https://evil.example" }],
    ["http variant", { Origin: "http://site.example" }],
    ["a subdomain", { Origin: "https://x.site.example" }],
    ["the null origin", { Origin: "null" }],
    ["a trailing slash", { Origin: SITE + "/" }],
    ["no X-Gitforage", { "X-Gitforage": "" }],
    ["X-Gitforage: 0", { "X-Gitforage": "0" }],
  ];

  for (const [path, method, body] of writes) {
    for (const [why, extra] of badHeaders) {
      test(`${method} ${path} with ${why} is refused`, async () => {
        const { h, session } = await signedIn();
        const before = h.db.dump();
        const headers: Record<string, string> = { Origin: SITE, "X-Gitforage": "1", Cookie: `gf_session=${session}`, ...extra };
        for (const k of Object.keys(headers)) if (headers[k] === "") delete headers[k];
        if (body !== undefined) headers["Content-Type"] = "application/json";
        const r = await h.call(path, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
        expect(r.status).toBe(403);
        expect(h.db.dump()).toBe(before);
      });
    }
  }

  test("GET never changes data: write paths answer 405 to GET", async () => {
    const { h, session } = await signedIn();
    const before = h.db.dump();
    for (const p of ["/me/prefs", "/me/marks/octo-org/demo-repo", "/auth/logout", "/auth/logout-all"]) {
      expect((await h.get(p, session)).status).toBe(405);
    }
    expect(h.db.dump()).toBe(before);
  });

  test("a text/plain body (a simple cross-site request shape) is refused even from the site", async () => {
    const { h, session } = await signedIn();
    const r = await h.write("/me/prefs", "PUT", session, JSON.stringify({ topics: [] }), { "Content-Type": "text/plain" });
    expect(r.status).toBe(415);
  });
});

describe("CORS (T4)", () => {
  test("the site origin gets credentials CORS; others get none", async () => {
    const { h, session } = await signedIn();
    const ok = await h.get("/me", session, { Origin: SITE });
    expect(ok.headers.get("Access-Control-Allow-Origin")).toBe(SITE);
    expect(ok.headers.get("Access-Control-Allow-Credentials")).toBe("true");
    expect(ok.headers.get("Vary")).toBe("Origin");
    for (const o of ["https://evil.example", "null", "http://site.example"]) {
      const r = await h.get("/me", session, { Origin: o });
      expect(r.headers.get("Access-Control-Allow-Origin")).toBeNull();
      expect(r.headers.get("Access-Control-Allow-Credentials")).toBeNull();
    }
    expect((await h.get("/me", session)).headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  test("preflight: allowed for the site with known methods and headers only", async () => {
    const h = harness();
    const pre = (origin: string, method: string, hdrs = "content-type, x-gitforage") =>
      h.call("/me/prefs", { method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": method, "Access-Control-Request-Headers": hdrs } });
    const ok = await pre(SITE, "PUT");
    expect(ok.status).toBe(204);
    expect(ok.headers.get("Access-Control-Allow-Origin")).toBe(SITE);
    expect(ok.headers.get("Access-Control-Allow-Credentials")).toBe("true");
    expect(ok.headers.get("Access-Control-Allow-Headers")).toBe("Content-Type, X-Gitforage");
    expect(ok.headers.get("Access-Control-Allow-Methods")).toBe("GET, POST, PUT, DELETE");
    const bad = [await pre("https://evil.example", "PUT"), await pre(SITE, "PATCH"), await pre(SITE, "PUT", "x-gitforage, authorization")];
    for (const r of bad) {
      expect(r.status).toBe(403);
      expect(r.headers.get("Access-Control-Allow-Methods")).toBeNull();
    }
    expect(bad[0].headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  test("never a wildcard origin", async () => {
    const { h, session } = await signedIn();
    for (const r of [await h.get("/me", session, { Origin: SITE }), await h.call("/auth/login", { headers: { Origin: SITE } })]) {
      expect(r.headers.get("Access-Control-Allow-Origin")).not.toBe("*");
    }
  });
});

describe("body and schema limits (T6, T7)", () => {
  test("bodies over 16 KB are refused, by declared length and by actual bytes", async () => {
    const { h, session } = await signedIn();
    const big = JSON.stringify({ topics: [], pad: "x".repeat(LIMITS.bodyBytes) });
    expect((await h.write("/me/prefs", "PUT", session, big)).status).toBe(413);
    // A stream with no Content-Length is cut off while reading.
    const stream = new ReadableStream({
      start(c) {
        for (let i = 0; i < 20; i++) c.enqueue(new TextEncoder().encode("x".repeat(1024)));
        c.close();
      },
    });
    const r = await h.call("/me/prefs", {
      method: "PUT", body: stream,
      headers: { Origin: SITE, "X-Gitforage": "1", "Content-Type": "application/json", Cookie: `gf_session=${session}` },
    });
    expect(r.status).toBe(413);
    expect(h.db.count("prefs")).toBe(0);
  });

  test("prefs: a valid body is stored normalized", async () => {
    const { h, session } = await signedIn();
    const prefs = { topics: ["rust", "self-hosted"], pack: "homelab", settings: { theme: "dark", lang: "only", density: "list", sort: "stars", fields_off: ["health"] } };
    const r = await h.write("/me/prefs", "PUT", session, prefs);
    expect(r.status).toBe(200);
    expect((await (await h.get("/me", session)).json()).prefs).toEqual(prefs);
    const minimal = await h.write("/me/prefs", "PUT", session, { topics: [] });
    expect((await minimal.json()).prefs).toEqual({ topics: [], pack: null, settings: {} });
  });

  const rejects: [string, unknown][] = [
    ["an array", []],
    ["a JSON string", JSON.stringify("rust")],
    ["null", null],
    ["an unknown top-level key", { topics: [], extra: 1 }],
    ["missing topics", { settings: {} }],
    ["a non-array topics", { topics: "rust" }],
    ["a bad topic slug", { topics: ["Rust"] }],
    ["an html topic", { topics: ["<script>"] }],
    ["a long topic", { topics: ["a".repeat(51)] }],
    ["a duplicate topic", { topics: ["rust", "rust"] }],
    ["a number topic", { topics: [1] }],
    ["over 200 topics", { topics: Array.from({ length: 201 }, (_, i) => `t${i}`) }],
    ["a bad pack", { topics: [], pack: "../x" }],
    ["an unknown setting", { topics: [], settings: { colour: "red" } }],
    ["a bad setting value", { topics: [], settings: { theme: "neon" } }],
    ["a non-string setting", { topics: [], settings: { theme: 1 } }],
    ["a bad fields_off entry", { topics: [], settings: { fields_off: ["everything"] } }],
    ["duplicate fields_off", { topics: [], settings: { fields_off: ["stars", "stars"] } }],
    ["array settings", { topics: [], settings: [] }],
    ["a prototype key", JSON.parse('{"topics":[],"__proto__":{"admin":true}}')],
  ];
  test.each(rejects)("prefs: refuses %s", async (_why, body) => {
    const { h, session } = await signedIn();
    const r = await h.write("/me/prefs", "PUT", session, body);
    expect(r.status).toBe(422);
    expect(h.db.count("prefs")).toBe(0);
  });

  test("200 topics are accepted", async () => {
    const { h, session } = await signedIn();
    const r = await h.write("/me/prefs", "PUT", session, { topics: Array.from({ length: 200 }, (_, i) => `t${i}`) });
    expect(r.status).toBe(200);
  });

  test("bad JSON and invalid UTF-8 are refused", async () => {
    const { h, session } = await signedIn();
    expect((await h.write("/me/prefs", "PUT", session, "{nope")).status).toBe(400);
    const r = await h.call("/me/prefs", {
      method: "PUT", body: new Uint8Array([0x7b, 0xff, 0x7d]),
      headers: { Origin: SITE, "X-Gitforage": "1", "Content-Type": "application/json", Cookie: `gf_session=${session}` },
    });
    expect(r.status).toBe(400);
  });
});

describe("marks (T6, T7)", () => {
  test("put, update, delete; the mark value is keep or skip only", async () => {
    const { h, session } = await signedIn();
    expect((await h.write("/me/marks/octo-org/demo-repo", "PUT", session, { mark: "keep" })).status).toBe(200);
    expect((await h.write("/me/marks/Octo-Org/Demo-Repo", "PUT", session, { mark: "skip" })).status).toBe(200);
    expect((await (await h.get("/me", session)).json()).marks).toEqual({ "Octo-Org/Demo-Repo": { mark: "skip", updated_at: new Date(h.now()).toISOString() } });
    for (const body of [{ mark: "like" }, { mark: "keep", extra: 1 }, {}, { mark: 1 }, ["keep"], JSON.stringify("keep")]) {
      expect((await h.write("/me/marks/octo-org/other", "PUT", session, body)).status).toBe(422);
    }
    expect((await h.write("/me/marks/octo-org/demo-repo", "DELETE", session)).status).toBe(200);
    expect(h.db.count("marks")).toBe(0);
  });

  const badNames = [
    "octo-org", "octo-org/demo/extra", "../etc", "octo-org/..", "./x", "octo-org/%2e%2e", "octo%2Forg/x", "a b/x", "a/b%00",
    "a/" + "x".repeat(101), "owner/<script>", "owner/", "/repo", "owner/repo/", "own;er/repo",
  ];
  test.each(badNames)("refuses the repo name %p", async (name) => {
    const { h, session } = await signedIn();
    const r = await h.write(`/me/marks/${name}`, "PUT", session, { mark: "keep" });
    expect([400, 404]).toContain(r.status);
    expect(h.db.count("marks")).toBe(0);
  });

  test("the repo-name rule matches v1 (packages/core isSafeFullName)", () => {
    const samples = ["a/b", "octo-org/demo.repo", "a_b/c-d", "./x", "../x", "a/..", "a/b/c", "a", "", "a b/c", "a/" + "x".repeat(100), "a/" + "x".repeat(101), "é/x", "a/b\n"];
    for (const s of samples) expect(isSafeFullName(s)).toBe(coreIsSafeFullName(s));
  });

  test("at most 5,000 marks per account; updating an existing mark still works at the cap", async () => {
    const { h, session } = await signedIn();
    const insert = h.db.sqlite.prepare("INSERT INTO marks (github_id, full_name, mark, updated_at) VALUES (?, ?, 'keep', 0)");
    h.db.sqlite.transaction(() => {
      for (let i = 0; i < LIMITS.marks; i++) insert.run(ALICE.id, `owner/repo-${i}`);
    })();
    const over = await h.write("/me/marks/owner/one-too-many", "PUT", session, { mark: "keep" });
    expect(over.status).toBe(409);
    expect(await over.json()).toEqual({ error: "mark_limit" });
    expect(h.db.count("marks")).toBe(LIMITS.marks);
    expect((await h.write("/me/marks/owner/repo-7", "PUT", session, { mark: "skip" })).status).toBe(200);
    // The cap is per account: another account can still add.
    const other = (await h.signIn({ as: BOB })).session;
    expect((await h.write("/me/marks/owner/repo-1", "PUT", other, { mark: "keep" })).status).toBe(200);
  });

  test("share defaults to 0 on new marks and is not touched by updates", async () => {
    const { h, session } = await signedIn();
    await h.write("/me/marks/octo-org/demo-repo", "PUT", session, { mark: "keep" });
    expect(h.db.sqlite.query("SELECT share FROM marks").get()).toEqual({ share: 0 });
    h.db.sqlite.exec("UPDATE marks SET share = 1");
    await h.write("/me/marks/octo-org/demo-repo", "PUT", session, { mark: "skip" });
    expect(h.db.sqlite.query("SELECT share, mark FROM marks").get()).toEqual({ share: 1, mark: "skip" });
    // The schema itself defaults it, so no code path can forget it.
    h.db.sqlite.exec(`INSERT INTO marks (github_id, full_name, mark, updated_at) VALUES (${ALICE.id}, 'x/y', 'keep', 0)`);
    expect(h.db.sqlite.query("SELECT share FROM marks WHERE full_name = 'x/y'").get()).toEqual({ share: 0 });
    expect(() => h.db.sqlite.exec(`UPDATE marks SET share = 2`)).toThrow();
  });

  test("an injection-shaped name never reaches SQL as code", async () => {
    const { h, session } = await signedIn();
    const r = await h.write(`/me/marks/${encodeURIComponent("x'); DROP TABLE marks; --")}/y`, "PUT", session, { mark: "keep" });
    expect(r.status).toBe(400);
    expect(h.db.count("marks")).toBe(0);
  });
});

describe("isolation (T10)", () => {
  test("/me and export show only the session owner's rows", async () => {
    const h = harness();
    const a = (await h.signIn({ as: ALICE })).session;
    const b = (await h.signIn({ as: BOB })).session;
    await h.write("/me/marks/alice-org/a", "PUT", a, { mark: "keep" });
    await h.write("/me/marks/bob-org/b", "PUT", b, { mark: "skip" });
    await h.write("/me/prefs", "PUT", b, { topics: ["go"] });
    const meA = await (await h.get("/me", a)).json();
    expect(meA).toEqual({ login: ALICE.login, avatar_url: ALICE.avatar_url, prefs: null, marks: { "alice-org/a": { mark: "keep", updated_at: new Date(h.now()).toISOString() } } });
    const exA = await (await h.get("/me/export", a)).text();
    expect(exA).not.toContain("bob-org");
    expect(exA).not.toContain(BOB.login);
    // B deleting a mark with A's repo name does not touch A's row.
    await h.write("/me/marks/alice-org/a", "DELETE", b);
    expect(h.db.count("marks")).toBe(2);
  });

  test("there is no profile endpoint for other accounts", async () => {
    const { h, session } = await signedIn();
    for (const p of [`/users/${ALICE.login}`, `/me/${BOB.id}`, `/users/${BOB.id}/marks`]) {
      expect((await h.get(p, session)).status).toBe(404);
    }
  });
});

describe("export and delete (T12)", () => {
  test("export lists everything stored for the account and no secrets", async () => {
    const { h, session } = await signedIn();
    await h.write("/me/prefs", "PUT", session, { topics: ["rust"], settings: { theme: "light" } });
    await h.write("/me/marks/octo-org/demo-repo", "PUT", session, { mark: "keep" });
    const r = await h.get("/me/export", session);
    expect(r.status).toBe(200);
    const t = new Date(h.now()).toISOString();
    expect(await r.json()).toEqual({
      kind: "gitforage-account-export",
      version: 1,
      exported_at: t,
      user: { github_id: ALICE.id, login: ALICE.login, avatar_url: ALICE.avatar_url, created_at: t },
      prefs: { topics: ["rust"], pack: null, settings: { theme: "light" }, updated_at: t },
      marks: [{ full_name: "octo-org/demo-repo", mark: "keep", share: 0, updated_at: t }],
      sessions: [{ expires_at: new Date(h.now() + 30 * 24 * 3600 * 1000).toISOString() }],
    });
    const hash = (h.db.sqlite.query("SELECT hash FROM sessions").get() as { hash: string }).hash;
    const text = JSON.stringify(await (await h.get("/me/export", session)).json());
    expect(text).not.toContain(hash);
    expect(text).not.toContain(session);
  });

  test("DELETE /me removes every row of the account, and only that account", async () => {
    const h = harness();
    const a = (await h.signIn({ as: ALICE })).session;
    await h.signIn({ as: ALICE }); // a second device
    const b = (await h.signIn({ as: BOB })).session;
    await h.write("/me/prefs", "PUT", a, { topics: ["rust"] });
    await h.write("/me/marks/octo-org/demo-repo", "PUT", a, { mark: "keep" });
    await h.write("/me/marks/octo-org/demo-repo", "PUT", b, { mark: "skip" });
    const r = await h.write("/me", "DELETE", a);
    expect(r.status).toBe(200);
    expect(setCookies(r)).toContain("gf_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0");
    for (const table of ["users", "sessions", "prefs", "marks"]) {
      expect(h.db.sqlite.query(`SELECT COUNT(*) AS n FROM ${table} WHERE github_id = ?`).get(ALICE.id)).toEqual({ n: 0 });
    }
    expect(h.db.dump()).not.toContain(ALICE.login);
    expect((await h.get("/me", a)).status).toBe(401);
    expect((await h.get("/me", b)).status).toBe(200);
    expect(h.db.count("marks")).toBe(1);
  });

  test("delete runs as one batch: a failure part-way leaves everything in place", async () => {
    const { h, session } = await signedIn();
    await h.write("/me/marks/octo-org/demo-repo", "PUT", session, { mark: "keep" });
    h.db.sqlite.exec("CREATE TRIGGER block BEFORE DELETE ON users BEGIN SELECT RAISE(ABORT, 'blocked'); END;");
    const before = h.db.dump();
    expect((await h.write("/me", "DELETE", session)).status).toBe(500);
    expect(h.db.dump()).toBe(before);
  });
});

describe("rate limits (T7)", () => {
  function limiter(deny: (key: string) => boolean | "throw") {
    const keys: string[] = [];
    return {
      keys,
      limit: async ({ key }: { key: string }) => {
        keys.push(key);
        const d = deny(key);
        if (d === "throw") throw new Error("binding down");
        return { success: !d };
      },
    };
  }

  test("writes are limited per IP and per session", async () => {
    const l = limiter(() => false);
    const { h, session } = await signedIn({ limiter: l });
    l.keys.length = 0;
    await h.write("/me/prefs", "PUT", session, { topics: [] }, { "CF-Connecting-IP": "192.0.2.10" });
    expect(l.keys[0]).toBe("ip:192.0.2.10");
    expect(l.keys[1]).toMatch(/^session:[A-Za-z0-9_-]{43}$/);
    expect(l.keys[1]).not.toContain(session);
  });

  test("over the limit answers 429 and writes nothing", async () => {
    for (const prefix of ["ip:", "session:"]) {
      const l = limiter((k) => k.startsWith(prefix));
      const h = harness({ limiter: l });
      // Sign in with a permissive limiter phase: the login limit uses the ip: key.
      const { session } = prefix === "ip:" ? await harness().signIn() : await h.signIn();
      const r = await h.write("/me/prefs", "PUT", session, { topics: [] });
      expect(r.status).toBe(429);
      expect(h.db.count("prefs")).toBe(0);
    }
  });

  test("login is limited per IP", async () => {
    const h = harness({ limiter: limiter((k) => k.startsWith("ip:")) });
    expect((await h.call("/auth/login")).status).toBe(429);
    expect(h.db.count("oauth_states")).toBe(0);
  });

  test("reads are not limited, and a missing binding is skipped", async () => {
    const l = limiter(() => true);
    const h = harness({ limiter: l });
    expect((await h.get("/me", null)).status).toBe(401);
    expect(l.keys).toHaveLength(0);
    const { h: h2, session } = await signedIn();
    expect((await h2.write("/me/prefs", "PUT", session, { topics: [] })).status).toBe(200);
  });

  test("a failing binding fails closed", async () => {
    const h = harness({ limiter: limiter(() => "throw") });
    expect((await h.call("/auth/login")).status).toBe(503);
  });
});

describe("routing", () => {
  test("unknown paths are 404 and wrong methods 405", async () => {
    const { h, session } = await signedIn();
    expect((await h.get("/", session)).status).toBe(404);
    expect((await h.write("/auth/login", "POST", session)).status).toBe(405);
    expect((await h.write("/me/export", "DELETE", session)).status).toBe(405);
    expect((await h.call("/me", { method: "PATCH", headers: { Cookie: `gf_session=${session}` } })).status).toBe(405);
  });
});
