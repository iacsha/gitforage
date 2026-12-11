// Click events: only fixed prefixes plus allow-listed values ever leave the page.

import { describe, expect, test } from "bun:test";
import { clickEvent, repoFromHref } from "../assets/clicks-core.js";

describe("clickEvent", () => {
  test("names the allowed clicks", () => {
    expect(clickEvent({ kind: "repo", repo: "owner/name" })).toBe("open-repo/owner/name");
    expect(clickEvent({ kind: "feedback", value: "keep", repo: "a/b" })).toBe("feedback-keep/a/b");
    // Local marks never name the repo, even when one is passed.
    expect(clickEvent({ kind: "local-mark", value: "skip", repo: "a/b" })).toBe("mark-skip");
    expect(clickEvent({ kind: "local-mark", value: "keep" })).toBe("mark-keep");
    expect(clickEvent({ kind: "filter", filter: "topic", value: "home-assistant" })).toBe("filter-topic/home-assistant");
    expect(clickEvent({ kind: "filter", filter: "source", value: "kin" })).toBe("filter-source/kin");
    expect(clickEvent({ kind: "density", value: "list" })).toBe("layout-list");
    expect(clickEvent({ kind: "signin" })).toBe("signin-start");
    expect(clickEvent({ kind: "signin-failed" })).toBe("signin-failed");
  });

  test("drops anything outside the allow-lists", () => {
    const bad = [
      { kind: "repo", repo: "not a repo" },
      { kind: "repo", repo: "a/b/c" },
      { kind: "repo", repo: "../x" },
      { kind: "feedback", value: "love", repo: "a/b" },
      { kind: "filter", filter: "topic", value: "Bad Topic" },
      { kind: "filter", filter: "topic", value: "x".repeat(60) },
      { kind: "filter", filter: "source", value: "evil" },
      { kind: "filter", filter: "lang", value: "en" },
      { kind: "density", value: "huge" },
      { kind: "unknown" },
      null,
    ];
    for (const c of bad) expect(clickEvent(c as any)).toBeNull();
  });

  test("a bad repo on a mark keeps the mark but drops the repo", () => {
    expect(clickEvent({ kind: "feedback", value: "skip", repo: "<script>" })).toBe("feedback-skip");
  });
});

describe("repoFromHref", () => {
  test("reads owner/name from a github.com repo link", () => {
    expect(repoFromHref("https://github.com/owner/name")).toBe("owner/name");
    expect(repoFromHref("https://github.com/owner/name/")).toBe("owner/name");
  });

  test("refuses other hosts, deeper paths and junk", () => {
    for (const h of ["http://github.com/a/b", "https://evil.com/a/b", "https://github.com/a/b/issues", "https://github.com/a", "javascript:alert(1)", "", 5, null]) {
      expect(repoFromHref(h)).toBeNull();
    }
  });
});
