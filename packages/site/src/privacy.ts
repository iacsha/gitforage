// privacy.html, built only with site.accounts set. It lists exactly what the accounts
// API stores (the design note's "Stored data"), the token revoke, and the export and
// delete routes. The delete button starts hidden; account.js shows it when signed in.

import { html } from "./html.ts";
import { apiHref } from "./accounts.ts";
import { page, type SiteContext } from "./render.ts";

export const PRIVACY_PATH = "privacy.html";

export function privacyPage(ctx: SiteContext): string {
  const accounts = ctx.cfg.site.accounts;
  if (!accounts) throw new Error("privacy.html is built only with site.accounts");
  const api = accounts.api;
  const body = html`<h1>Privacy</h1>
<p class="lede">Signing in is optional. Everything on this portal works without an account, and what you pick or mark then stays in this browser. Signing in with GitHub only moves your picks and marks to your account, so they follow you to any device.</p>
<h2>What is stored when you sign in</h2>
<p>This is the whole list. It is stored by the accounts API at <code>${api}</code>.</p>
<ul class="privacy-list">
<li>Your GitHub numeric id (the key, because logins can change), your login and your avatar URL.</li>
<li>Your picked topics and display settings.</li>
<li>Your marks: the repo's full name, keep or skip, and a timestamp.</li>
<li>Session ids: random, stored only as a hash, and expiring after 30 days.</li>
</ul>
<p>Each mark also carries a sharing flag that is off and that nothing reads. Turning it on would need your explicit opt-in, with this page updated first, and only aggregate counts would ever leave your account. While a sign-in is in progress, the API also holds a random state value and a PKCE verifier for up to ten minutes; neither is linked to you, and both are deleted when GitHub sends you back.</p>
<h2>What is not stored</h2>
<ul class="privacy-list">
<li>No email address.</li>
<li>No GitHub token. Sign-in asks GitHub for no permissions, uses the token once to read your id, login and avatar, and then revokes it at GitHub, so it stops working at once.</li>
<li>No IP logs beyond the host's default short request logs, and no analytics on the API.</li>
</ul>
<p>The session cookie is set on the API's own address, marked HttpOnly, Secure and SameSite=Lax. Sign out ends this session; Sign out everywhere ends every session on your account.</p>
<h2>Export</h2>
<p>While signed in, <a href="${apiHref(api, `${api}/me/export`)}">download everything stored for your account</a> as JSON.</p>
<h2>Delete</h2>
<p>Deleting your account removes your account, your picks, your marks and every session at once. It cannot be undone. Your marks and picks in this browser are not touched.</p>
<p><button type="button" class="btn btn-skip" data-delete-account hidden>Delete my account</button></p>
<p class="muted" data-delete-hint>Sign in to delete your account. Deleting needs JavaScript.</p>
<p class="pick-status" role="status" aria-live="polite" data-delete-status></p>`;
  return page(ctx, { title: "Privacy", description: "What this portal's optional sign-in stores, and how to export or delete it", root: "", path: PRIVACY_PATH, nav: null, body });
}
