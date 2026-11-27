import { describe, expect, it } from "vitest";
import { splitHistory, whenJst } from "../src/view.ts";

const at = (iso: string) => ({ at: iso });

describe("Inbox history: the last few lines stay open, older ones fold up by day", () => {
  it("keeps the last `recent` lines and groups the rest by Japan day, oldest day first", () => {
    const lines = [
      at("2026-11-24T01:00:00Z"), // 11/24 10:00 JST
      at("2026-11-24T14:59:00Z"), // 11/24 23:59 JST
      at("2026-11-24T15:00:00Z"), // 11/25 00:00 JST
      at("2026-11-26T01:00:00Z"),
      at("2026-11-26T02:00:00Z"),
    ];

    const { older, recent } = splitHistory(lines, 2);

    expect(recent).toEqual([lines[3], lines[4]]);
    expect(older.map((g) => [g.day, g.lines.length])).toEqual([
      ["11/24(火)", 2],
      ["11/25(水)", 1],
    ]);
  });

  it("folds nothing when the history is short", () => {
    const lines = [at("2026-11-26T01:00:00Z")];
    expect(splitHistory(lines, 6)).toEqual({ older: [], recent: lines });
  });

  it("shows a line's time in Japan time", () => {
    expect(whenJst("2026-11-26T04:31:00Z")).toEqual({ day: "11/26(木)", time: "13:31" });
  });
});
