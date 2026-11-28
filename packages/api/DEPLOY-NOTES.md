# Deploy notes: turning accounts on for the field guide

These are steps for the owner. Nothing here has been applied. The field-guide repo (`iacsha/gitforage-field-guide`) was not touched.

## Order

1. Deploy the Worker first, as `packages/api/README.md` describes (D1, migrations, OAuth App, secrets, preview, then the custom domain `api.gitforage.dev`).
2. Check `https://api.gitforage.dev/me` answers `{"error":"unauthenticated"}` with `Content-Type: application/json`.
3. Then change the field guide's `interests.yml` as below and let the next site build run. Doing it the other way round would show a Sign in button that leads nowhere.

## The field guide's interests.yml

Two changes: the accounts API origin under `site:`, and a new `feedback:` block that makes Keep and Leave it personal marks. The `tag: beta` line is shown only as an anchor; keep the file's other lines as they are.

```diff
 site:
   repo: iacsha/gitforage-field-guide
   title: gitforage
   tag: beta
+  accounts: { api: "https://api.gitforage.dev" }
   # Cookieless visit counts (gitforage.goatcounter.com).
```

```diff
+
+feedback:
+  mode: local
```

If the field guide already has a `feedback:` block, add only `mode: local` inside it.

## What changes on the site

- Every page gets a Sign in with GitHub control in the header (hidden until JavaScript runs), a Privacy link in the footer, and `privacy.html`.
- The page CSP gains `https://api.gitforage.dev` in `connect-src` and `https://avatars.githubusercontent.com` in `img-src`, and nothing else.
- Keep and Leave it stop opening issues on the field-guide repo. They become each visitor's own marks on the Discover page, saved in the browser or, when signed in, on the account. `catalog.json` no longer names the portal repo, so the browser builds no issue links either.
- The issue-intake workflow and `feedback.yml` stay as they are. Marks already recorded there still count for the owner's ranking; no new ones arrive from visitors.

## Check after the build

- View source on `https://gitforage.dev/`: the CSP meta tag as above, `data-feedback="local"` on `<html>`, no `/issues/new` links.
- Sign in, mark a repo, sign in from a second browser: the mark is there.
- `https://gitforage.dev/privacy.html`: the export link downloads JSON; Delete my account asks for confirmation first.
- A failed sign-in (cancel on GitHub) lands on `https://gitforage.dev/?signin=failed` and shows a short notice that can be dismissed.

Self-hosted template copies are unaffected: without `site.accounts` and with the default `feedback.mode: issues`, every page, `catalog.json` and the feed come out identical to before (checked against main on the demo config). Only the shipped scripts and stylesheet change, and `account.js` sits idle.
