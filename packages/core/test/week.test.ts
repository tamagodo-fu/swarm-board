import { describe, expect, it } from "vitest";
import { reportWeekOf } from "../src/initiatives.ts";

describe("reportWeekOf", () => {
  it("puts a Sunday draft, and a Monday catch-up, in the week just ending (Japan time)", () => {
    expect(reportWeekOf("2026-11-29T11:00:00.000Z")).toBe("2026-11-23"); // Sunday 20:00 JST
    expect(reportWeekOf("2026-11-30T14:59:00.000Z")).toBe("2026-11-23"); // Monday 23:59 JST
    expect(reportWeekOf("2026-11-30T15:00:00.000Z")).toBe("2026-11-30"); // Tuesday 00:00 JST
  });
});
