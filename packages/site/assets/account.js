// gitforage portal: optional sign-in with GitHub (site.accounts).
//
// The page carries the API origin on [data-account]. This file asks GET {api}/me once,
// with credentials, and shows either "Sign in with GitHub" or the login, the avatar and
// the sign-out buttons. personalize.js imports `account()` and `send()` from here to read
// and write marks and picks; without [data-account] both stay idle and nothing is sent.
//
// Safety rules, as in personalize.js: nodes are built with createElement and textContent,
// the avatar src must be on GitHub's avatar host, every write carries X-Gitforage: 1, and
// the API's answers go through account-core.js before use.
import * as ac from "./account-core.js";

const root = document.querySelector("[data-account]");
const api = root ? ac.apiOrigin(root.getAttribute("data-api")) : null;
const TIMEOUT_MS = 10000;

/** @type {Promise<{ api: string, me: ac.Me } | null> | null} */
let pending = null;

/** Read a response as text, refusing bodies over max bytes. */
async function capped(res, max) {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) throw new Error("too large");
  const text = await res.text();
  if (text.length > max) throw new Error("too large");
  return text;
}

function signal() {
  return typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(TIMEOUT_MS) : undefined;
}

/**
 * The signed-in account, or null: signed out, accounts off, the API unreachable or an
 * answer that does not validate. Asked once per page.
 */
export function account() {
  if (!api) return Promise.resolve(null);
  if (!pending) {
    pending = fetch(api + "/me", { credentials: "include", redirect: "error", cache: "no-store", signal: signal() })
      .then(function (res) { return res.ok ? capped(res, ac.ACCOUNT_LIMITS.meBytes) : null; })
      .then(function (text) {
        const me = text === null ? null : ac.parseMe(text);
        return me ? { api: /** @type {string} */ (api), me } : null;
      })
      .catch(function () { return null; });
  }
  return pending;
}

/**
 * One write to the API (POST, PUT or DELETE) with the CSRF header. Resolves true on a 2xx,
 * false on anything else, including a network failure. Never throws.
 * @param {"POST" | "PUT" | "DELETE"} method @param {string} path @param {unknown} [body]
 */
export function send(method, path, body) {
  if (!api || !/^\/(?:auth\/logout(?:-all)?|me(?:\/prefs|\/marks\/[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100})?)$/.test(path)) return Promise.resolve(false);
  /** @type {Record<string, string>} */
  const headers = { "X-Gitforage": "1" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  return fetch(api + path, {
    method, credentials: "include", redirect: "error", cache: "no-store", headers, signal: signal(),
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then(function (res) { return res.ok; }, function () { return false; });
}

function status(text) {
  const s = document.querySelector("[data-account-status]");
  if (s) s.textContent = text;
}

function paintSignedOut() {
  const link = root && root.querySelector("[data-signin]");
  if (link && api) link.setAttribute("href", ac.loginUrl(api, ac.returnPath(window.location.pathname, window.location.search)));
  if (link) link.hidden = false;
}

function paintSignedIn(me) {
  if (!root) return;
  const link = root.querySelector("[data-signin]");
  if (link) link.hidden = true;
  const who = root.querySelector("[data-account-who]");
  const login = root.querySelector("[data-account-login]");
  if (who && login) {
    login.textContent = me.login;
    if (me.avatar) {
      const img = document.createElement("img");
      img.className = "avatar";
      img.setAttribute("alt", "");
      img.setAttribute("width", "24");
      img.setAttribute("height", "24");
      img.setAttribute("referrerpolicy", "no-referrer");
      img.setAttribute("src", me.avatar);
      who.insertBefore(img, login);
    }
    who.hidden = false;
  }
  for (const sel of ["[data-signout]", "[data-signout-all]"]) {
    const b = root.querySelector(sel);
    if (b) b.hidden = false;
  }
}

function wireSignOut() {
  if (!root) return;
  const pairs = [["[data-signout]", "/auth/logout"], ["[data-signout-all]", "/auth/logout-all"]];
  for (const [sel, path] of pairs) {
    const b = root.querySelector(sel);
    if (!b) continue;
    b.addEventListener("click", function () {
      b.disabled = true;
      send("POST", path).then(function (ok) {
        if (ok) window.location.reload();
        else {
          b.disabled = false;
          status("Could not sign out just now. Please try again.");
        }
      });
    });
  }
}

function wireNotice() {
  const notice = document.querySelector("[data-signin-notice]");
  if (!notice) return;
  if (ac.signinFailed(window.location.search)) {
    notice.hidden = false;
    try {
      window.history.replaceState(null, "", window.location.pathname + ac.withoutSignin(window.location.search) + window.location.hash);
    } catch (e) {
      // The notice still shows; the URL keeps its parameter.
    }
  }
  const close = notice.querySelector("[data-notice-close]");
  if (close) close.addEventListener("click", function () { notice.hidden = true; });
}

function wireDelete(signedIn) {
  const btn = document.querySelector("[data-delete-account]");
  if (!btn) return;
  const hint = document.querySelector("[data-delete-hint]");
  const out = document.querySelector("[data-delete-status]");
  if (!signedIn) return;
  btn.hidden = false;
  if (hint) hint.hidden = true;
  btn.addEventListener("click", function () {
    if (!window.confirm("Delete your gitforage account and everything stored with it? This cannot be undone.")) return;
    btn.disabled = true;
    send("DELETE", "/me").then(function (ok) {
      if (out) out.textContent = ok ? "Your account and everything stored with it were deleted." : "The account could not be deleted just now. Nothing was changed. Please try again.";
      if (ok) setTimeout(function () { window.location.reload(); }, 1500);
      else btn.disabled = false;
    });
  });
}

function init() {
  if (!root || !api) return;
  wireNotice();
  wireSignOut();
  account().then(function (a) {
    if (a) paintSignedIn(a.me);
    else paintSignedOut();
    root.hidden = false;
    wireDelete(!!a);
  });
}

init();
