import { describe, expect, it } from "vitest";
import { parseRoute, routeUrl } from "../src/route.ts";

describe("the URL of the screen", () => {
  it("names the org and the view in the path, Inbox for the queue", () => {
    expect(routeUrl({ org: "EX", view: "queue" })).toBe("/ex/inbox");
    expect(routeUrl({ org: "EX", view: "board" })).toBe("/ex/board");
    expect(routeUrl({ org: "EX", view: "initiatives" })).toBe("/ex/initiatives");
    expect(routeUrl({ org: "EX", view: "pulse" })).toBe("/ex/pulse");
    expect(routeUrl({})).toBe("/");
  });

  it("adds the initiative open on its page, and the task open on the board", () => {
    expect(routeUrl({ org: "EX", view: "initiatives", initiative: "KR2-2" })).toBe("/ex/initiatives/KR2-2");
    expect(routeUrl({ org: "EX", view: "board", task: "EX-8" })).toBe("/ex/board?task=EX-8");
    // only where the view shows them
    expect(routeUrl({ org: "EX", view: "queue", initiative: "KR2-2", task: "EX-8" })).toBe("/ex/inbox");
  });

  it("keeps the slashes of an initiative's key as the path goes on, and escapes the rest", () => {
    expect(routeUrl({ org: "EX", view: "initiatives", initiative: "acme/KR2-2" })).toBe("/ex/initiatives/acme/KR2-2");
    expect(parseRoute("/ex/initiatives/acme/KR2-2", "")).toEqual({ org: "ex", view: "initiatives", initiative: "acme/KR2-2" });
    expect(routeUrl({ org: "EX", view: "initiatives", initiative: "a b?" })).toBe("/ex/initiatives/a%20b%3F");
    expect(parseRoute("/ex/initiatives/a%20b%3F", "")).toEqual({ org: "ex", view: "initiatives", initiative: "a b?" });
  });

  it("reads back what it writes", () => {
    for (const r of [
      { org: "ex", view: "queue" as const },
      { org: "ex", view: "board" as const, task: "EX-8" },
      { org: "ex", view: "initiatives" as const, initiative: "acme/KR2-2" },
      { org: "ex", view: "pulse" as const },
    ]) {
      const url = new URL(routeUrl(r), "http://x");
      expect(parseRoute(url.pathname, url.search)).toEqual(r);
    }
  });

  it("ignores what it does not know: an unknown view, a task off the board, a broken escape", () => {
    expect(parseRoute("/", "")).toEqual({});
    expect(parseRoute("/ex/nowhere", "")).toEqual({ org: "ex" });
    expect(parseRoute("/ex/inbox", "?task=EX-1")).toEqual({ org: "ex", view: "queue" });
    expect(parseRoute("/ex/initiatives/%E0", "")).toEqual({ org: "ex", view: "initiatives", initiative: "%E0" });
    expect(parseRoute("/EX/Board", "")).toEqual({ org: "EX", view: "board" });
  });
});
