import { describe, expect, it } from "vitest";
import { limitedModel, limitLine, resetTime } from "../src/model-limits.ts";

describe("model limits: reading the pane", () => {
  it.each([
    "⎿  You've hit your Fable limit · resets 4pm",
    "You've hit your limit · resets 4pm (Asia/Tokyo)",
    "Claude usage limit reached. Your limit will reset at 4pm (Asia/Tokyo).",
    "5-hour limit reached ∙ resets 4pm",
    "■ You've hit your usage limit. Try again later.",
  ])("finds the limit in %j", (line) => {
    expect(limitLine(`some output\n${line}\n\n> `)).toBe(line.trim());
  });

  it("does not take ordinary output for a limit", () => {
    expect(limitLine("Reading the rate limits section of the docs\n> ")).toBeNull();
  });

  it("names the model only when the line does (the 2026-11-27 Fable limit does not hold Sonnet)", () => {
    expect(limitedModel("You've hit your Fable limit · resets 4pm")).toBe("fable");
    expect(limitedModel("You've hit your usage limit")).toBeNull();
    expect(limitedModel("You've hit your limit · resets 4pm")).toBeNull();
  });
});

describe("model limits: when the limit resets", () => {
  const at = (iso: string) => new Date(iso);

  it("is the next such time in the zone the line names", () => {
    // 18:00 in Tokyo: 4pm is tomorrow.
    expect(resetTime("resets 4pm (Asia/Tokyo)", at("2026-11-22T09:00:00Z")).toISOString()).toBe("2026-11-23T07:00:00.000Z");
    // 14:00 in Tokyo: 4:30pm is today.
    expect(resetTime("resets 4:30pm (Asia/Tokyo)", at("2026-11-22T05:00:00Z")).toISOString()).toBe("2026-11-22T07:30:00.000Z");
    expect(resetTime("limit will reset at 12am (Asia/Tokyo)", at("2026-11-22T05:00:00Z")).toISOString()).toBe("2026-11-22T15:00:00.000Z");
  });

  it("reads a date when the line has one", () => {
    expect(resetTime("resets Dec 1, 5am (Asia/Tokyo)", at("2026-11-27T05:00:00Z")).toISOString()).toBe("2026-11-30T20:00:00.000Z");
  });

  it("holds a model at most 7 days, whatever date the line says (a date just past does not mean next year)", () => {
    expect(resetTime("resets Nov 26, 4pm (Asia/Tokyo)", at("2026-11-27T05:00:00Z")).toISOString()).toBe("2026-12-04T05:00:00.000Z");
    expect(resetTime("resets Mar 1, 4pm (Asia/Tokyo)", at("2026-11-27T05:00:00Z")).toISOString()).toBe("2026-12-04T05:00:00.000Z");
  });

  it("is an hour from now when the line has no time", () => {
    expect(resetTime("You've hit your usage limit", at("2026-11-22T05:00:00Z")).toISOString()).toBe("2026-11-22T06:00:00.000Z");
  });
});
