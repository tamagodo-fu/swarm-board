import { describe, expect, it } from "vitest";
import { afterActs } from "../src/chief-of-staff-route.ts";

describe("Chief of Staff: the route after what it already wrote", () => {
  it("does not pass the message again to the task whose question it just answered", () => {
    const acts = [{ command: "answer", task: "EX-1" }];
    expect(afterActs({ kind: "task", task: "EX-1" }, acts).route).toEqual({ kind: "none" });
    expect(afterActs({ kind: "task", task: "EX-2" }, acts).route).toEqual({ kind: "task", task: "EX-2" });
  });
});
