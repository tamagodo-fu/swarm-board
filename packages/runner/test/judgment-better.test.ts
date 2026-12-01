// Judging the same rules twice moves the scores a little, so a rewrite is neither refused nor filed on that much.
import { describe, expect, it } from "vitest";
import { better } from "../src/judgment-loop.ts";
import { JUDGMENTS } from "../src/judgment-cases.ts";
import type { EvalResult } from "../src/judgment-eval.ts";

const result = (scores: Partial<Record<string, [number, number]>>): EvalResult =>
  ({ scores: Object.fromEntries(JUDGMENTS.map((j) => [j, { score: scores[j]?.[0] ?? null, n: scores[j]?.[1] ?? 0 }])) }) as EvalResult;

const NOW = result({ priority: [0.712, 144], intake: [0.395, 41], effort: [0.667, 6] });

describe("whether a rewrite scores higher, given that scores waver between runs", () => {
  it("is not refused for a drop as small as the waver", () => {
    expect(better(NOW, result({ priority: [0.82, 144], intake: [0.359, 41], effort: [0.5, 6] }), false)).toBe(true);
  });
  it("is not taken for a rise as small as the waver", () => {
    expect(better(NOW, result({ priority: [0.719, 146], intake: [0.395, 41], effort: [0.833, 6] }), false)).toBe(false);
  });
  it("is refused when a judgement drops by more, whatever else rises or however much shorter it is", () => {
    expect(better(NOW, result({ priority: [0.9, 144], intake: [0.3, 41], effort: [0.667, 6] }), true)).toBe(false);
  });
});
