// Build the whole portal: every page, the feed and the assets, as a map of
// relative path to content. `writeSite` writes it under an output directory.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { isSafeFullName, toRevivalItem, type CatalogState, type Config, type Digest, type EarlyFindsLedger, type RevivalItem } from "@gitforage/core";
import { catalogFile } from "./personalize.ts";
import { atomFeed } from "./feed.ts";
import { backtestPage } from "./backtest.ts";
import { earlyFindsForBuild, earlyFindsPage, EARLY_FINDS_PATH } from "./earlyfinds.ts";
import { haulFiles } from "./haul.ts";
import { privacyPage, PRIVACY_PATH } from "./privacy.ts";
import { aboutPage, archivePage, digestPage, issueLinks, modePage, pagesUrl, revivalPage, topicPage, topicPageTopics, topicsIndexPage, type SiteContext, type TopicCatalog } from "./render.ts";

const ASSETS = ["site.css", "site.js", "theme.js", "icon.svg", "paper.svg", "paper-night.svg"];
/** The heading font's license travels with it (SIL OFL 1.1), published at a lowercase path. */
const FONT_LICENSE: [string, string] = ["fonts/OFL.txt", "assets/fonts/ofl.txt"];
/** Binary assets, copied byte for byte: the self-hosted heading font (see assets/fonts/SOURCE.md) and the social card (scripts/og-card.ts). */
export const BINARY_ASSETS = ["fonts/fraunces-fieldguide.woff2", "og-card.png"];
/** Shipped only when site.personalize is on. */
export const PERSONALIZE_ASSETS = ["personalize.js", "personalize-core.js", "strings.js", "rings.js", "fieldnote.js"];
/** Shipped with site.accounts, and with site.personalize (personalize.js imports account.js, which stays idle without accounts). */
/** Click events (site.analytics): clicks-core imports personalize-core, which imports strings. */
export const ANALYTICS_ASSETS = ["clicks.js", "clicks-core.js", "personalize-core.js", "strings.js"];
export const ACCOUNT_ASSETS = ["account.js", "account-core.js", "personalize-core.js", "strings.js"]; // account-core imports personalize-core, which imports strings
const assetDir = join(import.meta.dir, "..", "assets");

export interface BuildOptions {
  /** owner/name of the portal repo; overrides site.repo. */
  repo?: string | null;
  /** state/early-finds.json, for the Found early page (built only with at least one repo). Validated again here. */
  earlyFinds?: EarlyFindsLedger | null;
  /** Build time (ISO). Defaults to now. */
  now?: string;
  /** state/catalog.json, for site.personalize. Validated again here. */
  catalog?: CatalogState | null;
  /** One-line notes for Haul issues, by issue number (from haul.txt). */
  haulNotes?: Map<number, string> | null;
  /** The revival radar (state/revival.json items), for revival.html. Validated again here. */
  revival?: RevivalItem[] | null;
}

export function siteContext(cfg: Config, o: BuildOptions = {}): SiteContext {
  const portal = o.repo ?? cfg.site.repo;
  if (portal !== null && portal !== undefined && !isSafeFullName(portal)) throw new Error("the portal repo must look like owner/name");
  return {
    cfg,
    portal: portal ?? null,
    baseUrl: cfg.site.url ?? (portal ? pagesUrl(portal) : null),
    updated: o.now ?? new Date().toISOString(),
  };
}

export function renderSite(cfg: Config, digests: Digest[], o: BuildOptions = {}): Map<string, string> {
  const early = earlyFindsForBuild(o.earlyFinds);
  const ctx: SiteContext = { ...siteContext(cfg, o), earlyFinds: early !== null };
  const files = new Map<string, string>();
  const latest = (mode: Digest["mode"]) => digests.find((d) => d.mode === mode) ?? null;
  files.set("index.html", modePage(ctx, "discover", latest("discover")));
  files.set("involved.html", modePage(ctx, "contribute", latest("contribute")));
  if (cfg.revival.enabled) {
    const items = (o.revival ?? []).slice(0, 100).map(toRevivalItem).filter((x): x is RevivalItem => x !== null);
    files.set("revival.html", revivalPage(ctx, items));
  }
  files.set("about.html", aboutPage(ctx));
  if (cfg.site.accounts) files.set(PRIVACY_PATH, privacyPage(ctx));
  files.set("backtest.html", backtestPage(ctx));
  if (early) files.set(EARLY_FINDS_PATH, earlyFindsPage(ctx, early));
  files.set("archive/index.html", archivePage(ctx, digests));
  for (const d of digests) files.set(`archive/${d.date}-${d.mode}.html`, digestPage(ctx, d));
  // catalog.json, made once: the Topics pages group and count by it too.
  const cat = cfg.site.personalize.enabled ? catalogFile(cfg, o.catalog ?? null, issueLinks(ctx) ? ctx.portal : null) : null;
  const topicCat: TopicCatalog | null = cat ? { generated_at: cat.generated_at || ctx.updated, items: cat.items } : null;
  files.set("topics/index.html", topicsIndexPage(ctx, digests, topicCat));
  for (const t of topicPageTopics(cfg, digests, topicCat)) files.set(`topics/${t}.html`, topicPage(ctx, digests, t, topicCat));
  for (const [p, body] of haulFiles(ctx, digests, o.haulNotes ?? undefined)) files.set(p, body);
  files.set("feed.xml", atomFeed(digests, { title: cfg.site.title, baseUrl: ctx.baseUrl, updated: ctx.updated }));
  for (const a of ASSETS) files.set(`assets/${a}`, readFileSync(join(assetDir, a), "utf8"));
  files.set(FONT_LICENSE[1], readFileSync(join(assetDir, FONT_LICENSE[0]), "utf8"));
  if (cfg.site.personalize.enabled) {
    files.set("catalog.json", JSON.stringify(cat));
    for (const a of PERSONALIZE_ASSETS) files.set(`assets/${a}`, readFileSync(join(assetDir, a), "utf8"));
  }
  if (cfg.site.analytics) {
    for (const a of ANALYTICS_ASSETS) files.set(`assets/${a}`, readFileSync(join(assetDir, a), "utf8"));
  }
  if (cfg.site.personalize.enabled || cfg.site.accounts) {
    for (const a of ACCOUNT_ASSETS) files.set(`assets/${a}`, readFileSync(join(assetDir, a), "utf8"));
  }
  return files;
}

/** The binary assets (the font), to write next to renderSite's text files. */
export function siteBinaries(): Map<string, Uint8Array> {
  return new Map(BINARY_ASSETS.map((a) => [`assets/${a}`, new Uint8Array(readFileSync(join(assetDir, a)))]));
}

/** Write the files under outDir. Paths come from renderSite only and must stay inside outDir. */
export function writeSite(outDir: string, files: Map<string, string | Uint8Array>): number {
  const root = resolve(outDir);
  for (const [rel, content] of files) {
    if (!/^[a-z0-9][a-z0-9._/-]*$/.test(rel) || rel.includes("..")) throw new Error(`bad output path ${rel}`);
    const p = resolve(root, rel);
    if (!p.startsWith(root + sep)) throw new Error(`bad output path ${rel}`);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  return files.size;
}
