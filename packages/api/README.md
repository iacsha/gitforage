# packages/api

`@gitforage/api`: the accounts API behind `api.gitforage.dev`. A Cloudflare Worker with a D1 database. A visitor signs in with GitHub, and their picked topics, display settings and Keep / Skip marks are stored against their GitHub account so they follow them to any device. Ranking stays in the browser; this API only signs people in and stores their preferences.

The design and the threat model (rows T1 to T13) are in the vault note `Homelab/Ideas/gitforage-Accounts-Design.md`. Comments in the code point at those rows.

## What it stores

This is the whole list. The schema is `migrations/0001_init.sql`.

- `users`: the GitHub numeric id (the key, since logins can change), the login, the avatar URL (only when it is on `avatars.githubusercontent.com`), and when the account was created.
- `sessions`: the SHA-256 of each session id, never the id itself, with its expiry (30 days).
- `prefs`: picked topics (at most 200), an optional pack, and display settings (`theme`, `lang`, `density`, `sort`, `fields_off`), as checked JSON.
- `marks`: repo full name, `keep` or `skip`, a timestamp, and a `share` flag that defaults to 0. Nothing reads `share` yet; it keeps the door open for an opt-in to aggregate counts later without a migration.
- `oauth_states`: sign-ins in flight. The SHA-256 of the OAuth state and the PKCE verifier, for at most 10 minutes. Each row is deleted when its callback arrives.

No email, no GitHub token, no IP addresses, no analytics. The Worker logs nothing.

The GitHub token (T9) is used for one `GET /user` call and then revoked at GitHub with `DELETE /applications/{client_id}/token`, so it is dead and not only discarded. The revoke runs whether or not `/user` answered. It is best effort: if GitHub is down, sign-in still completes, and nothing about the token is logged.

## Routes

All responses are JSON with `Content-Type: application/json`, `X-Content-Type-Options: nosniff` and `Cache-Control: no-store`.

| Route | Does |
|---|---|
| `GET /auth/login?return_to=/path` | redirects to GitHub OAuth with a random `state` and PKCE S256, no scopes |
| `GET /auth/callback` | checks `state` against its cookie (constant time) and the server row, exchanges the code, reads `GET /user` once, revokes the token at GitHub, sets `gf_session`, redirects to the site. Any failure redirects to the fixed page `{SITE_ORIGIN}/?signin=failed`, with nothing from the request reflected |
| `POST /auth/logout` | deletes this session |
| `POST /auth/logout-all` | deletes every session of the account |
| `GET /me` | login, avatar URL, prefs, and marks as `{ "owner/repo": { "mark", "updated_at" } }` |
| `PUT /me/prefs` | `{ "topics": [...], "pack": "id" or null, "settings": {...} }`, strict schema |
| `PUT /me/marks/:owner/:repo` | `{ "mark": "keep" }` or `"skip"` |
| `DELETE /me/marks/:owner/:repo` | removes the mark |
| `GET /me/export` | everything stored for the account |
| `DELETE /me` | deletes the account and all its rows in one batch |
| `OPTIONS *` | CORS preflight, for `SITE_ORIGIN` only |

Every `POST`, `PUT` and `DELETE` needs `Origin` to equal `SITE_ORIGIN` exactly and the header `X-Gitforage: 1`; the site calls the API with `fetch(url, { credentials: "include", headers: { "X-Gitforage": "1" } })`. CORS allows only `SITE_ORIGIN`, with credentials. Bodies are capped at 16 KB, accounts at 5,000 marks, and repo names follow the same rule as v1 (`isSafeFullName` in `packages/core`). `return_to` only accepts a plain relative path on the site; anything else sends the visitor to `/`.

If a `RATE_LIMITER` binding is configured, writes and logins are limited per IP and per session. Without it, limiting is skipped.

```
src/worker.ts    routing, the OAuth flow, sessions and the account routes
src/http.ts      response headers, cookies, CORS, bounded JSON body reading
src/validate.ts  repo names, the prefs schema, return_to, the GitHub user shape
src/crypto.ts    random tokens, SHA-256, PKCE, constant-time compare
src/types.ts     the few D1 and Workers types it uses, written by hand
```

## Local test

From the repo root:

```
bun test packages/api
bun run typecheck
```

The tests run the real migration on a D1 stand-in over `bun:sqlite` (`test/d1.ts`) and replace GitHub with a stub, so nothing touches the network. There is at least one test for each threat-model control.

## Deploy (the owner does this)

Nothing here has been deployed. These steps need the Cloudflare account and the GitHub OAuth App from the design note. Run them from `packages/api`, with `bunx wrangler` pinned to an exact version.

1. Create the database: `bunx wrangler d1 create gitforage-accounts`, then put the printed id into `database_id` in `wrangler.toml`.
2. Apply the schema: `bunx wrangler d1 migrations apply gitforage-accounts --remote`.
3. Create the GitHub OAuth App on the iacsha account: name `gitforage`, homepage `https://gitforage.dev`, callback `https://api.gitforage.dev/auth/callback`. For the preview run, a second app with the `workers.dev` callback avoids editing the real one.
4. Put the OAuth client id in `[vars]` in wrangler.toml (it is public), and set the secret with `bunx wrangler secret put GITHUB_CLIENT_SECRET`. The secret never goes in the repo.
5. Optional: uncomment the `[[ratelimits]]` block and choose a namespace id.
6. Preview: `bunx wrangler deploy` with `workers_dev = true`, set `API_ORIGIN` to the `workers.dev` URL for that run, and walk the sign-in flow. The site cannot use the session from there, because a `workers.dev` cookie is cross-site to gitforage.dev; the preview checks the auth flow, export and delete with direct requests.
7. Custom domain: once gitforage.dev is on Cloudflare, uncomment the `routes` line, set `workers_dev = false`, restore `API_ORIGIN = "https://api.gitforage.dev"`, and deploy again.
8. Site: add `https://api.gitforage.dev` to the page CSP `connect-src` (step 3 of the build order).
