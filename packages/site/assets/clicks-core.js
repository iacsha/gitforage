// @ts-check
// Click events for GoatCounter: what a visitor did, never who they are.
//
// Every event name is a fixed prefix plus a value that passed an allow-list check
// (a GitHub owner/name, a topic slug, a source or layout id). Anything else is dropped,
// so free text from the page or the URL can never reach the analytics endpoint.

import { isFullName, isTopic } from "./personalize-core.js";

const SOURCES = ["search", "rising", "fork", "kin"]; // render.ts SOURCE_FILTERS
const DENSITIES = ["comfortable", "compact", "list"];
const MARKS = ["keep", "skip"];

/**
 * The event for one click, from the facts clicks.js read off the clicked element.
 * @param {{ kind: string, repo?: unknown, value?: unknown, filter?: unknown }} c
 * @returns {string | null}
 */
export function clickEvent(c) {
  if (!c || typeof c.kind !== "string") return null;
  switch (c.kind) {
    case "repo":
      return isFullName(c.repo) ? "open-repo/" + c.repo : null;
    case "feedback":
      // The Keep / Skip links open a public GitHub issue about the repo, so the repo may be named.
      if (!MARKS.includes(/** @type {string} */ (c.value))) return null;
      return "feedback-" + c.value + (isFullName(c.repo) ? "/" + c.repo : "");
    case "local-mark":
      // Local marks stay private: only that a mark was made is counted, never which repo.
      return MARKS.includes(/** @type {string} */ (c.value)) ? "mark-" + c.value : null;
    case "filter":
      if (c.filter === "topic") return isTopic(c.value) ? "filter-topic/" + c.value : null;
      if (c.filter === "source") return SOURCES.includes(/** @type {string} */ (c.value)) ? "filter-source/" + c.value : null;
      return null;
    case "density":
      return DENSITIES.includes(/** @type {string} */ (c.value)) ? "layout-" + c.value : null;
    case "signin":
      return "signin-start";
    case "signin-failed":
      return "signin-failed";
    default:
      return null;
  }
}

/**
 * The owner/name of a github.com repo link, or null.
 * @param {unknown} href @returns {string | null}
 */
export function repoFromHref(href) {
  if (typeof href !== "string" || href.length > 300) return null;
  try {
    const u = new URL(href);
    if (u.protocol !== "https:" || u.hostname !== "github.com") return null;
    const parts = u.pathname.replace(/^\/+|\/+$/g, "").split("/");
    if (parts.length !== 2) return null;
    const full = parts.join("/");
    return isFullName(full) ? full : null;
  } catch (e) {
    return null;
  }
}
