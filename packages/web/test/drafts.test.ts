// Half-written comments stay per task in the browser: leaving a task and coming back finds the text, sending clears it.
import { describe, expect, it } from "vitest";
import { createDrafts, draftKey } from "../src/drafts.ts";

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), size: () => m.size };
};

describe("drafts", () => {
  it("keeps a draft per task: A's text is still there after visiting B", () => {
    const d = createDrafts(memory());
    d.set(draftKey("comment", "A"), "書きかけ\n2行目");
    d.set(draftKey("comment", "B"), "別の下書き");
    expect(d.get(draftKey("comment", "A"))).toBe("書きかけ\n2行目");
    expect(d.get(draftKey("comment", "B"))).toBe("別の下書き");
  });
  it("survives a reload: a new instance on the same storage reads it", () => {
    const s = memory();
    createDrafts(s).set("k", "x");
    expect(createDrafts(s).get("k")).toBe("x");
  });
  it("clears on send: an empty text removes the entry", () => {
    const s = memory();
    const d = createDrafts(s);
    d.set("k", "x");
    d.set("k", "");
    expect(d.get("k")).toBe("");
    expect(s.size()).toBe(0);
  });
  it("works without storage (private mode)", () => {
    const d = createDrafts(undefined);
    d.set("k", "x");
    expect(d.get("k")).toBe("");
  });
  it("does not throw when storage throws", () => {
    const bad = { getItem: () => { throw new Error("x"); }, setItem: () => { throw new Error("x"); }, removeItem: () => { throw new Error("x"); } };
    const d = createDrafts(bad);
    expect(() => d.set("k", "x")).not.toThrow();
    expect(d.get("k")).toBe("");
  });
});
