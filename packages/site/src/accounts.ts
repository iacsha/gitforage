// Optional sign-in (site.accounts): the header control and the failed-sign-in notice.
// Nothing here renders when site.accounts is unset. Everything starts hidden, and
// assets/account.js reveals it, so a visitor without JavaScript sees no dead control.
// The API origin comes from the config, already checked to be a plain https origin.

import type { SiteConfig } from "@gitforage/core";
import { html, trusted, type Html } from "./html.ts";

/** GitHub's avatar host: the only extra image origin, and only with site.accounts set. */
export const AVATAR_ORIGIN = "https://avatars.githubusercontent.com";

const PAGE_PATH_RE = /^(?:[a-z0-9][a-z0-9._-]*\/)*[a-z0-9][a-z0-9._-]*$/;

/**
 * The site path to come back to after sign-in, for the server-rendered link: the
 * site.url path prefix (if any) plus the page path, "index.html" pages as their folder.
 * account.js refines it from the live location before the visitor clicks.
 */
export function returnPath(site: SiteConfig, pagePath: string): string {
  if (!PAGE_PATH_RE.test(pagePath)) return "/";
  const base = site.url ? new URL(site.url).pathname : "/";
  const path = pagePath === "index.html" ? "" : pagePath.endsWith("/index.html") ? pagePath.slice(0, -"index.html".length) : pagePath;
  const out = base + path;
  return /^\/[A-Za-z0-9._~/-]*$/.test(out) && !out.includes("/.") && !out.startsWith("//") ? out : "/";
}

const API_LINK_RE = /^https:\/\/[a-z0-9.-]+\/(?:auth\/login\?return_to=[A-Za-z0-9%._~-]{1,1600}|me\/export)$/;

/**
 * Guard for the only links into the accounts API: sign-in and export, on the configured
 * origin. Anything else throws, like html.ts href() does for every other link.
 */
export function apiHref(api: string, url: string): string {
  if (url.startsWith(api + "/") && API_LINK_RE.test(url)) return url;
  throw new Error(`refusing to emit API link ${JSON.stringify(url.slice(0, 80))}`);
}

/** `{api}/auth/login?return_to=...` with the path strictly URL-encoded. */
export function loginUrl(api: string, path: string): string {
  return `${api}/auth/login?return_to=${encodeURIComponent(path)}`;
}

/** The header control: Sign in with GitHub, or the signed-in login with Sign out and Sign out everywhere. */
export function accountControl(site: SiteConfig, pagePath: string): Html {
  if (!site.accounts) return trusted("");
  const api = site.accounts.api;
  return html`
<div class="account" data-account data-api="${api}" hidden>
<a class="pref-btn" href="${apiHref(api, loginUrl(api, returnPath(site, pagePath)))}" data-signin>Sign in with GitHub</a>
<span class="account-who" data-account-who hidden><span class="account-login" data-account-login></span></span>
<button type="button" class="pref-btn" data-signout hidden>Sign out</button>
<button type="button" class="pref-btn" data-signout-all hidden>Sign out everywhere</button>
<p class="sr-only" data-account-status aria-live="polite"></p>
</div>`;
}

/** Shown by account.js when the API sends the visitor back with ?signin=failed. Fixed text only. */
export function signinNotice(site: SiteConfig): Html {
  if (!site.accounts) return trusted("");
  return html`<p class="notice" data-signin-notice role="status" hidden>Sign-in did not finish, so nothing changed. You can try again from the Sign in button. <button type="button" class="filter-clear" data-notice-close>Dismiss</button></p>
`;
}
