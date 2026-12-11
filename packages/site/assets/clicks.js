// @ts-check
// Sends GoatCounter events for a few clicks (repo opened, Keep / Skip, filters, layout,
// sign-in). Loaded only when site.analytics is set. One delegated listener; the event
// name comes from clicks-core.js, which only lets allow-listed values through.

import { clickEvent, repoFromHref } from "./clicks-core.js";

/** @param {string | null} name */
function send(name) {
  if (!name) return;
  /** @type {any} */
  const gc = /** @type {any} */ (window).goatcounter;
  if (!gc || typeof gc.count !== "function") return;
  try {
    gc.count({ path: name, title: name, event: true });
  } catch (e) {
    // Analytics must never break the page.
  }
}

/** The repo of the card a control sits in, if the card says. */
/** @param {Element} el @returns {string | null} */
function cardRepo(el) {
  const li = el.closest("li[data-repo]");
  if (li) return li.getAttribute("data-repo");
  const title = el.closest("[data-card]")?.querySelector(".card-title a");
  return title ? repoFromHref(title.getAttribute("href")) : null;
}

/** @param {Element} t @returns {Parameters<typeof clickEvent>[0] | null} */
function describe(t) {
  const title = t.closest(".card-title a");
  if (title) return { kind: "repo", repo: repoFromHref(title.getAttribute("href")) };
  const fb = t.closest("a.btn-keep, a.btn-skip");
  if (fb) return { kind: "feedback", value: fb.classList.contains("btn-keep") ? "keep" : "skip", repo: cardRepo(fb) };
  const mark = t.closest("[data-local-mark]");
  if (mark) return { kind: "local-mark", value: mark.getAttribute("data-local-mark") };
  const chip = t.closest("button.filter-chip[data-filter]");
  if (chip) {
    // Count turning a filter on, not off.
    if (chip.getAttribute("aria-pressed") === "true") return null;
    return { kind: "filter", filter: chip.getAttribute("data-filter"), value: chip.getAttribute("data-value") };
  }
  const density = t.closest("[data-density-option]");
  if (density) return { kind: "density", value: density.getAttribute("data-density-option") };
  if (t.closest("[data-signin]")) return { kind: "signin" };
  return null;
}

// Capture phase, so this runs before other handlers change aria-pressed or navigate.
document.addEventListener(
  "click",
  function (e) {
    const t = e.target;
    if (!(t instanceof Element)) return;
    const c = describe(t);
    if (c) send(clickEvent(c));
  },
  true,
);

// A failed sign-in lands on ?signin=failed; account.js removes the parameter, so read it now
// and send once GoatCounter's async script has loaded.
if (new URLSearchParams(window.location.search).get("signin") === "failed") {
  let tries = 0;
  const wait = setInterval(function () {
    const gc = /** @type {any} */ (window).goatcounter;
    if ((gc && typeof gc.count === "function") || ++tries > 20) {
      clearInterval(wait);
      send(clickEvent({ kind: "signin-failed" }));
    }
  }, 250);
}
