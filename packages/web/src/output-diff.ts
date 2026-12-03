import type { TaskEvent } from "@swarm-board/core/types";

export interface DiffLine {
  kind: "same" | "added" | "removed";
  text: string;
}

/** Line diff (longest common subsequence): what the new text keeps, adds and drops from the old one. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.split("\n");
  const b = after.split("\n");
  const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) out.push({ kind: "same", text: a[i++]! }), j++;
    else if (i < a.length && (j === b.length || lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) out.push({ kind: "removed", text: a[i++]! });
    else out.push({ kind: "added", text: b[j++]! });
  }
  return out;
}

const RUN_HEAD = /^最終出力\([^)]+\) · run [0-9a-f]{8}$/;

/** The output the agent submitted before `current` (null for a first submission), from the history's final-output comments. */
export function previousOutputOf(events: readonly TaskEvent[], current: string): string | null {
  const bodies = events
    .filter((e) => e.type === "comment" && e.actor.kind === "agent" && RUN_HEAD.test(e.body.split("\n")[0] ?? ""))
    .map((e) => e.body.split("\n").slice(1).join("\n").trim());
  if (bodies.length && bodies[bodies.length - 1] === current.trim()) bodies.pop();
  return bodies[bodies.length - 1] ?? null;
}
