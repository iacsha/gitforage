// Optional sign-in (site.accounts) and feedback.mode on the site: config, CSP, the header
// control, privacy.html, the Keep / Leave it buttons per mode, and the pure merge and
// sync-fallback logic in account-core.js. Synthetic names and origins only.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { validateConfig, type CatalogItem, type CatalogState, type Digest, type DigestItem } from "@gitforage/core";
import { csp, renderSite } from "../src/index.ts";
import { loginUrl as serverLoginUrl, returnPath as serverReturnPath } from "../src/accounts.ts";
import * as ac from "../assets/account-core.js";
import * as core from "../assets/personalize-core.js";

const NOW = "2026-11-28T12:00:00.000Z";
const API = "https://api.portal.example";
const AVATARS = "https://avatars.githubusercontent.com";
const assets = join(import.meta.dir, "..", "assets");

const PERSONALIZE = {
  enabled: true,
  catalog: { groups: [{ name: "Healthcare", topics: ["hl7", "fhir", "dicom"] }], per_topic: 25 },
  packs: [{ id: "health", name: "Healthcare dev", topics: ["hl7", "fhir"] }],
};

function config(o: { accounts?: unknown; mode?: string; personalize?: boolean; url?: string } = {}) {
  return validateConfig({
    topics: ["hl7", "fhir"],
    site: {
      repo: "acme/portal", title: "Acme portal",
      ...(o.url ? { url: o.url } : {}),
      ...(o.personalize === false ? {} : { personalize: PERSONALIZE }),
      ...(o.accounts !== undefined ? { accounts: o.accounts } : {}),
    },
    ...(o.mode ? { feedback: { mode: o.mode } } : {}),
  });
}

function dItem(full: string, o: Partial<DigestItem> = {}): DigestItem {
  return {
    full_name: full, url: `https://github.com/${full}`, score: 10, stars: 120, language: "TypeScript", description: "A tool",
    sources: ["search"], reasons: [{ rule: "topic_match", points: 3, text: "your topic hl7" }], topics: ["hl7"], via_topics: [],
    created_at: "2026-10-01T00:00:00.000Z", pushed_at: "2026-11-20T00:00:00.000Z", lang: "en", health: null, ...o,
  };
}
const digest = (mode: "discover" | "contribute", items: DigestItem[]): Digest =>
  ({ version: 1, date: "2026-11-28", mode, generated_at: "2026-11-28T06:00:00.000Z", items });
const catItem = (full: string, topics: string[]): CatalogItem => ({
  full_name: full, description: "A tool", topics, language: "Go", stars: 100, velocity: 12, created_at: "2026-10-01T00:00:00.000Z",
  pushed_at: "2026-11-19T00:00:00.000Z", sources: ["search"], base: 5, rising: 1, reasons: [{ rule: "license", points: 1, text: "MIT licensed" }], lang: "en",
});
const state: CatalogState = { version: 1, generated_at: "2026-11-28T06:00:00.000Z", items: [catItem("good/one", ["hl7"]), catItem("good/two", ["fhir"])] };

const build = (cfg: ReturnType<typeof config>) =>
  renderSite(cfg, [digest("discover", [dItem("a/one"), dItem("b/two")]), digest("contribute", [dItem("c/three")])], { now: NOW, catalog: state });

const cspOf = (page: string) => (page.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/)?.[1] ?? "").replaceAll("&#39;", "'");
const directive = (policy: string, name: string) => policy.split("; ").find((d) => d.startsWith(name + " ")) ?? null;

describe("config: site.accounts and feedback.mode", () => {
  test("defaults: no accounts, issues mode", () => {
    const c = config();
    expect(c.site.accounts).toBeNull();
    expect(c.feedback.mode).toBe("issues");
  });

  test("a plain https origin is accepted (a trailing slash is dropped)", () => {
    expect(config({ accounts: { api: API } }).site.accounts).toEqual({ api: API });
    expect(config({ accounts: { api: API + "/" } }).site.accounts).toEqual({ api: API });
    expect(config({ accounts: null }).site.accounts).toBeNull();
  });

  const bad = [
    "http://api.portal.example", "https://api.portal.example/v1", "https://api.portal.example:8443", "https://user:pw@api.portal.example",
    "https://api.portal.example/?x=1", "https://api.portal.example/#x", "https://localhost", "https://API.portal.example", "javascript:alert(1)",
    "https://api.portal.example\" onerror=\"x", "", 42, ["https://api.portal.example"], "https://exa mple.com",
  ];
  test.each(bad.map((v) => [v]))("refuses accounts.api %p", (api) => {
    expect(() => config({ accounts: { api } })).toThrow(/site\.accounts\.api/);
  });

  test("refuses unknown accounts keys and a bad mode", () => {
    expect(() => config({ accounts: { api: API, secret: "x" } })).toThrow(/site\.accounts/);
    expect(() => config({ mode: "remote" })).toThrow(/feedback\.mode/);
    expect(config({ mode: "local" }).feedback.mode).toBe("local");
  });
});

describe("CSP (T5)", () => {
  test("without accounts the policy is exactly as before", () => {
    const want = "default-src 'none'; style-src 'self'; font-src 'self'; script-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'";
    expect(csp(config({ personalize: false }).site)).toBe(want);
    for (const [path, page] of build(config())) {
      if (!path.endsWith(".html")) continue;
      expect(cspOf(page)).not.toContain(API);
      expect(cspOf(page)).not.toContain(AVATARS);
    }
  });

  test("with accounts, connect-src gains exactly the API origin, and img-src the avatar host, on every page", () => {
    const files = build(config({ accounts: { api: API } }));
    for (const [path, page] of files) {
      if (!path.endsWith(".html")) continue;
      const p = cspOf(page);
      const connect = directive(p, "connect-src")!;
      const expected = path === "index.html" ? `connect-src 'self' https://api.github.com ${API}` : `connect-src ${API}`;
      expect([path, connect]).toEqual([path, expected]);
      expect(directive(p, "img-src")).toBe(`img-src 'self' data: ${AVATARS}`);
      expect(directive(p, "script-src")).toBe("script-src 'self'");
      expect(p).toContain("form-action 'none'");
    }
  });
});

describe("the header control and privacy.html", () => {
  test("without accounts nothing account-related renders or ships", () => {
    const files = build(config());
    expect(files.has("privacy.html")).toBe(false);
    for (const [path, page] of files) {
      if (!path.endsWith(".html")) continue;
      for (const s of ["data-account", "account.js", "privacy.html", "Sign in", "data-signin", "data-merge"]) expect([path, s, page.includes(s)]).toEqual([path, s, false]);
    }
    // personalize.js imports account.js, which ships idle.
    expect(files.has("assets/account.js")).toBe(true);
    expect(build(config({ personalize: false })).has("assets/account.js")).toBe(false);
  });

  test("with accounts every page carries a hidden sign-in control with a safe return path", () => {
    const files = build(config({ accounts: { api: API } }));
    const idx = files.get("index.html")!;
    expect(idx).toContain(`<div class="account" data-account data-api="${API}" hidden>`);
    expect(idx).toContain(`<a class="pref-btn" href="${API}/auth/login?return_to=%2F" data-signin>Sign in with GitHub</a>`);
    expect(files.get("topics/hl7.html")!).toContain(`href="${API}/auth/login?return_to=%2Ftopics%2Fhl7.html"`);
    expect(files.get("archive/index.html")!).toContain(`href="${API}/auth/login?return_to=%2Farchive%2F"`);
    for (const [path, page] of files) {
      if (!path.endsWith(".html")) continue;
      expect([path, page.includes(`<script type="module" src="`) && page.includes(`assets/account.js"></script>`)]).toEqual([path, true]);
      expect([path, page.includes("privacy.html\">Privacy</a>")]).toEqual([path, true]);
      expect([path, page.includes("data-signin-notice role=\"status\" hidden")]).toEqual([path, true]);
      expect(page).not.toContain("<img");
    }
    expect(files.has("assets/account-core.js")).toBe(true);
  });

  test("the server return path follows site.url and only ever yields plain paths", () => {
    const site = config({ accounts: { api: API }, url: "https://portal.example/guide/" }).site;
    expect(serverReturnPath(site, "index.html")).toBe("/guide/");
    expect(serverReturnPath(site, "haul/index.html")).toBe("/guide/haul/");
    expect(serverReturnPath(site, "topics/hl7.html")).toBe("/guide/topics/hl7.html");
    for (const bad of ["../x", "/abs", "a/../../b", "x y.html", ".hidden"]) expect(serverReturnPath(site, bad)).toBe("/");
    expect(serverLoginUrl(API, "/a?b=c&d")).toBe(`${API}/auth/login?return_to=%2Fa%3Fb%3Dc%26d`);
  });

  test("privacy.html lists exactly the stored data, the revoke, export and delete", () => {
    const page = build(config({ accounts: { api: API } })).get("privacy.html")!;
    const items = [...page.matchAll(/<ul class="privacy-list">([\s\S]*?)<\/ul>/g)].map((m) => [...m[1].matchAll(/<li>([\s\S]*?)<\/li>/g)].map((x) => x[1]));
    expect(items[0]).toEqual([
      "Your GitHub numeric id (the key, because logins can change), your login and your avatar URL.",
      "Your picked topics and display settings.",
      "Your marks: the repo's full name, keep or skip, and a timestamp.",
      "Session ids: random, stored only as a hash, and expiring after 30 days.",
    ]);
    expect(items[1].join(" ")).toContain("No email address.");
    expect(items[1].join(" ")).toContain("revokes it at GitHub");
    expect(page).toContain(`<a href="${API}/me/export">download everything stored for your account</a>`);
    expect(page).toContain(`<button type="button" class="btn btn-skip" data-delete-account hidden>Delete my account</button>`);
    expect(page).toContain("sharing flag that is off");
    expect(page).not.toContain("—");
  });

  test("the About page points to the privacy page only with accounts", () => {
    expect(build(config({ accounts: { api: API } })).get("about.html")!).toContain(`<a href="privacy.html">The privacy page</a>`);
    expect(build(config()).get("about.html")!).not.toContain("privacy.html");
  });
});

describe("Keep and Leave it per feedback.mode", () => {
  test("issues (default): issue links plus the separate More like this / Hide pair, as in v1", () => {
    const files = build(config());
    const idx = files.get("index.html")!;
    expect(idx).toContain("https://github.com/acme/portal/issues/new?template=gitforage-feedback.md&amp;title=keep%3A%20a%2Fone");
    expect(idx).toContain(">More like this</button>");
    expect(idx).not.toContain("data-feedback=");
    expect(JSON.parse(files.get("catalog.json")!).portal).toBe("acme/portal");
    expect(files.get("about.html")!).toContain("open a prefilled GitHub issue");
  });

  test("local: no issue links anywhere, Keep / Leave it are the personal marks, hidden until JS", () => {
    const files = build(config({ mode: "local", accounts: { api: API } }));
    for (const [path, page] of files) {
      if (!path.endsWith(".html") && path !== "catalog.json") continue;
      expect([path, page.includes("/issues/new")]).toEqual([path, false]);
      expect([path, page.includes("More like this")]).toEqual([path, false]);
    }
    const idx = files.get("index.html")!;
    expect(idx).toContain('data-feedback="local"');
    expect(idx).toContain(`<div class="local-marks actions" data-local-marks hidden>`);
    expect(idx).toContain(`data-local-mark="keep" aria-pressed="false" aria-label="Keep a/one: your own mark">Keep</button>`);
    expect(idx).toContain(`data-local-mark="skip" aria-pressed="false" aria-label="Leave it: a/one, your own mark">Leave it</button>`);
    // No visible Keep without JavaScript: every Keep button sits inside a hidden container.
    expect(idx.match(/<div class="local-marks actions" data-local-marks hidden>/g)!.length).toBe(idx.match(/data-local-mark="keep"/g)!.length);
    expect(JSON.parse(files.get("catalog.json")!).portal).toBeNull();
    const about = files.get("about.html")!;
    expect(about).toContain("Keep and Leave it are your own marks.");
    expect(about).toContain("Signed in with GitHub, they are saved to your account");
    expect(about).toContain("Your picks, your Keep and Leave it marks");
    expect(idx).toContain(`<p class="personal-hint" data-signin-hint hidden>Sign in to keep these on every device.</p>`);
    expect(idx).toContain(`<section class="merge" data-merge aria-labelledby="merge-text" hidden>`);
  });

  test("local without accounts or personalize: no buttons and no dead controls", () => {
    const files = build(config({ mode: "local", personalize: false }));
    const idx = files.get("index.html")!;
    expect(idx).not.toContain("data-local-mark");
    expect(idx).not.toContain("btn-keep");
    expect(idx).not.toContain("/issues/new");
    expect(files.get("about.html")!).toContain("appear on the Discover page when topic picking");
  });
});

describe("account-core.js", () => {
  test("apiOrigin and avatarUrl accept only what they should", () => {
    expect(ac.apiOrigin(API)).toBe(API);
    for (const v of [API + "/", "http://api.portal.example", API + "/x", API + ":1", null, 1, "javascript:x"]) expect(ac.apiOrigin(v)).toBeNull();
    expect(ac.avatarUrl("https://avatars.githubusercontent.com/u/1?v=4")).toBe("https://avatars.githubusercontent.com/u/1?v=4");
    for (const v of ["http://avatars.githubusercontent.com/u/1", "https://evil.example/a.png", "https://avatars.githubusercontent.com.evil.example/", "javascript:alert(1)", "", 7]) {
      expect(ac.avatarUrl(v)).toBeNull();
    }
  });

  test("returnPath mirrors the API's rule and drops the signin parameter", () => {
    expect(ac.returnPath("/topics/hl7.html", "?t=hl7,fhir")).toBe("/topics/hl7.html?t=hl7,fhir");
    expect(ac.returnPath("/", "?signin=failed")).toBe("/");
    expect(ac.returnPath("/", "?t=hl7&signin=failed")).toBe("/?t=hl7");
    for (const [p, q] of [["//evil.example", ""], ["/a/../b", ""], ["/%2e%2e/", ""], ["/a b", ""], ["/.git", ""], [null, ""], ["https://evil.example/", ""]]) {
      expect(ac.returnPath(p, q)).toBe("/");
    }
    expect(ac.returnPath("/x", "?a=<script>")).toBe("/x");
    expect(ac.loginUrl(API, "/a?t=b")).toBe(`${API}/auth/login?return_to=%2Fa%3Ft%3Db`);
  });

  test("signinFailed reads only the exact value", () => {
    expect(ac.signinFailed("?signin=failed")).toBe(true);
    expect(ac.signinFailed("?signin=failed2")).toBe(false);
    expect(ac.signinFailed("")).toBe(false);
    expect(ac.withoutSignin("?a=1&signin=failed")).toBe("?a=1");
  });

  test("parseMe validates the account and drops what does not fit", () => {
    const me = ac.parseMe(JSON.stringify({
      login: "test-user-a", avatar_url: "https://evil.example/a.png",
      prefs: { topics: ["hl7", "Bad", "hl7", "<x>"], pack: "../x", settings: { theme: "dark", colour: "red", density: "huge", fields_off: ["stars", "evil", "stars"] } },
      marks: { "a/one": { mark: "keep", updated_at: "2026-11-27T00:00:00.000Z" }, "bad name/x": { mark: "keep" }, "b/two": { mark: "like" }, "c/three": { mark: "skip", updated_at: "nope" } },
    }))!;
    expect(me).toEqual({
      login: "test-user-a", avatar: null,
      prefs: { topics: ["hl7"], pack: null, settings: { theme: "dark", fields_off: ["stars"] } },
      marks: { "a/one": { mark: "keep", at: Date.parse("2026-11-27T00:00:00.000Z") }, "c/three": { mark: "skip", at: null } },
    });
    for (const bad of ["", "nope", "[]", JSON.stringify({ login: "bad login" }), JSON.stringify({ login: "x".repeat(40) }), "x".repeat(ac.ACCOUNT_LIMITS.meBytes + 1), null]) {
      expect(ac.parseMe(bad)).toBeNull();
    }
    expect(ac.parseMe(JSON.stringify({ login: "u", prefs: null, marks: null }))).toEqual({ login: "u", avatar: null, prefs: null, marks: {} });
  });

  test("toLocalMarks takes topics and language from the catalog, case-insensitively", () => {
    const out = ac.toLocalMarks({ "Good/One": { mark: "keep", at: 5 }, "z/z": { mark: "skip", at: null } }, state.items);
    expect(out["Good/One"]).toEqual({ mark: "keep", topics: ["hl7"], language: "Go", at: 5 });
    expect(out["z/z"]).toEqual({ mark: "skip", topics: [], language: null });
  });
});

describe("merge on first sign-in", () => {
  const me = (marks: Record<string, { mark: "keep" | "skip"; at: number | null }>, topics: string[] = []) =>
    ({ login: "test-user-a", avatar: null, prefs: topics.length ? { topics, pack: null, settings: { theme: "dark" } } : null, marks });
  const lm = (mark: "keep" | "skip", at?: number) => ({ mark, topics: [], language: null, ...(at ? { at } : {}) });

  test("new local marks are sent; the server wins a conflict without timestamps", () => {
    const plan = ac.mergePlan({ "a/one": lm("keep"), "b/two": lm("skip"), "c/three": lm("keep") }, null, me({ "B/Two": { mark: "keep", at: 100 }, "c/three": { mark: "keep", at: null } }));
    expect(plan.send).toEqual([["a/one", "keep"]]);
    expect(plan.marks).toBe(3);
    expect(plan.offer).toBe(true);
    expect(ac.mergeQuestion(plan)).toBe("Bring your 3 marks from this browser?");
  });

  test("a newer local mark wins when both sides carry timestamps; an older one loses", () => {
    const server = me({ "a/one": { mark: "skip", at: 1000 }, "b/two": { mark: "skip", at: 1000 } });
    const plan = ac.mergePlan({ "a/one": lm("keep", 2000), "b/two": lm("keep", 500) }, null, server);
    expect(plan.send).toEqual([["a/one", "keep"]]);
    // No server timestamp: the server still wins.
    expect(ac.mergePlan({ "a/one": lm("keep", 2000) }, null, me({ "a/one": { mark: "skip", at: null } })).send).toEqual([]);
  });

  test("picks are sent only when the account has none, and keep the account's settings", () => {
    const picks = { topics: ["hl7", "fhir"], pack: "health" };
    const p1 = ac.mergePlan({}, picks, me({}));
    expect(p1.picks).toEqual(picks);
    expect(ac.mergeQuestion(p1)).toBe("Bring your 2 picked topics from this browser?");
    const p2 = ac.mergePlan({ "a/one": lm("keep") }, picks, me({}, ["dicom"]));
    expect(p2.picks).toBeNull();
    expect(ac.mergeQuestion(p2)).toBe("Bring your 1 mark and 2 picked topics from this browser?");
    expect(ac.prefsBody(picks, me({}, ["dicom"]))).toEqual({ topics: ["hl7", "fhir"], pack: "health", settings: { theme: "dark" } });
    expect(ac.prefsBody({ topics: ["hl7", "Bad"], pack: "../x" }, null)).toEqual({ topics: ["hl7"], pack: null, settings: {} });
  });

  test("nothing local means no offer", () => {
    expect(ac.mergePlan({}, null, me({ "a/one": { mark: "keep", at: 1 } })).offer).toBe(false);
    expect(ac.mergePlan({}, { topics: [], pack: null }, me({})).offer).toBe(false);
  });

  test("a Not now is remembered until the local marks or picks change, per login, and names no repo", () => {
    const a = ac.mergeSignature("test-user-a", { "a/one": lm("keep") }, null);
    expect(ac.mergeSignature("test-user-a", { "a/one": lm("keep") }, null)).toBe(a);
    expect(ac.mergeSignature("test-user-a", { "a/one": lm("skip") }, null)).not.toBe(a);
    expect(ac.mergeSignature("test-user-a", { "a/one": lm("keep") }, { topics: ["hl7"] })).not.toBe(a);
    expect(ac.mergeSignature("test-user-b", { "a/one": lm("keep") }, null)).not.toBe(a);
    expect(a).not.toContain("a/one");
  });
});

describe("sync fallback", () => {
  const m = (mark: "keep" | "skip", at = 1) => ({ mark, topics: [], language: null, at });

  test("a failed write keeps the mark in this browser, replacing any older copy, case-insensitively", () => {
    const local = { "a/one": m("skip"), "b/two": m("keep") };
    const out = ac.keepLocally(local, "A/One", m("keep", 9));
    expect(Object.keys(out)).toEqual(["b/two", "A/One"]);
    expect(out["A/One"]).toEqual(m("keep", 9));
    expect(local).toEqual({ "a/one": m("skip"), "b/two": m("keep") }); // the input is not changed
  });

  test("a failed removal or a bad name changes nothing", () => {
    const local = { "a/one": m("skip") };
    expect(ac.keepLocally(local, "a/one", null)).toEqual(local);
    expect(ac.keepLocally(local, "../x", m("keep"))).toEqual(local);
  });

  test("local marks keep their timestamp through storage, and drop a bad one", () => {
    const raw = core.writeMarks({ "a/one": { mark: "keep", topics: ["hl7"], language: null, at: 1700000000000 } } as any);
    expect(core.readMarks(raw)["a/one"]).toEqual({ mark: "keep", topics: ["hl7"], language: null, at: 1700000000000 });
    const bad = JSON.stringify({ v: 1, marks: { "a/one": { mark: "keep", topics: [], language: null, at: "soon" }, "b/two": { mark: "skip", topics: [], language: null, at: -5 } } });
    expect(core.readMarks(bad)).toEqual({ "a/one": { mark: "keep", topics: [], language: null }, "b/two": { mark: "skip", topics: [], language: null } } as any);
  });
});

describe("account.js and personalize.js wiring", () => {
  const js = readFileSync(join(assets, "account.js"), "utf8");
  const pjs = readFileSync(join(assets, "personalize.js"), "utf8");

  test("account.js sets only fixed attributes, and the avatar src only from avatarUrl", () => {
    const attrs = [...js.matchAll(/\.setAttribute\("([a-z-]+)"/g)].map((m) => m[1]);
    expect([...new Set(attrs)].sort()).toEqual(["alt", "height", "href", "referrerpolicy", "src", "width"]);
    expect(js).toContain(`img.setAttribute("src", me.avatar);`);
    expect(js).toContain("ac.parseMe(text)");
    expect(js).toContain(`link.setAttribute("href", ac.loginUrl(api, ac.returnPath(`);
    expect(js).not.toMatch(/\.(href|src|action)\s*=/);
  });

  test("every request carries credentials and every write the CSRF header", () => {
    const fetches = [...js.matchAll(/fetch\(/g)].length;
    expect(fetches).toBe(2);
    expect([...js.matchAll(/credentials: "include"/g)].length).toBe(2);
    expect(js).toContain(`const headers = { "X-Gitforage": "1" };`);
    expect(pjs).not.toMatch(/fetch\([^)]*api/);
  });

  test("the write path is allow-listed in send()", () => {
    expect(js).toContain(String.raw`/^\/(?:auth\/logout(?:-all)?|me(?:\/prefs|\/marks\/[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100})?)$/`);
  });

  test("personalize.js falls back to this browser on a failed write and never merges silently", () => {
    expect(pjs).toContain("if (!ok && m) keepLocally(full, m);");
    expect(pjs).toContain("save(KEYS.picks, sel.topics.length ? core.writePicks(sel) : null);");
    expect(pjs).toContain("yes.onclick = async function ()");
    expect(pjs).toContain("save(KEYS.declined, sig);");
    expect(pjs).toContain("save(KEYS.marks, left ? core.writeMarks(failed) : null);");
  });
});

describe("nudge reason names the visible buttons", () => {
  const items = [catItem("good/one", ["hl7"]), catItem("good/two", ["hl7"])];
  const marks = (mark: "keep" | "skip") => ({ "good/one": { mark, topics: ["hl7"], language: "Go" } }) as any;
  const reason = (mark: "keep" | "skip", mode?: "issues" | "local") =>
    core.rank(items, ["hl7"], marks(mark), { topic_match: 3, feedback: 1 }, mode).find((r) => r.item.full_name === "good/two")!.reasons.find((r) => r.rule === "feedback")!.text;

  test("local mode says Keep and Leave it, never More like this or Hide", () => {
    expect(reason("keep", "local")).toBe("like repos you marked Keep");
    expect(reason("skip", "local")).toBe("like repos you marked Leave it");
  });

  test("issues mode (the default) keeps the v1 wording", () => {
    expect(reason("keep")).toBe("like repos you marked More like this");
    expect(reason("skip", "issues")).toBe("like repos you hid");
  });

  test("personalize.js passes the page's mode to rank()", () => {
    const pjs = readFileSync(join(assets, "personalize.js"), "utf8");
    expect([...pjs.matchAll(/core\.rank\(([^)]*)\)/g)].map((m) => m[1].endsWith('LOCAL_MODE ? "local" : "issues"'))).toEqual([true, true]);
  });
});

test("every module account.js loads ships, also with accounts on and personalize off", () => {
  const files = build(config({ accounts: { api: API }, personalize: false }));
  const seen = new Set<string>();
  const walk = (name: string) => {
    if (seen.has(name)) return;
    seen.add(name);
    expect([name, files.has(`assets/${name}`)]).toEqual([name, true]);
    for (const m of files.get(`assets/${name}`)!.matchAll(/^import [^;]* from "\.\/([a-z-]+\.js)";$/gm)) walk(m[1]);
  };
  walk("account.js");
  expect([...seen].sort()).toEqual(["account-core.js", "account.js", "personalize-core.js", "strings.js"]);
});
