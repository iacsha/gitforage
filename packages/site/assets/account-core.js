// gitforage portal: the pure logic behind optional sign-in (site.accounts), shared by
// the browser (account.js, personalize.js) and the tests. No DOM, no network, no storage.
//
// Everything here is untrusted input: the API's responses, the page URL and
// localStorage. Each has a validator that checks the shape, caps the size and keeps
// only allow-listed values, as personalize-core.js does for the catalog.

import { isFullName, isLogin, isTopic, LIMITS as CORE_LIMITS, PACK_RE } from "./personalize-core.js";

export const AVATAR_HOST = "avatars.githubusercontent.com";
export const ACCOUNT_LIMITS = {
  /** GET /me at its largest: 5,000 marks plus prefs, with room to spare. */
  meBytes: 1048576,
  marks: 5000,
  topics: 200,
  path: 512,
};
const HOST_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)+$/;
// The same return_to rule the API applies (packages/api/src/validate.ts safeReturnTo).
const PATH_RE = /^\/(?:[A-Za-z0-9_-][A-Za-z0-9._~-]{0,99}\/)*(?:[A-Za-z0-9_-][A-Za-z0-9._~-]{0,99})?$/;
const EXTRA_RE = /^(?:[?#][A-Za-z0-9_.~=&,+-]{0,200})?$/;
const SETTINGS = { theme: ["system", "light", "dark"], lang: ["only", "all"], density: ["comfortable", "compact", "list"], sort: ["score", "newest", "stars", "rising"] };
const FIELDS = ["reasons", "health", "language", "stars"];

/** @param {unknown} v @returns {v is Record<string, any>} */
const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

/** A plain https origin (no path, port, query or credentials), or null. */
/** @param {unknown} v @returns {string | null} */
export function apiOrigin(v) {
  if (typeof v !== "string" || v.length > 200) return null;
  /** @type {URL} */
  let u;
  try {
    u = new URL(v);
  } catch (e) {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port || u.search || u.hash || u.pathname !== "/" || !HOST_RE.test(u.hostname)) return null;
  const o = "https://" + u.hostname;
  return v === o ? o : null;
}

/** An avatar URL on GitHub's avatar host only, or null. */
/** @param {unknown} v @returns {string | null} */
export function avatarUrl(v) {
  if (typeof v !== "string" || !v || v.length > 300) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && u.hostname === AVATAR_HOST && !u.username && !u.password && !u.port ? u.href : null;
  } catch (e) {
    return null;
  }
}

/** Whether the page was opened with ?signin=failed (the API's fixed failure redirect). */
/** @param {unknown} search @returns {boolean} */
export function signinFailed(search) {
  if (typeof search !== "string" || search.length > 1024) return false;
  try {
    return new URLSearchParams(search).get("signin") === "failed";
  } catch (e) {
    return false;
  }
}

/** The query string without the signin parameter ("" when nothing is left). */
/** @param {string} search @returns {string} */
export function withoutSignin(search) {
  if (typeof search !== "string") return "";
  // Kept as written (not re-encoded), so "?t=hl7,fhir" stays readable and passes the path rule.
  const parts = search.replace(/^\?/, "").split("&").filter((p) => p && p.split("=")[0] !== "signin");
  return parts.length ? "?" + parts.join("&") : "";
}

/**
 * Where to return after sign-in: the current path and query, if they pass the same rule
 * the API uses, else "/". The signin parameter itself is never carried along.
 * @param {unknown} pathname @param {unknown} search @returns {string}
 */
export function returnPath(pathname, search) {
  if (typeof pathname !== "string" || !PATH_RE.test(pathname) || pathname.includes("/.")) return "/";
  const q = typeof search === "string" ? withoutSignin(search) : "";
  const out = pathname + (EXTRA_RE.test(q) ? q : "");
  return out.length <= ACCOUNT_LIMITS.path ? out : pathname;
}

/** @param {string} api @param {string} path @returns {string} */
export function loginUrl(api, path) {
  return api + "/auth/login?return_to=" + encodeURIComponent(path);
}

/** The API path for one mark, or null for a name that is not a plain owner/repo. */
/** @param {unknown} full @returns {string | null} */
export function markPath(full) {
  return isFullName(full) ? "/me/marks/" + full : null;
}

/**
 * @typedef {{ mark: "keep" | "skip", at: number | null }} ServerMark
 * @typedef {{ topics: string[], pack: string | null, settings: Record<string, any> }} ServerPrefs
 * @typedef {{ login: string, avatar: string | null, prefs: ServerPrefs | null, marks: Record<string, ServerMark> }} Me
 */

/** @param {unknown} v @returns {Record<string, any>} */
function cleanSettings(v) {
  /** @type {Record<string, any>} */
  const out = {};
  if (!isObj(v)) return out;
  for (const k of Object.keys(SETTINGS)) {
    const allowed = /** @type {Record<string, string[]>} */ (SETTINGS)[k];
    if (typeof v[k] === "string" && allowed.indexOf(v[k]) >= 0) out[k] = v[k];
  }
  if (Array.isArray(v.fields_off)) {
    const off = v.fields_off.filter((f, i, a) => typeof f === "string" && FIELDS.indexOf(f) >= 0 && a.indexOf(f) === i);
    if (off.length) out.fields_off = off;
  }
  return out;
}

/**
 * GET /me, checked: a login, an avatar on GitHub's host (else none), prefs and marks.
 * Returns null on anything malformed, which the page treats as signed out.
 * @param {unknown} text @returns {Me | null}
 */
export function parseMe(text) {
  if (typeof text !== "string" || !text || text.length > ACCOUNT_LIMITS.meBytes) return null;
  /** @type {unknown} */
  let d;
  try {
    d = JSON.parse(text);
  } catch (e) {
    return null;
  }
  if (!isObj(d) || !isLogin(d.login)) return null;
  /** @type {ServerPrefs | null} */
  let prefs = null;
  if (isObj(d.prefs)) {
    const topics = Array.isArray(d.prefs.topics)
      ? d.prefs.topics.slice(0, ACCOUNT_LIMITS.topics).filter((t, i, a) => isTopic(t) && a.indexOf(t) === i)
      : [];
    const pack = typeof d.prefs.pack === "string" && PACK_RE.test(d.prefs.pack) ? d.prefs.pack : null;
    prefs = { topics, pack, settings: cleanSettings(d.prefs.settings) };
  }
  /** @type {Record<string, ServerMark>} */
  const marks = Object.create(null);
  if (isObj(d.marks)) {
    let n = 0;
    for (const k of Object.keys(d.marks)) {
      if (n >= ACCOUNT_LIMITS.marks) break;
      const m = d.marks[k];
      if (!isFullName(k) || !isObj(m) || (m.mark !== "keep" && m.mark !== "skip")) continue;
      const at = typeof m.updated_at === "string" ? Date.parse(m.updated_at) : NaN;
      marks[k] = { mark: m.mark, at: Number.isFinite(at) ? at : null };
      n++;
    }
  }
  return { login: d.login, avatar: avatarUrl(d.avatar_url), prefs, marks };
}

/**
 * Server marks in the shape the ranking uses (personalize-core Marks), with each repo's
 * topics and language taken from the catalog when it carries the repo.
 * @param {Record<string, ServerMark>} server @param {{ full_name: string, topics: string[], language: string | null }[]} items
 */
export function toLocalMarks(server, items) {
  /** @type {Map<string, { topics: string[], language: string | null }>} */
  const byName = new Map();
  for (const it of items || []) byName.set(it.full_name.toLowerCase(), it);
  /** @type {Record<string, { mark: "keep" | "skip", topics: string[], language: string | null, at?: number }>} */
  const out = Object.create(null);
  for (const k of Object.keys(server)) {
    const it = byName.get(k.toLowerCase());
    const m = server[k];
    out[k] = { mark: m.mark, topics: it ? it.topics.slice(0, CORE_LIMITS.markTopics) : [], language: it ? it.language : null };
    if (m.at !== null) out[k].at = m.at;
  }
  return out;
}

/**
 * What "Bring your marks from this browser" would send. The server wins on a conflict
 * unless both sides carry a timestamp and the local mark is newer. Local picks are sent
 * only when the account has none. Names match case-insensitively, as GitHub's do.
 * @param {Record<string, { mark: "keep" | "skip", at?: number }>} local
 * @param {{ topics: string[], pack: string | null } | null} picks
 * @param {Me} me
 * @returns {{ marks: number, topics: number, send: [string, "keep" | "skip"][], picks: { topics: string[], pack: string | null } | null, offer: boolean }}
 */
export function mergePlan(local, picks, me) {
  /** @type {Map<string, ServerMark>} */
  const server = new Map();
  for (const k of Object.keys(me.marks)) server.set(k.toLowerCase(), me.marks[k]);
  /** @type {[string, "keep" | "skip"][]} */
  const send = [];
  const names = Object.keys(local).filter(isFullName);
  for (const k of names) {
    const l = local[k];
    const s = server.get(k.toLowerCase());
    if (!s) send.push([k, l.mark]);
    else if (s.mark !== l.mark && typeof l.at === "number" && s.at !== null && l.at > s.at) send.push([k, l.mark]);
  }
  const localTopics = picks && Array.isArray(picks.topics) ? picks.topics.filter(isTopic) : [];
  const serverHasPicks = !!(me.prefs && me.prefs.topics.length);
  const sendPicks = localTopics.length && !serverHasPicks ? { topics: localTopics, pack: picks ? picks.pack : null } : null;
  return { marks: names.length, topics: localTopics.length, send, picks: sendPicks, offer: names.length > 0 || localTopics.length > 0 };
}

/** "Bring your 12 marks and 3 picked topics from this browser?" */
/** @param {{ marks: number, topics: number }} plan @returns {string} */
export function mergeQuestion(plan) {
  /** @param {number} n @param {string} one */
  const part = (n, one) => n.toLocaleString("en-US") + " " + (n === 1 ? one : one + "s");
  const what = [plan.marks ? part(plan.marks, "mark") : "", plan.topics ? part(plan.topics, "picked topic") : ""].filter(Boolean).join(" and ");
  return "Bring your " + what + " from this browser?";
}

/**
 * A short fingerprint of what this browser holds, per login, so a "Not now" is
 * remembered until the local marks or picks change. Holds no repo names.
 * @param {string} login @param {Record<string, { mark: string, at?: number }>} local @param {{ topics: string[] } | null} picks
 */
export function mergeSignature(login, local, picks) {
  let h = 5381;
  const text = Object.keys(local).sort().map((k) => k.toLowerCase() + ":" + local[k].mark).join(",") + "|" + (picks ? picks.topics.join(",") : "");
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return login.toLowerCase() + ":" + h.toString(36);
}

/** The PUT /me/prefs body for picks, keeping the account's display settings as they are. */
/** @param {{ topics: string[], pack: string | null }} picks @param {Me | null} me */
export function prefsBody(picks, me) {
  return {
    topics: picks.topics.filter(isTopic).slice(0, ACCOUNT_LIMITS.topics),
    pack: typeof picks.pack === "string" && PACK_RE.test(picks.pack) ? picks.pack : null,
    settings: me && me.prefs ? me.prefs.settings : {},
  };
}

/**
 * The sync fallback: when a write to the account fails, the mark is kept in this
 * browser's marks instead (moved to the end, so the cap drops the oldest first).
 * A failed removal changes nothing here: the mark is still on the account.
 * @template {{ mark: "keep" | "skip" }} M
 * @param {Record<string, M>} local @param {string} full @param {M | null} mark @returns {Record<string, M>}
 */
export function keepLocally(local, full, mark) {
  /** @type {Record<string, M>} */
  const out = Object.create(null);
  if (!isFullName(full)) return Object.assign(out, local);
  for (const k of Object.keys(local)) if (k.toLowerCase() !== full.toLowerCase() || !mark) out[k] = local[k];
  if (mark) out[full] = mark;
  return out;
}
