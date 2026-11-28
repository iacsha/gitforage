// Input rules. Everything that reaches D1 or a redirect passes through one of these.

// The v1 repo-name rule, copied from packages/core/src/sanitize.ts (isSafeName and
// isSafeFullName) so the Worker keeps zero imports. A test checks the two agree.
const NAME_RE = /^[A-Za-z0-9_.-]+$/;
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

export function isSafeName(s: string): boolean {
  return s.length > 0 && s.length <= 100 && NAME_RE.test(s) && s !== "." && s !== "..";
}

/** "owner/repo" with both halves passing isSafeName. */
export function isSafeFullName(full: string): boolean {
  const parts = full.split("/");
  return parts.length === 2 && isSafeName(parts[0]) && isSafeName(parts[1]);
}

/** The topic slug rule used across gitforage (core, site). */
export const TOPIC_RE = /^[a-z0-9][a-z0-9-]{0,49}$/;

export const LIMITS = {
  bodyBytes: 16 * 1024,
  topics: 200,
  marks: 5000,
  returnTo: 512,
} as const;

export const MARKS = ["keep", "skip"] as const;
export type Mark = (typeof MARKS)[number];
export const isMark = (v: unknown): v is Mark => v === "keep" || v === "skip";

/** Known display settings and their allowed values, mirroring the site's localStorage keys. */
const SETTINGS: Record<string, readonly string[]> = {
  theme: ["system", "light", "dark"],
  lang: ["only", "all"],
  density: ["comfortable", "compact", "list"],
  sort: ["score", "newest", "stars", "rising"],
};
const FIELDS = ["reasons", "health", "language", "stars"];

export interface Settings {
  theme?: string;
  lang?: string;
  density?: string;
  sort?: string;
  fields_off?: string[];
}

export interface Prefs {
  topics: string[];
  pack: string | null;
  settings: Settings;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const onlyKeys = (o: Record<string, unknown>, keys: string[]) => Object.keys(o).every((k) => keys.includes(k));

/** Strict schema for `PUT /me/prefs`. Unknown keys, wrong types, duplicates and over-cap lists are rejected. */
export function parsePrefs(v: unknown): { ok: true; prefs: Prefs } | { ok: false; error: string } {
  if (!isObj(v) || !onlyKeys(v, ["topics", "pack", "settings"])) return { ok: false, error: "shape" };
  if (!Array.isArray(v.topics) || v.topics.length > LIMITS.topics) return { ok: false, error: "topics" };
  const topics: string[] = [];
  for (const t of v.topics) {
    if (typeof t !== "string" || !TOPIC_RE.test(t) || topics.includes(t)) return { ok: false, error: "topics" };
    topics.push(t);
  }
  let pack: string | null = null;
  if (v.pack !== undefined && v.pack !== null) {
    if (typeof v.pack !== "string" || !TOPIC_RE.test(v.pack)) return { ok: false, error: "pack" };
    pack = v.pack;
  }
  const settings: Settings = {};
  if (v.settings !== undefined) {
    const s = v.settings;
    if (!isObj(s) || !onlyKeys(s, [...Object.keys(SETTINGS), "fields_off"])) return { ok: false, error: "settings" };
    for (const [key, allowed] of Object.entries(SETTINGS)) {
      if (s[key] === undefined) continue;
      if (typeof s[key] !== "string" || !allowed.includes(s[key])) return { ok: false, error: "settings" };
      (settings as Record<string, string>)[key] = s[key];
    }
    if (s.fields_off !== undefined) {
      if (!Array.isArray(s.fields_off) || s.fields_off.length > FIELDS.length) return { ok: false, error: "settings" };
      const off: string[] = [];
      for (const f of s.fields_off) {
        if (typeof f !== "string" || !FIELDS.includes(f) || off.includes(f)) return { ok: false, error: "settings" };
        off.push(f);
      }
      settings.fields_off = off;
    }
  }
  return { ok: true, prefs: { topics, pack, settings } };
}

const RETURN_PATH_RE = /^\/(?:[A-Za-z0-9_-][A-Za-z0-9._~-]{0,99}\/)*(?:[A-Za-z0-9_-][A-Za-z0-9._~-]{0,99})?$/;
const RETURN_EXTRA_RE = /^(?:[?#][A-Za-z0-9_.~=&,+-]{0,200})?$/;

/**
 * Where to send the browser after sign-in, as a path on the site. Only a relative path
 * is accepted ("/", "/topics/x", "/haul/index.html"): it must start with a single "/",
 * resolve to SITE_ORIGIN, and every segment must be plain (no dot segments, no encoding,
 * no backslashes, no control characters). Anything else becomes "/".
 */
export function safeReturnTo(raw: string | null, siteOrigin: string): string {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > LIMITS.returnTo) return "/";
  if (raw[0] !== "/" || raw[1] === "/" || /[\\\s\u0000-\u001f\u007f-\u009f%@]/.test(raw)) return "/";
  if (raw.includes("/.")) return "/"; // no dot segments, no dot-files
  let u: URL;
  try {
    u = new URL(raw, siteOrigin + "/");
  } catch {
    return "/";
  }
  if (u.origin !== siteOrigin || !RETURN_PATH_RE.test(u.pathname)) return "/";
  const search = RETURN_EXTRA_RE.test(u.search) ? u.search : "";
  const hash = RETURN_EXTRA_RE.test(u.hash) ? u.hash : "";
  return u.pathname + search + hash;
}

export interface GitHubUser {
  id: number;
  login: string;
  avatar_url: string;
}

/** Keep only the numeric id, the login and an avatar URL on GitHub's avatar host. */
export function parseGitHubUser(v: unknown): GitHubUser | null {
  if (!isObj(v)) return null;
  const { id, login } = v;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return null;
  if (typeof login !== "string" || !LOGIN_RE.test(login)) return null;
  let avatar = "";
  if (typeof v.avatar_url === "string" && v.avatar_url.length <= 300) {
    try {
      const u = new URL(v.avatar_url);
      if (u.protocol === "https:" && u.hostname === "avatars.githubusercontent.com" && !u.username && !u.password) avatar = u.href;
    } catch {
      avatar = "";
    }
  }
  return { id, login, avatar_url: avatar };
}
